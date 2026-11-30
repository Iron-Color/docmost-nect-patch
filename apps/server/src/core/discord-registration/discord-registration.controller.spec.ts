import { ForbiddenException, HttpStatus } from '@nestjs/common';
import { DiscordRegistrationController } from './discord-registration.controller';
import { newDiscordBrowserNonce } from '../../common/helpers/discord-browser-binding';

describe('DiscordRegistrationController callback', () => {
  const workspace = { hostname: 'docs', enforceMfa: false } as any;
  const nonce = newDiscordBrowserNonce();
  const request = { cookies: { discordRegistrationNonce: nonce } } as any;
  const reply = () =>
    ({ redirect: jest.fn(), header: jest.fn(), setCookie: jest.fn() }) as any;
  const createController = (handleCallback: jest.Mock) =>
    new DiscordRegistrationController(
      { handleCallback } as any,
      {} as any,
      {} as any,
      { isHttps: () => true } as any,
      { getUrl: () => 'https://docs.example.com' } as any,
    );

  it('uses an explicit 302 status when Discord authorization is denied', async () => {
    const controller = createController(jest.fn());
    const res = reply();

    await controller.callback(
      { state: 'state', error: 'access_denied' },
      workspace,
      request,
      res,
    );

    expect(res.redirect).toHaveBeenCalledWith(
      'https://docs.example.com/register/discord?error=oauth_denied',
      HttpStatus.FOUND,
    );
  });

  it('uses an explicit 302 status after successful verification', async () => {
    const handleCallback = jest.fn().mockResolvedValue('registration-token');
    const controller = createController(handleCallback);
    const res = reply();

    await controller.callback(
      { state: 'state', code: 'authorization-code' },
      workspace,
      request,
      res,
    );

    expect(handleCallback).toHaveBeenCalledWith(
      'authorization-code',
      'state',
      workspace,
      nonce,
    );
    expect(res.setCookie).toHaveBeenCalledWith(
      'discordRegistrationNonce',
      nonce,
      expect.objectContaining({ httpOnly: true, sameSite: 'lax' }),
    );
    expect(res.redirect).toHaveBeenCalledWith(
      'https://docs.example.com/register/discord#token=registration-token',
      HttpStatus.FOUND,
    );
  });

  it('uses an explicit 302 status when the Discord role is not allowed', async () => {
    const controller = createController(
      jest.fn().mockRejectedValue(new ForbiddenException()),
    );
    const res = reply();

    await controller.callback(
      { state: 'state', code: 'authorization-code' },
      workspace,
      request,
      res,
    );

    expect(res.redirect).toHaveBeenCalledWith(
      'https://docs.example.com/register/discord?error=not_eligible',
      HttpStatus.FOUND,
    );
  });
});
