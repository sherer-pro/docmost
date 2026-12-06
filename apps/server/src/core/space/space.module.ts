import { Module } from '@nestjs/common';
import { SpaceService } from './services/space.service';
import { SpaceController } from './space.controller';
import { SpaceMemberService } from './services/space-member.service';
import { SpaceAdministrationService } from './services/space-administration.service';
import {
  PageListController,
  SpaceHomeController,
} from './space-home.controller';
import { SpaceHomeService } from './services/space-home.service';

@Module({
  imports: [],
  controllers: [SpaceController, SpaceHomeController, PageListController],
  providers: [
    SpaceService,
    SpaceMemberService,
    SpaceAdministrationService,
    SpaceHomeService,
  ],
  exports: [SpaceService, SpaceMemberService],
})
export class SpaceModule {}
