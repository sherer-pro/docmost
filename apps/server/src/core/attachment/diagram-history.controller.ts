import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import type { FastifyRequest } from 'fastify';
import * as bytes from 'bytes';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AuthPolicyScope } from '../../common/decorators/auth-policy-scope.decorator';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { FileInterceptor } from '../../common/interceptors/file.interceptor';
import { EnvironmentService } from '../../integrations/environment/environment.service';
import type { User } from '../../database/types/entity.types';
import {
  diagramTypes,
  type DiagramType,
} from '../../collaboration/diagram-version-intent';
import { DiagramHistoryService } from './services/diagram-history.service';

class DiagramMutationDto {
  @IsIn(diagramTypes)
  type: DiagramType;

  @IsOptional()
  @IsUUID()
  baseAttachmentId?: string;
}

class RestoreDiagramVersionDto extends DiagramMutationDto {
  @IsUUID()
  versionId: string;
}

class DiagramVersionQuery {
  @IsOptional()
  @IsString()
  @MaxLength(256)
  cursor?: string;
}

@Controller('pages/:pageId/diagrams/:nodeId/versions')
@UseGuards(JwtAuthGuard)
@AuthPolicyScope('page', { source: 'params', key: 'pageId' })
export class DiagramHistoryController {
  constructor(
    private readonly history: DiagramHistoryService,
    private readonly environment: EnvironmentService,
  ) {}

  @Get()
  list(
    @Param('pageId', ParseUUIDPipe) pageId: string,
    @Param('nodeId') nodeId: string,
    @Query() query: DiagramVersionQuery,
    @AuthUser() user: User,
  ) {
    return this.history.list(pageId, this.nodeId(nodeId), user, query.cursor);
  }

  @Post('save')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor)
  async save(
    @Param('pageId', ParseUUIDPipe) pageId: string,
    @Param('nodeId') nodeId: string,
    @Query() query: DiagramMutationDto,
    @AuthUser() user: User,
    @Req() req: FastifyRequest,
  ) {
    const target = {
      nodeId: this.nodeId(nodeId),
      type: query.type,
      baseAttachmentId: query.baseAttachmentId ?? null,
    };
    const { page } = await this.history.page(pageId, user, true);
    const limit = this.environment.getFileUploadSizeLimit();
    try {
      const file = await req.file({
        limits: { fileSize: bytes(limit), fields: 0, files: 1 },
      });
      if (!file) throw new BadRequestException('Diagram file is required');
      return await this.history.save(page, target, file, user);
    } catch (error) {
      if (
        error instanceof Error &&
        'statusCode' in error &&
        error.statusCode === 413
      ) {
        throw new BadRequestException(
          `File too large. Exceeds the ${limit} limit`,
        );
      }
      throw error;
    }
  }

  @Post('restore')
  @HttpCode(200)
  restore(
    @Param('pageId', ParseUUIDPipe) pageId: string,
    @Param('nodeId') nodeId: string,
    @Body() body: RestoreDiagramVersionDto,
    @AuthUser() user: User,
  ) {
    const target = {
      nodeId: this.nodeId(nodeId),
      type: body.type,
      baseAttachmentId: body.baseAttachmentId ?? null,
    };
    return this.history.restore(pageId, target, body.versionId, user);
  }

  private nodeId(nodeId: string) {
    if (!/^[\w-]{1,128}$/.test(nodeId))
      throw new BadRequestException('Invalid diagram node id');
    return nodeId;
  }
}
