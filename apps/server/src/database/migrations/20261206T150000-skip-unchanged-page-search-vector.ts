import { type Kysely, sql } from 'kysely';

const indexedTextLength = sql.lit(1_000_000);
const newIndexedText = sql`
  substring(coalesce(NEW.text_content, '') FROM 1 FOR ${indexedTextLength})
`;

async function setPageVectorTrigger(db: Kysely<any>, skipUnchanged: boolean) {
  // A text with at most this many bytes fits in the character limit.
  const unchangedGuard = skipUnchanged
    ? sql`
      IF TG_OP = 'UPDATE' THEN
        IF coalesce(NEW.title, '') = coalesce(OLD.title, '')
          AND (CASE
            WHEN greatest(octet_length(NEW.text_content), octet_length(OLD.text_content))
              > ${indexedTextLength}
            THEN ${newIndexedText} = substring(
              coalesce(OLD.text_content, '') FROM 1 FOR ${indexedTextLength}
            )
            ELSE coalesce(NEW.text_content, '') = coalesce(OLD.text_content, '')
          END)
        THEN
          NEW.tsv := OLD.tsv;
          RETURN NEW;
        END IF;
      END IF;
    `
    : sql``;

  await sql`
    CREATE OR REPLACE FUNCTION pages_tsvector_trigger()
    RETURNS trigger AS $$
    BEGIN
      ${unchangedGuard}
      NEW.tsv :=
        setweight(
          to_tsvector(
            'english',
            f_unaccent(translate(coalesce(NEW.title, ''), '«»', '  '))
          ),
          'A'
        ) ||
        setweight(
          to_tsvector(
            'english',
            f_unaccent(translate(${newIndexedText}, '«»', '  '))
          ),
          'B'
        );
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
  `.execute(db);

  // Keep the vector derived even if a statement explicitly assigns tsv.
  const updateColumns = skipUnchanged
    ? sql`OF title, text_content, tsv`
    : sql``;
  await sql`
    CREATE OR REPLACE TRIGGER pages_tsvector_update
    BEFORE INSERT OR UPDATE ${updateColumns} ON pages
    FOR EACH ROW EXECUTE FUNCTION pages_tsvector_trigger()
  `.execute(db);
}

export async function up(db: Kysely<any>): Promise<void> {
  await setPageVectorTrigger(db, true);
}

export async function down(db: Kysely<any>): Promise<void> {
  await setPageVectorTrigger(db, false);
}
