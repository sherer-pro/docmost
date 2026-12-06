import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { KyselyTransaction } from '../../types/kysely.types';
import type { Page } from '../../types/entity.types';

// Serialize legacy SVG overwrites with the existing MCP source check. This
// lock does not block the collaboration transaction from sealing the row.
export async function lockDiagramSource(
  trx: KyselyTransaction,
  attachmentId: string,
) {
  await sql`select pg_advisory_xact_lock(hashtextextended(${attachmentId.toLowerCase()}, 66721))`.execute(
    trx,
  );
}

export type DiagramVersionAttachment = {
  id: string;
  creatorId: string;
  updatedAt: Date;
};

@Injectable()
export class DiagramVersionsRepo {
  findPageFile(
    trx: KyselyTransaction,
    page: Page,
    id: string,
    extensions: string[],
  ) {
    return trx
      .selectFrom('attachments')
      .selectAll()
      .where('id', '=', id)
      .where('pageId', '=', page.id)
      .where('spaceId', '=', page.spaceId)
      .where('workspaceId', '=', page.workspaceId)
      .where('type', '=', 'file')
      .where('fileExt', 'in', extensions)
      .where('deletedAt', 'is', null)
      .forUpdate()
      .executeTakeFirst();
  }

  async record(
    trx: KyselyTransaction,
    pageId: string,
    nodeId: string,
    attachment: DiagramVersionAttachment,
  ) {
    await trx
      .updateTable('attachments')
      .set({ diagramState: 'immutable' })
      .where('id', '=', attachment.id)
      .where('diagramState', 'is distinct from', 'immutable')
      .execute();
    await trx
      .insertInto('diagramVersions')
      .values({
        pageId,
        nodeId,
        attachmentId: attachment.id,
        createdAt: attachment.updatedAt,
        authorId: attachment.creatorId,
      })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
  }
}
