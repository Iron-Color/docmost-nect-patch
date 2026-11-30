import {
  hashSharePassword,
  signShareGrant,
  verifyShareGrant,
  verifySharePassword,
} from './share-access.util';

describe('share password and grants', () => {
  it('stores uniquely salted verifiers, accepts UTF-8 passwords without truncation, and refuses invalid ones', async () => {
    const password = '共有パスワード for this doc: ' + 'x'.repeat(95);
    const first = await hashSharePassword(password);
    const second = await hashSharePassword(password);
    expect(first).not.toBe(second);
    expect(first).not.toContain(password);
    expect(await verifySharePassword(password, first)).toBe(true);
    expect(await verifySharePassword(password.slice(0, -1) + 'y', first)).toBe(
      false,
    );
    expect(await verifySharePassword('short', first)).toBe(false);
    expect(await verifySharePassword('x'.repeat(257), first)).toBe(false);
    expect(await verifySharePassword(password, 'invalid')).toBe(false);
  });

  it('binds a grant to the workspace, share, policy revision, secret, and expiry', () => {
    const identity = {
      shareId: 'share-a',
      workspaceId: 'workspace-a',
      version: 'revision-a',
    };
    const now = 1_700_000_000_000;
    const token = signShareGrant('test-secret', identity, 60, now);
    expect(verifyShareGrant('test-secret', identity, token, now)).toBe(true);
    expect(verifyShareGrant('test-secret', identity, token, now + 59_999)).toBe(
      true,
    );
    expect(verifyShareGrant('test-secret', identity, token, now + 60_000)).toBe(
      false,
    );
    for (const different of [
      { ...identity, shareId: 'share-b' },
      { ...identity, version: 'revision-b' },
      { ...identity, workspaceId: 'workspace-b' },
    ]) {
      expect(verifyShareGrant('test-secret', different, token, now)).toBe(
        false,
      );
    }
    expect(verifyShareGrant('other-secret', identity, token, now)).toBe(false);
  });
});
