import {
  equalDiscordDigest,
  hashDiscordBrowserNonce,
  hashDiscordRegistrationToken,
  newDiscordBrowserNonce,
} from './discord-browser-binding';
import { redactSensitiveUrl } from './utils';

describe('Discord browser binding', () => {
  it('binds a registration credential to a single browser and purpose', () => {
    const nonce = newDiscordBrowserNonce();
    const token = newDiscordBrowserNonce();
    const digest = hashDiscordRegistrationToken(token, nonce, 'state');
    expect(hashDiscordRegistrationToken(token, nonce, 'state')).toBe(digest);
    expect(hashDiscordRegistrationToken(token, nonce, 'registration')).not.toBe(
      digest,
    );
    expect(
      hashDiscordRegistrationToken(token, newDiscordBrowserNonce(), 'state'),
    ).not.toBe(digest);
    expect(() =>
      hashDiscordRegistrationToken(token, undefined, 'state'),
    ).toThrow();
    expect(() =>
      hashDiscordRegistrationToken(token, '', 'registration'),
    ).toThrow();
    expect(
      equalDiscordDigest(
        hashDiscordBrowserNonce(nonce),
        hashDiscordBrowserNonce(nonce),
      ),
    ).toBe(true);
    expect(
      equalDiscordDigest(
        hashDiscordBrowserNonce(nonce),
        hashDiscordBrowserNonce(newDiscordBrowserNonce()),
      ),
    ).toBe(false);
  });

  it.each([
    '/api/auth/discord-registration/callback',
    '/api/shares/discord/callback',
  ])('redacts Discord callback query credentials: %s', (path) =>
    expect(redactSensitiveUrl(`${path}?code=redacted&state=redacted`)).toBe(
      path,
    ),
  );
});
