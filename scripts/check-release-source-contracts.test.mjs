import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  validateReleaseSourceContracts,
} from "./check-release-source-contracts.mjs";

const sources = {
  tags: await readFile("packages/editor-ext/src/lib/tag/utils.ts", "utf8"),
  search: await readFile(
    "apps/server/src/core/search/dto/search.dto.ts",
    "utf8",
  ),
  ragContract: await readFile("packages/api-contract/src/rag.ts", "utf8"),
  ragSync: await readFile(
    "apps/server/src/core/rag-sync/integration/rag-sync-source.service.ts",
    "utf8",
  ),
  archiveContract: await readFile(
    "packages/api-contract/src/docmost-archive.ts",
    "utf8",
  ),
  knowledgeMigration: await readFile(
    "apps/server/src/database/migrations/20260820T130000-knowledge-projection-dictionary-search.ts",
    "utf8",
  ),
  searchMigration: await readFile(
    "apps/server/src/database/migrations/20260820T140000-search-dictionary-database-projection.ts",
    "utf8",
  ),
};

test("accepts the checked-in release source contracts", () => {
  assert.deepEqual(validateReleaseSourceContracts(sources), []);
});

test("rejects unsupported knowledge projection versions", () => {
  for (const version of [1, 3]) {
    const errors = validateReleaseSourceContracts({
      ...sources,
      ragContract: sources.ragContract.replace(
        "RAG_KNOWLEDGE_PROJECTION_VERSION = 2 as const",
        `RAG_KNOWLEDGE_PROJECTION_VERSION = ${version} as const`,
      ),
    });
    assert.ok(errors.includes("RAG knowledge projection version must remain 2"));
  }
});

test("rejects source drift in release-specific capabilities", () => {
  const errors = validateReleaseSourceContracts({
    ...sources,
    ragSync: sources.ragSync.replace(
      "sourceType: 'dictionary_term'",
      "sourceType: 'removed_dictionary_term'",
    ),
    knowledgeMigration: `${sources.knowledgeMigration}\nCREATE INDEX stale_index;`,
  });
  assert.ok(errors.includes("RAG Sync must project dictionary_term sources"));
  assert.ok(
    errors.includes("the 130000 knowledge migration must not create indexes"),
  );
});
