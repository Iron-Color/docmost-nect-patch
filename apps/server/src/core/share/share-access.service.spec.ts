import {
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { ShareAccessPolicy, ShareAccessService } from './share-access.service';
import { hashSharePassword } from './share-access.util';
import { JwtType } from '../auth/dto/jwt-payload';

const WORKSPACE = 'a0000000-0000-4000-8000-000000000001';
const MEMBER = 'a0000000-0000-4000-8000-000000000002';
const OTHER = 'a0000000-0000-4000-8000-000000000003';
const SESSION = 'a0000000-0000-4000-8000-000000000004';
const PARENT = 'a0000000-0000-4000-8000-000000000005';
const CHILD = 'a0000000-0000-4000-8000-000000000006';
const PARENT_SHARE = 'a0000000-0000-4000-8000-000000000007';
const CHILD_SHARE = 'a0000000-0000-4000-8000-000000000008';
const GROUP = 'a0000000-0000-4000-8000-000000000009';

const share = {
  id: PARENT_SHARE,
  key: 'parent-key',
  workspaceId: WORKSPACE,
  pageId: PARENT,
} as any;

function policy(
  mode: ShareAccessPolicy['mode'],
  shareId = PARENT_SHARE,
  options: Partial<ShareAccessPolicy> = {},
): ShareAccessPolicy {
  return {
    shareId,
    mode,
    version: 'version-a',
    passwordHash: null,
    userIds: [],
    groupIds: [],
    discordGuildIds: [],
    discordUserIds: [],
    ...options,
  };
}

function makeService() {
  const groupQuery = Object.fromEntries(
    ['selectFrom', 'innerJoin', 'select', 'where', 'limit'].map((key) => [
      key,
      jest.fn().mockReturnThis(),
    ]),
  ) as any;
  groupQuery.executeTakeFirst = jest.fn().mockResolvedValue(undefined);
  const userSessionRepo = {
    findActiveById: jest
      .fn()
      .mockResolvedValue({
        id: SESSION,
        userId: MEMBER,
        workspaceId: WORKSPACE,
      }),
  };
  const userRepo = {
    findById: jest
      .fn()
      .mockResolvedValue({ id: MEMBER, workspaceId: WORKSPACE }),
  };
  const tokenService = {
    verifyJwt: jest
      .fn()
      .mockResolvedValue({
        sub: MEMBER,
        sessionId: SESSION,
        workspaceId: WORKSPACE,
      }),
  };
  const environmentService = {
    getAppSecret: () => 'test-secret',
    isHttps: () => true,
  };
  const redis = { eval: jest.fn().mockResolvedValue(1) };
  const service = new ShareAccessService(
    groupQuery,
    {} as any,
    {} as any,
    {} as any,
    tokenService as any,
    environmentService as any,
    userSessionRepo as any,
    userRepo as any,
    {} as any,
    {} as any,
    { getOrThrow: () => redis } as any,
  );
  const covering = jest
    .spyOn(service as any, 'coveringPolicies')
    .mockResolvedValue([]);
  return {
    service,
    covering,
    groupQuery,
    tokenService,
    userSessionRepo,
    userRepo,
    redis,
  };
}

describe('share audience enforcement', () => {
  it('requires all protected ancestors, even if a nested share has a different audience', async () => {
    const { service, covering } = makeService();
    const parent = policy('password');
    const child = policy('password', CHILD_SHARE);
    covering.mockResolvedValue([
      { ...parent, requestedId: PARENT, key: 'parent-key' },
      { ...parent, requestedId: CHILD, key: 'parent-key' },
      { ...child, requestedId: CHILD, key: 'child-key' },
    ]);
    const cookies: Record<string, string> = {};
    const res = {
      setCookie: (name: string, token: string, options: any) => {
        expect(options).toMatchObject({
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          path: '/api',
        });
        cookies[name] = token;
      },
    } as any;
    expect(
      await service.filterAuthorizedPages([PARENT, CHILD], WORKSPACE),
    ).toEqual(new Set());
    service.issueGrant(share, parent, res);
    expect(
      await service.filterAuthorizedPages([PARENT, CHILD], WORKSPACE, {
        cookies,
      } as any),
    ).toEqual(new Set([PARENT]));
    service.issueGrant({ ...share, id: CHILD_SHARE }, child, res);
    expect(
      await service.filterAuthorizedPages([PARENT, CHILD], WORKSPACE, {
        cookies,
      } as any),
    ).toEqual(new Set([PARENT, CHILD]));
    // Rotation invalidates the previously issued parent grant everywhere.
    covering.mockResolvedValue([
      {
        ...parent,
        requestedId: CHILD,
        key: 'parent-key',
        version: 'version-b',
      },
    ]);
    expect(
      await service.filterAuthorizedPages([CHILD], WORKSPACE, {
        cookies,
      } as any),
    ).toEqual(new Set());
  });

  it('requires a live session for members and checks current group membership', async () => {
    const {
      service,
      covering,
      groupQuery,
      tokenService,
      userSessionRepo,
      userRepo,
    } = makeService();
    const memberPolicy = policy('members', PARENT_SHARE, {
      userIds: [OTHER],
      groupIds: [GROUP],
    });
    covering.mockResolvedValue([
      { ...memberPolicy, requestedId: PARENT, key: 'parent-key' },
    ]);
    const request = { cookies: { authToken: 'test-session' } } as any;
    groupQuery.executeTakeFirst.mockResolvedValue({ id: GROUP });
    expect(
      await service.filterAuthorizedPages([PARENT], WORKSPACE, request),
    ).toEqual(new Set([PARENT]));
    expect(tokenService.verifyJwt).toHaveBeenCalledWith(
      'test-session',
      JwtType.ACCESS,
    );
    expect(groupQuery.where).toHaveBeenCalledWith(
      'g.workspaceId',
      '=',
      WORKSPACE,
    );
    expect(groupQuery.where).toHaveBeenCalledWith('g.deletedAt', 'is', null);
    groupQuery.executeTakeFirst.mockResolvedValue(undefined);
    expect(
      await service.filterAuthorizedPages([PARENT], WORKSPACE, request),
    ).toEqual(new Set());
    covering.mockResolvedValue([
      {
        ...memberPolicy,
        userIds: [MEMBER],
        requestedId: PARENT,
        key: 'parent-key',
      },
    ]);
    expect(
      await service.filterAuthorizedPages([PARENT], WORKSPACE, request),
    ).toEqual(new Set([PARENT]));
    userSessionRepo.findActiveById.mockResolvedValue(null);
    expect(
      await service.filterAuthorizedPages([PARENT], WORKSPACE, request),
    ).toEqual(new Set());
    userSessionRepo.findActiveById.mockResolvedValue({
      id: SESSION,
      userId: MEMBER,
      workspaceId: WORKSPACE,
    });
    userRepo.findById.mockResolvedValue({
      id: MEMBER,
      deactivatedAt: new Date(),
    });
    expect(
      await service.filterAuthorizedPages([PARENT], WORKSPACE, request),
    ).toEqual(new Set());
    expect(
      await service.filterAuthorizedPages([PARENT], WORKSPACE, {
        cookies: {},
      } as any),
    ).toEqual(new Set());
  });

  it('password unlocking is rate limited, rejects the wrong password, and never returns verifiers', async () => {
    const { service, redis, covering } = makeService();
    const protectedPolicy = policy('password', PARENT_SHARE, {
      passwordHash: await hashSharePassword('secret test phrase'),
    });
    jest
      .spyOn(service, 'getShareAndPolicy')
      .mockResolvedValue({ share, policy: protectedPolicy });
    covering.mockResolvedValue([
      { ...protectedPolicy, requestedId: PARENT, key: 'parent-key' },
    ]);
    const response = { setCookie: jest.fn() } as any;
    await expect(
      service.accessStatus(share.key, WORKSPACE, { cookies: {} } as any),
    ).resolves.toEqual({
      authorized: false,
      mode: 'password',
      shareId: share.key,
    });
    await expect(
      service.unlock(share.key, WORKSPACE, 'wrong password', response),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(response.setCookie).not.toHaveBeenCalled();
    const result = await service.unlock(
      share.key,
      WORKSPACE,
      'secret test phrase',
      response,
    );
    expect(result).toEqual({
      authorized: true,
      mode: 'password',
      shareId: share.key,
    });
    expect(response.setCookie).toHaveBeenCalledTimes(1);
    expect(
      JSON.stringify(service.metadata(protectedPolicy, true)),
    ).not.toContain(protectedPolicy.passwordHash);
    redis.eval.mockResolvedValue(31);
    await expect(
      service.unlock(share.key, WORKSPACE, 'secret test phrase', response),
    ).rejects.toBeInstanceOf(HttpException);
    expect(response.setCookie).toHaveBeenCalledTimes(1);
  });
});
