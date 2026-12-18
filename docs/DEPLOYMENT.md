# Production deployment

This is the canonical deployment entry point for the Docmost fork. The root
`docker-compose.yml` is for local development only. Production deployments use
`compose.production.yml`, the optional checked-in `compose.typesense.yml`, an application image pinned by registry digest,
external PostgreSQL and file-storage volumes, and an external ingress network.

Use this guide together with:

- the [PostgreSQL production migration runbook](../apps/server/docs/postgresql-production-migration.md)
  for database preflight, migration, acceptance, and rollback;
- the [backup and restore runbook](./BACKUP_AND_RESTORE.md) for coordinated
  PostgreSQL and local-file-storage recovery, including its production
  state and external-volume workflow;
- the [operations index](./OPERATIONS.md) for related procedures and archived
  source navigation;
- the release notes for every version crossed during an upgrade;
- the [search runbook](./SEARCH.md) when Typesense is enabled.

The upstream Docmost installation guide describes a different image and
Compose topology. Do not use it as the production deployment procedure for
this fork.

## Prerequisites

### PDF renderer

Both Compose manifests start a dedicated, networkless `pdf-renderer`. The API
mounts its private Unix socket volume read-only at `/run/docmost-pdf-client`.
Keep one renderer per socket volume. The worker runs as `node`, with a read-only
root filesystem, temporary storage, a 1 GiB memory limit and no Linux capabilities,
application secrets or document-storage mount. The API resolves authorized
attachment images before sending the job. The worker admits up to two concurrent
jobs. The input and output limits are each 64 MiB. A residual attachment fetched
by the API is limited to 16 MiB. `PDF_RENDER_TIMEOUT_MS` bounds the complete job.
If the worker is unavailable, PDF export reports an error.

Ship `scripts/pdf-renderer/chromium-seccomp.json` with the exact Compose release.
Docker Compose reads this host-side file relative to `compose.production.yml`.
When transferring manifests separately, preserve that directory structure on
the machine running Compose. A missing profile prevents the renderer from
starting.
Its upstream is the [Playwright v1.62.1 Chromium seccomp policy](https://github.com/microsoft/playwright/blob/v1.62.1/utils/docker/seccomp_profile.json)
(Apache 2.0, local license beside the profile). The worker also allows Chromium's
`chroot` syscall within its unprivileged user namespace. Before changing the
image, kernel or profile, run `node apps/server/test/pdf-renderer-live.mjs IMAGE`
against the candidate on the target Linux architecture. This synthetic check
verifies Chromium's namespace and seccomp status, exported document content,
attachment authorization, timeout cleanup and absence of worker networking.

Standalone native installs use Chromium's own sandbox. When the kernel or
host policy also prevents the dedicated worker from starting Chromium, run
the worker on a compatible Linux node. Bind-mount a private directory owned
by its service UID at `/run/docmost-pdf` there. Forward its Unix socket to
the API host over an authenticated transport, for example OpenSSH:

```sh
ssh -nNT -o ExitOnForwardFailure=yes -o StrictHostKeyChecking=yes \
  -L /run/docmost-pdf-client/renderer.sock:/run/docmost-pdf/renderer.sock \
  pdf-forward@renderer.example
```

Provision the host key beforehand. Run the forward as the API service UID
with a private local socket directory and restrict the remote account to the
renderer socket. For a containerized API using this topology, mount the local
forwarding directory read-only at `/run/docmost-pdf-client` and omit the local
worker and its start dependency in the deployment manifest. A disconnected
forward fails PDF requests until the transport recovers.

### Host

The production host needs:

- Linux with Docker Engine and the Docker Compose v2 plugin;
- the repository checkout for the exact release being deployed;
- Node.js 22 and Corepack for the `production:db` operator commands;
- a reverse proxy or ingress that terminates HTTPS and supports WebSocket
  upgrades;
- root-owned locations for configuration, deployment state, and backups;
- storage outside the PostgreSQL volume for migration backups.

Run all repository commands below from the exact release checkout. Do not
deploy a moving branch or the `latest` tag.

## 0. Publish the release image

The normal publication path is a GitHub Release. The checked-in
`.github/workflows/docker.yml` runs on `release: published`. It builds and stages
one candidate using the repository's Docker Hub credentials. The candidate
job records the immutable digest in its summary. The production tests pull
that digest from the public repository, verify the OCI revision and version,
and use it for the entire acceptance suite. Service image staging and promotion
require a matching digest from the successful final acceptance step.

| Trigger | Source validation and integration | Production and browser acceptance |
| --- | --- | --- |
| Push to `main` | Both jobs | Deferred to full CI or publication |
| Pull request or manual CI | Both jobs | Fresh local image |
| Published release | Verified push results or both jobs in this run | Staged candidate by digest |
| Manual Docker publication | Both jobs | Staged candidate by digest |

For a release, the source check summary links to the qualifying CI attempt.
It must be a single successful `ci.yml` push to `main` in this repository for
the exact release SHA, started on the current UTC day. The date bound
preserves the maintenance review deadline. Both jobs and their steps must
have succeeded in that attempt. The lookup can wait eight 30-second intervals
for an active push. Missing, stale, failed, ambiguous or unreadable results
trigger fresh source checks. Only the lookup job needs `actions: read`.
When source results are reused, the release refreshes the production
dependency audit. The release always runs the migration, backup, runtime,
browser, MCP, collaboration and RAG acceptance checks.

To investigate a failure, compare the push attempt, release SHA, candidate
digest and production job in the run summaries. A manual CI run exercises
all checks independently without publishing. To roll back the workflow change,
revert it together with its gate contracts before tagging a new commit.

1. Align the root, client and server package versions, prepare release notes,
   and complete the required release verification.
2. Push the verified source and create a new `v${package.version}` tag pointing
   to that exact commit. Never move an existing release tag.
3. Publish the GitHub Release for that tag. A push to `main` runs CI but does
   not publish the Docker image by itself.
4. Follow the Docker Build and Push run for the release commit. Both its required
   gates and `Publish verified image` job must succeed. The workflow publishes
   `shererpro/docmost:${package.version}` first and then updates `latest`.
5. Resolve the versioned registry digest and check the OCI version/revision
   against the release tag before selecting it for production.

For an operator-approved early deployment, use the completed candidate job's
digest for `shererpro/docmost:candidate-<version>-<full-commit-sha>`. Verify both
OCI labels, local release acceptance and the production-copy rehearsal before
cutover. Record the outstanding CI run and check its final result. A failed
gate blocks promotion to the version and latest tags and requires operator review.

Publishing a GitHub Release alone does not prove that an image exists. The release
workflow checks out the tag; later commits on `main` are not included when that
release run is retried. Manual `workflow_dispatch` instead publishes
`manual-<commit-prefix>` and does not update `latest`.

The same workflow builds and starts the patched PostgreSQL 18 and optional
Typesense 30.2 images on Linux/amd64. The release summary records the verified
`POSTGRES_IMAGE` from Docker Hub and the repository and SHA-256 digest for
Typesense. Keep these values with the application digest for the selected release.
The tags for manual inspection are `postgres-<version>` and `typesense-<version>`.

For a new deployment, set `POSTGRES_IMAGE` in the operator environment file,
and copy `TYPESENSE_IMAGE_REPOSITORY` and `TYPESENSE_IMAGE_SHA256` there when
using the search overlay. For an existing
deployment, check the effective Compose configuration using the same ordered
environment and state files used for normal operation. An existing
`POSTGRES_IMAGE` in the state file selects the active database image. Retain
the previous references, rehearse the change on restored data and follow the
database procedure before switching the active state. Installations that omit
these settings use the pinned upstream images. Their packages can differ from
the patched release. On another architecture, select a separately verified
digest for that platform or retain the upstream reference.

If dispatch reports `Actions has been disabled for this repository` while the
permissions API says `enabled=true` and the workflow is `active`, diagnose the
GitHub execution restriction before changing YAML or choosing another publication
path. First inspect the repository Actions page. If GitHub says workflows are
not running on the fork due to the scale of Actions usage and offers maintainer
re-enablement, use the fork's explicit workflow-enablement confirmation. This
can be a separate step from the already enabled permissions/workflow API flags;
see [GitHub's fork-enablement instructions](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/configure-code-scanning/configure-code-scanning).
Verify execution after confirmation rather than assuming HTTP 204 restored it.
GitHub also documents a separate GitHub-controlled disabled state that cannot be
cleared by changing repository Actions permissions; see
[GitHub's repository Actions settings guidance](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository).
Record the failing endpoint, timestamp and request ID without credentials for
review. Preserve the required gates and the existing registry secrets.

## 1. Pin the release image

The release tag must be `v${package.version}`. The published application image
uses the version without the leading `v`. For example, release `v1.2.1`
publishes `shererpro/docmost:1.2.1`.

Pull the versioned image and resolve its immutable repository digest:

```bash
docker pull shererpro/docmost:1.2.1
docker image inspect \
  --format '{{range .RepoDigests}}{{println .}}{{end}}' \
  shererpro/docmost:1.2.1
```

Set `DOCMOST_IMAGE` to the returned
`shererpro/docmost@sha256:<digest>` value. `compose.production.yml` rejects a
tag-only application reference during startup.

## 2. Install configuration and deployment state

Create the root-owned directories:

```bash
sudo install -d -m 0750 /etc/docmost
sudo install -d -m 0700 /var/lib/docmost/deployment
sudo install -d -m 0700 /var/backups/docmost/postgres
```

Install the template and edit every placeholder without printing secrets to
the terminal or shell history:

```bash
sudo install -m 0600 .env.production.example /etc/docmost/docmost.env
sudoedit /etc/docmost/docmost.env
```

At minimum, set the immutable `DOCMOST_IMAGE`, public `APP_URL` and
`COLLAB_URL`, controlled `TRUSTED_PROXIES`, ingress network, independent
application/collaboration secrets, and matching PostgreSQL password and
`DATABASE_URL`. Keep this file root-readable only.

Create the non-secret deployment state file:

```dotenv
POSTGRES_VOLUME_NAME=docmost_postgres_20260821
DOCMOST_STORAGE_VOLUME_NAME=docmost_storage
MIGRATION_PHASE=ready
```

Save it as `/var/lib/docmost/deployment/postgres.env`, owned by root with mode
`0600`. The `production:db` tooling updates this file atomically. Never edit it
while the production Compose stack is running.

## 3. Prepare persistent resources and ingress

Create the external volumes named in the deployment state file:

```bash
docker volume create docmost_postgres_20260821
docker volume create docmost_storage
```

Create the external ingress network if it is not already managed by the
reverse-proxy stack:

```bash
docker network create edge
```

Configure ingress before admitting traffic:

- route `APP_URL` to `docmost:3000` on the external network, or to the API's
  loopback-bound host port;
- route `COLLAB_URL` to `collab:3001` and preserve WebSocket upgrades;
- terminate TLS for both public origins;
- set `TRUSTED_PROXIES` only to the ingress addresses or CIDRs you control.

The production Compose file requires the external network even when ingress
uses the loopback-bound host ports.

Production database migrations also require executable, idempotent maintenance
enter/exit hooks configured through `DOCMOST_MAINTENANCE_ENTER_HOOK` and
`DOCMOST_MAINTENANCE_EXIT_HOOK`. Implement and rehearse them before the first
upgrade. Follow the PostgreSQL runbook when a legacy topology also requires
`DOCMOST_ROLLBACK_HOOK`.

## 4. Validate and start a clean installation

Verify that the matching renderer profile is readable, then render the
effective configuration before creating containers:

```bash
test -r ./scripts/pdf-renderer/chromium-seccomp.json || exit 1
docker compose \
  --env-file /etc/docmost/docmost.env \
  --env-file /var/lib/docmost/deployment/postgres.env \
  -f compose.production.yml \
  config --quiet
```

Start the production stack:

```bash
docker compose \
  --env-file /etc/docmost/docmost.env \
  --env-file /var/lib/docmost/deployment/postgres.env \
  -f compose.production.yml \
  up -d
```

The enforced startup order is PostgreSQL health, image/database preflight,
one-shot schema migration, collaboration health, and API health. The API and
collaboration services run with `DATABASE_MIGRATION_MODE=external`; they never
apply migrations themselves.

Each long-running application container starts a first-party Node.js supervisor
as PID 1 and one API or collaboration child. The supervisor probes
`/api/health/live` every five seconds with a two-second timeout and a 60-second
startup grace. Three consecutive failures terminate only that child/container;
Compose `restart: unless-stopped` then restores the affected service without
restarting the other application process, PostgreSQL, or Redis. The supervisor
forwards an external `SIGTERM` or `SIGINT` and does not shorten the application's
ordinary graceful shutdown.

`/api/health/live` is process liveness only. Compose and ingress readiness must
continue to use `/api/health`, which verifies PostgreSQL and Redis. Do not route
traffic based only on liveness.

Inspect the completed one-shot services and long-running health state:

```bash
docker compose \
  --env-file /etc/docmost/docmost.env \
  --env-file /var/lib/docmost/deployment/postgres.env \
  -f compose.production.yml \
  ps -a
```

Do not treat a successful image pull or build as startup evidence. Confirm that
`image-preflight`, `db-preflight`, and `db-migrate` exited successfully, both
long-running application services are healthy, `/api/health` returns `200`,
both PID 1/child process trees are present, the setup/sign-in flow works, and
collaboration connects through its public origin before opening general ingress.
The immutable-image CI recovery smoke is the fault-injection evidence; do not
repeat `SIGSTOP` fault injection in production.

## 5. Upgrades and rollback

Before an upgrade:

1. Read every intervening release note and pin the candidate image by digest.
2. Create and verify a coordinated backup with the exact ordered production
   inputs and explicit deployment state, following the
   [backup workflow](./BACKUP_AND_RESTORE.md#production-inputs-and-recovery-boundary).
   Keep the source volumes, image, and separate secret escrow available.
3. Keep the previous application digest and PostgreSQL volume available.
4. Rehearse the exact change against a current production copy.
5. Run `corepack pnpm verify:release` against the candidate environment.
6. Run `corepack pnpm production:db -- preflight --json` and then
   `corepack pnpm production:db -- plan --json`.

Perform the change only through the documented migration workflow:

```bash
corepack pnpm production:db -- migrate --yes --json
```

The command leaves ingress closed and the deployment state in `acceptance`.
Complete the release-specific acceptance checks, then either roll back before
admitting writes or accept the deployment:

```bash
corepack pnpm production:db -- rollback --yes --json
corepack pnpm production:db -- accept --yes --json
```

After `accept`, automatic volume rollback is forbidden because the old database
does not contain newly accepted writes. Use a planned forward migration or a
DBA-approved recovery procedure instead.

## Canonical Typesense overlay and host-specific overlays

When `SEARCH_DRIVER=typesense`, always include the repository-owned
`compose.typesense.yml` in every `config`, `up`, `exec`, and `ps` command. It is
the canonical production definition for the Typesense service and its
application secret mount, limits, healthcheck, security controls, and log
rotation. The detailed operating procedure is in the search runbook.

Resource-limit, proxy, and monitoring overlays are deployment-owned files, not
generic release artifacts. If a host requires an additional Compose file, keep
it in the protected operations source for that host, copy it into the versioned
release directory, and include it in both `config` and lifecycle commands.

Never silently omit a mandatory host overlay. Validate the merged effective
configuration before the maintenance window. Do not substitute the local
`docker-compose.yml` for `compose.production.yml`.

## Verification boundary

Repository contract checks validate the checked-in topology and configuration:

```bash
corepack pnpm check:env
corepack pnpm check:production-db
corepack pnpm check:release-version
```

They do not prove registry publication, production capacity, host permissions,
ingress/TLS behavior, external integrations, a real upgrade, or rollback. Keep
that evidence with the deployment record.
