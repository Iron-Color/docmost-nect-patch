import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { FastifyReply, FastifyRequest } from 'fastify';
import { InjectKysely } from 'nestjs-kysely';
import { RedisService } from '@nestjs-labs/nestjs-ioredis';
import { validate as isUuid } from 'uuid';
import { Share } from '@docmost/db/types/entity.types';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { ShareRepo } from '@docmost/db/repos/share/share.repo';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { PagePermissionRepo } from '@docmost/db/repos/page/page-permission.repo';
import { PublicSpaceRepo } from '@docmost/db/repos/public-space/public-space.repo';
import { UserSessionRepo } from '@docmost/db/repos/session/user-session.repo';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import { WorkspaceRepo } from '@docmost/db/repos/workspace/workspace.repo';
import { isUserDisabled } from '../../common/helpers';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import { TokenService } from '../auth/services/token.service';
import { JwtType } from '../auth/dto/jwt-payload';
import {
  ShareAccessMode,
  ShareAccessPolicy,
} from '@docmost/db/types/share-access.types';
import {
  hashSharePassword,
  signShareGrant,
  validSharePassword,
  verifyShareGrant,
  verifySharePassword,
} from './share-access.util';

export type { ShareAccessPolicy } from '@docmost/db/types/share-access.types';

export interface SharePolicyInput {
  accessMode?: ShareAccessMode;
  password?: string;
  userIds?: string[];
  groupIds?: string[];
  discordGuildIds?: string[];
  discordUserIds?: string[];
}

type CoveringPolicy = ShareAccessPolicy & {
  requestedId: string;
  key: string;
  rootPageId: string;
  includesDescendants: boolean;
};

const POLICY_INPUT_FIELDS = [
  'accessMode',
  'password',
  'userIds',
  'groupIds',
  'discordGuildIds',
  'discordUserIds',
] as const;
const COOKIE_LIFETIME = 60 * 60 * 8;
const DISCORD_COOKIE_LIFETIME = 60 * 15;
const DISCORD_ID = /^[0-9]{17,20}$/;

@Injectable()
export class ShareAccessService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly shareRepo: ShareRepo,
    private readonly pageRepo: PageRepo,
    private readonly pagePermissionRepo: PagePermissionRepo,
    private readonly tokenService: TokenService,
    private readonly environmentService: EnvironmentService,
    private readonly userSessionRepo: UserSessionRepo,
    private readonly userRepo: UserRepo,
    private readonly workspaceRepo: WorkspaceRepo,
    private readonly publicSpaceRepo: PublicSpaceRepo,
    private readonly redisService: RedisService,
  ) {}

  async getPolicy(
    shareId: string,
    trx?: KyselyTransaction,
  ): Promise<ShareAccessPolicy | null> {
    return (
      (await (trx ?? this.db)
        .selectFrom('shareAccessPolicies')
        .selectAll()
        .where('shareId', '=', shareId)
        .executeTakeFirst()) ?? null
    );
  }

  async getShareAndPolicy(
    shareId: string,
    workspaceId: string,
  ): Promise<{ share: Share; policy: ShareAccessPolicy | null }> {
    if (typeof shareId !== 'string' || !shareId || shareId.length > 128)
      throw new NotFoundException('Share not found');
    const share = await this.shareRepo.findById(shareId, { workspaceId });
    if (
      !share ||
      share.deletedAt ||
      share.workspaceId !== workspaceId ||
      !share.pageId
    )
      throw new NotFoundException('Share not found');
    const page = await this.pageRepo.findById(share.pageId);
    if (
      !page ||
      page.deletedAt ||
      page.spaceId !== share.spaceId ||
      page.workspaceId !== workspaceId ||
      !(await this.isSharingAllowed(workspaceId, share.spaceId)) ||
      (await this.pagePermissionRepo.hasRestrictedAncestor(page.id))
    ) {
      throw new NotFoundException('Share not found');
    }
    return { share, policy: await this.getPolicy(share.id) };
  }

  async isSharingAllowed(
    workspaceId: string,
    spaceId: string,
  ): Promise<boolean> {
    const row = await this.db
      .selectFrom('workspaces')
      .innerJoin('spaces', 'spaces.workspaceId', 'workspaces.id')
      .select([
        'workspaces.settings as workspaceSettings',
        'spaces.settings as spaceSettings',
      ])
      .where('workspaces.id', '=', workspaceId)
      .where('workspaces.deletedAt', 'is', null)
      .where('spaces.id', '=', spaceId)
      .where('spaces.deletedAt', 'is', null)
      .executeTakeFirst();
    return (
      !!row &&
      (row.workspaceSettings as any)?.sharing?.disabled !== true &&
      (row.spaceSettings as any)?.sharing?.disabled !== true
    );
  }

  /** Each protected ancestor that covers this page must authorize access, even if
   * a nested link or a published space is open. UNION (distinct) terminates cycles. */
  private async coveringPolicies(
    pageIds: string[],
    workspaceId: string,
    trx?: KyselyTransaction,
  ): Promise<CoveringPolicy[]> {
    if (!pageIds.length) return [];
    return (trx ?? this.db)
      .withRecursive('share_ancestry', (cte) =>
        cte
          .selectFrom('pages')
          .select(['id as requestedId', 'id', 'parentPageId', 'spaceId'])
          .where('id', 'in', pageIds)
          .where('workspaceId', '=', workspaceId)
          .where('deletedAt', 'is', null)
          .union((union) =>
            union
              .selectFrom('pages as p')
              .innerJoin('share_ancestry as a', 'a.parentPageId', 'p.id')
              .select(['a.requestedId', 'p.id', 'p.parentPageId', 'p.spaceId'])
              .where('p.workspaceId', '=', workspaceId)
              .whereRef('p.spaceId', '=', 'a.spaceId')
              .where('p.deletedAt', 'is', null),
          ),
      )
      .selectFrom('share_ancestry as a')
      .innerJoin('shares as s', 's.pageId', 'a.id')
      .innerJoin('shareAccessPolicies as policy', 'policy.shareId', 's.id')
      .select([
        'a.requestedId',
        's.key',
        's.pageId as rootPageId',
        's.includeSubPages as includesDescendants',
        'policy.shareId',
        'policy.mode',
        'policy.version',
        'policy.passwordHash',
        'policy.userIds',
        'policy.groupIds',
        'policy.discordGuildIds',
        'policy.discordUserIds',
      ])
      .where('s.workspaceId', '=', workspaceId)
      .whereRef('s.spaceId', '=', 'a.spaceId')
      .where('s.deletedAt', 'is', null)
      .where((eb) =>
        eb.or([
          eb('s.includeSubPages', '=', true),
          eb('a.requestedId', '=', eb.ref('a.id')),
        ]),
      )
      .orderBy('policy.shareId')
      .execute();
  }

  /** Removing protection is explicit. Turning off a link must not silently
   * turn that page (or its protected descendants) into a different public link. */
  async assertCanRemoveProtectedShare(
    share: Share,
    trx: KyselyTransaction,
  ): Promise<void> {
    if (!(await this.getPolicy(share.id, trx))) return;
    const publishedSpace = await this.publicSpaceRepo.findBySpaceId(
      share.spaceId,
      trx,
    );
    const otherAncestor = await trx
      .withRecursive('remove_share_ancestors', (cte) =>
        cte
          .selectFrom('pages')
          .select(['id', 'parentPageId'])
          .where('id', '=', share.pageId)
          .union((union) =>
            union
              .selectFrom('pages as p')
              .innerJoin(
                'remove_share_ancestors as a',
                'a.parentPageId',
                'p.id',
              )
              .select(['p.id', 'p.parentPageId'])
              .where('p.spaceId', '=', share.spaceId)
              .where('p.workspaceId', '=', share.workspaceId)
              .where('p.deletedAt', 'is', null),
          ),
      )
      .selectFrom('remove_share_ancestors as a')
      .innerJoin('shares as s', 's.pageId', 'a.id')
      .select('s.id')
      .where('s.workspaceId', '=', share.workspaceId)
      .where('s.spaceId', '=', share.spaceId)
      .where('s.deletedAt', 'is', null)
      .where('s.id', '!=', share.id)
      .where((eb) =>
        eb.or([
          eb('s.includeSubPages', '=', true),
          eb('a.id', '=', share.pageId),
        ]),
      )
      .limit(1)
      .executeTakeFirst();
    const otherDescendant =
      share.includeSubPages &&
      (await trx
        .withRecursive('remove_share_descendants', (cte) =>
          cte
            .selectFrom('pages')
            .select('id')
            .where('id', '=', share.pageId)
            .union((union) =>
              union
                .selectFrom('pages as p')
                .innerJoin(
                  'remove_share_descendants as d',
                  'p.parentPageId',
                  'd.id',
                )
                .select('p.id')
                .where('p.spaceId', '=', share.spaceId)
                .where('p.workspaceId', '=', share.workspaceId)
                .where('p.deletedAt', 'is', null),
            ),
        )
        .selectFrom('remove_share_descendants as d')
        .innerJoin('shares as s', 's.pageId', 'd.id')
        .select('s.id')
        .where('s.workspaceId', '=', share.workspaceId)
        .where('s.spaceId', '=', share.spaceId)
        .where('s.deletedAt', 'is', null)
        .where('s.id', '!=', share.id)
        .limit(1)
        .executeTakeFirst());
    if (publishedSpace?.enabled || otherAncestor || otherDescendant) {
      throw new BadRequestException(
        'Other shared links or a published space cover these pages. Remove those links or explicitly change the access mode before removing protection.',
      );
    }
  }

  async assertMovePreservesAudience(
    pageId: string,
    workspaceId: string,
    destinationParentId: string | null,
    trx: KyselyTransaction,
  ): Promise<void> {
    const inherited = (
      await this.coveringPolicies([pageId], workspaceId, trx)
    ).filter((p) => p.rootPageId !== pageId);
    if (!inherited.length) return;
    const destination = new Set(
      (
        await this.coveringPolicies(
          destinationParentId ? [destinationParentId] : [],
          workspaceId,
          trx,
        )
      )
        .filter((p) => p.includesDescendants)
        .map((p) => p.shareId),
    );
    if (inherited.some((p) => !destination.has(p.shareId))) {
      throw new BadRequestException(
        'This move would remove an inherited protected-share restriction. Move the protected parent or change its sharing settings first.',
      );
    }
  }

  private cookieName(shareId: string) {
    return `docmost-share-${shareId}`;
  }

  issueGrant(share: Share, policy: ShareAccessPolicy, res: FastifyReply): void {
    if (
      policy.shareId !== share.id ||
      !['password', 'discord'].includes(policy.mode)
    ) {
      throw new ForbiddenException('Share access denied');
    }
    const lifetime =
      policy.mode === 'discord' ? DISCORD_COOKIE_LIFETIME : COOKIE_LIFETIME;
    const token = signShareGrant(
      this.environmentService.getAppSecret(),
      {
        shareId: share.id,
        workspaceId: share.workspaceId,
        version: policy.version,
      },
      lifetime,
    );
    res.setCookie(this.cookieName(share.id), token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.environmentService.isHttps(),
      path: '/api',
      maxAge: lifetime,
    });
  }

  private async activeMemberId(
    req: FastifyRequest | undefined,
    workspaceId: string,
  ): Promise<string | null> {
    // API tokens, collab tokens and legacy access tokens without an active
    // session are not an interactive account login.
    const token = req?.cookies?.authToken;
    if (!token) return null;
    try {
      const payload = await this.tokenService.verifyJwt(token, JwtType.ACCESS);
      if (
        payload.workspaceId !== workspaceId ||
        !isUuid(payload.sub) ||
        !isUuid(payload.sessionId)
      )
        return null;
      const [session, user] = await Promise.all([
        this.userSessionRepo.findActiveById(payload.sessionId),
        this.userRepo.findById(payload.sub, workspaceId),
      ]);
      if (
        !session ||
        session.userId !== payload.sub ||
        session.workspaceId !== workspaceId ||
        !user ||
        isUserDisabled(user)
      )
        return null;
      return user.id;
    } catch {
      return null;
    }
  }

  private async permits(
    policy: ShareAccessPolicy,
    workspaceId: string,
    req: FastifyRequest | undefined,
    memberId?: string | null,
  ): Promise<boolean> {
    if (!req) return false;
    if (policy.mode === 'members') {
      const userId =
        memberId === undefined
          ? await this.activeMemberId(req, workspaceId)
          : memberId;
      if (!userId) return false;
      if (policy.userIds.includes(userId)) return true;
      if (!policy.groupIds.length) return false;
      // Read live membership and group status on every request, including file downloads.
      const group = await this.db
        .selectFrom('groupUsers as gu')
        .innerJoin('groups as g', 'g.id', 'gu.groupId')
        .select('g.id')
        .where('gu.userId', '=', userId)
        .where('g.workspaceId', '=', workspaceId)
        .where('g.deletedAt', 'is', null)
        .where('g.id', 'in', policy.groupIds)
        .limit(1)
        .executeTakeFirst();
      return !!group;
    }
    if (policy.mode !== 'password' && policy.mode !== 'discord') return false;
    return verifyShareGrant(
      this.environmentService.getAppSecret(),
      {
        workspaceId,
        shareId: policy.shareId,
        version: policy.version,
      },
      req.cookies?.[this.cookieName(policy.shareId)],
    );
  }

  async accessStatus(
    shareId: string,
    workspaceId: string,
    req?: FastifyRequest,
  ) {
    const { share, policy } = await this.getShareAndPolicy(
      shareId,
      workspaceId,
    );
    return this.checkShareStatus(share, policy, req);
  }

  private async checkShareStatus(
    share: Share,
    policy: ShareAccessPolicy | null,
    req?: FastifyRequest,
  ) {
    const workspaceId = share.workspaceId;
    const covering = await this.coveringPolicies([share.pageId], workspaceId);
    // Fail closed on inconsistent snapshots rather than treating an existing
    // configured policy as open because its ancestor row disappeared.
    if (policy && !covering.some((p) => p.shareId === share.id)) {
      return { authorized: false, mode: policy.mode, shareId: share.key };
    }
    const memberId = covering.some((p) => p.mode === 'members')
      ? await this.activeMemberId(req, workspaceId)
      : undefined;
    // Even if a policy is added/changed between reads, the second lookup uses live state.
    for (const candidate of covering) {
      if (!(await this.permits(candidate, workspaceId, req, memberId))) {
        return {
          authorized: false,
          mode: candidate.mode,
          shareId: candidate.key,
        };
      }
    }
    return {
      authorized: true,
      mode: policy?.mode ?? 'public',
      shareId: share.key,
    };
  }

  async assertShareAccess(
    shareId: string,
    workspaceId: string,
    req?: FastifyRequest,
  ): Promise<Share> {
    const { share, policy } = await this.getShareAndPolicy(
      shareId,
      workspaceId,
    );
    const status = await this.checkShareStatus(share, policy, req);
    if (!status.authorized)
      throw new ForbiddenException('Share access required');
    return share;
  }

  async filterAuthorizedPages(
    pageIds: string[],
    workspaceId: string,
    req?: FastifyRequest,
  ): Promise<Set<string>> {
    const result = new Set(pageIds);
    let memberId: string | null | undefined;
    const decisions = new Map<string, Promise<boolean>>();
    // Bound SQL parameter counts for very large documentation trees.
    for (let start = 0; start < pageIds.length; start += 1000) {
      const policies = await this.coveringPolicies(
        pageIds.slice(start, start + 1000),
        workspaceId,
      );
      if (memberId === undefined && policies.some((p) => p.mode === 'members'))
        memberId = await this.activeMemberId(req, workspaceId);
      for (const policy of policies) {
        const key = `${policy.shareId}:${policy.version}`;
        if (!decisions.has(key))
          decisions.set(key, this.permits(policy, workspaceId, req, memberId));
        if (!(await decisions.get(key))) result.delete(policy.requestedId);
      }
    }
    return result;
  }

  async assertPageAccess(
    pageId: string,
    workspaceId: string,
    req?: FastifyRequest,
  ): Promise<void> {
    const allowed = await this.filterAuthorizedPages(
      [pageId],
      workspaceId,
      req,
    );
    if (!allowed.has(pageId))
      throw new ForbiddenException('Share access required');
  }

  // Public file tokens are only proof of attachment identity. Recheck current
  // share/public-space reachability and all audience rules before every byte response.
  async assertPublicAttachmentAccess(
    pageId: string,
    workspaceId: string,
    req: FastifyRequest,
  ): Promise<void> {
    const page = await this.pageRepo.findById(pageId);
    if (
      !page ||
      page.deletedAt ||
      page.workspaceId !== workspaceId ||
      (await this.pagePermissionRepo.hasRestrictedAncestor(page.id))
    ) {
      throw new NotFoundException('File not found');
    }
    await this.assertPageAccess(page.id, workspaceId, req);
    const allowedShare = await this.db
      .withRecursive('attachment_ancestors', (cte) =>
        cte
          .selectFrom('pages')
          .select(['id', 'parentPageId'])
          .where('id', '=', page.id)
          .union((union) =>
            union
              .selectFrom('pages as p')
              .innerJoin('attachment_ancestors as a', 'a.parentPageId', 'p.id')
              .select(['p.id', 'p.parentPageId'])
              .where('p.spaceId', '=', page.spaceId)
              .where('p.workspaceId', '=', workspaceId)
              .where('p.deletedAt', 'is', null),
          ),
      )
      .selectFrom('attachment_ancestors as a')
      .innerJoin('shares as s', 's.pageId', 'a.id')
      .select('s.id')
      .where('s.workspaceId', '=', workspaceId)
      .where('s.spaceId', '=', page.spaceId)
      .where('s.deletedAt', 'is', null)
      .where((eb) =>
        eb.or([eb('s.includeSubPages', '=', true), eb('a.id', '=', page.id)]),
      )
      .limit(1)
      .executeTakeFirst();
    if (
      allowedShare &&
      (await this.isSharingAllowed(workspaceId, page.spaceId))
    )
      return;
    // A published space never grants access to protected pages. In particular,
    // disabling share links must revoke file access through an old signed URL
    // even for members who would have qualified for that share's audience.
    await this.assertPageAccess(page.id, workspaceId);
    const [workspace, publicSpace, space] = await Promise.all([
      this.workspaceRepo.findById(workspaceId),
      this.publicSpaceRepo.findBySpaceId(page.spaceId),
      this.db
        .selectFrom('spaces')
        .select('id')
        .where('id', '=', page.spaceId)
        .where('workspaceId', '=', workspaceId)
        .where('deletedAt', 'is', null)
        .executeTakeFirst(),
    ]);
    if (
      space &&
      workspace &&
      !workspace.deletedAt &&
      this.environmentService.isBetaPublicSpaces() &&
      (workspace?.settings as any)?.publicSpaces?.enabled === true &&
      publicSpace?.enabled &&
      publicSpace.workspaceId === workspaceId
    )
      return;
    throw new NotFoundException('File not found');
  }

  async unlock(
    shareId: string,
    workspaceId: string,
    password: string,
    res: FastifyReply,
  ) {
    const { share, policy } = await this.getShareAndPolicy(
      shareId,
      workspaceId,
    );
    if (policy?.mode !== 'password' || !policy.passwordHash)
      throw new ForbiddenException('Share access denied');
    // Broader per-share limit supplements the existing per-IP route throttler;
    // atomic Redis operation also bounds distributed attempts across replicas.
    const attempts = Number(
      await this.redisService
        .getOrThrow()
        .eval(
          "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n",
          1,
          `share-access:attempts:${workspaceId}:${share.id}`,
        ),
    );
    if (attempts > 30)
      throw new HttpException(
        'Too many requests',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    if (!(await verifySharePassword(password, policy.passwordHash)))
      throw new ForbiddenException('Share access denied');
    // Password changes while an expensive verification is running invalidate
    // the resulting grant (the signed revision must still match the database).
    this.issueGrant(share, policy, res);
    return { authorized: true, mode: 'password' as const, shareId: share.key };
  }

  private uniqueIds(
    ids: string[] | undefined,
    validator: (id: string) => boolean,
    max: number,
  ): string[] {
    if (ids === undefined) return [];
    if (
      !Array.isArray(ids) ||
      ids.length > max ||
      ids.some((id) => typeof id !== 'string' || !validator(id))
    ) {
      throw new BadRequestException('Invalid share audience');
    }
    return [...new Set(ids)];
  }

  async writePolicy(
    share: Share,
    input: SharePolicyInput,
    trx: KyselyTransaction,
  ): Promise<ShareAccessPolicy | null> {
    const previous = await this.getPolicy(share.id, trx);
    if (!POLICY_INPUT_FIELDS.some((field) => input[field] !== undefined))
      return previous;
    const mode = input.accessMode ?? previous?.mode ?? 'public';
    if (
      input.accessMode === null ||
      (mode !== 'password' && input.password !== undefined) ||
      (mode !== 'members' &&
        (input.userIds?.length || input.groupIds?.length)) ||
      (mode !== 'discord' &&
        (input.discordGuildIds?.length || input.discordUserIds?.length))
    ) {
      throw new BadRequestException(
        'Share audience does not match the access mode',
      );
    }
    if (mode === 'public') {
      await trx
        .deleteFrom('shareAccessPolicies')
        .where('shareId', '=', share.id)
        .execute();
      return null;
    }
    const sameMode = previous?.mode === mode ? previous : null;
    const next: ShareAccessPolicy = {
      shareId: share.id,
      mode,
      version: randomUUID(),
      passwordHash: null,
      userIds: [],
      groupIds: [],
      discordGuildIds: [],
      discordUserIds: [],
    };
    if (mode === 'password') {
      if (input.password !== undefined) {
        if (!validSharePassword(input.password))
          throw new BadRequestException(
            'Password must have at least 8 characters and at most 256 UTF-8 bytes',
          );
        next.passwordHash = await hashSharePassword(input.password);
      } else {
        next.passwordHash = sameMode?.passwordHash ?? null;
      }
      if (!next.passwordHash)
        throw new BadRequestException('A share password is required');
    } else if (mode === 'members') {
      next.userIds = this.uniqueIds(
        input.userIds ?? sameMode?.userIds,
        isUuid,
        100,
      );
      next.groupIds = this.uniqueIds(
        input.groupIds ?? sameMode?.groupIds,
        isUuid,
        100,
      );
      const count = next.userIds.length + next.groupIds.length;
      if (count < 1 || count > 100)
        throw new BadRequestException(
          'Choose 1 to 100 workspace users or groups',
        );
      const users = next.userIds.length
        ? await trx
            .selectFrom('users')
            .select('id')
            .where('workspaceId', '=', share.workspaceId)
            .where('deletedAt', 'is', null)
            .where('deactivatedAt', 'is', null)
            .where('id', 'in', next.userIds)
            .execute()
        : [];
      const groups = next.groupIds.length
        ? await trx
            .selectFrom('groups')
            .select('id')
            .where('workspaceId', '=', share.workspaceId)
            .where('deletedAt', 'is', null)
            .where('id', 'in', next.groupIds)
            .execute()
        : [];
      if (
        users.length !== next.userIds.length ||
        groups.length !== next.groupIds.length
      )
        throw new BadRequestException('Invalid share audience');
    } else if (mode === 'discord') {
      if (
        !this.environmentService.isSelfHosted() ||
        !this.environmentService.getDiscordOAuthClientId() ||
        !this.environmentService.getDiscordOAuthClientSecret()
      ) {
        throw new BadRequestException('Discord sharing is not configured');
      }
      next.discordGuildIds = this.uniqueIds(
        input.discordGuildIds ?? sameMode?.discordGuildIds,
        (id) => DISCORD_ID.test(id),
        10,
      );
      next.discordUserIds = this.uniqueIds(
        input.discordUserIds ?? sameMode?.discordUserIds,
        (id) => DISCORD_ID.test(id),
        10,
      );
      const count = next.discordGuildIds.length + next.discordUserIds.length;
      if (count < 1 || count > 10)
        throw new BadRequestException(
          'Choose 1 to 10 Discord servers or users',
        );
    } else {
      throw new BadRequestException('Invalid share mode');
    }
    await trx
      .insertInto('shareAccessPolicies')
      .values(next)
      .onConflict((oc) => oc.column('shareId').doUpdateSet(next))
      .execute();
    return next;
  }

  metadata(policy: ShareAccessPolicy | null, includeAudience: boolean) {
    return {
      accessMode: policy?.mode ?? 'public',
      ...(includeAudience
        ? {
            passwordConfigured: policy?.mode === 'password',
            userIds: policy?.userIds ?? [],
            groupIds: policy?.groupIds ?? [],
            discordGuildIds: policy?.discordGuildIds ?? [],
            discordUserIds: policy?.discordUserIds ?? [],
          }
        : {}),
    };
  }
}
