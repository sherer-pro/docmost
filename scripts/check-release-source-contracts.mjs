import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeLineEndings } from "./text-normalization.mjs";

const root = process.cwd();
const SOURCE_PATHS = {
  tags: "packages/editor-ext/src/lib/tag/utils.ts",
  search: "apps/server/src/core/search/dto/search.dto.ts",
  ragContract: "packages/api-contract/src/rag.ts",
  ragSync: "apps/server/src/core/rag-sync/integration/rag-sync-source.service.ts",
  archiveContract: "packages/api-contract/src/docmost-archive.ts",
  knowledgeMigration:
    "apps/server/src/database/migrations/20260820T130000-knowledge-projection-dictionary-search.ts",
  searchMigration:
    "apps/server/src/database/migrations/20260820T140000-search-dictionary-database-projection.ts",
};
const EXPECTED_BUILT_IN_TAGS = [
  "tbd",
  "todo",
  "done",
  "core",
  "future",
  "pilot",
];

export function validateReleaseSourceContracts(sources) {
  const issues = [];
  const tagValues = [
    ...sources.tags.matchAll(/\bvalue:\s*'([^']+)'/gu),
  ].map((match) => match[1]);

  if (JSON.stringify(tagValues) !== JSON.stringify(EXPECTED_BUILT_IN_TAGS)) {
    issues.push(
      `built-in tag values must be ${EXPECTED_BUILT_IN_TAGS.join(", ")}`,
    );
  }
  if (
    !sources.search.includes("BUILT_IN_SEARCH_TAGS = builtInTagValues")
  ) {
    issues.push("search filters must use every built-in tag value");
  }
  if (
    !sources.ragContract.includes(
      "RAG_KNOWLEDGE_PROJECTION_VERSION = 2 as const",
    )
  ) {
    issues.push("RAG knowledge projection version must remain 2");
  }
  if (!sources.ragContract.includes('| "dictionary_term"')) {
    issues.push("RAG source contract must include dictionary_term");
  }
  if (!sources.ragSync.includes("sourceType: 'dictionary_term'")) {
    issues.push("RAG Sync must project dictionary_term sources");
  }
  if (
    !/tags\?:\s*\{\s*disabled\?:\s*string\[\]\s*\}/u.test(
      sources.archiveContract,
    )
  ) {
    issues.push("portable space settings must include disabled tags");
  }
  if (/\bCREATE\s+(?:UNIQUE\s+)?INDEX\b/iu.test(sources.knowledgeMigration)) {
    issues.push("the 130000 knowledge migration must not create indexes");
  }
  if (
    !sources.knowledgeMigration.includes(
      "ai_message_sources_source_type_check",
    ) || !sources.knowledgeMigration.includes("dictionary_term")
  ) {
    issues.push(
      "the 130000 knowledge migration must extend the AI source constraint",
    );
  }

  const dictionaryIndexes = [
    ["idx_dictionary_terms_term_trgm", "LOWER(f_unaccent(term))"],
    [
      "idx_dictionary_terms_definition_trgm",
      "LOWER(f_unaccent(definition_markdown))",
    ],
    [
      "idx_dictionary_term_aliases_normalized_trgm",
      "LOWER(f_unaccent(normalized_alias))",
    ],
  ];
  for (const [indexName, expression] of dictionaryIndexes) {
    if (
      !sources.searchMigration.includes(indexName) ||
      !sources.searchMigration.includes(expression)
    ) {
      issues.push(
        `the 140000 search migration must define ${indexName} with ${expression}`,
      );
    }
  }

  return issues;
}

async function main() {
  const sources = Object.fromEntries(
    await Promise.all(
      Object.entries(SOURCE_PATHS).map(async ([name, sourcePath]) => [
        name,
        normalizeLineEndings(
          await readFile(path.join(root, sourcePath), "utf8"),
        ),
      ]),
    ),
  );
  const issues = validateReleaseSourceContracts(sources);
  if (issues.length > 0) {
    throw new Error(issues.join("\n"));
  }
  console.log("Release source contracts are current.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
