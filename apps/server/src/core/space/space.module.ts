import { Module } from '@nestjs/common';
import { SpaceService } from './services/space.service';
import { SpaceController } from './space.controller';
import { SpaceMemberService } from './services/space-member.service';
import { SpaceAdministrationService } from './services/space-administration.service';
import { SpaceTrashService } from './services/space-trash.service';
import { AuthorizationChangeRelayModule } from '../../integrations/redis/authorization-change-relay';

@Module({
  imports: [AuthorizationChangeRelayModule],
  controllers: [SpaceController],
  providers: [
    SpaceService,
    SpaceMemberService,
    SpaceAdministrationService,
    SpaceTrashService,
  ],
  exports: [SpaceService, SpaceMemberService],
})
export class SpaceModule {}
