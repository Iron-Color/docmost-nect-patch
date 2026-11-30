import { DiscordShareAuthService } from './discord-share-auth.service';
import { newDiscordBrowserNonce } from '../../common/helpers/discord-browser-binding';

describe('Discord share authorization', () => {
  const workspace = { id: 'workspace-1' } as any;
  const share = {
    id: 'share-1',
    key: 'share-key',
    workspaceId: workspace.id,
  } as any;
  const userId = '123456789012345678';
  const guildId = '987654321098765432';
  const policy = {
    mode: 'discord',
    version: 'policy-version-1',
    discordUserIds: [userId],
    discordGuildIds: [guildId],
  };
  const access = { getShareAndPolicy: jest.fn(), issueGrant: jest.fn() };
  const environment = {
    isSelfHosted: () => true,
    getDiscordOAuthClientId: () => 'fake-client-id',
    getDiscordOAuthClientSecret: () => 'fake-test-secret',
    getAppSecret: () => 'fake-test-app-secret',
  };
  const domain = { getWorkspaceUrl: () => 'https://docs.example.invalid' };
  const res = {} as any;
  const service = new DiscordShareAuthService(
    access as any,
    environment as any,
    domain as any,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    access.getShareAndPolicy.mockResolvedValue({ share, policy });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  async function start() {
    const nonce = newDiscordBrowserNonce();
    const { authorizationUrl } = await service.start(
      share.key,
      workspace,
      nonce,
    );
    const url = new URL(authorizationUrl);
    expect(url.origin + url.pathname).toBe(
      'https://discord.com/oauth2/authorize',
    );
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://docs.example.invalid/api/shares/discord/callback',
    );
    expect(url.searchParams.get('scope')).toBe('identify guilds.members.read');
    expect(url.searchParams.has('client_secret')).toBe(false);
    const token = url.searchParams.get('state')!;
    return {
      nonce,
      token,
      state: service.verifyState(token, nonce, workspace.id),
    };
  }

  it('validates state purpose, integrity, workspace, browser and expiration before external requests', async () => {
    jest.useFakeTimers();
    const { nonce, token } = await start();
    expect(() => service.verifyState(token, undefined, workspace.id)).toThrow();
    expect(() =>
      service.verifyState(token, newDiscordBrowserNonce(), workspace.id),
    ).toThrow();
    expect(() => service.verifyState(token, nonce, 'workspace-2')).toThrow();
    expect(() =>
      service.verifyState(`${token}.extra`, nonce, workspace.id),
    ).toThrow();
    jest.advanceTimersByTime(600001);
    expect(() => service.verifyState(token, nonce, workspace.id)).toThrow();
  });

  it('issues a scoped grant for a matched Discord user and never creates a Docmost account', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'mock-provider-token' })),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: userId })));
    const { state } = await start();
    expect(await service.finish(state, 'mock-code', workspace, res)).toBe(
      '/share/share-key',
    );
    expect(access.issueGrant).toHaveBeenCalledWith(share, policy, res);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('accepts verified guild membership even if the user is not individually selected', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'mock-provider-token' })),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: '123456789012345679' })),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ roles: [], pending: false })),
      );
    const { state } = await start();
    expect(await service.finish(state, 'mock-code', workspace, res)).toBe(
      '/share/share-key',
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      `https://discord.com/api/v10/users/@me/guilds/${guildId}/member`,
      expect.objectContaining({ redirect: 'error' }),
    );
    expect(access.issueGrant).toHaveBeenCalledTimes(1);
  });

  it('denies a nonmember without granting any access', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'mock-provider-token' })),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: '123456789012345679' })),
      )
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const { state } = await start();
    expect(await service.finish(state, 'mock-code', workspace, res)).toBe(
      '/share/share-key?discord=denied',
    );
    expect(access.issueGrant).not.toHaveBeenCalled();
  });

  it('does not allow an obsolete policy to produce a grant', async () => {
    const { state } = await start();
    access.getShareAndPolicy.mockResolvedValue({
      share,
      policy: { ...policy, version: 'policy-version-2' },
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    expect(await service.finish(state, 'mock-code', workspace, res)).toBe(
      '/share/share-key?discord=denied',
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(access.issueGrant).not.toHaveBeenCalled();
  });

  it('rechecks the share policy after provider verification', async () => {
    const { state } = await start();
    access.getShareAndPolicy
      .mockResolvedValueOnce({ share, policy })
      .mockResolvedValueOnce({
        share,
        policy: { ...policy, version: 'policy-version-2' },
      });
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'mock-provider-token' })),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: userId })));
    expect(await service.finish(state, 'mock-code', workspace, res)).toBe(
      '/share/share-key?discord=denied',
    );
    expect(access.issueGrant).not.toHaveBeenCalled();
  });
});
