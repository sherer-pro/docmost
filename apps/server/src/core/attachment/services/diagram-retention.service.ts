import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { sql } from 'kysely';
import type { KyselyDB } from '../../../database/types/kysely.types';
import { SpaceRepo } from '../../../database/repos/space/space.repo';
import { QueueOutboxService } from '../../../integrations/queue/outbox/queue-outbox.service';

const expiredDiagram = sql<boolean>`(
  (file.diagram_state = 'staged' and file.created_at < now() - interval '1 day')
  or (file.diagram_state = 'immutable' and workspace.page_history_retention_days is not null
      and not exists (
        select 1 from diagram_versions version
        where version.attachment_id = file.id
          and version.created_at >= now() - (workspace.page_history_retention_days * interval '1 day')
      ))
)`;

// Match the existing attachment removal protection, including references from
// other pages, trashed pages, templates and database cells.
const diagramStillReferenced = sql<boolean>`(
  exists (select 1 from pages p where p.workspace_id = file.workspace_id
    and p.content::text ilike '%' || file.id::text || '%')
  or exists (select 1 from page_history h where h.workspace_id = file.workspace_id
    and (h.content::text ilike '%' || file.id::text || '%' or h.change_data::text ilike '%' || file.id::text || '%'))
  or exists (select 1 from page_template_revisions t where t.workspace_id = file.workspace_id
    and t.content::text ilike '%' || file.id::text || '%')
  or exists (select 1 from database_cells c where c.workspace_id = file.workspace_id
    and (c.attachment_id = file.id or c.value::text ilike '%' || file.id::text || '%'))
  or exists (select 1 from page_duplicate_attachment_pins pin where pin.source_attachment_id = file.id)
)`;

@Injectable()
export class DiagramRetentionService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(DiagramRetentionService.name);
  private running = false;
  private timer?: NodeJS.Timeout;
  private sweep?: Promise<void>;

  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly outbox: QueueOutboxService,
    private readonly spaces: SpaceRepo,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(
      () => {
        if (this.sweep) return;
        this.sweep = this.run()
          .catch(() => {
            this.logger.warn({ event: 'diagram_version_cleanup_failed' });
          })
          .finally(() => {
            this.sweep = undefined;
          });
      },
      60 * 60 * 1000,
    );
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.sweep;
  }

  async run() {
    if (this.running) return;
    this.running = true;
    let queued = false;
    try {
      const batch = await sql<{
        id: string;
        pageId: string;
        workspaceId: string;
        spaceId: string;
      }>`
        select file.id, file.page_id, file.workspace_id, file.space_id
        from attachments file
        join workspaces workspace on workspace.id = file.workspace_id
        join spaces space on space.id = file.space_id and space.deleted_at is null
        where file.diagram_state is not null and ${expiredDiagram} and not ${diagramStillReferenced}
        order by file.created_at, file.id limit 100
      `.execute(this.db);
      for (const candidate of batch.rows) {
        try {
          const removed = await this.db.transaction().execute(async (trx) => {
            // Space purge takes the space lock before removing any files.
            const space = await this.spaces.findById(
              candidate.spaceId,
              candidate.workspaceId,
              { trx, withLock: true },
            );
            if (!space) return false;
            await trx
              .selectFrom('pages')
              .select('id')
              .where('id', '=', candidate.pageId)
              .forUpdate()
              .executeTakeFirst();
            const file = await trx
              .selectFrom('attachments')
              .select('id')
              .where('id', '=', candidate.id)
              .forUpdate()
              .executeTakeFirst();
            if (!file) return false;
            const check = await sql<{ id: string }>`
              select file.id from attachments file join workspaces workspace on workspace.id = file.workspace_id
              where file.id = ${candidate.id} and ${expiredDiagram} and not ${diagramStillReferenced}
            `.execute(trx);
            if (!check.rows.length) return false;
            return this.outbox.enqueueAttachmentCleanup(
              candidate.id,
              candidate.workspaceId,
              trx,
            );
          });
          queued ||= removed;
        } catch (error) {
          const code =
            error && typeof error === 'object' && 'code' in error
              ? error.code
              : undefined;
          this.logger.warn({
            event: 'diagram_version_cleanup_item_failed',
            code:
              typeof code === 'string' && /^[A-Z0-9_]{1,48}$/.test(code)
                ? code
                : undefined,
          });
        }
      }
    } finally {
      this.running = false;
      if (queued) this.outbox.kick();
    }
  }
}
