import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .alterTable('attachments')
    .addColumn('diagram_state', 'text', (col) =>
      col.check(sql`diagram_state in ('staged', 'immutable')`),
    )
    .execute();
  await db.schema
    .createTable('diagram_versions')
    .addColumn('page_id', 'uuid', (col) =>
      col.notNull().references('pages.id').onDelete('cascade'),
    )
    .addColumn('node_id', 'text', (col) => col.notNull())
    .addColumn('attachment_id', 'uuid', (col) =>
      col.notNull().references('attachments.id').onDelete('cascade'),
    )
    .addColumn('created_at', 'timestamptz', (col) => col.notNull())
    .addColumn('author_id', 'uuid', (col) =>
      col.references('users.id').onDelete('set null'),
    )
    .addPrimaryKeyConstraint('diagram_versions_pkey', [
      'page_id',
      'node_id',
      'attachment_id',
    ])
    .execute();
  await db.schema
    .createIndex('diagram_versions_attachment_idx')
    .on('diagram_versions')
    .column('attachment_id')
    .execute();
  await db.schema
    .createIndex('diagram_versions_node_date_idx')
    .on('diagram_versions')
    .columns(['page_id', 'node_id', 'created_at', 'attachment_id'])
    .execute();
  await sql`create index diagram_attachments_retention_idx on attachments (created_at, id) where diagram_state is not null`.execute(
    db,
  );
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('diagram_versions').execute();
  await db.schema.dropIndex('diagram_attachments_retention_idx').execute();
  await db.schema
    .alterTable('attachments')
    .dropColumn('diagram_state')
    .execute();
}
