import { BadRequestException } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const DISCORD_BROWSER_TTL_SECONDS = 10 * 60;

export function newDiscordBrowserNonce(): string {
  return randomBytes(32).toString('base64url');
}

export function hashDiscordBrowserNonce(nonce: string | undefined): string {
  if (typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) {
    throw new BadRequestException('Discord authorization session is invalid');
  }
  return createHash('sha256').update(nonce, 'utf8').digest('hex');
}

export function equalDiscordDigest(left: string, right: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(left) || !/^[0-9a-f]{64}$/.test(right)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

// Keep state and registration credentials separately scoped and browser-bound.
export function hashDiscordRegistrationToken(
  token: string,
  nonce: string | undefined,
  purpose: 'state' | 'registration',
): string {
  return createHash('sha256')
    .update(`discord-registration:${purpose}\0`)
    .update(hashDiscordBrowserNonce(nonce))
    .update('\0')
    .update(token, 'utf8')
    .digest('hex');
}
