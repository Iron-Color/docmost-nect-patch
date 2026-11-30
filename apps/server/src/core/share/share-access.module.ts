import { Module } from '@nestjs/common';
import { TokenModule } from '../auth/token.module';
import { ShareAccessService } from './share-access.service';

@Module({
  imports: [TokenModule],
  providers: [ShareAccessService],
  exports: [ShareAccessService],
})
export class ShareAccessModule {}
