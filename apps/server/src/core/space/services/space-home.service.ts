import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { sql } from 'kysely';
import { User } from '@docmost/db/types/entity.types';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { PageAccessService } from '../../page-access/page-access.service';
import { ReadPageListDto } from '../dto/space-home.dto';

@Injectable()
export class SpaceHomeService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly pageAccess: PageAccessService,
  ) {}

  private activePages(workspaceId: string, db = this.db) {
    return db
      .selectFrom('pages')
      .innerJoin('spaces', 'spaces.id', 'pages.spaceId')
      .where('pages.workspaceId', '=', workspaceId)
      .where('spaces.workspaceId', '=', workspaceId)
      .where('spaces.deletedAt', 'is', null)
      .where('pages.deletedAt', 'is', null);
  }

  private ordinaryPages(workspaceId: string, spaceId: string, db = this.db) {
    return this.activePages(workspaceId, db)
      .where('pages.spaceId', '=', spaceId)
      .where('pages.templateKind', 'is', null)
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('databaseRows')
              .select('databaseRows.pageId')
              .whereRef('databaseRows.pageId', '=', 'pages.id'),
          ),
        ),
      )
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('databases')
              .select('databases.id')
              .whereRef('databases.pageId', '=', 'pages.id')
              .where('databases.deletedAt', 'is', null),
          ),
        ),
      );
  }

  private pageLinks(workspaceId: string, spaceId: string) {
    return this.ordinaryPages(workspaceId, spaceId).select([
      'pages.id',
      'pages.slugId',
      'pages.title',
    ]);
  }

  async resolveHome(user: User, spaceId: string) {
    const page = await this.pageLinks(user.workspaceId, spaceId)
      .innerJoin('spaceHomePages', (join) =>
        join
          .onRef('spaceHomePages.pageId', '=', 'pages.id')
          .onRef('spaceHomePages.spaceId', '=', 'pages.spaceId'),
      )
      .where('spaces.archivedAt', 'is', null)
      .select(['pages.spaceId', 'pages.workspaceId'])
      .executeTakeFirst();
    if (!page) return null;
    const { capabilities } = await this.pageAccess.getEffectiveAccess(
      page,
      user,
    );
    if (!capabilities.canRead) return null;
    const { id, slugId, title } = page;
    return { id, slugId, title };
  }

  async findCandidates(user: User, spaceId: string, query = '') {
    const readable = await this.pageAccess.getSidebarAccessSnapshot(
      user,
      spaceId,
    );
    const pattern = `%${query.trim().replace(/[\\%_]/g, '\\$&')}%`;

    return this.pageLinks(user.workspaceId, spaceId)
      .where('spaces.archivedAt', 'is', null)
      .where(
        'pages.id',
        '=',
        sql<string>`any(${[...readable.readablePageIds]}::uuid[])`,
      )
      .$if(query.trim().length > 0, (qb) =>
        qb.where(
          sql<boolean>`f_unaccent(coalesce(pages.title, '')) ilike f_unaccent(${pattern})`,
        ),
      )
      .orderBy(sql`lower(coalesce(pages.title, ''))`, 'asc')
      .orderBy('pages.id', 'asc')
      .limit(25)
      .execute();
  }

  async setHome(user: User, spaceId: string, pageId: string | null) {
    await this.db.transaction().execute(async (trx) => {
      const space = await trx
        .selectFrom('spaces')
        .select('id')
        .where('id', '=', spaceId)
        .where('workspaceId', '=', user.workspaceId)
        .where('deletedAt', 'is', null)
        .where('archivedAt', 'is', null)
        .forUpdate()
        .executeTakeFirst();
      if (!space) throw new NotFoundException('Space not found');

      if (pageId === null) {
        await trx
          .deleteFrom('spaceHomePages')
          .where('spaceId', '=', spaceId)
          .execute();
        return;
      }

      const page = await this.ordinaryPages(user.workspaceId, spaceId, trx)
        .select(['pages.id', 'pages.spaceId', 'pages.workspaceId'])
        .where('pages.id', '=', pageId)
        .forUpdate('pages')
        .executeTakeFirst();
      if (
        !page ||
        !(await this.pageAccess.getEffectiveAccess(page, user, { trx }))
          .capabilities.canRead
      ) {
        throw new BadRequestException('Invalid starting page');
      }
      await trx
        .insertInto('spaceHomePages')
        .values({ spaceId, pageId })
        .onConflict((conflict) =>
          conflict.column('spaceId').doUpdateSet({ pageId }),
        )
        .execute();
    });
    return this.resolveHome(user, spaceId);
  }

  async readPageList(user: User, pageId: string, dto: ReadPageListDto) {
    const source = await this.activePages(user.workspaceId)
      .select([
        'pages.id',
        'pages.workspaceId',
        'pages.spaceId',
        'spaces.slug as spaceSlug',
      ])
      .where('pages.id', '=', pageId)
      .executeTakeFirst();
    if (!source) throw new NotFoundException('Page not found');
    const { spaceId, spaceSlug } = source;
    const snapshot = await this.pageAccess.getSidebarAccessSnapshot(
      user,
      spaceId,
    );
    if (!snapshot.readablePageIds.has(source.id))
      throw new ForbiddenException();
    if (dto.kind === 'labels' && !dto.labelIds.length) {
      return { spaceId, spaceSlug, pages: [] };
    }

    const readableIds = [...snapshot.readablePageIds];
    const pageQuery = this.pageLinks(user.workspaceId, spaceId)
      .where('pages.id', '!=', source.id)
      .where('pages.id', '=', sql<string>`any(${readableIds}::uuid[])`)
      .where(({ exists, selectFrom }) =>
        exists(
          selectFrom('pages as source')
            .select('source.id')
            .where('source.id', '=', source.id)
            .whereRef('source.spaceId', '=', 'pages.spaceId')
            .where('source.deletedAt', 'is', null),
        ),
      )
      .$if(dto.kind === 'labels', (qb) =>
        qb.where(({ exists, selectFrom }) =>
          exists(
            selectFrom('pageLabels')
              .innerJoin('labels', 'labels.id', 'pageLabels.labelId')
              .select('pageLabels.pageId')
              .whereRef('pageLabels.pageId', '=', 'pages.id')
              .where('labels.id', 'in', dto.labelIds)
              .where('labels.spaceId', '=', spaceId)
              .where('labels.workspaceId', '=', user.workspaceId)
              .where('labels.type', '=', 'page'),
          ),
        ),
      )
      .orderBy('pages.updatedAt', 'desc')
      .orderBy('pages.id', 'asc')
      .limit(dto.limit)
      .execute();

    const selectedLabelsQuery =
      dto.kind === 'labels' && snapshot.writablePageIds.has(source.id)
        ? this.db
            .selectFrom('labels')
            .select(['id', 'name'])
            .where('id', 'in', dto.labelIds)
            .where('workspaceId', '=', user.workspaceId)
            .where('spaceId', '=', spaceId)
            .where('type', '=', 'page')
            .where(({ exists, selectFrom }) =>
              exists(
                selectFrom('pageLabels')
                  .innerJoin('pages', 'pages.id', 'pageLabels.pageId')
                  .select('pageLabels.pageId')
                  .whereRef('pageLabels.labelId', '=', 'labels.id')
                  .where('pages.spaceId', '=', spaceId)
                  .where('pages.deletedAt', 'is', null)
                  .where(
                    'pages.id',
                    '=',
                    sql<string>`any(${readableIds}::uuid[])`,
                  ),
              ),
            )
            .execute()
        : Promise.resolve([]);
    const [pages, selectedLabels] = await Promise.all([
      pageQuery,
      selectedLabelsQuery,
    ]);
    return { spaceId, spaceSlug, pages, selectedLabels };
  }
}
