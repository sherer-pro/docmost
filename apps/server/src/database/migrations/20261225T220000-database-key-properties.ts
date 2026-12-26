import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .alterTable('databases')
    .addColumn('key_property_ids', sql`uuid[]`)
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema
    .alterTable('databases')
    .dropColumn('key_property_ids')
    .execute();
}
