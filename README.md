## Built-in administrator and operator guide

The `/settings/ai/guide` route provides practical guidance for AI, RAG, and
MCP. With no hash it opens a compact overview. Wide screens use sticky grouped
navigation, narrow screens use a selector, and only one scenario is visible at
a time. Stable deep links use `#assistant`, `#retrieval`, `#rag-api`,
`#rag-sync`, `#inbound-mcp`, `#outbound-mcp`, `#security`, and
`#troubleshooting`; Back and Next move through the same panels.

Each scenario exposes its purpose, owner, prerequisites, expected result, setup
steps, success signal, and safe rollback. Routes and environment variables stay
in expandable technical details. Security starts with four key rules and can
reveal the credential matrix. Troubleshooting is grouped by access, limits and
dependencies, RAG Sync, and MCP.

Three localized vertical Mermaid diagrams show path selection, the three ways
to work with an external index, and both MCP directions. SVG output is
sanitized, fullscreen access works from the keyboard, and every diagram has a
collapsed text alternative.

The guide keeps the operational boundaries explicit: query-time retrieval
queries an external index; `/api/rag/*` is a read-only export surface that can
return protected attachment streams after reauthorization; built-in RAG Sync
writes to Open WebUI through internal services and does not call the public RAG
API. Inbound `/mcp` returns attachment metadata; separately authorized tools can read extracted text and original files in bounded chunks.
Contextual links lead back to the guide from API keys and, for workspace
administrators, from space settings.

The strict `check:ai-docs` gate couples changes in production AI/RAG/RAG
Sync/MCP/API-key logic, shared contracts, migrations, and environment contracts
to the canonical document, structured UI content, contract version, and all
twelve locales. Locally the gate remains useful without Git history by checking
routes, flags, anchors, the localization manifest, and version equality.

> [!NOTE]
> This is a custom fork of Docmost that I created to simplify team collaboration and better structure the knowledge base. My goal was to make the system more predictable, secure, and practical for real-world use — without unnecessary complexity and with the ability to evolve faster using AI agents. I have great respect for the Docmost team and the work they’ve done. However, their focus on releasing features primarily for commercial use does not resonate with me, so I decided to develop my own fork — with an emphasis on openness, practicality, and independence.

---

# Docmost

Open-source collaborative wiki and documentation software.

- [Website](https://docmost.com)
- [Documentation](https://docmost.com/docs)
- [Twitter](https://twitter.com/DocmostHQ)

## Getting started

The upstream [Docmost documentation](https://docmost.com/docs) remains the
product baseline. This fork's local files are authoritative for its added
AI/RAG/MCP behavior and deployment variables.

Host development:

```bash
cp .env.example .env
# Set APP_SECRET, COLLAB_INTERNAL_SECRET, DATABASE_URL, and REDIS_URL in .env.
corepack pnpm install --frozen-lockfile
corepack pnpm dev
```

Local/development Docker Compose:

```bash
cp .env.compose.example .env
# Replace both REPLACE_WITH_LONG_SECRET values and STRONG_DB_PASSWORD in .env.
docker compose up -d --build
```

Do not use the local Compose file as a production deployment definition. Follow
the [production deployment guide](./docs/DEPLOYMENT.md) for prerequisites,
immutable image selection, host configuration, external volumes and ingress,
clean installation, health verification, upgrades, and rollback. Production
uses the separate [`compose.production.yml`](./compose.production.yml), the
optional repository-owned [`compose.typesense.yml`](./compose.typesense.yml), the
[`env` template](./.env.production.example), immutable application and
PostgreSQL image digests, external database/file volumes, an external one-shot
schema migration, and fail-closed startup checks.

Follow the
[PostgreSQL production migration runbook](./apps/server/docs/postgresql-production-migration.md)
before any production database migration or PostgreSQL runtime change.

For coordinated application backups and restore rehearsals, including the
legacy archive boundary and separate-secret requirement, follow the
[backup and restore runbook](./docs/BACKUP_AND_RESTORE.md). The short commands
are `corepack pnpm backup -- create|verify|restore`. Production uses ordered
repeatable env/Compose inputs and explicit deployment state. Its restore uses
fresh candidate volumes, retains the originals, and leaves writers stopped for
application acceptance. Redis starts empty; partially restored candidates are
not reused.

The [operations index](./docs/OPERATIONS.md) links the supported deployment,
backup, database migration, and search procedures.

Typesense is a rebuildable projection and is not part of the required archive.
Production deployments that enable it must include the checked-in hardened
overlay and rebuild it after restore using the [search runbook](./docs/SEARCH.md).

`pnpm dev` starts the frontend, API, and collaboration process separately.
`COLLAB_URL` is the browser-visible collaboration origin, while
`COLLAB_INTERNAL_URL` is the server-to-server origin. There is no supported
fallback that hosts `/collab` on the API process.

The local Compose topology fixes `COLLAB_INTERNAL_URL` to
`http://collab:3001` and starts the API only after the collaboration health
check passes. A host-development `.env` may therefore keep
`COLLAB_INTERNAL_URL=http://localhost:3001` without redirecting traffic inside
the API container. Custom container topologies should override the service
environment in a non-versioned `docker-compose.override.yml`.

Compose starts independently supervised API and dedicated collaboration child
processes from the same application image. Readiness remains `/api/health`,
while the supervisors use `/api/health/live`. `APP_SECRET` and the independent `COLLAB_INTERNAL_SECRET`
from `.env` are mounted as Docker
secrets and are not copied into container configuration metadata. Optional
credential secrets are defined but not granted by the base stack, so disabled
S3, SMTP, Postmark, Typesense, and Web Push integrations do not require dummy
values.

When an optional integration is enabled, grant only its secret to both
application services from a non-versioned `docker-compose.override.yml`. For
example, Typesense uses the existing `TYPESENSE_API_KEY` value from `.env`:

```yaml
services:
  docmost:
    environment:
      TYPESENSE_API_KEY_FILE: /run/secrets/docmost_typesense_api_key
    secrets:
      - docmost_typesense_api_key
  collab:
    environment:
      TYPESENSE_API_KEY_FILE: /run/secrets/docmost_typesense_api_key
    secrets:
      - docmost_typesense_api_key
```

The required application secret names are `docmost_app_secret` and
`docmost_collab_internal_secret`. The available optional secret names are
`docmost_aws_s3_secret_access_key`, `docmost_smtp_password`,
`docmost_postmark_token`, `docmost_typesense_api_key`, and
`docmost_web_push_vapid_private_key`. Granting a secret with an unset source is
a Compose error, and an empty or unreadable mounted secret is a startup error.

For the Ubuntu layout where `/opt/edge-proxy` already owns the external
`edge` network, set `EDGE_NETWORK_NAME=edge` and
`EDGE_NETWORK_EXTERNAL=true` in `/opt/docmost/.env`. The proxy and Drawio
Compose files do not need changes. Local Compose keeps the defaults and creates
its own `docmost_edge` network.

Open WebUI synchronization runs inside the main Docmost process. Enable the
deployment boundary and approve the exact Open WebUI origin in the same root
`.env` used by Docmost:

```dotenv
RAG_SYNC_ENABLED=true
RAG_SYNC_ALLOWED_ORIGINS=https://open-webui.example.com
```

Then configure the pre-created Knowledge Base and its writer API key in each
space's AI settings. Writer credentials are encrypted in PostgreSQL and are not
placed in Compose or Docker metadata. Query-time retrieval remains a separate
per-space setting with its own credential. One Knowledge Base can be claimed by
only one space. A normal disable drains Docmost-managed files and keeps the
configured target reserved for that space; force disable is available when the
remote service is unavailable.

The ordinary `docker compose up -d --build` command starts the complete local
stack. The collaboration process uses the same image and compiled server
artifact. There is no `rag-sync` profile, service, or second image. Redis is
shared with the backend through a versioned `RAG_SYNC_REDIS_PREFIX` namespace.

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for system boundaries,
[`docs/AI_ASSISTANT_AND_RAG.md`](./docs/AI_ASSISTANT_AND_RAG.md) for the
canonical AI/RAG/MCP architecture and recovery guide,
[`docs/AI_INTEGRATION.md`](./docs/AI_INTEGRATION.md) for operator setup, and
[`docs/RAG_API.md`](./docs/RAG_API.md) for the external synchronization API.

## Features

- Real-time collaboration
- Diagrams (Draw.io, Excalidraw and Mermaid)
- Spaces
- Permissions management
- Groups
- Comments
- Page history
- Search
- File attachments
- Embeds (Airtable, Loom, Miro and more)
- Translations (10+ languages)

### Screenshots

<p>
<img alt="home" src="https://docmost.com/screenshots/home.png" width="70%">
<img alt="editor" src="https://docmost.com/screenshots/editor.png" width="70%">
</p>

### License

This repository is licensed under the open-source AGPL 3.0 license.

### Contributing

See the [development documentation](https://docmost.com/docs/self-hosting/development)

## Test toolchain version matrix

Validated backend coverage stack (Node 22) used in this repository:

| Component        | Version | Notes                                                             |
| ---------------- | ------- | ----------------------------------------------------------------- |
| Node.js          | 22.x    | Runtime baseline for local/dev and container builds.              |
| Jest             | 30.2.0  | Main test runner for backend unit/integration tests.              |
| ts-jest          | 29.4.6  | Single TypeScript transformer for backend Jest config.            |
| babel-jest       | 30.2.0  | Version pinned at workspace level to avoid accidental mismatches. |
| test-exclude     | 6.0.0   | Coverage include/exclude helper used in Jest/Istanbul ecosystem.  |
| coverageProvider | v8      | Native Node V8 coverage provider (no Babel Istanbul transform).   |

Backend smoke command for early coverage regressions:

```bash
pnpm --filter ./apps/server test:cov:smoke
```

## Local quality-check checklist

Run these commands before opening a PR:

```bash
pnpm install --frozen-lockfile
pnpm verify:quick
```

Before release candidates or broad architecture changes, run:

```bash
pnpm verify:full
```

For a release candidate, run the complete release contract against the
documented production-like PostgreSQL, Redis, API, and collaboration runtime:

```bash
pnpm check:release-version
pnpm check:release-source-contracts
pnpm verify:release
```

The version gate requires matching root, client, and server package versions,
runtime-derived MCP versions, and an exact `v${package.version}` release tag.
The release source-contract gate validates built-in tags, knowledge projection,
RAG Sync dictionary sources, portable settings, and migration ordering.
`verify:release` also opens the administrator guide in both languages through
the production-like AI browser acceptance suite.
For the current candidate the only accepted release tag is `v1.5.0`. Follow the
[v1.5.0 upgrade and rollback notes](./apps/server/docs/release-notes/v1.5.0.md)
before deployment.

For backend changes:

```bash
pnpm --filter ./apps/server lint
pnpm --filter ./apps/server test
pnpm --filter ./apps/server test:alias:smoke
```

For frontend changes:

```bash
pnpm --filter ./apps/client lint
pnpm --filter ./apps/client test
```

For comment-language validation (required):

```bash
pnpm check:comments:en
```

Runtime/tooling baseline used in this repository:

- Node.js 22.x
- pnpm 10.4.0

## Thanks

Special thanks to;

<img width="100" alt="Crowdin" src="https://github.com/user-attachments/assets/a6c3d352-e41b-448d-b6cd-3fbca3109f07" />

[Crowdin](https://crowdin.com/) for providing access to their localization platform.

<img width="48" alt="Algolia-mark-square-white" src="https://github.com/user-attachments/assets/6ccad04a-9589-4965-b6a1-d5cb1f4f9e94" />

[Algolia](https://www.algolia.com/) for providing full-text search to the docs.

## Local results and graphs

Reports, captures, and run results stay in
local ignored directories. Do not add them to Git, including with `git add -f`.
Source files, required test fixtures, and reference data remain in Git.
After cloning, generate the graph with the standard project command before
using it; a graph preserved in Git history is not required.
