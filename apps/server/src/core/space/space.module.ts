import { Module } from '@nestjs/common';
import { SpaceService } from './services/space.service';
import { SpaceController } from './space.controller';
import { SpaceMemberService } from './services/space-member.service';
import { SpaceAdministrationService } from './services/space-administration.service';
import { SpaceTrashService } from './services/space-trash.service';
import { AuthorizationChangeRelayModule } from '../../integrations/redis/authorization-change-relay';
import {
  PageListController,
  SpaceHomeController,
} from './space-home.controller';
import { SpaceHomeService } from './services/space-home.service';

@Module({
  imports: [AuthorizationChangeRelayModule],
  controllers: [SpaceController, SpaceHomeController, PageListController],
  providers: [
    SpaceService,
    SpaceMemberService,
    SpaceAdministrationService,
    SpaceTrashService,
    SpaceHomeService,
  ],
  exports: [SpaceService, SpaceMemberService],
})
export class SpaceModule {}
