import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Workspace } from '@docmost/db/types/entity.types';
import { FastifyReply } from 'fastify';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import { DomainService } from '../../integrations/environment/domain.service';
import {
  DISCORD_BROWSER_TTL_SECONDS,
  equalDiscordDigest,
  hashDiscordBrowserNonce,
} from '../../common/helpers/discord-browser-binding';
import { ShareAccessService } from './share-access.service';

const DISCORD_API = 'https://discord.com/api/v10';
const STATE_PURPOSE = 'discord-share-oauth-v1';
const snowflake = /^\d{17,20}$/;

type ShareOAuthState = {
  purpose: typeof STATE_PURPOSE;
  shareId: string;
  workspaceId: string;
  version: string;
  nonceHash: string;
  expiresAt: number;
};

@Injectable()
export class DiscordShareAuthService {
  constructor(
    private readonly shareAccess: ShareAccessService,
    private readonly environment: EnvironmentService,
    private readonly domain: DomainService,
  ) {}

  private assertConfigured(): void {
    if (
      !this.environment.isSelfHosted() ||
      !this.environment.getDiscordOAuthClientId() ||
      !this.environment.getDiscordOAuthClientSecret()
    ) {
      throw new ForbiddenException('Discord sharing is not configured');
    }
  }

  private callbackUrl(workspace: Workspace): string {
    return `${this.domain.getWorkspaceUrl(workspace)}/api/shares/discord/callback`;
  }

  private signature(encoded: string): Buffer {
    return createHmac('sha256', this.environment.getAppSecret())
      .update(`${STATE_PURPOSE}\0${encoded}`, 'utf8')
      .digest();
  }

  private signState(state: ShareOAuthState): string {
    const encoded = Buffer.from(JSON.stringify(state), 'utf8').toString(
      'base64url',
    );
    return `${encoded}.${this.signature(encoded).toString('base64url')}`;
  }

  verifyState(
    token: string,
    nonce: string | undefined,
    workspaceId: string,
  ): ShareOAuthState {
    try {
      if (token.length > 2048) throw new Error();
      const parts = token.split('.');
      if (
        parts.length !== 2 ||
        !/^[A-Za-z0-9_-]+$/.test(parts[0]) ||
        !/^[A-Za-z0-9_-]{43}$/.test(parts[1])
      )
        throw new Error();
      const expected = this.signature(parts[0]);
      const actual = Buffer.from(parts[1], 'base64url');
      if (
        actual.length !== expected.length ||
        !timingSafeEqual(actual, expected)
      ) {
        throw new Error();
      }
      const state = JSON.parse(
        Buffer.from(parts[0], 'base64url').toString('utf8'),
      ) as ShareOAuthState;
      if (
        state.purpose !== STATE_PURPOSE ||
        typeof state.shareId !== 'string' ||
        typeof state.version !== 'string' ||
        state.workspaceId !== workspaceId ||
        typeof state.expiresAt !== 'number' ||
        !Number.isSafeInteger(state.expiresAt) ||
        state.expiresAt <= Date.now() ||
        !equalDiscordDigest(state.nonceHash, hashDiscordBrowserNonce(nonce))
      )
        throw new Error();
      return state;
    } catch {
      throw new BadRequestException(
        'Discord authorization session is invalid or expired',
      );
    }
  }

  async start(shareId: string, workspace: Workspace, nonce: string) {
    this.assertConfigured();
    const { share, policy } = await this.shareAccess.getShareAndPolicy(
      shareId,
      workspace.id,
    );
    if (policy?.mode !== 'discord') {
      throw new ForbiddenException('Discord sharing is not available');
    }
    const state = this.signState({
      purpose: STATE_PURPOSE,
      shareId: share.id,
      workspaceId: workspace.id,
      version: policy.version,
      nonceHash: hashDiscordBrowserNonce(nonce),
      expiresAt: Date.now() + DISCORD_BROWSER_TTL_SECONDS * 1000,
    });
    const params = new URLSearchParams({
      client_id: this.environment.getDiscordOAuthClientId(),
      response_type: 'code',
      redirect_uri: this.callbackUrl(workspace),
      scope: policy.discordGuildIds.length
        ? 'identify guilds.members.read'
        : 'identify',
      state,
    });
    return {
      authorizationUrl: `https://discord.com/oauth2/authorize?${params.toString()}`,
    };
  }

  // Fetch only the identity and membership information required by the current policy.
  private async checkDiscordIdentity(
    code: string,
    workspace: Workspace,
    userIds: string[],
    guildIds: string[],
  ): Promise<boolean> {
    const signal = AbortSignal.timeout(15000);
    const tokenResponse = await fetch(`${DISCORD_API}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.environment.getDiscordOAuthClientId(),
        client_secret: this.environment.getDiscordOAuthClientSecret(),
        grant_type: 'authorization_code',
        code,
        redirect_uri: this.callbackUrl(workspace),
      }),
      signal,
      redirect: 'error',
    });
    if (!tokenResponse.ok) return false;
    const token: { access_token?: unknown } = await tokenResponse.json();
    if (typeof token.access_token !== 'string' || !token.access_token)
      return false;
    const headers = { Authorization: `Bearer ${token.access_token}` };
    const identityResponse = await fetch(`${DISCORD_API}/users/@me`, {
      headers,
      signal,
      redirect: 'error',
    });
    if (!identityResponse.ok) return false;
    const identity: { id?: unknown } = await identityResponse.json();
    if (typeof identity.id !== 'string' || !snowflake.test(identity.id))
      return false;
    if (userIds.includes(identity.id)) return true;
    // Fail closed for a corrupted/out-of-bounds policy. All requests use a
    // single deadline, fixed Discord origin and validated numeric guild IDs.
    if (guildIds.length > 10 || guildIds.some((id) => !snowflake.test(id)))
      return false;
    for (const guildId of guildIds) {
      const response = await fetch(
        `${DISCORD_API}/users/@me/guilds/${guildId}/member`,
        {
          headers,
          signal,
          redirect: 'error',
        },
      );
      if (!response.ok) continue;
      const member: {
        pending?: unknown;
        roles?: unknown;
        user?: { id?: unknown };
      } = await response.json();
      // The authenticated endpoint targets the current user; Discord may
      // omit the optional user object in a member response.
      if (
        Array.isArray(member.roles) &&
        (!member.user || member.user.id === identity.id) &&
        member.pending !== true
      )
        return true;
    }
    return false;
  }

  async finish(
    state: ShareOAuthState,
    code: string | undefined,
    workspace: Workspace,
    res: FastifyReply,
  ): Promise<string> {
    this.assertConfigured();
    const { share, policy } = await this.shareAccess.getShareAndPolicy(
      state.shareId,
      workspace.id,
    );
    const path = `/share/${encodeURIComponent(share.key)}`;
    if (
      !code ||
      policy?.mode !== 'discord' ||
      policy.version !== state.version
    ) {
      return `${path}?discord=denied`;
    }
    try {
      if (
        !(await this.checkDiscordIdentity(
          code,
          workspace,
          policy.discordUserIds,
          policy.discordGuildIds,
        ))
      ) {
        return `${path}?discord=denied`;
      }
      // Rule changes during provider requests invalidate the flow. Never mint
      // a grant for an unchecked replacement policy.
      const current = await this.shareAccess.getShareAndPolicy(
        state.shareId,
        workspace.id,
      );
      if (
        current.policy?.mode !== 'discord' ||
        current.policy.version !== state.version ||
        state.expiresAt <= Date.now()
      ) {
        return `${path}?discord=denied`;
      }
      this.shareAccess.issueGrant(current.share, current.policy, res);
      return path;
    } catch {
      // Provider errors may contain sensitive credentials. Don't log or return them.
      return `${path}?discord=denied`;
    }
  }
}
