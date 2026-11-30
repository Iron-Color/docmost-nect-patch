import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { ShareService } from './share.service';
import {
  CreateShareDto,
  ShareIdDto,
  ShareInfoDto,
  SharePageIdDto,
  UpdateShareDto,
  UnlockShareDto,
} from './dto/share.dto';
import { ShareTransclusionLookupDto } from './dto/share-transclusion-lookup.dto';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { PagePermissionRepo } from '@docmost/db/repos/page/page-permission.repo';
import { PageAccessService } from '../page/page-access/page-access.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { ShareRepo } from '@docmost/db/repos/share/share.repo';
import { PaginationOptions } from '@docmost/db/pagination/pagination-options';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import { AuditEvent, AuditResource } from '../../common/events/audit-events';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../integrations/audit/audit.service';
import { ApiKeyScope } from '../../common/decorators/api-key-scope.decorator';
import { RequireSessionAuth } from '../../common/decorators/require-session-auth.decorator';
import { FastifyReply, FastifyRequest } from 'fastify';
import { ShareAccessService } from './share-access.service';
import { SkipThrottle, Throttle, ThrottlerGuard } from '@nestjs/throttler';
import {
  ALL_NAMED_THROTTLERS_SKIPPED,
  AUTH_THROTTLER,
} from '../../integrations/throttle/throttler-names';
import { JwtType } from '../auth/dto/jwt-payload';

@UseGuards(JwtAuthGuard)
@Controller('shares')
export class ShareController {
  constructor(
    private readonly shareService: ShareService,
    private readonly shareRepo: ShareRepo,
    private readonly pageRepo: PageRepo,
    private readonly pagePermissionRepo: PagePermissionRepo,
    private readonly pageAccessService: PageAccessService,
    private readonly licenseCheckService: LicenseCheckService,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
    private readonly shareAccess: ShareAccessService,
  ) {}

  @ApiKeyScope('read')
  @HttpCode(HttpStatus.OK)
  @Post('/')
  async getShares(
    @AuthUser() user: User,
    @Body() pagination: PaginationOptions,
  ) {
    return this.shareService.getShares(user.id, pagination);
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @SkipThrottle({ ...ALL_NAMED_THROTTLERS_SKIPPED, [AUTH_THROTTLER]: false })
  @Throttle({ [AUTH_THROTTLER]: { limit: 120, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('/page-info')
  @Header('Cache-Control', 'private, no-store')
  async getSharedPageInfo(
    @Body() dto: ShareInfoDto,
    @AuthWorkspace() workspace: Workspace,
    @Req() req: FastifyRequest,
  ) {
    if (!dto.pageId && !dto.shareId) {
      throw new BadRequestException();
    }

    const shareData = await this.shareService.getSharedPage(dto, workspace.id, {
      req,
    });

    const sharingAllowed = await this.shareService.isSharingAllowed(
      workspace.id,
      shareData.share.spaceId,
    );
    if (!sharingAllowed) {
      throw new NotFoundException('Shared page not found');
    }

    return {
      ...shareData,
      features: this.licenseCheckService.resolveFeatures(
        workspace.licenseKey,
        workspace.plan,
      ),
    };
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('/info')
  @Header('Cache-Control', 'private, no-store')
  async getShare(
    @Body() dto: ShareIdDto,
    @AuthWorkspace() workspace: Workspace,
    @Req() req: FastifyRequest,
  ) {
    const allowed = await this.shareAccess.assertShareAccess(
      dto.shareId,
      workspace.id,
      req,
    );
    const share = await this.shareRepo.findById(allowed.id, {
      includeSharedPage: true,
      workspaceId: workspace.id,
    });

    if (!share) {
      throw new NotFoundException('Share not found');
    }

    const sharingAllowed = await this.shareService.isSharingAllowed(
      share.workspaceId,
      share.spaceId,
    );
    if (!sharingAllowed) {
      throw new NotFoundException('Share not found');
    }

    return share;
  }

  // Status never returns page title, slug, audience, or a password verifier.
  @Public()
  @UseGuards(ThrottlerGuard)
  @SkipThrottle({ ...ALL_NAMED_THROTTLERS_SKIPPED, [AUTH_THROTTLER]: false })
  @Throttle({ [AUTH_THROTTLER]: { limit: 120, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @Post('/access')
  @Header('Cache-Control', 'private, no-store')
  async access(
    @Body() dto: ShareIdDto,
    @AuthWorkspace() workspace: Workspace,
    @Req() req: FastifyRequest,
  ) {
    return this.shareAccess.accessStatus(dto.shareId, workspace.id, req);
  }

  @Public()
  @UseGuards(ThrottlerGuard)
  @SkipThrottle({ ...ALL_NAMED_THROTTLERS_SKIPPED, [AUTH_THROTTLER]: false })
  @HttpCode(HttpStatus.OK)
  @Header('X-Robots-Tag', 'noindex, nofollow')
  @Post('/unlock')
  @Header('Cache-Control', 'private, no-store')
  async unlock(
    @Body() dto: UnlockShareDto,
    @AuthWorkspace() workspace: Workspace,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    return this.shareAccess.unlock(
      dto.shareId,
      workspace.id,
      dto.password,
      res,
    );
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('/transclusion/lookup')
  @Header('Cache-Control', 'private, no-store')
  async transclusionLookup(
    @Body() dto: ShareTransclusionLookupDto,
    @AuthWorkspace() workspace: Workspace,
    @Req() req: FastifyRequest,
  ) {
    return this.shareService.lookupTransclusionForShare(
      dto.shareId,
      dto.references,
      workspace.id,
      req,
    );
  }

  @ApiKeyScope('read')
  @HttpCode(HttpStatus.OK)
  @Post('/for-page')
  @Header('Cache-Control', 'private, no-store')
  async getShareForPage(
    @Body() dto: SharePageIdDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
    @Req() req: FastifyRequest,
  ) {
    const page = await this.pageRepo.findById(dto.pageId);
    if (!page || page.workspaceId !== workspace.id) {
      throw new NotFoundException('Shared page not found');
    }

    const permissions =
      await this.pageAccessService.validateCanViewWithPermissions(page, user);
    const share = await this.shareService.getShareForPage(
      page.id,
      workspace.id,
    );
    if (!share) return undefined;
    let canEdit =
      permissions.canEdit && (req as any).user?.authType === JwtType.ACCESS;
    if (canEdit && share.pageId !== page.id) {
      const root = await this.pageRepo.findById(share.pageId);
      try {
        canEdit =
          !!root &&
          (
            await this.pageAccessService.validateCanViewWithPermissions(
              root,
              user,
            )
          ).canEdit;
      } catch {
        canEdit = false;
      }
    }
    return {
      ...share,
      ...this.shareAccess.metadata(
        await this.shareAccess.getPolicy(share.id),
        canEdit,
      ),
    };
  }

  @HttpCode(HttpStatus.OK)
  @Post('create')
  @Header('Cache-Control', 'private, no-store')
  @RequireSessionAuth()
  async create(
    @Body() createShareDto: CreateShareDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    const page = await this.pageRepo.findById(createShareDto.pageId);

    if (!page || workspace.id !== page.workspaceId) {
      throw new NotFoundException('Page not found');
    }

    // User must be able to edit the page to create a share
    //TODO: i dont think this is neccessary if we prevent restricted pages from getting shared
    // rather, use space level permission and workspace/space level sharing restriction
    await this.pageAccessService.validateCanEdit(page, user);

    // Prevent sharing restricted pages
    const isRestricted = await this.pagePermissionRepo.hasRestrictedAncestor(
      page.id,
    );
    if (isRestricted) {
      throw new BadRequestException('Cannot share a restricted page');
    }

    const sharingAllowed = await this.shareService.isSharingAllowed(
      workspace.id,
      page.spaceId,
    );
    if (!sharingAllowed) {
      throw new ForbiddenException('Public sharing is disabled');
    }

    const share = await this.shareService.createShare({
      page,
      authUserId: user.id,
      workspaceId: workspace.id,
      createShareDto,
    });

    this.auditService.log({
      event: AuditEvent.SHARE_CREATED,
      resourceType: AuditResource.SHARE,
      resourceId: share.id,
      spaceId: page.spaceId,
      metadata: {
        pageId: page.id,
        spaceId: page.spaceId,
      },
    });

    return share;
  }

  @HttpCode(HttpStatus.OK)
  @Post('update')
  @Header('Cache-Control', 'private, no-store')
  @RequireSessionAuth()
  async update(
    @Body() updateShareDto: UpdateShareDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    const share = await this.shareRepo.findById(updateShareDto.shareId, {
      workspaceId: workspace.id,
    });

    if (!share) {
      throw new NotFoundException('Share not found');
    }

    const page = await this.pageRepo.findById(share.pageId);
    if (!page || page.workspaceId !== workspace.id || page.deletedAt) {
      throw new NotFoundException('Page not found');
    }

    // User must be able to edit the page to update its share
    await this.pageAccessService.validateCanEdit(page, user);

    if (await this.pagePermissionRepo.hasRestrictedAncestor(page.id))
      throw new BadRequestException('Cannot share a restricted page');
    if (!(await this.shareService.isSharingAllowed(workspace.id, page.spaceId)))
      throw new ForbiddenException('Public sharing is disabled');
    return this.shareService.updateShare(
      share.id,
      updateShareDto,
      workspace.id,
      share.spaceId,
    );
  }

  @HttpCode(HttpStatus.OK)
  @Post('delete')
  @RequireSessionAuth()
  async delete(
    @Body() shareIdDto: ShareIdDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    const share = await this.shareRepo.findById(shareIdDto.shareId, {
      workspaceId: workspace.id,
    });

    if (!share) {
      throw new NotFoundException('Share not found');
    }

    const page = await this.pageRepo.findById(share.pageId);
    if (!page || page.workspaceId !== workspace.id) {
      throw new NotFoundException('Page not found');
    }

    // User must be able to edit the page to delete its share
    await this.pageAccessService.validateCanEdit(page, user);

    await this.shareService.deleteShare(share);

    this.auditService.log({
      event: AuditEvent.SHARE_DELETED,
      resourceType: AuditResource.SHARE,
      resourceId: share.id,
      spaceId: share.spaceId,
      changes: {
        before: {
          pageId: share.pageId,
          spaceId: share.spaceId,
        },
      },
    });
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('/tree')
  @Header('Cache-Control', 'private, no-store')
  async getSharePageTree(
    @Body() dto: ShareIdDto,
    @AuthWorkspace() workspace: Workspace,
    @Req() req: FastifyRequest,
  ) {
    const treeData = await this.shareService.getShareTree(
      dto.shareId,
      workspace.id,
      req,
    );

    const sharingAllowed = await this.shareService.isSharingAllowed(
      workspace.id,
      treeData.share.spaceId,
    );
    if (!sharingAllowed) {
      throw new NotFoundException('Share not found');
    }

    return {
      ...treeData,
      features: this.licenseCheckService.resolveFeatures(
        workspace.licenseKey,
        workspace.plan,
      ),
    };
  }
}
