// Exercise the compiled share authorization service against disposable PostgreSQL.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const {
  Kysely,
  CamelCasePlugin,
  Migrator,
  FileMigrationProvider,
  sql,
} = require('kysely');
const { PostgresJSDialect } = require('kysely-postgres-js');
const { JwtService } = require('@nestjs/jwt');
const postgres = require('postgres');
const { migrationOptions } = require('../dist/database/migration-options');
const {
  ShareAccessService,
} = require('../dist/core/share/share-access.service');
const { TokenService } = require('../dist/core/auth/services/token.service');
const { ShareRepo } = require('../dist/database/repos/share/share.repo');
const { PageRepo } = require('../dist/database/repos/page/page.repo');
const {
  PagePermissionRepo,
} = require('../dist/database/repos/page/page-permission.repo');
const {
  WorkspaceRepo,
} = require('../dist/database/repos/workspace/workspace.repo');
const { UserRepo } = require('../dist/database/repos/user/user.repo');
const {
  UserSessionRepo,
} = require('../dist/database/repos/session/user-session.repo');
const {
  PublicSpaceRepo,
} = require('../dist/database/repos/public-space/public-space.repo');

async function run(db) {
  const fixtureSecret = randomBytes(32).toString('hex');
  const environment = {
    getAppSecret: () => fixtureSecret,
    isHttps: () => true,
    isBetaPublicSpaces: () => true,
    isSelfHosted: () => true,
    getDiscordOAuthClientId: () => 'fixture-client',
    getDiscordOAuthClientSecret: () => 'fixture-only',
  };
  const jwt = new JwtService({
    secret: fixtureSecret,
    signOptions: { expiresIn: '5m' },
  });
  const tokenService = new TokenService(jwt, environment);
  const pagePermissionRepo = new PagePermissionRepo(db, undefined, undefined);
  const shareRepo = new ShareRepo(db, undefined);
  const pageRepo = new PageRepo(
    db,
    undefined,
    { emit() {} },
    pagePermissionRepo,
  );
  const shareAccess = new ShareAccessService(
    db,
    shareRepo,
    pageRepo,
    pagePermissionRepo,
    tokenService,
    environment,
    new UserSessionRepo(db),
    new UserRepo(db),
    new WorkspaceRepo(db),
    new PublicSpaceRepo(db),
    { getOrThrow: () => ({ eval: async () => 1 }) },
  );

  const insert = (table, values) =>
    db
      .insertInto(table)
      .values(values)
      .returningAll()
      .executeTakeFirstOrThrow();
  const workspace = await insert('workspaces', {
    name: 'Share test workspace',
    hostname: 'share-test',
  });
  const otherWorkspace = await insert('workspaces', {
    name: 'Other test workspace',
    hostname: 'other-share-test',
  });
  const makeUser = (email, workspaceId = workspace.id) =>
    insert('users', {
      name: 'Fixture reader',
      email,
      workspaceId,
      role: 'member',
    });
  const directUser = await makeUser('direct@example.invalid');
  const groupUser = await makeUser('group@example.invalid');
  const outsider = await makeUser('outside@example.invalid');
  const otherUser = await makeUser('other@example.invalid', otherWorkspace.id);
  const group = await insert('groups', {
    name: 'Readers',
    isDefault: false,
    workspaceId: workspace.id,
  });
  await insert('groupUsers', { groupId: group.id, userId: groupUser.id });
  const space = await insert('spaces', {
    name: 'Share test space',
    slug: 'share-test',
    workspaceId: workspace.id,
    creatorId: directUser.id,
  });
  const makePage = (slugId, parentPageId) =>
    insert('pages', {
      slugId,
      title: slugId,
      parentPageId,
      spaceId: space.id,
      workspaceId: workspace.id,
    });
  const root = await makePage('restricted-root', null);
  const child = await makePage('nested-link', root.id);
  const grandchild = await makePage('nested-child', child.id);
  const independent = await makePage('public-sibling', null);
  const makeShare = (page, key, includeSubPages) =>
    insert('shares', {
      pageId: page.id,
      key,
      includeSubPages,
      spaceId: space.id,
      workspaceId: workspace.id,
      creatorId: directUser.id,
    });
  const rootShare = await makeShare(root, 'root-share', true);
  const childShare = await makeShare(child, 'nested-share', true);
  const siblingShare = await makeShare(independent, 'sibling-share', false);

  const writePolicy = (share, input) =>
    db
      .transaction()
      .execute((trx) => shareAccess.writePolicy(share, input, trx));
  const status = (share, req = { cookies: {} }) =>
    shareAccess.accessStatus(share.key, workspace.id, req);
  const canAccess = async (share, req) => (await status(share, req)).authorized;
  const pageAccess = (pages, req) =>
    shareAccess.filterAuthorizedPages(
      pages.map((p) => p.id),
      workspace.id,
      req,
    );
  const fakeReply = () => {
    const request = { cookies: {} };
    return {
      request,
      reply: {
        setCookie(name, value, options) {
          assert.equal(options.httpOnly, true);
          assert.equal(options.secure, true);
          assert.equal(options.sameSite, 'lax');
          request.cookies[name] = value;
        },
      },
    };
  };
  const canAccessFile = (page, req) =>
    shareAccess.assertPublicAttachmentAccess(page.id, workspace.id, req);

  assert.equal(
    await canAccess(rootShare),
    true,
    'Old public links need no grant',
  );
  const password = 'fixture-password-1';
  const policy = await writePolicy(rootShare, {
    accessMode: 'password',
    password,
  });
  assert.equal(policy.mode, 'password');
  assert.notEqual(
    policy.passwordHash,
    password,
    'Never persist the raw password',
  );
  assert.equal(
    (await shareAccess.getPolicy(rootShare.id)).passwordHash,
    policy.passwordHash,
  );
  assert.equal(await canAccess(rootShare), false);
  assert.deepEqual(await status(childShare), {
    authorized: false,
    mode: 'password',
    shareId: rootShare.key,
  });
  assert.deepEqual(
    await pageAccess([root, child, grandchild, independent]),
    new Set([independent.id]),
  );
  assert.equal(await canAccess(siblingShare), true);
  // Do not let unsharing an ancestor or moving its child remove an inherited
  // audience constraint while another link covers the same content.
  await assert.rejects(
    () =>
      db
        .transaction()
        .execute((trx) =>
          shareAccess.assertCanRemoveProtectedShare(rootShare, trx),
        ),
    { status: 400 },
  );
  await assert.rejects(
    () =>
      db
        .transaction()
        .execute((trx) =>
          shareAccess.assertMovePreservesAudience(
            child.id,
            workspace.id,
            null,
            trx,
          ),
        ),
    { status: 400 },
  );
  await assert.rejects(
    () =>
      db
        .transaction()
        .execute((trx) =>
          shareAccess.assertMovePreservesAudience(
            child.id,
            workspace.id,
            independent.id,
            trx,
          ),
        ),
    { status: 400 },
  );
  await db
    .transaction()
    .execute((trx) =>
      shareAccess.assertMovePreservesAudience(
        grandchild.id,
        workspace.id,
        child.id,
        trx,
      ),
    );
  await db
    .transaction()
    .execute((trx) =>
      shareAccess.assertMovePreservesAudience(root.id, workspace.id, null, trx),
    );
  await assert.rejects(
    () => shareAccess.assertShareAccess(rootShare.key, workspace.id),
    { status: 403 },
  );
  await assert.rejects(
    () =>
      shareAccess.assertPublicAttachmentAccess(child.id, workspace.id, {
        cookies: {},
      }),
    { status: 403 },
  );
  await assert.rejects(
    () => shareAccess.getShareAndPolicy(rootShare.id, otherWorkspace.id),
    { status: 404 },
  );
  const passwordGrant = fakeReply();
  await assert.rejects(
    () =>
      shareAccess.unlock(
        rootShare.key,
        workspace.id,
        'wrong-password',
        passwordGrant.reply,
      ),
    { status: 403 },
  );
  assert.deepEqual(passwordGrant.request.cookies, {});
  await shareAccess.unlock(
    rootShare.key,
    workspace.id,
    password,
    passwordGrant.reply,
  );
  assert.equal(await canAccess(rootShare, passwordGrant.request), true);
  assert.equal(await canAccess(childShare, passwordGrant.request), true);
  assert.deepEqual(
    await pageAccess(
      [root, child, grandchild, independent],
      passwordGrant.request,
    ),
    new Set([root.id, child.id, grandchild.id, independent.id]),
  );
  await canAccessFile(child, passwordGrant.request);
  // Independent nested policies require both grants; an unlocked ancestor
  // must not reveal a more restrictive descendant or its attachments.
  await writePolicy(childShare, {
    accessMode: 'password',
    password: 'fixture-nested-password',
  });
  await assert.rejects(
    () =>
      db
        .transaction()
        .execute((trx) =>
          shareAccess.assertCanRemoveProtectedShare(childShare, trx),
        ),
    { status: 400 },
  );
  assert.equal(await canAccess(childShare, passwordGrant.request), false);
  const nestedGrant = fakeReply();
  await shareAccess.unlock(
    childShare.key,
    workspace.id,
    'fixture-nested-password',
    nestedGrant.reply,
  );
  assert.equal(await canAccess(childShare, nestedGrant.request), false);
  const combinedGrant = {
    cookies: {
      ...passwordGrant.request.cookies,
      ...nestedGrant.request.cookies,
    },
  };
  assert.equal(await canAccess(childShare, combinedGrant), true);
  await canAccessFile(grandchild, combinedGrant);
  await writePolicy(childShare, { accessMode: 'public' });

  // Publish the space through a separate upstream surface. Protection must
  // still apply to attachments, even though another public path exists.
  await db
    .updateTable('workspaces')
    .set({
      settings: sql`${JSON.stringify({ publicSpaces: { enabled: true } })}::text::jsonb`,
    })
    .where('id', '=', workspace.id)
    .execute();
  await insert('publicSpaces', {
    spaceId: space.id,
    workspaceId: workspace.id,
    enabled: true,
  });
  await assert.rejects(() => canAccessFile(grandchild, { cookies: {} }), {
    status: 403,
  });
  await canAccessFile(grandchild, passwordGrant.request);
  // An old protected-file URL must not remain usable by a previously
  // authorized browser after link sharing is disabled, even if the space is
  // still independently published.
  await db
    .updateTable('workspaces')
    .set({
      settings: sql`${JSON.stringify({ publicSpaces: { enabled: true }, sharing: { disabled: true } })}::text::jsonb`,
    })
    .where('id', '=', workspace.id)
    .execute();
  await assert.rejects(() => canAccessFile(grandchild, passwordGrant.request), {
    status: 403,
  });
  await db
    .updateTable('workspaces')
    .set({
      settings: sql`${JSON.stringify({ publicSpaces: { enabled: true } })}::text::jsonb`,
    })
    .where('id', '=', workspace.id)
    .execute();
  await db.deleteFrom('publicSpaces').where('spaceId', '=', space.id).execute();
  await writePolicy(rootShare, {
    accessMode: 'password',
    password: 'fixture-password-2',
  });
  assert.equal(
    await canAccess(rootShare, passwordGrant.request),
    false,
    'Changing the password revokes old grants',
  );

  // Explicitly selected users/groups must belong to the current workspace.
  await assert.rejects(
    () =>
      writePolicy(rootShare, {
        accessMode: 'members',
        userIds: [otherUser.id],
      }),
    { status: 400 },
  );
  await writePolicy(rootShare, {
    accessMode: 'members',
    userIds: [directUser.id],
    groupIds: [group.id],
  });
  async function userRequest(user) {
    const session = await insert('userSessions', {
      userId: user.id,
      workspaceId: user.workspaceId,
      expiresAt: new Date(Date.now() + 300000),
    });
    const req = {
      cookies: {
        authToken: await tokenService.generateAccessToken(user, session.id),
      },
    };
    return { req, session };
  }
  const direct = await userRequest(directUser);
  const grouped = await userRequest(groupUser);
  const denied = await userRequest(outsider);
  const foreign = await userRequest(otherUser);
  assert.equal(await canAccess(childShare, direct.req), true);
  assert.equal(await canAccess(childShare, grouped.req), true);
  assert.equal(await canAccess(childShare, denied.req), false);
  assert.equal(await canAccess(childShare, foreign.req), false);
  await canAccessFile(grandchild, grouped.req);
  await db
    .deleteFrom('groupUsers')
    .where('groupId', '=', group.id)
    .where('userId', '=', groupUser.id)
    .execute();
  assert.equal(
    await canAccess(childShare, grouped.req),
    false,
    'Removing group membership immediately denies access',
  );
  await db
    .updateTable('userSessions')
    .set({ revokedAt: new Date() })
    .where('id', '=', direct.session.id)
    .execute();
  assert.equal(
    await canAccess(rootShare, direct.req),
    false,
    'Revoked Docmost sessions cannot unlock a members link',
  );

  const discordPolicy = await writePolicy(rootShare, {
    accessMode: 'discord',
    discordGuildIds: ['123456789012345678'],
    discordUserIds: ['987654321098765432'],
  });
  const discordGrant = fakeReply();
  // Provider identity and callback checks are covered by the Discord service tests.
  shareAccess.issueGrant(rootShare, discordPolicy, discordGrant.reply);
  assert.equal(await canAccess(childShare, discordGrant.request), true);
  await canAccessFile(child, discordGrant.request);
  await writePolicy(rootShare, {
    accessMode: 'discord',
    discordGuildIds: ['123456789012345679'],
  });
  assert.equal(
    await canAccess(rootShare, discordGrant.request),
    false,
    'Discord audience changes invalidate previous OAuth grants',
  );

  await writePolicy(rootShare, { accessMode: 'public' });
  assert.equal(await canAccess(childShare), true);
  assert.equal(await shareAccess.getPolicy(rootShare.id), null);
  await insert('pageAccess', {
    pageId: root.id,
    workspaceId: workspace.id,
    spaceId: space.id,
    accessLevel: 'restricted',
  });
  await assert.rejects(
    () => shareAccess.getShareAndPolicy(childShare.key, workspace.id),
    { status: 404 },
  );
  await assert.rejects(() => canAccessFile(grandchild, { cookies: {} }), {
    status: 404,
  });
  await db.deleteFrom('pageAccess').where('pageId', '=', root.id).execute();
  await db
    .deleteFrom('shares')
    .where('id', 'in', [rootShare.id, childShare.id])
    .execute();
  await assert.rejects(() => canAccessFile(child, { cookies: {} }), {
    status: 404,
  });
  await canAccessFile(independent, { cookies: {} });
  // Trashing protected roots must preserve the restrictions and rotate the
  // grant version. Refuse restoring a child alone if that would detach it.
  const trashedRoot = await makePage('restore-root', null);
  const trashedChild = await makePage('restore-child', trashedRoot.id);
  const trashedShare = await makeShare(trashedRoot, 'restore-share', true);
  const restorePassword = 'fixture-restore-password';
  const originalPolicy = await writePolicy(trashedShare, {
    accessMode: 'password',
    password: restorePassword,
  });
  const beforeTrash = fakeReply();
  await shareAccess.unlock(
    trashedShare.key,
    workspace.id,
    restorePassword,
    beforeTrash.reply,
  );
  assert.equal(await canAccess(trashedShare, beforeTrash.request), true);
  await pageRepo.removePage(trashedRoot.id, directUser.id, workspace.id);
  assert.notEqual(
    (await shareAccess.getPolicy(trashedShare.id)).version,
    originalPolicy.version,
  );
  await assert.rejects(
    () => shareAccess.getShareAndPolicy(trashedShare.key, workspace.id),
    { status: 404 },
  );
  await assert.rejects(
    () => pageRepo.restorePage(trashedChild.id, workspace.id),
    { status: 400 },
  );
  assert.ok(
    (await pageRepo.findById(trashedChild.id)).deletedAt,
    'Rejected restore must not resurrect the child',
  );
  await pageRepo.restorePage(trashedRoot.id, workspace.id);
  assert.equal((await pageRepo.findById(trashedChild.id)).deletedAt, null);
  assert.equal(
    (await pageRepo.findById(trashedChild.id)).parentPageId,
    trashedRoot.id,
  );
  assert.equal(
    await canAccess(trashedShare, beforeTrash.request),
    false,
    'Old grant cannot reopen restored content',
  );
  assert.deepEqual(await pageAccess([trashedRoot, trashedChild]), new Set());
  const afterRestore = fakeReply();
  await shareAccess.unlock(
    trashedShare.key,
    workspace.id,
    restorePassword,
    afterRestore.reply,
  );
  await canAccessFile(trashedChild, afterRestore.request);

  // A workspace/space setting that disables ordinary link sharing must not
  // delete policies and expose the pages later through a published space.
  const beforeDisable = await shareAccess.getPolicy(trashedShare.id);
  await db
    .transaction()
    .execute((trx) => shareRepo.deleteBySpaceId(space.id, trx));
  assert.ok(await shareRepo.findById(trashedShare.id));
  const afterDisable = await shareAccess.getPolicy(trashedShare.id);
  assert.notEqual(afterDisable.version, beforeDisable.version);
  assert.equal(await canAccess(trashedShare, afterRestore.request), false);
  assert.equal(await shareRepo.findById(siblingShare.id), undefined);
  await db
    .transaction()
    .execute((trx) => shareRepo.deleteByWorkspaceId(workspace.id, trx));
  assert.notEqual(
    (await shareAccess.getPolicy(trashedShare.id)).version,
    afterDisable.version,
  );
  assert.deepEqual(await pageAccess([trashedRoot, trashedChild]), new Set());
  console.log(
    'PASS restricted share policies: real PostgreSQL persistence, nested links, safe moves/trash/restore, member and grant revocation, workspace isolation, and file access',
  );
}

async function main() {
  const url = new URL(process.env.TEST_DATABASE_URL || '');
  assert.equal(
    url.pathname,
    '/docmost_migration_tests',
    'Use a dedicated disposable test database',
  );
  const databaseName = 'docmost_share_test_' + randomBytes(6).toString('hex');
  const admin = postgres(url.toString(), { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`CREATE DATABASE "${databaseName}"`);
    const client = postgres(url.toString(), {
      database: databaseName,
      max: 1,
      onnotice: () => {},
    });
    const db = new Kysely({
      dialect: new PostgresJSDialect({ postgres: client }),
    });
    try {
      const migrations = new FileMigrationProvider({
        fs,
        path,
        migrationFolder: path.join(__dirname, '../dist/database/migrations'),
      });
      const result = await new Migrator({
        db,
        provider: migrations,
        ...migrationOptions,
      }).migrateToLatest();
      if (result.error) throw result.error;
      await run(db.withPlugin(new CamelCasePlugin()));
    } finally {
      await db.destroy();
      await admin.unsafe(`DROP DATABASE "${databaseName}"`);
    }
  } finally {
    await admin.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
