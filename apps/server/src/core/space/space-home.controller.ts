import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { User } from '@docmost/db/types/entity.types';
import { AuthPolicyScope } from '../../common/decorators/auth-policy-scope.decorator';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import SpaceAbilityFactory from '../casl/abilities/space-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../casl/interfaces/space-ability.type';
import { PageAccessService } from '../page-access/page-access.service';
import {
  ReadPageListDto,
  SpaceHomeCandidatesDto,
  UpdateSpaceHomeDto,
} from './dto/space-home.dto';
import { SpaceHomeService } from './services/space-home.service';

@UseGuards(JwtAuthGuard)
@Controller('spaces')
export class SpaceHomeController {
  constructor(
    private readonly home: SpaceHomeService,
    private readonly spaceAbility: SpaceAbilityFactory,
    private readonly pageAccess: PageAccessService,
  ) {}

  @AuthPolicyScope('space', { source: 'params', key: 'spaceId' })
  @Header('Cache-Control', 'private, no-store')
  @Get(':spaceId/home')
  async getHome(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @AuthUser() user: User,
  ) {
    const page = await this.home.resolveHome(user, spaceId);
    if (page) return { page };

    try {
      const ability = await this.spaceAbility.createForUser(user, spaceId);
      if (ability.can(SpaceCaslAction.Read, SpaceCaslSubject.Settings)) {
        return { page: null };
      }
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error;
    }

    if (await this.pageAccess.hasAnyReadablePageInSpace(user, spaceId)) {
      return { page: null };
    }
    throw new NotFoundException('Space not found');
  }

  @AuthPolicyScope('space', { source: 'params', key: 'spaceId' })
  @Header('Cache-Control', 'private, no-store')
  @Get(':spaceId/home/candidates')
  async findCandidates(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Query() { query }: SpaceHomeCandidatesDto,
    @AuthUser() user: User,
  ) {
    await this.assertCanManage(user, spaceId);
    return this.home.findCandidates(user, spaceId, query);
  }

  @AuthPolicyScope('space', { source: 'params', key: 'spaceId' })
  @Header('Cache-Control', 'private, no-store')
  @Patch(':spaceId/home')
  async setHome(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Body() { pageId }: UpdateSpaceHomeDto,
    @AuthUser() user: User,
  ) {
    await this.assertCanManage(user, spaceId);
    return { page: await this.home.setHome(user, spaceId, pageId) };
  }

  private async assertCanManage(user: User, spaceId: string) {
    const ability = await this.spaceAbility.createForUser(user, spaceId);
    if (ability.cannot(SpaceCaslAction.Manage, SpaceCaslSubject.Settings)) {
      throw new ForbiddenException();
    }
  }
}

@UseGuards(JwtAuthGuard)
@Controller('pages')
export class PageListController {
  constructor(private readonly home: SpaceHomeService) {}

  @AuthPolicyScope('page', { source: 'params', key: 'pageId' })
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(200)
  @Post(':pageId/actions/resolve-page-list')
  async readPageList(
    @Param('pageId', ParseUUIDPipe) pageId: string,
    @Body() dto: ReadPageListDto,
    @AuthUser() user: User,
  ) {
    return this.home.readPageList(user, pageId, dto);
  }
}
