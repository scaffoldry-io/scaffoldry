# Pilot readiness and data-layer completion - implementation brief

> **Status:** Approved by Johann on 2026-12-06. Unblocked phases are scheduled in `README.md` as rows 219 to 226. Decision-gated phases stay labelled `5-9` to `5-12` until Johann settles their open decisions.

```
Title:  Close the pilot blockers, wire the Wave 1f data-layer screens, drain the data-door allow-list, and add basic operations runbooks.
Risk:   notable
Ask:    Approve Wave 5 and its order, or move phases. Settle the pilot identity provider decision to pull phase 8 to the front.
IfYes:  After bulk-writes phases 4 and 5 finish, agents execute the unblocked phases in order and deliver a pilot-ready appliance with one enforced data door and full steward screens.
IfNo:   The build agent stops after bulk-writes phase 5. Wave 1f features remain API-only, 21 files still bypass the data crate, and browser sign-in stays token-paste only.
Checks: Codebase measurements taken on 2026-12-06 on main (6756266). Governance unit tests (142 tests) and architecture audit pass. No product code changed.
```

## Where the project stands (measured 2026-12-06)

Measured on `main` (`6756266`) with `governance/scripts/next-phase.py`, `governance/scripts/audit-architecture.py`, and direct searches of `apps/web/src` and `crates/scaffoldry-server/src`:

| Fact | Measured state | Source |
| --- | --- | --- |
| Run-order progress | 216 of 218 numbered rows completed (8 completed in part). 2 rows remain open: 217 and 218 | `docs/plans/README.md` via `next-phase.py` |
| Active work in flight | Row 217 (`bulk-writes` phase 4) is open as draft PR #303 (`feat/bulk-writes-phase-4`). `purge` passes. `convert`, `recalc`, `flags_import`, and PATCH p95 remain in progress | `gh pr view 303`, `next-phase.py claims` |
| Data-door boundary | 21 `.rs` files remain in `DATA_DOOR_ALLOWED` (17 job, service, and auxiliary files, plus 4 core query and scope builders) | `governance/scripts/audit-architecture.py` |
| Wave 1f web screens | 0 calls in `apps/web/src` to `/data/datasets`, `/data/label-changes`, `/data/row-shares`, `/data/system-users`, `/label-floor`, `/audience/pending`, or `/conditions` | `grep` across `apps/web/src` |
| Import wizard | `ImportWizard.tsx` makes 0 calls to `apiClient` or `/import`. The server import pipeline and `preset: "other_tool"` have no UI | `apps/web/src/ImportWizard.tsx` |
| Built-in demo fallback | `AdminDesk.tsx` keeps `INITIAL_*` lists and demo personas. It is the sole exemption in `no-built-in-sample-data.test.ts` (50 `AdminDesk` references in 17 test files) | `apps/web/src/AdminDesk.tsx`, `no-built-in-sample-data.test.ts` |
| Studio save gaps | `AppBuilder.tsx` warns that canvas page layout changes are not stored. Studio views stay browser-local, and custom domain saves nothing | `apps/web/src/AppBuilder.tsx:816`, `docs/operations/playtest.md` |
| Browser sign-in | `foundation.md` phase 10 verifies OIDC JWTs, but no browser OIDC redirect exists. Users sign in by pasting an `scf_` token | `crates/scaffoldry-server/src/routes/auth.rs` |
| Snapshot expiry | `purge.rs` has 0 references to snapshot `expires_at`. Snapshots stay until removed by hand | `crates/scaffoldry-server/src/purge.rs` |
| MCP toolset budgets | Per-toolset limits are active (`core` 5,000, `data` 7,600, `build` 6,200, `governance` 5,000, `access` 2,000, `admin` 1,500 bytes). `governance` has 723 bytes free and `build` has 229 | `crates/scaffoldry-server/tests/mcp_conformance.rs`, `docs/plans/mcp-toolsets.md` |
| Architecture doc drift | `docs/ARCHITECTURE.md` Section 8 still lists the Data Layer, Catalog, and MCP Guidance as "Not Built" | `docs/ARCHITECTURE.md` |

## What finishes first (already numbered)

Keep rows 217 and 218 at the front of the queue:

1. **Row 217 (`bulk-writes.md` phase 4, PR #303):** Finish the million-row write limits, the retention aging fix, and the 50 ms concurrent PATCH p95 gate.
2. **Row 218 (`bulk-writes.md` phase 5):** Ship bulk single-field edits as an undoable job.

## Ordering rule for Wave 5

`next-phase.py available` stops scanning at any numbered row that contains `Needs`. Because of that rule, unblocked phases come first (rows 219 to 226), and decision-gated phases follow (`5-9` through `5-12`).

**Pilot priority note:** Browser OIDC sign-in (`5-9`, phase 8) is the single biggest blocker for real faculty and staff onboarding. Once Johann chooses the pilot identity provider, move phase 8 to the front of Wave 5 ahead of row 219.

## Phases

### Unblocked phases (scheduled as rows 219 to 226)

#### Phase 1 (row 219) - Server-backed ImportWizard and live view checks

Move `apps/web/src/ImportWizard.tsx` onto the server import routes (`/apps/{slug}/imports`). Users upload a file, inspect the server dry run and rejected-rows report, run a resumable import job, and pick `preset: "other_tool"` (`import-export.md` phase 6).

Clean up remaining Studio and live-view gaps from `docs/operations/playtest.md` and `1c-1`:
- Remove the non-saving custom domain input from `AppBuilder.tsx` (or label it clearly as not supported until domain binding is built).
- Keep the honest notice on canvas layout changes or hide non-persistent Studio-only filters.
- Run browser verification (`scripts/ui`) for Kanban moves, calendar, gallery, record delete/restore, and link fields against real PostgreSQL rows.

**Failing test first:**
1. A web test fails when `ImportWizard` completes without calling the server's dry-run and execute import endpoints, or when `preset: "other_tool"` is absent from the wizard.
2. A browser smoke test in `scripts/ui` creates real records, moves a Kanban card, opens calendar and gallery views, links two records, reloads, and verifies server persistence.

#### Phase 2a (row 220) - Drain the data-door allow-list, part 1 (17 files)

Move SQL on guarded tables (`dataset_records`, `record_index`, `record_keys`, `data_labels`, `label_changes`, `row_shares`, `row_share_rows`, `record_audience`) out of the 17 job, service, and auxiliary files in `DATA_DOOR_ALLOWED` into `crates/scaffoldry-data`:

- `repository_comments.rs`, `repository_undo.rs`, `repository_trash.rs`, `repository_snapshots.rs`
- `calc_jobs.rs`, `content_scan.rs`, `export_jobs.rs`, `import_jobs.rs`
- `purge.rs`, `holds.rs`, `webhooks.rs`, `connections.rs`
- `service/connections.rs`, `service/guest_admin.rs`, `service/guest_forms.rs`, `service/proposals.rs`, `service/synthesize.rs`

Delete all 17 entries from `DATA_DOOR_ALLOWED` in `governance/scripts/audit-architecture.py`. Behavior does not change.

**Failing test first:**
1. Add a test in `governance/scripts/test_audit_architecture.py` asserting `len(DATA_DOOR_ALLOWED) <= 4` and naming only the 4 core query/scope files.
2. All existing Rust integration tests for trash, undo, snapshots, imports, exports, purge, holds, webhooks, connections, and guests pass unchanged.

#### Phase 2b (row 221) - Drain the data-door allow-list, part 2 (4 core files)

Move the remaining 4 files in `DATA_DOOR_ALLOWED` into `crates/scaffoldry-data`:

- `crates/scaffoldry-engine/src/access.rs` (SQL compiler moves beside the query builders in `scaffoldry-data`, or returns a typed AST consumed inside `scaffoldry-data`)
- `crates/scaffoldry-server/src/repository.rs`
- `crates/scaffoldry-server/src/repository_index.rs`
- `crates/scaffoldry-server/src/repository_links.rs`

Empty `DATA_DOOR_ALLOWED` completely. The architecture audit now enforces one data door across the entire codebase, not just new files.

**Failing test first:**
1. `governance/scripts/test_audit_architecture.py` asserts `DATA_DOOR_ALLOWED == {}`.
2. `million_rows_test` and `access_scope_paths_test` pass with no latency regression.

#### Phase 3 (row 222) - Read-path parity, snapshot expiry, and audience cleanup

Close the security and lifecycle gaps left open in `data-layer.md` phases 3, 3b, and 10 and `import-export.md` phase 5:

- Apply live row shares and accepted audience fields consistently on exports, the older offset list (`sort_field` / formula filter), and app-wide lists. Never expose fields outside the share or audience policy.
- Include label gates and audience grants in `access_review` and `explain` counts so admins and users see accurate row reach.
- Add snapshot expiry cleanup in `purge.rs` for expired `snapshots.expires_at` rows, skipping any app under a legal hold (`is_held`), with a ledger entry.
- Update `purge.rs` field-stripping and snapshot restore to reconcile `record_audience` when an audience field changes or disappears.

**Failing test first:**
1. A reader whose access comes only from a row share or audience field gets the exact same allowed rows and masked fields on export and offset-paged lists as on the cursor list.
2. `access_review` and `explain` reflect a category requirement and an audience grant.
3. An expired snapshot on an unheld app is purged by `purge.rs`. An expired snapshot on a held app survives.
4. Stripping an audience field removes its `record_audience` rows.

#### Phase 4 (row 223) - Desk screens for catalog policy, labels, and steward decisions

Build web UI (using the `apps/web/src/ui` kit, WCAG 2.2 AA, no browser dialogs) for the already-shipped `data-layer` phases 2d, 2e, 3, 6, and 6b APIs:

- **Dataset catalog settings (Admin / Compliance):** Edit `discoverability`, `restricted_fields`, `steward_position`, `request_fields`, and dataset `label_floor` with required reason.
- **Category requirements & row tags:** Edit category `requires` and `conditions` in Data Governance settings. View and edit row `_tags` in the record detail drawer while enforcing the removal gate.
- **Label-change steward desk:** List pending and scheduled changes. Show the plain evaluation page with `locked_out` first, gains and losses by position and unit, dependencies, and the open-work choice. Let stewards approve, change, decline, approve the communications plan, or withdraw.
- **Consumer notice & exceptions:** Show an `upcoming_changes` banner on affected apps and datasets, with a one-click exception request drawer and steward approval view.

**Failing test first:**
1. Vitest tests covering catalog policy save, label-floor raise, label-change evaluation rendering (`locked_out` first, no default open-work choice), communications plan approval, and the `upcoming_changes` exception flow.
2. `npm run ui:audit` passes with zero new findings on all new screens at desktop and 390 px width.

#### Phase 5 (row 224) - Desk screens for row shares, audience acceptance, and system users

Build web UI (using the `apps/web/src/ui` kit) for the already-shipped `data-layer` phases 3b, 9, and 10 APIs:

- **Row shares:** Request a row share from selected rows or the record drawer (justification, expiry, fields, read/write). Show a steward approval queue with the server assessment and unusual flags. List live shares with early revoke.
- **Audience acceptance & conditions:** Add a steward queue for pending receiving-unit audience acceptances (`GET /data/datasets/{id}/audience/pending`). Add an Admin and Compliance editor for person condition expiry dates (`PUT /admin/people/{eppn}/conditions/{id}`).
- **Automation system users:** In Admin → Flows (and flow settings), register a flow as a system user with an owner, inspect its grants as sentences, approve scoped grants with review dates, and revoke grants.

**Failing test first:**
1. Vitest tests covering row-share request and steward decision, receiving-unit acceptance, person condition update, and system-user grant approval/revocation.
2. `npm run ui:audit` passes with zero new findings on desktop and phone widths.

#### Phase 6 (row 225) - Operational completeness of Wave 1f data workflows

Close the backend workflow gaps marked "Not done" across `data-layer.md` phases 3b, 5, 6, 6b, 9, and 10:

- **Review findings & held changes:** Store every matching row id for a review finding (in a small finding-rows join table, not just 5 samples) so confirming a finding proposes the full set. Add a background job that applies held `new_work_only` label changes once open work ends.
- **Scheduled label-change communications:** Send timeline reminders, day-of notices, and a closing summary report to the steward. Surface `upcoming_changes` on single-record reads and over MCP. Notify automation system-user owners on affected datasets.
- **Share, condition, and automation notices:** Notify the requester and grantee when a row share is approved, refused, or expires. Add a per-person live share quota setting (`access.max_row_shares`). Send reminders before a person condition or a system-user grant lapses. Check system-user grants and category gates during flow dry runs.

**Failing test first:**
1. A review finding over 25 matching rows proposes all 25 rows on confirmation.
2. A held `new_work_only` change applies automatically after the blocking task closes.
3. Scheduled-change reminders, share decision notices, condition lapse reminders, and system-user lapse alerts land in the inbox with zero record values.
4. A flow dry run fails with `system_user_not_granted` when a system user lacks a required grant.

#### Phase 7 (row 226) - Production operations, authority templates, and doc sync

Deliver the operational basics an institutional IT team requires before running a real pilot:

- **Backup and restore runbook + test:** Document and script PostgreSQL backup (`pg_dump` / basebackup) and restore in `docs/operations/backup-restore.md`, including verifying `governance_ledger` SHA-256 chain integrity after restore and recording a measured recovery time.
- **Structured logging and basic metrics:** Emit structured JSON logs (request id, route, status, latency, job name/duration) controlled by standard env configuration, plus a `/metrics` or admin diagnostics summary without adding non-whitelisted dependencies.
- **Default authority matrix templates:** Add documented, one-click starting templates in the Authority console (for example, college-level privacy delegates rather than one central privacy officer) to avoid the 74-item/week bottleneck measured in `docs/measurements/authority-simulation.md`.
- **Documentation sync:** Update `docs/ARCHITECTURE.md` Section 8 so it accurately separates what is now built (Data Layer, Catalog, MCP Guidance, MCP Toolsets) from what remains planned, and update `docs/operations/playtest-gcp.md` with standalone-project IAP OAuth setup and the `gcloud run services proxy` fallback.

**Failing test first:**
1. An integration or script test backs up a seeded database, restores it to a fresh database, boots the server, and passes ledger chain verification.
2. Applying a delegated authority template via the API passes the authority simulation with zero approver over 50 items/week.

---

### Decision-gated phases (wait on Johann's open decisions in `README.md`)

#### Phase 8 (row `5-9`) - Browser OIDC sign-in (Authorization Code + PKCE)

*Needs Johann's decision on the pilot identity provider and redirect flow.*

Add standard OAuth 2.0 / OIDC Authorization Code with PKCE browser login to the web desk and server, building on `foundation.md` phase 10 token verification:

- Configure provider authorization/token endpoints and client ID in `platform_settings` (`oidc.authorization_endpoint`, `oidc.token_endpoint`, `oidc.client_id`). Keep Scaffoldry as a relying party only (never an issuer).
- Web desk shows **Sign in with [Institution]** when configured, exchanges the code via PKCE, and stores the session cleanly. Keep `Paste your token` as a secondary admin/bootstrap option when needed for `setup-token`.
- Preserve `401` on revoked/inactive SCIM users and keep `platform_admin` strictly from stored role rows.

**Failing test first:**
1. End-to-end test against a local mock OIDC provider: browser redirect with PKCE state/nonce, callback exchange, valid session on `/api/v1/auth/me`, rejection on mismatched state or wrong `aud`/`iss`, and rejection when the SCIM user is inactive.

#### Phase 9 (row `5-10`) - Remove built-in demo state from `AdminDesk.tsx` (completes `1c-3`)

*Needs Johann's decision on removing built-in demo people and mock workspaces from `AdminDesk.tsx`.*

Remove `INITIAL_WORKSPACES`, `INITIAL_APPS`, `INITIAL_AUTOMATIONS`, `INITIAL_LEDGER`, and the client-side persona/Impersonation Hub fallback from `apps/web/src/AdminDesk.tsx`. Update the 50 `AdminDesk` test references across 17 files in `apps/web/src/test/` to mock server responses explicitly, and delete the `FALLBACK_ALLOWED` exemption from `apps/web/src/test/no-built-in-sample-data.test.ts`. Real impersonation remains in Admin → People.

**Failing test first:**
1. Remove `FALLBACK_ALLOWED` in `no-built-in-sample-data.test.ts` and confirm the test fails on `AdminDesk.tsx` before cleanup and passes after.
2. Loading the desk signed out makes zero requests for hardcoded slugs like `cs-ai-benchmarks` and never flashes built-in apps.

#### Phase 10 (row `5-11`) - Data-layer completion: app grants, narrowed review, and stewards

*Needs Johann's decision on requiring system users for all flows and proceeding with `data-layer.md` phases 4, 7, and 8 now.*

Complete the remaining Version 1 governance pieces in `docs/plans/data-layer.md`, now safe because Phase 2b (`5-3`) emptied `DATA_DOOR_ALLOWED`:

- **App grants (`data-layer.md` phase 4):** Two-identity enforcement (person grant AND app grant to the dataset).
- **Narrowed app review (`data-layer.md` phase 7):** UI, view, and layout changes by workspace owners skip policy review. Dataset grants, writes, exports, and schema or label changes remain governed.
- **Steward hierarchy and cross-unit visibility (`data-layer.md` phase 8):** Steward resolution with deputies, cross-unit read visibility reports for local stewards, and (if approved) requiring every flow to run as a system user.

**Failing test first:**
1. An app without a dataset grant gets `403` even when the caller holds a personal grant. An app with a read grant cannot write.
2. Changing a view layout applies without policy review, while adding a dataset grant requires approval.
3. A local steward sees cross-unit reads of their unit's rows in the visibility report.

#### Phase 11 (row `5-12`) - Full-institution portable export and MCP template/review tools

*Needs Johann's decisions on full-institution export format (and BPMN XML) and adding MCP template tools.*

- **Full-institution portable export:** Export an institution's datasets, manifests, settings, process definitions, OSCAL artifacts, and SHA-256 ledger in documented JSON/JSONL formats with a standalone verification script that checks ledger integrity without running Scaffoldry.
- **MCP governance & template tools:** Add an MCP tool for submitting AI review findings inside the `governance` toolset (723 bytes free in the 5,000-byte limit) and, if approved, `list_templates` / `instantiate_template` inside `build` (or trimmed descriptions) while keeping every agent combination under the 24,000-byte and 45-tool cap.

**Failing test first:**
1. Export a seeded institution, verify the archive offline with the standalone verifier, and confirm a tampered ledger line fails verification.
2. `mcp_conformance` passes every per-toolset limit and all 26 agent toolset combinations under 24,000 bytes.

## Deliberately deferred (not in Wave 5)

Do not pull these into Wave 5 unless a pilot specifically requires them:

- **Kubernetes cluster management.** The server is already stateless with `/readyz`, 30-second graceful `SIGTERM` drain, and a single container image. Keep Docker Compose on one Linux machine as the appliance default. Write a thin Helm chart only if a customer asks to deploy into an existing cluster.
- **OpenUI Lang declarative pages (`declarative-pages.md`).** Remains parked per its assessment.
- **Multi-institution single-database hosting.** Keep one database per institution.
- **Deferred data-layer extras:** Expedited urgent label-change path (`6c`), standing share policies, external collaborators, extra unit tags for joint appointments, and run-level no-write-down lineage (`9b`).
- **Git export of app definitions and ledger head hash.** Remains in Open Decisions until a central IT pilot asks for Mode B Git sync.

## Rules for every phase

1. Write the failing test first and verify it fails for the expected reason.
2. Follow every cross-brief rule in `docs/plans/README.md` (PostgreSQL as single source of truth, two-instance test cases for new write routes, `write_record` and `purge::destroy` invariants, closed error codes in `ux-standards.md`, WCAG 2.2 AA kit components, no browser dialogs, no swallowed errors).
3. Add no third-party dependency without Johann's approval and a passing `governance/scripts/audit-licenses.py` run.
4. Keep every new or changed desk screen clean under `npm run ui:audit`.

## Enterprise objections

| Objection | Answer |
| --- | --- |
| Why finish desk screens before adding more backend features? | Eight Wave 1f phases already shipped in the API with zero calls from `apps/web/src`. Stewards and compliance officers cannot evaluate label changes, approve row shares, or manage system users through curl. |
| Why split draining `DATA_DOOR_ALLOWED` into two phases? | Moving 17 straightforward job/service files first shrinks the allow-list from 21 to 4 cleanly in one session. The remaining 4 files hold the SQL query and scope builders and need dedicated million-row verification. |
| Why keep OIDC sign-in at `5-9` if it is the top pilot blocker? | `next-phase.py` stops scanning at any row marked `Needs`. Keeping unblocked work ahead lets build agents keep shipping while Johann decides the pilot provider. The moment that decision lands, phase 8 moves to the front. |
| Why defer Kubernetes and OpenUI? | Both add heavy operational or runtime complexity before a first pilot is running. The server is already container-ready and stateless, so deferring Kubernetes costs nothing today. |
| Why add backup/restore testing before a pilot? | Campus IT will not put real FERPA or operational data into an appliance without a tested restore procedure and proof that the SHA-256 ledger still verifies after recovery. |
| Will adding desk screens or parity checks regress million-row performance? | Phase 2b and Phase 3 keep the existing `million_rows` and `million_rows_with_audience` CI limits untouched. No limit may be relaxed. |

## Prompt for the session

```
Read docs/plans/pilot-readiness.md and docs/plans/README.md.
Implement phase N only.
Write the failing test first and confirm it fails for the right reason.
Do not add a dependency unless approved in docs/plans/README.md.
Run the Rust, web, and governance checks for the touched area, plus `npm run ui:audit` for UI phases.
Stop when the tests listed for phase N pass, and report the measured results.
```
