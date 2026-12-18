# AGENTS.md — practical automation cheat sheet for `docmost`

> Goal: give an agent/developer the minimum context needed to **start executing tasks immediately without follow-up questions**. Only practical steps, verified against the current code and configs, are included below.

## 0) Quick repository profile

- Monorepo built with **pnpm workspaces** + **Nx**.
- Main applications:
  - `apps/server` — NestJS backend.
  - `apps/client` — Vite + React frontend.
  - `packages/editor-ext` — shared TypeScript package with editor extensions.
  - `packages/api-contract` — shared API-facing TypeScript contracts.
- Root package manager is pinned: `pnpm@10.4.0`.
- Root `package.json` `pnpm.overrides` and `pnpm.patchedDependencies` are the only dependency-resolution policy. `pnpm-workspace.yaml` only declares workspace package globs.
- Root composite scripts call `corepack pnpm` internally, so `corepack pnpm verify:full` works even when a global `pnpm` shim is not on `PATH`.
- The production image uses the pinned `node:22.23.5-trixie-slim` base.

---

## 1) Code navigation

### Entry points

- Local fullstack development: `pnpm dev` (frontend + API + dedicated collaboration process in parallel).
- Backend dev: `pnpm server:dev`.
- Frontend dev: `pnpm client:dev`.
- Optional Open WebUI sync: enable `RAG_SYNC_ENABLED`, configure the writer allowlist in the root `.env`, and manage each space target/credential in the AI settings UI; the runtime starts with the main server.
- Production run for the built backend: `pnpm start` (root script → `apps/server start:prod`).
- Realtime collaboration server: `pnpm collab` / `pnpm collab:dev`; the API never hosts `/collab`.
- Email templates preview (backend): `pnpm email:dev`.

### Where things are located

- `apps/server/src` — main backend code.
- `apps/server/src/core/rag-sync` — optional built-in per-space Open WebUI Knowledge synchronizer with PostgreSQL configuration and Redis-fenced runtime state.
- `apps/server/src/app.module.ts` — backend module wiring, global CSRF guard, static/client serving, Redis, queue, import/export, and security.
- `apps/server/src/core/api-key` — workspace API key management used by RAG integrations.
- `apps/server/src/core/ai` — per-space AI configuration, persistent private chat, async generation, chat files, and optional external retrieval.
- `apps/server/src/core/ai/services/ai-database-result.service.ts` — JWT-only private database-result receipts and current row reads with frozen conditions, schema checks, live capability/ACL/AI policy and final source revalidation. The client readers are `features/ai/components/ai-database-results.tsx` and `features/ai/pages/ai-database-results-page.tsx`; they use a separate read-only query cache.
- `apps/server/src/core/database` — Notion-like database API, rows/properties/views, conversion, markdown/export support.
- `apps/server/src/core/dictionary` — space-scoped dictionary API and services.
- `apps/server/src/core/favorite` — page/space favorites API.
- `apps/server/src/core/label` — labels and page-label assignment API.
- `apps/server/src/core/mfa` — TOTP MFA API and login challenge support.
- `apps/server/src/core/notification` and `apps/server/src/core/push` — in-app, email, and Web Push notification flows.
- `apps/server/src/core/page-access` — page ACL and effective access resolution.
- `apps/server/src/core/page/transclusion` — synced blocks backend, lookup, references, and unsync logic.
- `apps/server/src/core/presence` — Redis-backed live member presence for active sessions and current page/space locations.
- `apps/server/src/core/rag` — API-key-only RAG export and sync API.
- `apps/server/src/core/mcp` — stateless MCP Streamable HTTP, shared reads and preview-bound API-key writes with durable receipts.
- `apps/server/src/core/ai/tools/ai-tool-read-pagination.ts` owns bounded, version-bound Unicode/collection continuations. `ai-attachment-read.service.ts` exposes separately authorized extracted text and 16 KiB original-file chunks through MCP-only tools; storage drivers enforce version-conditional bounded reads.
- `apps/server/src/core/mcp/oauth` — opt-in user OAuth for inbound MCP: PKCE, exact resource binding, one-space consent and session-bound grants. `/settings/account/connections` lists and revokes personal grants. Discovery and token responses are raw protocol JSON; keep `SkipTransform` on each protocol method.
- `apps/server/src/core/session` — user session API and active session revocation.
- `apps/server/src/core/sso` — core OIDC, SAML, and LDAP provider management and authentication.
- `apps/server/src/collaboration` and `apps/server/src/ws` — collaboration server, Yjs helpers, Socket.IO relay, and presence events.
- `apps/server/src/integrations/{import,export,static,security}` — import/export jobs, static frontend serving, and security/version/robots helpers.
- `ARCHITECTURE.md` — high-level repository architecture and verification map.
- `docs/OPERATIONS.md` — navigation to supported application runbooks. `docs/operations/{STATE,HISTORY}.md` retain inbound links to deployment-state procedures and archived sources; they do not define a separate registry.
- `docs/verification/docmost-native-backup-2026-11-17.md` — installed native scheduled producer, real isolated data/application recovery, retained assets and remaining acceptance boundaries.
- `docs/BACKUP_AND_RESTORE.md` — coordinated backups and recovery. Repeat `--env-file`/`--compose-file` in Compose order; production uses a separate `--state-file`. Its restore requires closed ingress, `--no-start --maintenance-confirmed`, and fresh candidate volumes; original volumes/state are retained and application acceptance remains explicit. Backup and migration CLIs share `<state-file>.operation.lock`.
- `docs/AI_ASSISTANT_AND_RAG.md` — current technical documentation for the core AI assistant, query-time retrieval, RAG sync API, Open WebUI integration, and their public contracts. The administrator-facing projection is `/settings/ai/guide`, implemented by `apps/client/src/features/ai/components/ai-admin-guide.tsx`; its structured scenarios and Mermaid sources live in `ai-admin-guide-content.ts`, while stable anchors, the explicit `ai.adminGuide.*` locale manifest, and shared version live in `ai-admin-guide-contract.json`. Whenever changing production AI/RAG/RAG Sync/MCP/API-key behavior, configuration, routes/contracts, limits, security boundaries, tools, recovery procedures, related migrations, shared API contracts, or environment contracts, update the canonical document, structured guide, contract version, and all 12 locales in the same change. CI passes `AI_GUIDE_BASE_SHA`/`AI_GUIDE_HEAD_SHA` to `check:ai-docs` with full checkout history so the strict diff gate can enforce the coupling; local runs without those variables still validate routes, flags, anchors, manifest coverage, localized field structure, and version equality.
- `docs/AI_INTEGRATION.md` — operator setup and troubleshooting guide; link to the canonical AI document instead of copying changing limits and recovery rules.
- `docs/RAG_API.md` and `docs/Docmost RAG API.postman_collection.json` — external RAG wire contract and executable examples; keep them aligned with the RAG controller, DTOs, and generated route inventory.
- `apps/server/docs/api-routing-conventions.md` — API routing policy, endpoint inventory, and RPC migration plan.
- `apps/server/docs/api-route-inventory.generated.md` — generated backend route inventory (`pnpm routes:inventory`).
- `apps/server/docs/security-regression-runbook.md` — security pre-release checks for GHSA regression classes.
- `apps/server/docs/queue-outbox-runbook.md` — transactional queue outbox lifecycle, privacy-safe monitoring, at-least-once semantics, and recovery procedures.
- `apps/server/docs/release-notes/security-ghsa-remediation-2026-03.md` — security advisory mapping and remediation notes.
- `apps/client/src` — main frontend code.
- `apps/client/src/lib/pwa/runtime-config.ts` — bounded, shared recovery for a failed `/window-config.js` load. Production `main.tsx` waits for valid runtime configuration before calling `App.tsx`'s `createAppRoutes()` and creating the router; startup retries resume on `online` or the retry button without reloading the document.
- `apps/client/src/features/dictionary` — dictionary page, term editor, matching/highlighting UI.
- `apps/client/src/features/session` — account active sessions UI.
- `apps/client/src/features/attachments/components` — authenticated page attachment gallery and sequential media preview; unused-file removal uses the transactional cleanup outbox and retains files referenced by history.
- `apps/server/src/core/integration-preview` and `apps/client/src/features/integration-preview` — disabled-by-default GitHub/GitLab/Figma metadata reads with personal encrypted credentials. `docs/INTEGRATION_PREVIEWS.md` defines URL-only shared nodes, per-viewer cache/ACL, the independent origin allowlist and test boundaries. `node apps/client/e2e/integration-previews/run.mjs` owns Vite on port 5205.
- `apps/client/src/features/presence` — authenticated Socket.IO presence heartbeat/reporting hooks.
- `apps/client/src/features/favorite` — favorite star/actions and favorite lists.
- `apps/client/src/features/transclusion` and `apps/client/src/features/editor/components/transclusion` — synced block lookup UI and editor node views.
- `apps/client/src/features/editor/components/tag` — inline TBD/TODO tag node view.
- `apps/client/src/features/editor/components/{footnote,tabs,presentation}` — shared document block readers, editing controls and read-only presentation. `docs/EDITOR_BLOCKS.md` defines persistence, search, evidence, direction and export behavior. The presentation's `DocumentReadOnlyContext` also prevents embedded database editing.
- `apps/client/src/features/editor/components/fixed-toolbar` — persistent editor toolbar shown when the user preference is enabled.
- `apps/client/src/features/editor/isolated-editor-scope.tsx` — `jotai-scope` boundaries for record title/body editors, local find, comments and history; user/session/query state remains shared.
- `apps/client/src/features/page/components/reading-time` — live page reading-time calculation, localized labels, and theme-aware indicator styling.
- `apps/client/src/features/space/components/custom-links` — admin-managed space sidebar custom links: curated Tabler icon registry, URL safety helper, and the settings UI.
- `apps/client/src/features/space/components/settings` — routed space administration, section forms, and the shared unsaved-change blocker. `/settings/spaces/:spaceSlug/:section?` defaults to `general`; the router uses `createBrowserRouter`/`RouterProvider`.
- `docs/SPACE_ADMINISTRATION.md` — administrative-list projection, atomic section updates, space-owned template policies, compatibility endpoints, and migration rollback boundaries.
- `docs/DOCX_EXPORT.md` — native Word page export, permitted snapshots, source revalidation, image/input limits and visual acceptance. Generate its synthetic fixture with `node apps/server/test/docx-export-fixture.mjs`; downloaded DOCX acceptance is included in the database live runner.
- Compose PDF export uses the network-isolated `pdf-renderer` service. The API submits approved job data over the read-only socket mount at `/run/docmost-pdf-client/renderer.sock`; the renderer needs the checked-in Chromium seccomp profile. Standalone installations run Chromium with its native sandbox.
- `apps/client/public/locales/*` — JSON translations.
- `apps/client/public/{manifest.json,sw.js,offline.html}` — PWA manifest, Service Worker, and static offline page; these user-facing strings are outside the i18next locale JSON pipeline.
- `apps/server/src/database` — migrations and DB tooling. The canonical [AI and RAG migration ledger](docs/AI_ASSISTANT_AND_RAG.md#ai-and-rag-migration-ledger) records the ordered AI/RAG schema changes, backfills, destructive `down` operations, and operational rollback switches.
- `apps/server/src/database/utils/database-{computed-value,resolved-cells}.ts` — the bounded row formula SQL compiler and computed/file projections shared by views, AI and RAG. `packages/api-contract/src/database-formula.ts` owns the versioned grammar, dependency checks and token-aware remapping. See `docs/DATABASE_TABLES.md` for property mutation contract 4 and downgrade guards.
- `apps/server/src/database/migrations/20260730T150000-remove-legacy-ee-imports-and-ai-search.ts` — removal of retired Confluence/DOCX import tasks, legacy AI search settings, embeddings, and queue data.
- `apps/server/src/database/migrations/20260730T160000-attachment-content-search-vector.ts` — PostgreSQL full-text indexing for attachment names and extracted PDF/DOCX content.
- `apps/server/src/database/migrations/20260730T170000-core-sso.ts` — core SSO login state and provider-group mapping schema. It resets existing `enforce_sso` values to `false`; configure `SSO_ALLOWED_ENDPOINTS`, verify a provider, and explicitly re-enable enforcement after upgrading.
- `apps/server/src/database/migrations/20260730T180000-remove-ee-license-column.ts` — removal of the obsolete workspace license key column.
- `apps/server/src/database/migrations/20260730T190000-remove-ee-billing.ts` — removal of the retired EE billing schema.
- `apps/server/src/cli` — console-only recovery and maintenance commands (`search:reindex`, `sso:disable-enforcement`). They talk to PostgreSQL/Redis directly and never start queue workers.
- `apps/server/src/database/migrations/20260730T200000-share-page-uniqueness.ts` — deterministic cleanup of duplicate page shares and database-enforced active-share uniqueness.
- `apps/server/src/database/migrations/20260805T120000-watcher-access-cleanup.ts` — removes watcher rows whose users no longer have direct or group-based membership in the watcher's space. Notification delivery still rechecks current page read access separately.
- `apps/server/src/database/migrations/20260805T130000-queue-outbox.ts` — durable transactional outbox for invitation email and page-duplication attachment side effects.
- `packages/editor-ext/src/lib/{audio,pdf,transclusion,indent,page-break,tag}` — editor nodes/extensions for audio, embedded PDFs, synced blocks, paragraph/heading indentation, print page breaks, and inline TBD/TODO tags.
- `packages/api-contract/src` — shared API-facing TypeScript contracts used by server/client code; it builds to `packages/api-contract/dist` for runtime server consumption.
- `patches/` — pnpm patch files referenced by root `package.json`.

### What can be safely ignored during analysis

- `node_modules/`
- `apps/*/dist`, `packages/*/dist`, root `/dist`
- `.nx/`, `coverage/`, logs (`*.log`)
- `data/` (local runtime data)

---

## 2) Reusable commands (runbook)

### Installation and baseline checks

- Install dependencies: `pnpm install --frozen-lockfile`
- If the local `pnpm` shim is missing, use `corepack pnpm ...`; root composite scripts and explicit Nx build targets are Corepack-safe.
- Build the entire monorepo: `pnpm build`
- Targeted root builds: `pnpm server:build`, `pnpm client:build`, `pnpm editor-ext:build`
- Quick local verification (CE/architecture/version/release/env/telemetry/AI-doc contracts → lint → backend test + frontend build smoke → hostile MCP/server/client security): `pnpm verify:quick`
- Full local verification (quick contracts plus maintenance baseline → build → server editor package boundary → client bundle budget → lint → backend tests + frontend build/unit → hostile MCP/server/client security): `pnpm verify:full`
- Release-candidate verification (full verification plus route/RAG/release-source/comments/audit/text/editor-extension/RAG Sync/inbound MCP/dependency contracts and PWA/AI administrator-guide/Agent/editor/AI-context browser acceptance): `pnpm verify:release`; it requires the production-like PostgreSQL, Redis, API, and collaboration runtime plus the documented audit environment variables.
- Isolated complete release verification: build first, use Node 22 with Corepack on `PATH`, then run `node apps/client/e2e/database/run-live.mjs --release`. It owns the synthetic PostgreSQL/Redis/API/collaboration runtime and passes in-memory authentication to the unchanged `verify:release` command. An unused explicit `--subnet=10.x.x.0/28` is optional; diagnostic subsets cannot be combined with this mode. See `docs/DATABASE_TABLES.md` for receipts and cleanup.
- Clean build artifacts: `pnpm clean`
- Check `.env.example`, `.env.compose.example`, local `.env`, server validation, and frontend runtime env drift: `pnpm check:env`
- Enforce the permanent absence of external product telemetry code, configuration, and dependencies: `pnpm check:telemetry`
- Compare Knip and jscpd findings with the reviewed, expiring maintenance baseline: `pnpm check:maintenance-audit`. After reviewing the actual inventory, `node scripts/check-maintenance-audit.mjs --write-baseline` records the current UTC review date and a 30-day deadline for the baseline and its owner groups; never renew it without reviewing current findings.
- Check the production Vite manifest against the general chunk cap and the exact lazy Excalidraw exception/importer graph: `pnpm check:client-bundle` (requires a current client build).
- Check manifest, MCP runtime, and release-tag version consistency: `pnpm check:release-version`
- Check source-backed release contracts for tags, knowledge projection, RAG Sync, portable settings, and migration sequencing: `pnpm check:release-source-contracts`.
- Regenerate backend route inventory from controllers: `pnpm routes:inventory`
- Check route inventory drift without rewriting the generated file: `pnpm routes:inventory:check` runs the TypeScript decorator fixtures first, including guarded controllers, literal path arrays and the root MCP handler.
- `pnpm check:ai-docs` includes the server's `integrations/environment` sources, `compose.production.yml` and `.env.production.example` in the strict AI guide diff check.
- Check the RAG Postman collection against route inventory and key-type examples: `pnpm check:rag-docs`
- Run dependency boundary audit (non-blocking report): `pnpm audit:deps`
- Run dead-code audit (non-blocking report): `pnpm audit:dead-code`
- Run duplicate-code audit (non-blocking report): `pnpm audit:duplicates`
- Run all architecture audit reports (non-blocking): `pnpm audit:architecture`
- Verify the backup CLI contract: `pnpm check:backup`
- Isolated production-manifest create/verify/restore and failure recovery acceptance: `pnpm test:backup:e2e` (fresh test project/volumes, synthetic lifecycle fixtures, real PostgreSQL/Redis/Typesense, no published ports).
- Create, verify, or restore a coordinated Compose backup: `pnpm backup -- create|verify|restore ...`; use absolute archive paths outside the repository and follow `docs/BACKUP_AND_RESTORE.md`.
- Publish the native scheduled archive: `pnpm backup:scheduled -- --archive ABSOLUTE_PATH --env-file PATH --state-file PATH --compose-file PATH --yes`. Repeat ordered inputs as for `backup`; the Linux publisher grants `pullbackup` read ACL before atomic replacement, resumes previously running writers, and checks their health. Install `scripts/backup-docmost-native.conf` as a systemd drop-in only after an off-host backup and restore rehearsal; retain the existing timer. Private receipts and a separate publication lock live beside deployment state in `scheduled-backup/`.

### Development

- Fullstack dev (frontend + API + collab): `pnpm dev`
- Backend only: `pnpm server:dev`
- Frontend only: `pnpm client:dev`
- Local preview of the frontend build: `pnpm --filter ./apps/client preview`

### Linting and formatting

- Backend lint (with autofixes): `pnpm --filter ./apps/server lint`
- Frontend lint: `pnpm --filter ./apps/client lint`
- Combined lint stage (server + client): `pnpm lint`
- Backend format: `pnpm --filter ./apps/server format`
- Frontend format: `pnpm --filter ./apps/client format`
- Check comments/docs language (source comments, tracked and non-ignored new docs, and key root docs/Dockerfile, including a Git fixture test): `pnpm check:comments:en`

### Tests

- Combined default test stage (backend + frontend smoke): `pnpm test`
- Full root test stage (default + frontend unit): `pnpm test:all`
- Security regression suite (real dependency acceptance, AI audit/gateway safeguards, hostile external-MCP contract, and server/client targeted tests): `pnpm test:security`
- `pnpm check:release-gates` also runs `node --test scripts/performance-audit.test.mjs` with local fixtures. The separate `pnpm test:performance` command requires an authorized staging target. See `docs/PERFORMANCE_TESTING.md` for the enforced profile, baseline and cleanup receipts.
- Dependency security acceptance: `pnpm test:security:dependencies` runs real Cheerio selectors, KaTeX rendering, HTML conversion, DOM resource isolation, SMTP, pinned HTTP, multipart limits, and stateless MCP against synthetic loopback fixtures without loading `.env`.
- AI test-harness security acceptance: `pnpm test:security:ai-harness` checks native application-log scan completeness/redaction, authenticated budgeted cloud capture, reference-frame delivery observation and immutable RAG replay with fake fixtures. It requires loopback access but no real credential or inference. A response-read error after confirmed successful HTTP headers does not undo request delivery; unknown or unsuccessful delivery remains excluded.
- Redis TLS/ACL acceptance: build the server, then run `pnpm test:redis-tls`. It uses Docker Redis 8, Python `cryptography`, a key held only in memory, a public temporary CA, real pub/sub and BullMQ. It checks readiness after timeout, connection refusal and recovery, checks for leftover connections, and rejects a wrong TLS hostname. It never loads `.env`; the owned Redis container uses tmpfs and is removed on completion.
- Backend unit/integration: `pnpm --filter ./apps/server test`
- On memory-constrained hosts, set `JEST_MAX_WORKERS=2` before `verify:full` or backend Jest commands. The optional test-only override accepts integers 1-16; an unset value keeps Jest's default concurrency.
- Backend security subset (share SEO, cloud host parsing, CSRF origin checks, ZIP traversal/quotas/decompression budget, attachment token/MIME handling, attachment image path resolution, import embed formatting, PDF resource allowlist, page ACL resolution, space abilities, API key scoping, JWT session binding, collab token session binding, WebSocket room authorization, credential protection, sensitive-log redaction, transactional invitation outbox, collaboration lease ownership, trusted proxies, database-module page access, and page move cycle guard): `pnpm --filter ./apps/server test:security`
- Frontend smoke test equivalent (build-based temporary target): `pnpm --filter ./apps/client build`
- Frontend unit tests (Vitest): `pnpm --filter ./apps/client test`
- Space administration browser acceptance with synthetic local API data: `node apps/client/e2e/space-administration/run.mjs` (owns and closes Vite on port 5193).
- Header panel browser regressions with synthetic local API data: `node apps/client/e2e/header-panels/run.mjs` (owns and closes Vite on port 5209; page/database export focus, responsive details and attachment state, reader panels, bounded history, and account preferences). Optional `--scope=export|details|reader|history|preferences` runs a diagnostic subset; `--cold-cache` prepares a fresh Vite cache under the run receipt. Static imports are prepared before the browser starts, and setup duration is recorded separately.
- Search UI browser regressions with synthetic local API data: `node apps/client/e2e/search-remediation/run.mjs` (owns and closes Vite on port 5211; empty author requests, author loading/error/retry/selection, long result geometry, focused Show all, and advanced filters). Optional `--scope=author|geometry` runs a diagnostic subset; `--cold-cache` prepares a fresh Vite cache under the run receipt. Static imports are prepared before the browser starts, and setup duration is recorded separately.
- Database table browser acceptance with synthetic local API data: `node apps/client/e2e/database/run.mjs` (owns and closes Vite on port 5195). See `docs/DATABASE_TABLES.md` for value/view contracts and recovery behavior.
- Database focus and keyboard regressions: `pnpm test:database-focus:e2e` runs the real header/table components in Chromium, Firefox and WebKit against the synthetic API. It is required by CI and `verify:release`. The synthetic runner builds `packages/api-contract` with its declared TypeScript compiler before importing the API fixture, so a clean checkout needs no pre-existing `dist`. It also accepts `--browser=chromium|firefox|webkit|all`; the default stays Chromium.
- Database table full local application acceptance: build first, then run `node apps/client/e2e/database/run-live.mjs`. Add `--browser=all` for Chromium, Firefox and WebKit; the entry point gives each browser a fresh runtime, database and synthetic sessions so saved edits cannot leak between browsers. It owns isolated PostgreSQL/Redis containers, application/collaboration processes and storage, and never loads repository `.env`. See `docs/DATABASE_TABLES.md` for diagnostic subsets and receipts.
- Empty-page template diagnostic: `node apps/client/e2e/database/run-live.mjs --templates-only --api-only`; remove `--api-only` and use `--grep="live empty template" --browser=all` for its browser matrix. `--skip-postgres` is a diagnostic-only option for browser/HTTP work; it never replaces the required final PostgreSQL suite. Failed runs retain sanitized API/collaboration tails and a resource ownership journal.
- Database table PostgreSQL acceptance: set `DATABASE_TABLES_TEST_DATABASE_URL` to an isolated localhost database ending in `_test`, then run `pnpm --filter ./apps/server exec jest --config test/jest-e2e.json --runInBand test/database-tables.e2e-spec.ts`. The suite owns a unique schema, exercises real mutation/outbox transactions, and never loads application `.env`.
- Sidebar and attachment search regressions run with `node apps/client/e2e/database/run-live.mjs --postgres-only` after building. They cover 100,000 pages and 300 readable attachments with tied ranks and names. The browser case `--grep="live sidebar pagination"` checks that root pagination stays on demand and a failed page requires explicit retry.
- Database value diagnostics: `node apps/client/e2e/database/run-live.mjs --postgres-only` owns the local services and runs only PostgreSQL acceptance. `--advanced-only --api-only` runs advanced-property HTTP/CSV/archive checks; remove `--api-only` and add `--grep="live advanced database" --browser=all` for its browser matrix. These diagnostic subsets do not replace final full acceptance.
- The PostgreSQL suite also checks attachment replacement under copy pins, large label queries, parent ordering and AI recovery races. `apps/server/test/ai-queue-recovery.e2e-spec.ts` uses temporary tables on one isolated connection. The AI Agent audit disconnects Redis and verifies a prompt queued response and recovery. Keep the producer timeouts separate from the worker connection.
- Space administration PostgreSQL acceptance: set `SPACES_ADMIN_TEST_DATABASE_URL` to an isolated localhost database ending in `_test`, then run `pnpm --filter ./apps/server exec jest --config test/jest-e2e.json --runInBand test/space-administration.e2e-spec.ts`. The suite owns a unique schema and never loads the application `.env`.
- After building, `pnpm test:editor-ext:server` loads the server entrypoint in Node and verifies that React and browser UI adapters stay out of its module cache. CI and `verify:full` run this check.
- Editor extension package-local tests (run through client Vitest): `pnpm test:editor-ext`
- Document block browser fixture: `node apps/client/e2e/editor-blocks/run.mjs` (isolated Vite on port 5203; footnotes, undo/redo, search and mixed block direction in both themes and desktop/mobile sizes). Shared block/export contracts live in `docs/EDITOR_BLOCKS.md`.
- Editor block UI regressions: `node apps/client/e2e/editor-blocks/run-regressions.mjs` (isolated Vite on port 5203; retained native footnote clipboard input, editor focus, and responsive block layout). Run separately from the document block fixture because they own the same port.
- Editor browser acceptance matrix: `pnpm test:editor:e2e`; a full run verifies downloaded Markdown/HTML/PDF/Docmost artifacts and deletes its audit space only after both Playwright and artifact verification pass. Focused runs skip the necessarily incomplete artifact check. Any failed full run retains its audit space for inspection.
- Isolated complete editor acceptance: build first, then use Node 22 to run `node apps/client/e2e/database/run-live.mjs --editor-browser-full`. It owns a synthetic PostgreSQL/Redis/API/collaboration runtime and runs the unchanged complete `test:editor:e2e` command, including downloaded artifacts, without AI browser suites. `--editor-browser-only` retains its focused Firefox synced-blocks diagnostic. Both modes accept only their own flag and one optional `--subnet=10.x.x.0/28`, and neither replaces `--release`. The child environment preserves explicit Corepack/Playwright cache paths, `DOCMOST_PYTHON`, and Windows `APPDATA` so the artifact verifier can find installed user-site Python packages; editor subset selectors are removed for the full mode.
- Stale-client/PWA recovery regression: `pnpm test:pwa:e2e` or `node apps/client/e2e/stale-client-recovery/run.mjs`. It builds small production-mode Vite fixtures from the actual recovery module and application entry point, and owns ephemeral loopback servers and Chromium/Firefox/WebKit contexts, without application login or `.env`. Use `--browser=firefox` for a diagnostic subset. The full 36-case suite covers navigation recovery, runtime-configuration failure/retry/online recovery, cross-tab session cleanup and cache privacy and runs in release verification and CI; see `docs/PWA_RECOVERY.md`.
- Image preview zoom browser acceptance: `node apps/client/e2e/image-preview/run.mjs` (isolated Vite on port 5197; image/SVG/Mermaid buttons, Alt+wheel, pinch, pan, reset, keyboard, and mobile sizing; no application login required).
  Use `--drawio-only` to check light and dark Draw.io previews in the document and its zoom dialog.
- That runner also checks sequential gallery previews and generated audio/video playback in both themes. Gallery ACL, history retention and asynchronous removal contracts are documented in `docs/PAGE_ATTACHMENTS.md` and exercised by the database live runner.
- Diagram version acceptance: build the server and client, then run `node apps/client/e2e/database/run-live.mjs --diagram-history-only`. It uses real PostgreSQL, Redis, file storage and Chromium, and saves SVGs and screenshots for editor saves, comparison and restoration. `--mcp-write-only --api-only` also verifies the MCP Draw.io history path.
- AI assistant browser acceptance matrix: `pnpm test:ai:e2e`
- Isolated native AI browser diagnostic: build first, then run `node apps/client/e2e/database/run-live.mjs --ai-browser-only` with an optional `--subnet=10.x.x.0/28`. It owns PostgreSQL, Redis, API, collaboration and an authenticated scan-only log service. It rejects release/quality/browser/subset flags and is not a substitute for `--release`. Native log bytes remain in bounded memory; missing, empty, truncated or inconsistent sources fail the audit. `DOCMOST_AI_APPLICATION_LOG_SCAN_URL` and `DOCMOST_AI_APPLICATION_LOG_SCAN_TOKEN` are private child-process values, never deployment settings or persisted credentials. Standalone Docker audits retain their container log source.
- AI Agent browser acceptance matrix: `pnpm test:ai-agent:e2e`
- Outbound external-MCP live audit: `pnpm test:ai-external-mcp:e2e`; this mutation-heavy Docker audit is intentionally separate from `verify:release`. It accepts runtime auth cookies or `DOCMOST_ADMIN_EMAIL`/`DOCMOST_ADMIN_PASSWORD`, temporarily recreates the application container and mutates MCP settings, then restores settings/environment and removes its synthetic containers and records. See `apps/client/e2e/ai-external-mcp/README.md`.
- AI context, citations, retrieval, and editor-selection acceptance: `pnpm test:ai-context:e2e`
- MCP complete-read diagnostic: build first, then use Node 22 to run `node apps/client/e2e/database/run-live.mjs --mcp-read-only --api-only`. It owns PostgreSQL/Redis/API/collaboration and synthetic storage; tests complete page/node/table/tree/database/comment/version/attachment reads and live authorization. Pre-extracted fixtures isolate reading from extraction workers. The full database live acceptance also includes this matrix.
- MCP write diagnostic: build first, then use Node 22 to run `node apps/client/e2e/database/run-live.mjs --mcp-write-only --api-only`. It checks page fields, native Markdown tags, Yjs, image and comment writes, revision conflicts, replay, and key and ACL boundaries. The publication fixture also reads a multi-sheet Draw.io SVG back by active node ID and stores the synthetic file beside the run result.
- MCP user OAuth diagnostic: `node apps/client/e2e/database/run-live.mjs --mcp-oauth-only --api-only`. It exercises code/refresh replay, PKCE, ACL, session revocation, CORS and API-key compatibility. The complete live runner also covers this path; the diagnostic does not replace final PostgreSQL/browser acceptance. If Docker address pools are exhausted, check networks and host routes before using the existing `--subnet=10.x.x.0/28` option.
- Real-model quality captures use `apps/client/e2e/database/run-live.mjs --ai-quality`; see `tests/rag-quality/README.md`. The test-only observer decodes the complete `UNTRUSTED_REFERENCE_DATA_JSON` envelope before checking exact source transmission. Captures alone do not establish human-reviewed answer quality. Database proposals are captured durably, then cancelled without approval; `quality-proposal-cleanup.jsonl` records quota cleanup separately from the immutable answer.
- Bounded cloud quality capture: after building, run `node apps/server/test/ai-quality-cloud-gateway.mjs --credential-file <absolute-file-outside-repository> --output artifacts/cloud-quality --split holdout --scope all --budget-usd 20 --concurrency 1`. The driver fixes the compatible Sonnet model and Anthropic HTTPS origin, keeps the explicitly supplied key in memory, and passes only a separate ephemeral `DOCMOST_QUALITY_GATEWAY_TOKEN` to its own quality child. It runs the existing complete database/RAG holdouts and retains a conservative usage ledger. No model tools execute in the relay: Docmost still enforces ACL, policy and approvals. Tuning-only scope/limit diagnostics do not replace full capture. Read `tests/rag-quality/README.md` for accounting assumptions and human-review boundaries.
- Database-row evidence observation/replay guards: `node --test apps/server/test/ai-quality-database-evidence.test.mjs`. Observation-only corrections can replay retained data with `node apps/server/test/reproject-ai-database-evidence.mjs CORPUS.json RUNS.jsonl PROVIDER.jsonl OUTPUT.jsonl`; supply the exact captured corpus bytes. The command checks request references, writes separate derived evidence and provenance, and preserves raw captures and human annotations.
- RAG transmission observation replay: `node apps/server/test/reproject-ai-rag-transmission.mjs CORPUS.json RUNS.jsonl PROVIDER.jsonl OUTPUT.jsonl` validates the adjacent captured configuration and exact provider references before changing only derived `evidence[].transmitted` flags. It refuses existing outputs, preserves raw answers/citations/human annotations and requires confirmed successful HTTP delivery plus exact text and markers. Use the exact captured corpus bytes; a response-read error after confirmed delivery is distinct from a failed or unknown request.
- Cross-platform line-ending contract tests for generated docs and route inventory: `pnpm test:text-contracts`
- Frontend security subset (Mermaid + link/embed sanitize/sandbox): `pnpm --filter ./apps/client test:security`
- Backend coverage: `pnpm --filter ./apps/server test:cov`
- Backend coverage smoke (fast regression check): `pnpm --filter ./apps/server test:cov:smoke`
- Backend alias smoke (verify tsconfig alias resolution in Jest): `pnpm --filter ./apps/server test:alias:smoke`
- Backend e2e: `pnpm --filter ./apps/server test:e2e`; it requires PostgreSQL, Redis, and an already migrated database, checks outbox deduplication/expired-lease owner fencing, and exercises collaboration lease ownership against real Redis.

### Database migrations (backend)

- Create migration: `pnpm --filter ./apps/server migration:create`
- Apply: `pnpm --filter ./apps/server migration:up`
- Roll back 1 step: `pnpm --filter ./apps/server migration:down`
- Apply up to latest: `pnpm --filter ./apps/server migration:latest`
- Redo: `pnpm --filter ./apps/server migration:redo`
- Full reset: `pnpm --filter ./apps/server migration:reset`
- Generate DB types: `pnpm --filter ./apps/server migration:codegen`
- Production read-only database check: `corepack pnpm production:db -- preflight`
- Production capacity/downtime plan: `corepack pnpm production:db -- plan`
- Production logical volume migration: `corepack pnpm production:db -- migrate --yes`
- Pre-ingress rollback: `corepack pnpm production:db -- rollback --yes`
- Acceptance and rollback-boundary seal: `corepack pnpm production:db -- accept --yes`

### Containers

- Host development env: copy `.env.example` to `.env`, replace secrets, and point `DATABASE_URL`/`REDIS_URL` at local host services.
- Docker Compose env: copy `.env.compose.example` to `.env`, replace both `REPLACE_WITH_LONG_SECRET` values and `STRONG_DB_PASSWORD`, keep `AUTH_RATE_LIMIT_STORAGE=redis`, then run `docker compose up -d --build`. Compose mounts `APP_SECRET` and the independent `COLLAB_INTERNAL_SECRET` as Docker secrets and starts the API plus dedicated collaboration process from the same application image. Optional integration secrets are granted only through a local Compose override as documented in `README.md`. Local Compose creates `docmost_edge`; a server using the existing external proxy network sets `EDGE_NETWORK_NAME=edge` and `EDGE_NETWORK_EXTERNAL=true`.
- Local container startup: `docker compose up -d --build`
- Production Typesense is defined by the checked-in `compose.typesense.yml`; include it with `compose.production.yml` in every production lifecycle command when `SEARCH_DRIVER=typesense`. Keep `8108` private and preserve its exact digest, limits, healthcheck, dropped capabilities, and log rotation.
- Coordinated local-storage backup/restore uses `pnpm backup -- ...`. Archives contain only `manifest.json`, `postgres.dump`, and `storage.tar.gz`; secrets must be escrowed separately, Redis is recreated empty, and restore requires `--replace --yes`.
- Built-in Open WebUI sync uses the ordinary `docker compose up -d --build` stack. `RAG_SYNC_ENABLED` and runtime limits are deployment env, while target identifiers and encrypted writer keys are configured per space in the UI. There is no separate profile, service, or image.
- Build the current code into an image: `docker build -t docmost:local .`
- The production API and collaboration containers start a Node supervisor as PID 1. It starts and monitors the compiled child for the selected role. See [production process supervision](docs/DEPLOYMENT.md#4-validate-and-start-a-clean-installation).
- Production and CI builds pass `BUILD_VERSION` and `BUILD_REVISION`; the final image carries them as `org.opencontainers.image.version` and `org.opencontainers.image.revision` labels.
- Local file storage resolves to `<repo-or-runtime-root>/data/storage`; the Docker image uses runtime root `/app`, and Compose mounts the `docmost` volume at `/app/data/storage`.

> `DATABASE_URL`, `REDIS_URL`, and `APP_SECRET` are required for migrations, backend startup, and part of the integration functionality (see `.env.example`).

---

## 3) Style conventions (as observed)

### TypeScript/JS style

- Prettier in backend/editor-ext: `singleQuote: true`, `trailingComma: all`.
- The frontend has places with double quotes (ESLint config/code); there is no globally enforced quote style in the shared root config — **do not perform mass style-only quote rewrites unless explicitly requested**.
- Indentation in the codebase uses spaces (typically 2).

### Frontend UI conventions

- Non-editor icon-only controls should use `AccessibleActionIcon` from `apps/client/src/components/ui/accessible-action-icon.tsx` or provide an equivalent accessible name and at least a 32px hit target. Dense editor toolbars may stay compact, but each control still needs an accessible label.
- Simple product/admin data tables should opt into the shared responsive-card pattern in `apps/client/src/components/ui/responsive-table.module.css` and add `data-label` values for mobile cells. Keep database grids as scrollable grids with explicit horizontal-scroll affordance instead of converting them to cards.
- Use `EmptyState` or `NoTableResults` for empty/loading/no-data surfaces instead of bare centered text when the state is user-facing.
- When adding reusable UI text, update every `apps/client/public/locales/*/translation.json` file and keep static PWA strings in `apps/client/public/{manifest.json,sw.js,offline.html}` in mind if touched.

### ESLint practices

- In both backend and frontend, several strict TS rules are intentionally relaxed (`no-explicit-any`, `no-unused-vars`, `ban-ts-comment` are disabled).
- Backend lint runs with `--fix`; running lint in the touched app before commit is recommended.
- Write comments in code only in English (ASCII), without Cyrillic.
- Before opening a PR, run `pnpm check:comments:en` and ensure it passes.

### Commit message format (based on history)

- Conventional Commits-like style is prevalent: `feat(...)`, `fix(...)`, `docs: ...`.
- Merge commits from PRs are acceptable.
- Write commit title and description in code only in English (ASCII), without Cyrillic.

---

## 4) Constraints and environment variables

### Minimum versions/runtimes

- Node.js: target **22.x** (production base: `node:22.23.5-trixie-slim`).
- pnpm: **10.4.0** (pinned in `packageManager` and Dockerfile).
- PostgreSQL in local, production, and CI Compose paths: the same pinned Debian/glibc `postgres:18` digest. Alpine/musl is an unsupported runtime for persistent volumes.
- Redis in compose: `redis:8-alpine`.

### Required env for local backend startup

Use `.env.example` for host development and `.env.compose.example` when Docker Compose owns the `db` and `redis` services.

Minimum:

- `APP_URL` (usually `http://localhost:3000`)
- `PORT` (default 3000)
- `APP_SECRET` (minimum 32 characters)
- `DATABASE_URL`
- `REDIS_URL`

### Frequently used optional env

- Storage: `STORAGE_DRIVER`, `AWS_S3_*`
- Mail: `MAIL_DRIVER`, `SMTP_*`, `POSTMARK_TOKEN`
- Web Push: `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_SUBJECT`, `WEB_PUSH_ALLOWED_ORIGINS`. The origin list must name approved public HTTPS push providers; an empty list disables delivery, including existing subscriptions. There is no loopback exception. Registration allows at most 10 active subscriptions per user, with renewal allowed at the limit.
- PDF export: `PDF_CHROMIUM_EXECUTABLE_PATH`, `PDF_RENDER_TIMEOUT_MS`
- Diagnostics: `DEBUG_MODE`, `DEBUG_DB`, `LOG_HTTP`
- Search: `SEARCH_DRIVER`, `TYPESENSE_URL`, `TYPESENSE_API_KEY`, `TYPESENSE_LOCALE`
- SSO network policy: `SSO_ALLOWED_ENDPOINTS` is a comma-separated allowlist of exact approved OIDC, SAML, and LDAP endpoints. Development additionally permits loopback endpoints.
- AI/RAG network policy and admission control: `AI_PROVIDER_ALLOWED_ORIGINS`, `AI_RETRIEVAL_ALLOWED_ORIGINS`, `AI_EXTERNAL_MCP_ENABLED`, `AI_MCP_ALLOWED_ORIGINS`, `AI_STREAM_IDLE_TIMEOUT_MS`, `RAG_API_RATE_LIMIT_PER_MINUTE`, `RAG_API_MAX_CONCURRENT`, `RAG_API_BULK_MAX_CONCURRENT`, `MCP_RATE_LIMIT_PER_MINUTE`, `MCP_MAX_CONCURRENT`. Provider credentials and models are configured per space and encrypted in the database.
- Per-space AI provider network policy: `AI_PROVIDER_ALLOWED_ORIGINS` is a comma-separated list of exact trusted `http(s)` origins. Keep it empty until the provider origins are approved; development additionally permits loopback endpoints.
- RAG content controls: production Compose forwards `RAG_SYNC_METADATA_WRITE_VERSION` (default `2`) and `RAG_CONTENT_PROCESSORS_ENABLED` (default `attachment-text-v1`) to API and collaboration services. Keep these defaults when upgrading; new retrieval modes remain opt-in per space.
- External retrieval network policy: `AI_RETRIEVAL_ALLOWED_ORIGINS` separately allowlists exact trusted `http(s)` origins for optional `http-json-v1` and `open-webui-knowledge-v1` retrieval adapters. Development additionally permits loopback endpoints.
- Outbound external MCP: `AI_EXTERNAL_MCP_ENABLED` is the deployment kill switch and defaults to `false`. `AI_MCP_ALLOWED_ORIGINS` is a third, independent SSRF allowlist that a workspace administrator can narrow but never widen; an origin must appear in it _and_ in the workspace allowlist. Unlike the provider and retrieval policies there is no development escape hatch for unlisted origins, and loopback is rejected outright in production and accepted in development only when both allowlists name it.
- AI provider streaming: `AI_STREAM_IDLE_TIMEOUT_MS` controls the maximum wait between provider SSE chunks, including the first chunk. It defaults to 120000 ms, accepts 5000-600000 ms, resets on every chunk, and is capped by the per-space request timeout. Slow local reasoning models may use 300000 ms.
- Reverse proxy attribution: `TRUSTED_PROXIES` is a comma-separated list of trusted proxy IPs/CIDRs or proxy-addr keywords (`loopback`, `linklocal`, `uniquelocal`). Leave it empty unless Docmost is behind a controlled proxy; `X-Forwarded-*` headers are ignored when it is empty.
- Auth throttling storage: `AUTH_RATE_LIMIT_STORAGE` may be `memory` for local development, but production validation requires `redis`.
- Embed iframe allowlist: `EMBED_ALLOWED_ORIGINS` is a comma-separated list of exact trusted `http(s)` origins for generic iframe embeds. Built-in providers are allowlisted separately; keep this empty unless the origin is trusted.
- Frontend build-time defines are loaded via `vite loadEnv`; deployment/runtime defines such as `APP_URL`, `COLLAB_URL`, `SUBDOMAIN_HOST`, `FILE_UPLOAD_SIZE_LIMIT`, `FILE_IMPORT_SIZE_LIMIT`, `EMBED_ALLOWED_ORIGINS`, and `DRAWIO_URL` are served by the backend from `/window-config.js` without mutating built client files. Keep this contract in sync with `pnpm check:env`.

---

## 5) Dependencies and package managers

- Primary package manager: **pnpm** (workspace).
- Monorepo task orchestration: **Nx** (`nx run ...`, `nx run-many ...`).
- Dependency updates: via `pnpm up` (targeted by package or workspace).
- Security/audit:
  - baseline: `pnpm audit`
  - account for root `package.json` `pnpm.overrides` (used to pin vulnerable/conflicting package versions).
  - architecture reports: `pnpm audit:deps`, `pnpm audit:dead-code`, `pnpm audit:duplicates`, `pnpm audit:architecture` use `dependency-cruiser`, `knip`, and `jscpd`; they are non-blocking local audit commands.
  - `pnpm check:maintenance-audit` is the blocking counterpart: it rejects new or silently resolved Knip/jscpd fingerprints and an overdue `docs/maintenance-audit-baseline.json` review date.
- Dependency patches: keep and maintain them in `patches/` and root `package.json` `pnpm.patchedDependencies`.
- `@hocuspocus/server@3.4.4` has a focused `try/finally` patch that releases rejected save-queue entries. Preserve it until the same native recovery tests pass on a reviewed replacement. `apps/server/src/collaboration/hocuspocus-debounce.spec.ts` exercises the real dependency and a direct connection after a storage failure.
- `react-router@7.18.7` memoizes the Link merged ref. Recreating it on URL changes detaches stateful Floating UI references and can trigger React update-depth failures. Preserve the native ref regression and the database browser cases starting record editors in both read and edit modes before removing the patch.
- `@mantine/core@8.3.14` keeps SegmentedControl and ScrollArea root/scrollbar merged refs stable by passing their state setters directly. SegmentedControl also memoizes label callbacks by value and updates its reference map immutably. The native reference regressions are independent of the Router regression; all must pass together with the database browser matrix before removing either patch.

---

## 6) CI/CD and local reproduction

- The repository includes GitHub Actions workflows:
  - `.github/workflows/ci.yml` — pushes to `main` run `validate` and `integration` (contracts, build, bundle budget, lint, unit/security tests, production dependency audit, migrations and server E2E). Pull requests and manual CI also run full production image and browser acceptance. Superseded pushes and PR runs are cancelled independently of releases. The AI guide gate compares PR base/head or push before/after. New branches with an all-zero previous SHA and manual runs without a revision pair retain static validation.
  - `.github/workflows/docker.yml` — builds one candidate and always tests that digest before promotion. On published releases only, `scripts/ci-source-checks.mjs` can reuse both source jobs from a successful same-day UTC push to `main` for the exact SHA. Missing or ambiguous evidence runs both jobs locally in the release workflow. The dependency audit is refreshed on reuse. Manual Docker dispatch always runs every gate. See `docs/DEPLOYMENT.md` for fallback and evidence checks.
  - `.github/workflows/rag-open-webui-compat.yml` — scheduled (Monday 03:00 UTC) and manual Open WebUI compatibility audit with sanitized failure artifacts. It installs workspace dependencies with pinned pnpm, because `scripts/rag-open-webui-compat.mjs` uses `jszip` from the root manifest.
- `pnpm check:release-gates` locks the three-workflow command matrix, push and release conditions, source evidence and candidate digest checks, root `verify:*`, release source-contract and security composition, shared E2E Python dependency install/cache contract, the compatibility workflow dependency install, the `production-smoke` collaboration runtime flags, OCI version/revision provenance, least-privilege permissions, concurrency policy, and immutable third-party action pins against fail-open workflow drift.
- `corepack pnpm ci:usage YYYY-MM` reports retained Actions job time by workflow for a UTC month. The default is the current month in `sherer-pro/docmost`. Set `GITHUB_REPOSITORY` to select another repository and optionally provide `GH_TOKEN` with Actions read access. This local report starts no workflows.
- A run triggered by `release: published` always checks out the **tag**. A fix pushed to `main` after the tag is never picked up by re-running that workflow — it requires a new tag whose name equals `v${package.version}`.
- De facto required local pipeline before PR:
  1. `pnpm install --frozen-lockfile`
  2. for quick checks on day-to-day changes: `pnpm verify:quick`.
  3. before PR: `pnpm verify:full` (contracts → build/bundle gate → lint → tests → security suite).
  4. before release candidates: `pnpm check:release-version`, then `pnpm verify:release` against the documented production-like runtime. The Docker release tag must equal `v${package.version}` exactly.
  5. for infrastructure changes — `docker build` and/or `docker compose up` smoke check.
- Functional checks (`check:env`, `build`, `lint`, `test`, `test:security`) remain mandatory local pre-PR validation.

---

## 7) Mismatches and pitfalls

- All mutating non-public API methods (POST/PUT/PATCH/DELETE) are protected by global CSRF validation: the request origin/referer must be trusted and the `csrfToken` cookie must match the `x-csrf-token` header.
- CSRF exceptions by design: routes marked `@Public()` and routes explicitly marked with the CSRF exemption decorator. Auth/setup examples include `POST /api/auth/login`, `POST /api/auth/forgot-password`, `POST /api/auth/password-reset`, `POST /api/auth/verify-token`, `POST /api/auth/setup`.
- Attachment/file API notes:
  - canonical upload routes: `POST /api/attachments/actions/upload-file`, `POST /api/attachments/actions/upload-image`, `POST /api/attachments/actions/remove-icon`.
  - canonical file routes: `GET /api/attachments/files/:fileId/:fileName`, `GET /api/attachments/files/public/:fileId/:fileName`.
  - the only compatibility aliases still enabled are `GET /api/files/:fileId/:fileName` and `GET /api/files/public/:fileId/:fileName`, because persisted content may still reference those URLs. Command and read-like aliases were removed in August 2026; use the generated route inventory as the supported contract.
  - public attachment `?jwt=` query tokens remain accepted only as a legacy fallback after header/cookie tokens; responses using the query token include deprecation headers.
  - inline responses are allowed only for trusted extension/MIME pairs; spoofed inline extensions such as `.mp4` with HTML content are served as downloads with a safe content type.
  - `GET /api/attachments/img/:attachmentType/:fileName` stays unauthenticated (workspace logos and avatars are needed on the login and public share pages), but the storage path is rebuilt from the validated UUID plus an allowlisted image extension. The raw route parameter is never concatenated into the path, so encoded separators (`%2F`) cannot reach another workspace's folder.
- Page/space export authorizes the root page in the controller, then filters the descendant subtree through `PageAccessService.getEffectiveAccessForPages` inside `ExportService.exportPages`. A denied page prunes its whole subtree. Callers that authorize only the root (page export, database export, RAG export) must pass the `authorizedUser` argument.
- The Notion-like database API gates on space abilities **and** page access rules: row pages are filtered by the space readable-page snapshot on list endpoints, and `assertCanAccessTargetPage` asserts read/write/create-child on the target page.
- `POST /api/pages/move` rejects a move under the page itself or under one of its own sub pages (`PageRepo.hasSelfOrAncestor`). Every recursive page-hierarchy CTE carries a `level` column bounded by `MAX_PAGE_TREE_DEPTH` (`apps/server/src/common/config/page-tree.constants.ts`), so a malformed tree cannot spin a query forever.
- Docmost archive import never trusts the uncompressed sizes recorded in the ZIP central directory: entries are decompressed through `readZipEntryWithBudget`, which aborts as soon as the per-entry or cumulative byte budget is exceeded, and CRC32 checking is enabled.
- PDF export runs Chromium with a resource allowlist: only `data:`, `about:blank`, and same-origin public attachment URLs are fetched; external URLs in page content are blocked.
- File import fails the task if referenced attachment uploads fail after retries, preventing committed pages with broken attachment references.
- Workspace invitation create/resend/accept and page-duplication attachment work use the transactional `queue_outbox` table. Domain rows and outbox rows must be committed in the same Kysely transaction; BullMQ carries only an empty wake-up signal. Delivery is at least once, invitation secrets are encrypted and cleared at terminal status, and operators must follow `apps/server/docs/queue-outbox-runbook.md`.
- Redis collaboration document ownership is a random-token lease. Renew and release must remain owner-checked Lua operations, renewal loops must stay sequential, and observed renewal/pub-sub failure must close the local document before processing more custom operations.
- Hocuspocus, `/collab`, document leases, persistence hooks, and `HistoryProcessor` belong only to `CollabAppModule`. API features use `CollaborationDocumentPort` over `COLLAB_INTERNAL_URL`; do not add a local gateway fallback. Provision collab first, then API, and roll back API before collab.
- URL and mail logs must not include query values, recipients, subjects, bodies, invitation links, or raw provider errors. The log mail driver is diagnostic-only and emits `mail_delivery_disabled` instead of message content in production.
- Generic iframe embeds are blocked unless their exact origin is listed in `EMBED_ALLOWED_ORIGINS`; built-in providers use the shared frame-source allowlist and server CSP.
- RAG API (`/api/rag/*`) is API-key-only:
  - pass `Authorization: Bearer <token>` from workspace API keys;
  - user JWT/cookie auth is rejected on `/api/rag/*`;
  - API keys are rejected outside `/api/rag/*`;
  - key scope is enforced by `spaceId` inside API key JWT payload;
  - page-level access rules are enforced as well: single-page reads go through `PageAccessService`, and `GET /api/rag/pages` / `GET /api/rag/updates` are filtered by the key creator's readable pages, so a key never exposes more than its creator can read. `GET /api/rag/deleted` intentionally still returns tombstones for deleted pages, because the access snapshot only covers live pages.
- API key management routes are active in this fork:
  - combined management page: `/settings/keys` ("API keys"), split into the `/settings/keys/mcp` and `/settings/keys/rag` tabs; `/settings/keys` redirects to the MCP tab;
  - `/settings/account/api-keys`, `/settings/api-keys`, `/settings/ai/rag`, and `/settings/ai/mcp` are compatibility redirects, not management pages;
  - create key requires selecting `spaceId`;
  - access is restricted to workspace `admin|owner`;
  - space membership is re-checked on **every** key use, so removing the creator from the scoped space invalidates their keys (workspace `admin|owner` are exempt);
  - keys created without an explicit expiry get a bounded 365d JWT instead of a non-expiring one; `api_keys.expires_at` remains the authority.
- User session management routes are active:
  - account page: `/settings/account/profile` -> Active sessions;
  - API routes: `GET /api/sessions`, `POST /api/sessions/revoke`, `POST /api/sessions/revoke-all`;
  - access tokens **must** carry `sessionId`: the JWT strategy and the Socket.IO gateway reject a token without it, because such a token cannot be revoked by logout, session revocation, or a password reset. Tokens issued before this became mandatory are no longer accepted and require a new sign-in.
  - collab tokens (`GET /api/auth/collab-token`) are also bound to the issuing `sessionId` and are validated against an active session by the collaboration server, so revoking a session also cuts off Yjs access. Their lifetime is 4h; keep the client `useCollabToken` staleTime below that value.
- Live member presence is active for workspace admins/owners:
  - members page: `/settings/members` -> Presence column;
  - API route: `GET /api/workspace/members/presence?userIds=...`;
  - Socket.IO events: `presence:update` and `presence:clear`;
  - state is ephemeral in Redis and grouped by `sessionId`.
- Favorites and labels routes are active:
  - favorites: `POST /api/favorites`, `/api/favorites/add`, `/api/favorites/remove`, `/api/favorites/ids`;
  - page labels: `POST /api/pages/labels`, `/api/pages/labels/add`, `/api/pages/labels/remove`;
  - label search/list pages: `POST /api/labels`, `/api/labels/pages`.
  - page labels are space-scoped: label names are unique per space, list/search calls should pass `spaceId`, and labels from one space must not be shown as suggestions in another.
- Synced blocks replace the older Linked quote implementation:
  - editor node types: `transclusionSource` and `transclusionReference`;
  - API routes: `POST /api/pages/transclusion/lookup`, `/references`, `/unsync-reference`, and public `POST /api/shares/transclusion/lookup`;
  - legacy `quoteSource` marks and `quoteEmbed` nodes are cleaned by migration and are no longer registered in the editor schema.
- WebSocket relay accepts only `broadcast` envelopes targeting authorized `workspace-*`, `space-*`, or `user-*` rooms; nested realtime event operations are allowlisted server-side.
- Document custom fields are named `status`, `assignee`, `stakeholders`, `aiRole`, and `readingTime` at the space settings layer, and `status`, `assigneeId`, `stakeholderIds`, and `aiRole` on page/database row payloads. `readingTime` is derived from editor word count and is not persisted in page payloads. Do not document this feature as an `owner` field unless the code is renamed first. Editor word count uses whitespace splitting (TipTap default `wordCounter`), not `alfaaz`, to avoid inflated counts from punctuation/URLs; the reading-time estimate assumes `READING_WORDS_PER_MINUTE = 238`.
- Space sidebar custom links are stored at `space.settings.customLinks.links` (`{ id, label, url, icon }`). They are managed inline in the space sidebar main-links block: users with the space `Manage Settings` ability get a hover/focus delete action (with confirm) on each link and an "Add link" button that opens the add form (`custom-link-form-modal.tsx`). Persistence goes through `PATCH /api/spaces/:spaceId`, which is also gated by `Manage Settings`. URLs are restricted to `http(s)`, links open in a new tab (`target="_blank"`, `rel="noopener noreferrer"`), and `icon` must be one of the curated identifiers in `SPACE_CUSTOM_LINK_ICONS` (server DTO) mirrored by the client icon registry `CUSTOM_LINK_ICONS`. The removed sidebar "Space settings" and "New page" main-menu entries are still reachable via the space menu dropdown and the page-tree create actions.
- PWA static files can contain user-facing strings outside i18next. Review `apps/client/public/offline.html`, `manifest.json`, and `sw.js` when changing offline or notification text.
- Root `start` script runs **backend prod**, but requires prebuilt `dist` (typically via `pnpm build`).
- Docker production startup uses the compiled Node process supervisor. The API and collaboration children run in separate containers.
- Backend production entrypoints are resolved from Nx/Nest build output under `apps/server/dist/apps/server/src/*` (not `apps/server/dist/main`).
- The production image copies runtime workspace package builds for `packages/editor-ext` and `packages/api-contract`; keep their package manifests and `dist` outputs in sync with server imports.
- Compose uses placeholders (`REPLACE_WITH_LONG_SECRET`, `STRONG_DB_PASSWORD`) in `.env.compose.example`; replace them before startup. Required application/database credentials are mounted as Docker secrets instead of being copied into container metadata. Optional credential sources are not granted by the base stack; enable only the required secret grants in a deployment-local override.
- Per-space model and retrieval credentials live in `ai_space_configs`, encrypted with the application secret. Never return encrypted credential columns, put secrets in queue payloads, or store them in `spaces.settings`.
- Agent mode is disabled by default and must pass the provider tool-calling test for the current provider/base URL/model fingerprint before it can be enabled. It is a per-conversation opt-in, uses the existing context/RAG pipeline, and is bounded to 8 model steps and 16 tool calls per approval segment, 32 model steps and 64 tool calls per run, 32 KiB per tool result, and 128 KiB total. An approved, rejected, or expired write proposal starts a new segment.
- Agent page writes are limited to safe operations on the current page, using initiator-only one-hour approvals and live Yjs hash checks. The separate `proposeDatabaseCells` tool may update existing cells only in an explicitly selected current database: complete preview, 20 rows / 100 cells / 32 KiB, live ACL/content/tool policy, schema fingerprint and mandatory cell revisions. Successful writes and their step receipt commit together. Keep whole-document replacement, page lifecycle, database schema/row lifecycle, comment/share, media, arbitrary-code and external MCP write tools outside the built-in Agent.
- Pending agent approvals do not consume provider concurrency, but new agent runs are limited to 6 pending approvals per user and 30 per space. Approval uses the shared PostgreSQL admission locks, and an approved step reserves a provider slot until the run returns to `queued`.
- Agent write proposals persist deterministic node IDs and an expected post-apply hash in the existing step result JSON. The reconciler may replay a decided approval only while the live Yjs hash still equals the proposal base, finalizes without replay when the expected hash is already live, and fails stale otherwise. Do not remove this recovery metadata or split the step/run resume transaction.
- **Inbound** `/mcp` is stateless Streamable HTTP. One-space API keys can enable page creation, titles, addressable content edits, image upload, replies and thread status. OAuth grants allow only scoped reads. New keys default to reads. The one-time write migration expands legacy MCP keys and preserves workspace and space restrictions. Verify live creator ACL, content policy and credential before mutation. Require a stored payload-bound preview, expected version and stable operation ID. Preserve the page/comment transaction with its receipt and outbox. For content, use `CollaborationDocumentPort` and persist the Yjs receipt with the saved page. RAG keys and ordinary login credentials cannot authenticate here. See the [inbound write contract](docs/AI_ASSISTANT_AND_RAG.md#inbound-mcp-writes).
- **Outbound** external MCP is the opposite direction: Docmost is the client. Servers are created disabled and gated by `AI_EXTERNAL_MCP_ENABLED ∧ workspace switch ∧ server enabled ∧ space binding ∧ no group deny ∧ user opt-in`, every level defaulting to closed and a missing row meaning disabled. A lower scope may only narrow a higher one. Remote tool names, titles, descriptions, annotations, and schema prose are untrusted and never reach the model; only the workspace-admin-authored description does, and JSON Schemas are rebuilt from an allowlist of structural keywords with `$ref`/`$defs` dropped. `readOnlyHint` never decides the write class. Request headers are encrypted with `APP_SECRET`, never returned (`headersConfigured` plus workspace-admin-only `headerNames`), and their update semantics are: omitted keeps, `clearHeaders: true` deletes, both is rejected. The namespace is immutable, the `mcp__` prefix is reserved against built-in tools, all transport policy lives in the `fetch` override (the SDK clobbers `signal` and skips `requestInit` on the GET SSE stream), and every run carries a versioned capability snapshot that is re-verified before each call so revocation stops an in-flight run. Inbound and outbound share no configuration or credentials.
- Persistent AI chat uses the dedicated `AI_CHAT_QUEUE` for generation, file extraction, and retention cleanup. Search indexing uses `SEARCH_QUEUE`; do not mix those processors or payload contracts.
- AI provider calls are immutable attempts introduced by `20260729T120000-ai-reliability.ts`. Bull delivery is at-least-once; workers claim queued runs with database compare-and-set, and the post-migration reconciler repairs missing deterministic jobs. Never reopen a terminal `ai_runs` row or automatically retry a stale running provider call.
- AI conversation/create/send/retry/regenerate idempotency keys are payload-bound. Private multipart chat uploads require `Idempotency-Key`, and deletes commit tombstones before retriable storage cleanup. Keep list responses exact (`{items}`; messages also include `hasMore` and `nextCursor`).
- AI conversation context is versioned through `GET/PUT /api/ai/conversations/:id/context`; explicit page/database/row sources are snapshotted per run and included in the Send fingerprint. Selection-only transforms use `/api/ai/editor-actions`, `ai_aux_runs`, and `ai:editor-action.*` events and must never create chat messages.
- The first successful chat response may schedule one auxiliary title run. Generated/fallback titles are limited to four Unicode word segments, manual rename wins every race, and realtime updates use `ai:conversation.updated`.
- Core AI locale strings live only under explicit `ai.*` keys in all supported translation files, including the outbound external MCP surface under `ai.externalTools.*`. `ai-localization.test.ts` enforces exact `ai.*` key parity across all twelve locales, so every pull request must add its own keys to all twelve files; there is no defer-translation path that keeps CI green. `/locales/*` uses a network-first Service Worker strategy; bump the cache version when that delivery contract changes.
- Core per-space AI is the only editor generation UX. The retired AI Answers routes, embedding table, and legacy indexing queue were removed; do not reintroduce them or the former workspace `settings.ai.generative` toggle.
- `AI_PROVIDER_ALLOWED_ORIGINS` is the production SSRF boundary for administrator-configured model endpoints. Loopback URLs such as LM Studio are development-only, and `127.0.0.1` inside Docker refers to the Docmost container rather than the host.
- `AI_RETRIEVAL_ALLOWED_ORIGINS` is an independent SSRF boundary for external retrieval endpoints. Retrieval candidates are untrusted until their Docmost source IDs and current user page access are revalidated.
- `AI_MCP_ALLOWED_ORIGINS` is a third independent SSRF boundary, used only for outbound external MCP and requiring dual approval with the workspace allowlist. `AI_EXTERNAL_MCP_ENABLED=false` makes the whole feature unreachable regardless of any workspace, space, or user setting.
- `AI_STREAM_IDLE_TIMEOUT_MS` is a deployment-level inactivity limit, while `requestTimeoutMs` remains per-space and bounds the full provider request. The effective idle timeout is the smaller of the two.
- `/api/rag/*` remains the API-key-only synchronization/export surface for an external index. Query-time AI retrieval selects `none`, the unchanged `http-json-v1`, or `open-webui-knowledge-v1`; it does not create a local vector index and must degrade to live document/file context when unavailable.
- Built-in RAG Sync is configured independently for each space. It indexes every live page allowed by the AI content policy, while query-time retrieval still revalidates the current user's ACL. Direct end-user access to the corresponding Open WebUI Knowledge Base is therefore unsafe. Writer credentials remain encrypted in PostgreSQL and redacted from every API response.
- RAG Sync must fence every Redis mapping/checkpoint mutation with the current lease token, stop Open WebUI processing after observed lease loss, and reconcile uncertain remote artifacts from versioned Docmost metadata before retry. Test and configuration mutations share a renewable per-space Redis operation lock; do not hold a PostgreSQL pool connection across Open WebUI requests. Normal disable drains managed files; force disable retains cleanup state and the target claim.
- RAG/MCP concurrency admission uses renewable Redis leases for the full HTTP lifecycle. Any new streaming route guarded by `ApiKeyTrafficGuard` must preserve renewal until `finish`, `close`, or request abort, release by the random lease ID, and fail closed if renewal can no longer confirm the lease.
- Typesense is selected with `SEARCH_DRIVER=typesense`. It is a candidate index only: page/attachment rows and all ACL/public-sharing decisions must be revalidated against PostgreSQL before results are returned.
- PDF/DOCX attachment extraction runs on the attachment queue with hard byte, page, ZIP-entry, text-size, and wall-clock limits. Updating an attachment clears stale extracted text before a new extraction and search-index job.
- Optional per-provider SSO group sync only honours mappings an administrator created through `/api/sso/group-mappings*`. A provider can neither create workspace groups nor attach users to unmapped ones, and the default group cannot be mapped. Provenance is recorded only for memberships SSO itself created, so pre-existing manual memberships are never revoked.
- `POST /api/sso/test` verifies a provider against the live identity provider and stamps `verified_at`. SSO enforcement additionally requires `last_successful_login_at`, so a workspace cannot enforce SSO through a provider nobody has signed in with. Changing an endpoint or credential field clears the verification.
- Attachment content extraction tracks `content_index_status` (`pending|processing|ready|skipped|failed`) with a safe `content_index_error` code. Permanently unreadable files end as `skipped`/`failed` instead of retrying forever; a startup reconciler returns crashed `processing` rows to `pending`.
- Core SSO supports OIDC Authorization Code with PKCE/state/nonce, signed SAML responses bound to stored request IDs, and LDAP service/user binds with escaped filters and bounded search. Outbound IdP/directory traffic is restricted by `SSO_ALLOWED_ENDPOINTS`. SSO credentials are encrypted with `APP_SECRET`, redacted in responses, and never placed in queue payloads or logs.
- Web Push compose defaults are intentionally empty; set all VAPID variables together when enabling push notifications.
- `migration:codegen` reads env from `../../.env`; if the file is missing, the command fails.
- Runtime image now includes headless `chromium` + Cyrillic-capable fonts for PDF export, and sets default `PDF_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium`.
- The repository includes lock/override/patched dependencies — do not remove seemingly redundant pins without verification.

---

## 8) Useful external links

- Main documentation: https://docmost.com/docs
- Development section (mentioned in README): https://docmost.com/docs/self-hosting/development
- Localization platform: https://crowdin.com/
- i18next backend docs (for the current stack): https://github.com/i18next/i18next-http-backend

---

## 9) Localization (translations)

- Source of UI translations: `apps/client/public/locales/<locale>/translation.json`.
- Base locale and fallback: `en-US`.
- Crowdin sync config: `crowdin.yml` (source = `en-US/translation.json`, target = `%locale%`).
- When adding new user-facing strings:
  1. update `en-US/translation.json`;
  2. add keys in other locales as well (at minimum stub/copy if translation is handled externally);
  3. verify keys are used via `react-i18next` (`useTranslation`);
  4. separately review static PWA strings in `apps/client/public/{manifest.json,sw.js,offline.html}`, because they are not loaded through i18next.

---

## 10) Rule for keeping this file up to date

**You must update `AGENTS.md` for any changes affecting:**

- run/build/test/migration commands;
- directory structure and entry points;
- linters/formatters/style rules;
- required env and runtime versions;
- CI/CD process or container workflow;
- localization workflow and translation storage paths.

If a change is not reflected in `AGENTS.md`, the automation task is considered incomplete.

## RAG evidence quality verification

The database quality runner defaults to the operator-selected LM Studio at
`http://127.0.0.1:1234/v1`. Its test-only `apps/server/test/ai-quality-provider-proxy.mjs`
records actual synthetic inference requests without authorization headers;
`node --test apps/server/test/ai-quality-provider-proxy.test.mjs scripts/rag-quality-benchmark.test.mjs`
checks capture boundaries and oracle scoring. Corpus v5 has 200 database cases,
including filter-override questions; complete row sets are audited through the
private result reader after inference. These checks do not mark human review or
the combined RAG benchmark complete. See `tests/rag-quality/README.md`.

`--quality-scope=rag` provisions the 80 document fixtures in one space and records
actual local ranking/canonical loads through the explicit isolated preload.
`node --test apps/server/test/ai-quality-retrieval-capture.test.mjs` checks that
observation does not change results or mix overlapping requests. Empty local
retrieval and missing human refusal annotations must remain failed/unmeasured.

- The optional per-space `evidence-v1` profile uses `structured-knowledge-v3`; metadata write version 3 is required for its synchronization. `legacy-v1` retains canonical evidence and citation safety fixes.
- Validate the 200-question synthetic corpus and evaluator with `node --test scripts/rag-quality-benchmark.test.mjs`. Regenerate fixtures with `node scripts/generate-rag-quality-corpus.mjs`.
- Score recorded, human-reviewed runs with `node scripts/rag-quality-benchmark.mjs results.jsonl report.json holdout evidence-v1`; read `tests/rag-quality/README.md` before running a quality experiment. Unit tests do not establish production relevance or faithfulness.
- Run real database Agent traces against an unauthenticated loopback model with `node apps/client/e2e/database/run-live.mjs --ai-quality --quality-split=tuning`; use `--quality-provider=http://127.0.0.1:1234/v1`, `--quality-model=google/gemma-4-12b-qat` and optional `--quality-limit=6`. The isolated PostgreSQL/Redis/application harness never loads `.env`, applies real ACL/content exclusions, writes no approved model changes and stores unreviewed results under `artifacts/database/live`. Holdout is a separate `--quality-split=holdout` run after fixing settings.
- Isolated Open WebUI first startup may download embeddings; `OPEN_WEBUI_COMPAT_STARTUP_TIMEOUT_MS` accepts 1000-900000 ms. Use a unique `COMPOSE_PROJECT_NAME`; the runner removes only that test stack.

## Local results and graphs

Reports, captures, and run results stay in
local ignored directories. Do not add them to Git, including with `git add -f`.
Source files, required test fixtures, and reference data remain in Git.
After cloning, generate the graph with the standard project command before
using it; a graph preserved in Git history is not required.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.

Rules:
- When graphify-out/graph.json exists, use the graph before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. For a precise structural lookup, run a terse `file:line` command — `graphify def NAME`, `graphify callers NAME` / `graphify callees NAME` (add `--depth 3` for callers of callers), `graphify chain FROM TO`, `graphify importers FILE`, `graphify tests NAME`, or `graphify outline FILE`; `callers` already cross-checks with rg, so do not grep again to confirm. Use `graphify query "<question>"` for a broad question about how a feature spans files. Read raw files only for the lines these commands point to. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. When the answer is under a Markdown heading, `graphify section "<heading>"` prints that section's text, so the .md need not be opened. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- Dirty graphify-out/ files are expected after hooks or incremental updates; dirty graph files are not a reason to skip graphify. Only skip graphify if the task is about stale or incorrect graph output, or the user explicitly says not to use it.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.
