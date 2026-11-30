import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { FastifyReply, FastifyRequest } from 'fastify';
import { SkipThrottle, ThrottlerGuard } from '@nestjs/throttler';
import { Workspace } from '@docmost/db/types/entity.types';
import { Public } from '../../common/decorators/public.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { SkipTransform } from '../../common/decorators/skip-transform.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  DISCORD_BROWSER_TTL_SECONDS,
  newDiscordBrowserNonce,
} from '../../common/helpers/discord-browser-binding';
import {
  ALL_NAMED_THROTTLERS_SKIPPED,
  AUTH_THROTTLER,
} from '../../integrations/throttle/throttler-names';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import { DiscordShareAuthService } from './discord-share-auth.service';

const COOKIE_NAME = 'discordShareNonce';
const COOKIE_PATH = '/api/shares/discord';

class DiscordShareStartDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  shareId: string;
}

class DiscordShareCallbackDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  state: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  error?: string;
}

@Public()
@UseGuards(JwtAuthGuard, ThrottlerGuard)
@SkipThrottle({ ...ALL_NAMED_THROTTLERS_SKIPPED, [AUTH_THROTTLER]: false })
@Controller('shares/discord')
export class DiscordShareAuthController {
  constructor(
    private readonly discord: DiscordShareAuthService,
    private readonly environment: EnvironmentService,
  ) {}

  @Post('start')
  @HttpCode(HttpStatus.OK)
  async start(
    @Body() dto: DiscordShareStartDto,
    @AuthWorkspace() workspace: Workspace,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    const nonce = newDiscordBrowserNonce();
    const result = await this.discord.start(dto.shareId, workspace, nonce);
    res.header('Cache-Control', 'private, no-store');
    res.setCookie(COOKIE_NAME, nonce, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.environment.isHttps(),
      path: COOKIE_PATH,
      maxAge: DISCORD_BROWSER_TTL_SECONDS,
    });
    return result;
  }

  @Get('callback')
  @SkipTransform()
  async callback(
    @Query() dto: DiscordShareCallbackDto,
    @AuthWorkspace() workspace: Workspace,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
  ) {
    res.header('Cache-Control', 'private, no-store');
    res.header('Referrer-Policy', 'no-referrer');
    const state = this.discord.verifyState(
      dto.state,
      req.cookies?.[COOKIE_NAME],
      workspace.id,
    );
    res.clearCookie(COOKIE_NAME, { path: COOKIE_PATH });
    const path = await this.discord.finish(
      state,
      dto.error ? undefined : dto.code,
      workspace,
      res,
    );
    return res.redirect(path, HttpStatus.FOUND);
  }
}
