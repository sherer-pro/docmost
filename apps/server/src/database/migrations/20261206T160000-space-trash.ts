import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  // Associate legacy uploaded logos when exactly one space references the file.
  await sql`
    update attachments as attachment
    set space_id = space.id
    from spaces as space
    where attachment.type = 'space-icon'
      and attachment.space_id is null
      and attachment.workspace_id = space.workspace_id
      and attachment.file_path = space.workspace_id::text || '/space-logos/' || space.logo
      and not exists (
        select 1 from spaces as other
        where other.workspace_id = space.workspace_id
          and other.logo = space.logo
          and other.id <> space.id
      )
  `.execute(db);
  // Give existing tombstones a full retention window before the first sweep.
  await sql`
    update spaces
    set deleted_at = greatest(deleted_at, statement_timestamp())
    where deleted_at is not null
  `.execute(db);
  await db.schema
    .createIndex('idx_spaces_trash')
    .on('spaces')
    .columns(['deleted_at', 'id'])
    .where(sql.ref('deleted_at'), 'is not', null)
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  const entry = await db
    .selectFrom('spaces')
    .select('id')
    .where('deleted_at', 'is not', null)
    .executeTakeFirst();
  if (entry) {
    throw new Error('Empty space trash before rolling back its access rules');
  }
  await db.schema.dropIndex('idx_spaces_trash').execute();
}
