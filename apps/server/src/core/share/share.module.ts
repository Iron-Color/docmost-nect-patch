import { Module } from '@nestjs/common';
import { ShareController } from './share.controller';
import { ShareService } from './share.service';
import { TokenModule } from '../auth/token.module';
import { ShareSeoController } from './share-seo.controller';
import { TransclusionModule } from '../page/transclusion/transclusion.module';
import { ShareAccessModule } from './share-access.module';
import { DiscordShareAuthController } from './discord-share-auth.controller';
import { DiscordShareAuthService } from './discord-share-auth.service';

@Module({
  imports: [TokenModule, TransclusionModule, ShareAccessModule],
  controllers: [
    ShareController,
    ShareSeoController,
    DiscordShareAuthController,
  ],
  providers: [ShareService, DiscordShareAuthService],
  exports: [ShareService, ShareAccessModule],
})
export class ShareModule {}
