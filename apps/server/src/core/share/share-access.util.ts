import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const SCRYPT_OPTIONS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const PASSWORD_FORMAT = /^scrypt-v1:([A-Za-z0-9_-]{22}):([A-Za-z0-9_-]{43})$/;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, SCRYPT_OPTIONS, (err, hash) => {
      if (err) reject(err);
      else resolve(hash);
    });
  });
}

export function validSharePassword(password: unknown): password is string {
  return (
    typeof password === 'string' &&
    password.length >= 8 &&
    Buffer.byteLength(password, 'utf8') <= 256
  );
}

export async function hashSharePassword(password: string): Promise<string> {
  if (!validSharePassword(password))
    throw new Error('Invalid share password length');
  const salt = randomBytes(16);
  const hash = await derive(password, salt);
  return `scrypt-v1:${salt.toString('base64url')}:${hash.toString('base64url')}`;
}

export async function verifySharePassword(
  password: unknown,
  verifier: string,
): Promise<boolean> {
  if (!validSharePassword(password)) return false;
  const match = PASSWORD_FORMAT.exec(verifier);
  if (!match) return false;
  const salt = Buffer.from(match[1], 'base64url');
  const expected = Buffer.from(match[2], 'base64url');
  const actual = await derive(password, salt);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

type GrantIdentity = { shareId: string; workspaceId: string; version: string };

function grantSignature(
  secret: string,
  identity: GrantIdentity,
  expires: number,
): Buffer {
  return createHmac('sha256', secret)
    .update(
      JSON.stringify([
        'docmost-share-grant-v1',
        identity.workspaceId,
        identity.shareId,
        identity.version,
        expires,
      ]),
    )
    .digest();
}

export function signShareGrant(
  secret: string,
  identity: GrantIdentity,
  lifetime: number,
  now = Date.now(),
): string {
  const expires = Math.floor(now / 1000) + lifetime;
  return `${expires}.${grantSignature(secret, identity, expires).toString('base64url')}`;
}

export function verifyShareGrant(
  secret: string,
  identity: GrantIdentity,
  token: unknown,
  now = Date.now(),
): boolean {
  if (typeof token !== 'string') return false;
  const match = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return false;
  const expires = Number(match[1]);
  if (!Number.isSafeInteger(expires) || expires <= Math.floor(now / 1000))
    return false;
  const signature = Buffer.from(match[2], 'base64url');
  const expected = grantSignature(secret, identity, expires);
  return (
    signature.length === expected.length && timingSafeEqual(signature, expected)
  );
}
