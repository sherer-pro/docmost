# Space administration and template policies

## Space trash

`DELETE /api/spaces/:spaceId` moves the space to trash. The existing permission
to manage space settings is required. The space keeps its slug, archive state,
pages, files, history, sharing configuration, and page trash. Ordinary space and
page routes and public links are suspended while the space is in trash.

Workspace owners and administrators can list trash via
`GET /api/spaces/administration?status=trash`. The response includes `deletedAt`
and `purgeAt`. Other list filters omit trashed spaces. The owner or administrator
must meet the space's current authentication requirements to call either
`POST /api/spaces/:spaceId/actions/restore` or
`POST /api/spaces/:spaceId/actions/purge`. Both accept the listed `deletedAt`
timestamp in the request body so an action from an older trash entry cannot
affect a newer entry.

The restoration window is 30 elapsed days. The API process checks for expired
entries once per minute and retries entries blocked by outstanding cleanup work.
Restore and purge lock the same space row. Restoration preserves the archive
state and uses current memberships and page permissions. Workspace owners retain
the ability to manage members and settings if the space loses its last space
administrator during retention.

The migration gives existing space tombstones a new 30-day window. Before
rolling back to an application version without space trash, restore or purge all
remaining entries and verify that the trash is empty. The down migration refuses
to proceed while entries remain. Purged content can only be recovered from a
backup that still contains it.

After building the monorepo, run
`node apps/client/e2e/database/run-live.mjs --space-trash-only` for the
isolated PostgreSQL, Redis, collaboration, and Chromium acceptance. Supply a
free `--subnet=10.x.x.0/28` if Docker's default address pools are exhausted.
The runner saves a receipt and screenshots under `artifacts/database/live`.

## Space list and settings

Space administration lives at `/settings/spaces`. Search matches names,
descriptions, and addresses before pagination. The default view shows active
spaces; archived and all-space views use the same stable, case-insensitive
name/UUID ordering and 20-item cursor pages. Filters and cursors live in the URL;
returning from settings also restores the saved list position, including after
reloading the settings page. Positions are saved for the current browser tab and
removed on sign-out.

`GET /api/spaces/administration` returns `SpaceAdministrationResponse` from
`@docmost/api-contract`. Workspace owners and administrators can see all their
workspace's spaces. Other users see accessible spaces, including page-only
access. Management details are limited to workspace administrators and direct
or group space administrators. Until required MFA/SSO is satisfied, the response
contains identity, archive status, and the sign-in requirement only. It never
returns provider URLs, credentials, models, instructions, or complete AI
configuration. AI states describe configuration and enablement, not a successful
provider health check. Public-link permission does not imply published content.
The existing `GET /api/spaces` contract remains available.

## Settings pages

`/settings/spaces/:spaceSlug/:section` retains global settings navigation and
provides eight sections: `general` (the default), `members`, `access`,
`documents`, `templates`, `navigation`, `ai`, and `maintenance`. Mobile layouts
use a section selector. Space menus and the `/spaces` catalog open these pages.
Creating a space from the administrative list opens its settings; creating from
the user catalog retains the content-first flow.

General settings lets an administrator select a readable, active ordinary page
in the same space. The nullable choice is stored separately so space metadata
never exposes an inaccessible starting page. Entering `/s/:spaceSlug` resolves
the choice with the current viewer's permissions. If the choice is absent,
unreadable, archived with the space, moved to another space, or deleted, the
overview opens. The sidebar Overview link also opens the overview directly.
Migration `20261206T170000-space-home-pages` starts with an empty mapping and
leaves existing spaces on the overview. Hard-deleting a page or space removes
its mapping. Rolling back the migration removes saved starting-page choices.

General, document, access, navigation, and template forms have explicit Save and
Cancel actions. Background refreshes do not replace dirty input; failures retain
it for retry. Template group permissions use a separate revision-checked form.
Revision conflicts require explicitly loading saved values before editing again.
Icon, member, label, export, archive, restore, and delete actions are independent
of form cancellation. Router navigation, including Back/Forward, uses a shared
unsaved-change blocker; closing or reloading a tab uses `beforeunload`.

`PATCH /api/spaces/:spaceId` receives changed fields. The workspace and space are
locked, merged settings and public-link deletion are committed together, and
authorization/RAG events follow the commit. Existing SSO readiness and
administrator privilege checks apply. A changed address replaces the current
settings URL. AI details remain at `/settings/ai/spaces/:spaceSlug`; links with
`?from=space-settings` return to the space's `ai` section.

Workspace general settings contain workspace identity and page-history
retention. Their scope is explained next to the controls. Template management
belongs to each space.

## Active owners and space administrators

A workspace keeps at least one active owner. Manual membership and account
changes preserve the last active space Admin in each affected space, including
archived spaces. Only direct assignments and assignments through active groups
in the same workspace satisfy that check.

Membership and account operations that could remove the last grant acquire one
transaction-scoped advisory lock per workspace before reading memberships or
locking rows. The transaction uses PostgreSQL READ COMMITTED, so a waiter checks
the previous holder's committed state. The guard preserves healthy spaces and
allows grants that repair existing gaps. Direct database writes can bypass it.
Account activity here means local account state. Login availability, MFA and
SSO access are governed separately.

A complete group snapshot from the current verified identity provider revokes
its own stale memberships, even if a space loses its last explicit Admin.
Independent grants retain their effect. The workspace owner can appoint an
active replacement from the space Members settings using existing management
permissions. Normal MFA and SSO policies still apply. Changes to group
mappings or provider configuration made by an administrator still require
appointing a replacement first if the change would remove the last Admin.

The revocation takes effect in PostgreSQL before the target-space access check
for login or step-up. Existing account sessions can still use their remaining
permissions. API requests resolve current access and the revocation notification
refreshes live API sockets and collaboration connections through Redis. A
collaboration connection closes if it loses read access, or becomes read-only
if it loses write access. Delivery to open sockets depends on Redis. The next
collaboration message or connection also rechecks persisted access.

Before upgrading, check that each workspace has an active owner who can sign
in and manage its spaces. Repair existing gaps in owner and space Admin
assignments. An independent space Admin lets space-level administration
continue through IdP membership changes.

The change requires no schema migration. Drain old API instances and in-flight
membership writes before re-enabling those operations on the new version. Run
the updated collaboration process alongside the updated API and ensure Redis
pub/sub permissions include `docmost:auth:sso-group-revoked:v1`. All writers
must follow the lock protocol. Apply the same drain during rollback.

## Template policy transition

The template decision chain is `PAGE_TEMPLATES_ENABLED` on the server, local
space enablement, local action permissions, and existing group restrictions.
Ordinary group restrictions are intersected. Owners and workspace/space
administrators bypass group restrictions, but still obey the server and space
policy. This applies to the editor, linked-page updates, and AI template tools.
Other workspace AI/MCP policies remain separate and continue to apply.

Migration `20260919T180000-space-owned-template-policy.ts` changes each stored
space policy to `old local enabled AND old workspace enabled`. A missing
workspace policy means disabled. The environment switch is deliberately excluded
from data migration. Missing space policies and new spaces remain disabled.
Action permissions, templates, linked pages, and page contents are preserved.

The migration records original rows in `page_template_workspace_gate_backup`
and workspace/group policy snapshots in `page_template_workspace_gate_context`.
It increments local policy revisions so stale clients receive a conflict.
Rollback takes policy-table locks, verifies every current policy against the
migrated snapshot, and refuses if a policy was changed, added, or removed.
Only an unchanged dataset can restore the exact original local flags and
revisions. After later policy edits, use a coordinated backup recovery rather
than forcing the down migration. Do not delete these service tables manually.

For compatibility, local policy reads retain `workspaceEnabled: true`.
`GET /api/pages/templates/policies/workspace` returns `enabled: true`,
`revision: 0`, the real `systemEnabled`, and `deprecated: true`.
The former workspace PATCH returns HTTP 410 with
`page_template_workspace_policy_retired`. No workspace template switch affects
runtime behavior. Space and group writes keep `expectedRevision` checks.

### Using a template

The template catalog accepts `collection=favorites` or `collection=recent`.
Filtering and ordering happen before pagination and keep the existing space
and page permission checks. Recent usage comes from the caller's operations.

`GET /api/pages/templates/:pageId/preview` checks source access and the
permission to use that template kind. A regular template previews the current
document. A synchronized template previews its latest published revision.
The response includes an opaque `version`. Creation and application to an
empty page accept it as `expectedTemplateVersion`. A changed source returns
HTTP 409 with `page_template_source_changed`. The client refreshes the preview
and waits for confirmation. Clients that omit the version remain supported.

## Verification

Client unit tests cover independent saves, retained drafts, revision conflicts,
and navigation blocking. Run `corepack pnpm --filter ./apps/client test`.
Browser acceptance uses synthetic API data with the real application routes:
`node apps/client/e2e/space-administration/run.mjs`.
It covers both entry points for creation, list recovery, keyboard focus, saves,
revision conflicts, all eight settings sections, two themes, English/Russian,
and 360/768/1440 px viewports. It checks both 200% text-size reflow and actual
200% Chromium browser zoom in every settings section, both languages, and both
themes. The zoom scenario uses a temporary isolated browser profile and a local
test-only extension; it does not install anything in the user's browser.
These checks do not establish physical-device acceptance or provider connectivity.

Settings and editor routes remain lazy. The clean release build fits the existing
260,000-byte initial JavaScript gzip budget and the isolated Excalidraw allowance
of 1,821,659 raw bytes. The release retains these budgets and importer checks.

The PostgreSQL acceptance suite requires an explicitly supplied, disposable
local database whose name ends in `_test`. Set
`SPACES_ADMIN_TEST_DATABASE_URL`, then run
`corepack pnpm --filter ./apps/server exec jest --config test/jest-e2e.json --runInBand test/space-administration.e2e-spec.ts`.
It creates and removes its own uniquely named schema. It covers filters,
pagination, role projections, MFA/SSO, atomic rollback, migration combinations,
content preservation, and refusal of unsafe rollback.

The membership invariant suite applies the current migrations to its own
schema in a disposable local PostgreSQL database ending in `_test`. Set
`MEMBERSHIP_INVARIANT_TEST_DATABASE_URL`, build `@docmost/api-contract`, and run
`corepack pnpm --filter ./apps/server test:e2e --runInBand membership-invariant.e2e-spec.ts`.
It verifies ownership and space Admin transfers, rollback of manual SSO
changes, and competing membership operations on separate database connections.
Set `MEMBERSHIP_INVARIANT_TEST_REDIS_URL` to an isolated loopback Redis to also
exercise authoritative SSO revocation with existing login sessions and live
collaboration connections.
