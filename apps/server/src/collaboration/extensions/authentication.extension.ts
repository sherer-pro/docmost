import {
  beforeHandleMessagePayload,
  Connection,
  Extension,
  Hocuspocus,
  onAuthenticatePayload,
  onConfigurePayload,
} from '@hocuspocus/server';
import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { EventName } from '../../common/events/event.contants';
import { TokenService } from '../../core/auth/services/token.service';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import { PageRepo } from '@docmost/db/repos/page/page.repo';
import { UserSessionRepo } from '@docmost/db/repos/session/user-session.repo';
import { getPageId } from '../collaboration.util';
import { JwtCollabPayload, JwtType } from '../../core/auth/dto/jwt-payload';
import { PageAccessService } from '../../core/page-access/page-access.service';
import { SpacePolicyService } from '../../core/space-policy/space-policy.service';
import { PageTemplatePolicyService } from '../../core/page/transclusion/page-template-policy.service';

interface CollabAuthenticationContext {
  userId: string;
  workspaceId: string;
  sessionId: string;
  pageId: string;
  user?: Awaited<ReturnType<UserRepo['findById']>>;
}

@Injectable()
export class AuthenticationExtension implements Extension {
  private readonly logger = new Logger(AuthenticationExtension.name);
  private instance?: Hocuspocus;

  constructor(
    private tokenService: TokenService,
    private userRepo: UserRepo,
    private pageRepo: PageRepo,
    private readonly pageAccessService: PageAccessService,
    private readonly userSessionRepo: UserSessionRepo,
    private readonly spacePolicy: SpacePolicyService,
    private readonly pageTemplatePolicy: PageTemplatePolicyService,
  ) {}

  async onConfigure({ instance }: onConfigurePayload): Promise<void> {
    this.instance = instance;
  }

  @OnEvent(EventName.AUTHORIZATION_CHANGED)
  async handleAuthorizationChanged(event: {
    workspaceId: string;
    userId?: string;
    sessionId?: string;
    spaceId?: string;
  }): Promise<void> {
    if (!this.instance || (!event.userId && !event.spaceId)) return;

    for (const document of this.instance.documents.values()) {
      for (const connection of document.getConnections()) {
        const context = connection.context as CollabAuthenticationContext;
        if (
          context?.workspaceId === event.workspaceId &&
          (!event.userId || context.userId === event.userId) &&
          (!event.sessionId || context.sessionId === event.sessionId)
        ) {
          await this.refreshConnection(connection);
        }
      }
    }
  }

  async onAuthenticate(data: onAuthenticatePayload) {
    const { documentName, token } = data;
    const pageId = getPageId(documentName);

    let jwtPayload: JwtCollabPayload;

    try {
      jwtPayload = await this.tokenService.verifyJwt(token, JwtType.COLLAB);
    } catch (error) {
      throw new UnauthorizedException('Invalid collab token');
    }

    const userId = jwtPayload.sub;
    const workspaceId = jwtPayload.workspaceId;

    // Without a session check, a collab token would keep granting read and write
    // access over the websocket after logout, "revoke all sessions", or a
    // password reset — precisely the actions used to recover from a compromise.
    if (!jwtPayload.sessionId) {
      throw new UnauthorizedException('Collab token is not bound to a session');
    }

    if (jwtPayload.pageId && jwtPayload.pageId !== pageId) {
      throw new UnauthorizedException(
        'Collab token is bound to a different page',
      );
    }

    const context: CollabAuthenticationContext = {
      userId,
      workspaceId,
      sessionId: jwtPayload.sessionId,
      pageId,
    };
    const { user, canWrite } = await this.authorizeConnection(context);

    if (!canWrite) {
      data.connectionConfig.readOnly = true;
      this.logger.debug(`User granted readonly access to page: ${pageId}`);
    }

    this.logger.debug(`Authenticated user ${user.id} on page ${pageId}`);

    return {
      ...context,
      user,
    };
  }

  async beforeHandleMessage(data: beforeHandleMessagePayload): Promise<void> {
    for (const connection of data.document.getConnections()) {
      if (
        !(await this.refreshConnection(connection)) &&
        connection === data.connection
      ) {
        throw new UnauthorizedException(
          'Collaboration authorization is no longer valid',
        );
      }
    }
  }

  private async refreshConnection(connection: Connection): Promise<boolean> {
    try {
      const { user, canWrite } = await this.authorizeConnection(
        connection.context as CollabAuthenticationContext,
      );
      connection.context.user = user;
      connection.readOnly = !canWrite;
      return true;
    } catch {
      connection.close();
      return false;
    }
  }

  private async authorizeConnection(context: CollabAuthenticationContext) {
    if (
      !context?.userId ||
      !context.workspaceId ||
      !context.sessionId ||
      !context.pageId
    ) {
      throw new UnauthorizedException('Invalid collaboration context');
    }

    const session = await this.userSessionRepo.findActiveById(
      context.sessionId,
    );
    if (
      !session ||
      session.userId !== context.userId ||
      session.workspaceId !== context.workspaceId
    ) {
      throw new UnauthorizedException(
        'Collab token session is no longer active',
      );
    }

    const user = await this.userRepo.findById(
      context.userId,
      context.workspaceId,
    );
    if (!user || user.deactivatedAt || user.deletedAt) {
      throw new UnauthorizedException();
    }

    const page = await this.pageRepo.findById(context.pageId);
    if (!page || page.workspaceId !== context.workspaceId) {
      this.logger.warn(`Page not found: ${context.pageId}`);
      throw new NotFoundException('Page not found');
    }

    const policy = await this.spacePolicy.resolve(
      context.workspaceId,
      page.spaceId,
    );
    const assurance = policy
      ? this.spacePolicy.evaluateAuthentication(policy.effective, session)
      : null;
    if (!assurance?.satisfied) {
      throw new UnauthorizedException('Additional authentication is required');
    }

    const access = await this.pageAccessService.getEffectiveAccess(page, user);
    if (!access.capabilities.canRead) {
      this.logger.warn(`User not authorized to access page: ${context.pageId}`);
      throw new UnauthorizedException();
    }

    let canWrite = access.capabilities.canWrite;
    if (canWrite && page.templateKind) {
      try {
        await this.pageTemplatePolicy.assertAction(
          page.workspaceId,
          page.spaceId,
          user.id,
          'manage_template',
        );
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
        canWrite = false;
      }
    }

    return { user, canWrite };
  }
}
