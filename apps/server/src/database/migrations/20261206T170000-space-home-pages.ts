import { type Kysely } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('space_home_pages')
    .addColumn('space_id', 'uuid', (column) =>
      column.primaryKey().references('spaces.id').onDelete('cascade'),
    )
    .addColumn('page_id', 'uuid', (column) =>
      column.notNull().references('pages.id').onDelete('cascade'),
    )
    .execute();
  await db.schema
    .createIndex('space_home_pages_page_id_index')
    .on('space_home_pages')
    .column('page_id')
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('space_home_pages').execute();
}
