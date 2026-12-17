import { Injectable } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB, KyselyTransaction } from '@docmost/db/types/kysely.types';
import { dbOrTx } from '@docmost/db/utils';
import { anyUuid } from '@docmost/db/utils/bulk-query';
import { lockDiagramSource } from './diagram-versions.repo';
import {
  Attachment,
  InsertableAttachment,
  UpdatableAttachment,
} from '@docmost/db/types/entity.types';

@Injectable()
export class AttachmentRepo {
  constructor(@InjectKysely() private readonly db: KyselyDB) {}

  private baseFields: Array<keyof Attachment> = [
    'id',
    'fileName',
    'filePath',
    'fileSize',
    'fileExt',
    'mimeType',
    'type',
    'creatorId',
    'pageId',
    'spaceId',
    'workspaceId',
    'textContent',
    'createdAt',
    'updatedAt',
    'deletedAt',
  ];

  async findById(
    attachmentId: string,
    opts?: {
      trx?: KyselyTransaction;
    },
  ): Promise<Attachment> {
    const db = dbOrTx(this.db, opts?.trx);

    return db
      .selectFrom('attachments')
      .select(this.baseFields)
      .where('id', '=', attachmentId)
      .where('diagramState', 'is distinct from', 'staged')
      .executeTakeFirst();
  }

  async findByIds(
    attachmentIds: string[],
    opts?: {
      trx?: KyselyTransaction;
    },
  ): Promise<Attachment[]> {
    if (attachmentIds.length === 0) {
      return [];
    }

    const db = dbOrTx(this.db, opts?.trx);

    return db
      .selectFrom('attachments')
      .select(this.baseFields)
      .where('id', 'in', attachmentIds)
      .execute();
  }

  async findActiveByIds(
    attachmentIds: string[],
    workspaceId: string,
    opts?: {
      trx?: KyselyTransaction;
    },
  ): Promise<Attachment[]> {
    if (attachmentIds.length === 0) {
      return [];
    }

    return dbOrTx(this.db, opts?.trx)
      .selectFrom('attachments')
      .select(this.baseFields)
      .where('id', '=', anyUuid(attachmentIds))
      .where('workspaceId', '=', workspaceId)
      .where('deletedAt', 'is', null)
      .execute();
  }

  async insertAttachment(
    insertableAttachment: InsertableAttachment,
    trx?: KyselyTransaction,
  ): Promise<Attachment> {
    const db = dbOrTx(this.db, trx);

    return db
      .insertInto('attachments')
      .values(insertableAttachment)
      .returning(this.baseFields)
      .executeTakeFirst();
  }

  async findBySpaceId(
    spaceId: string,
    opts?: {
      trx?: KyselyTransaction;
    },
  ): Promise<Attachment[]> {
    const db = dbOrTx(this.db, opts?.trx);

    return db
      .selectFrom('attachments')
      .select(this.baseFields)
      .where('spaceId', '=', spaceId)
      .execute();
  }

  updateAttachmentsByPageId(
    updatableAttachment: UpdatableAttachment,
    pageIds: string[],
    trx?: KyselyTransaction,
  ) {
    return dbOrTx(this.db, trx)
      .updateTable('attachments')
      .set(updatableAttachment)
      .where('pageId', 'in', pageIds)
      .returning(this.baseFields)
      .executeTakeFirst();
  }

  async updateAttachment(
    updatableAttachment: UpdatableAttachment,
    attachmentId: string,
    expected: Pick<Attachment, 'filePath' | 'pageId' | 'spaceId' | 'workspaceId'>,
  ): Promise<Attachment | undefined> {
    return this.db.transaction().execute(async (trx) => {
      await lockDiagramSource(trx, attachmentId);
      // Wait for concurrent foreign-key pins before taking the snapshot used
      // to check them. New pins must wait until the swap has committed.
      const source = await trx
        .selectFrom('attachments')
        .select('id')
        .where('id', '=', attachmentId)
        .forUpdate()
        .executeTakeFirst();
      if (!source) return undefined;

      return trx
        .updateTable('attachments')
        .set(updatableAttachment)
        .where('id', '=', attachmentId)
        .where('diagramState', 'is', null)
        .where('filePath', '=', expected.filePath)
        .where('pageId', '=', expected.pageId)
        .where('spaceId', '=', expected.spaceId)
        .where('workspaceId', '=', expected.workspaceId)
        .where('deletedAt', 'is', null)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('pageDuplicateAttachmentPins')
                .select('sourceAttachmentId')
                .where('sourceAttachmentId', '=', attachmentId),
            ),
          ),
        )
        .returning(this.baseFields)
        .executeTakeFirst();
    });
  }

  async deleteAttachmentById(attachmentId: string): Promise<void> {
    await this.db
      .deleteFrom('attachments')
      .where('id', '=', attachmentId)
      .executeTakeFirst();
  }

  async deleteAttachmentByFilePath(attachmentFilePath: string): Promise<void> {
    await this.db
      .deleteFrom('attachments')
      .where('filePath', '=', attachmentFilePath)
      .executeTakeFirst();
  }
}
