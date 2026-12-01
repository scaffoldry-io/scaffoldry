//! PostgreSQL 17 Repository Layer with Cryptographic Ledger Hash Chain Verification
//! Enforces:
//! - NIST OSCAL 1.1.2 AU-02 cryptographic immutable audit ledger verification on startup.
//! - Relational persistence for Workspaces, Collaborators, Records, Sessions, and Ledger.
//! - Institutional scale performance (1,000+ workspaces and collaborators).
//! - Dedicated background worker architecture to isolate synchronous postgres driver from Tokio runtimes.

pub use crate::repository_index::{
    build_aggregate_sql, build_indexed_sql, AggregateFunction, AggregateGroupRow, AggregatePlan,
    AggregateResultRaw, IndexPhase, IndexedClause, IndexedQuery, IndexedSort, IndexedValue,
};
use crate::state::{
    AuthSession, AuthUser, CollaboratorRecord, DatasetRecord, OrganizationNode, RoleRow, ScimGroup,
    ScimUser, WorkspaceRecord,
};
use chrono::Utc;
use postgres::{Client, NoTls};
use scaffoldry_core::{
    AutomationRule, DecisionType, LedgerEntry, LedgerError, ProcessInstance,
    ProcessStatus, PublishedDataset, GENESIS_PREVIOUS_HASH,
};
use scaffoldry_engine::AppManifest;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::mpsc::{channel, sync_channel, Sender};

const SCHEMA_0001: &str = include_str!("../../scaffoldry-core/migrations/0001_initial_schema.sql");
const SCHEMA_0002: &str =
    include_str!("../../scaffoldry-core/migrations/0002_workspaces_and_ledger.sql");
const SCHEMA_0003: &str =
    include_str!("../../scaffoldry-core/migrations/0003_persist_apps_and_datasets.sql");
const SCHEMA_0004: &str =
    include_str!("../../scaffoldry-core/migrations/0004_organization_scope.sql");
const SCHEMA_0005: &str =
    include_str!("../../scaffoldry-core/migrations/0005_process_instances.sql");
const SCHEMA_0006: &str = include_str!("../../scaffoldry-core/migrations/0006_role_source.sql");
const SCHEMA_0007: &str = include_str!("../../scaffoldry-core/migrations/0007_record_version.sql");
const SCHEMA_0008: &str =
    include_str!("../../scaffoldry-core/migrations/0008_schema_migrations.sql");
const SCHEMA_0009: &str =
    include_str!("../../scaffoldry-core/migrations/0009_ledger_append_only.sql");
const SCHEMA_0010: &str = include_str!("../../scaffoldry-core/migrations/0010_app_workspace.sql");
const SCHEMA_0012: &str = include_str!("../../scaffoldry-core/migrations/0012_api_tokens.sql");
const SCHEMA_0013: &str =
    include_str!("../../scaffoldry-core/migrations/0013_platform_settings.sql");
const SCHEMA_0014: &str = include_str!("../../scaffoldry-core/migrations/0014_record_table_id.sql");
const SCHEMA_0015: &str = include_str!("../../scaffoldry-core/migrations/0015_record_index.sql");
const SCHEMA_0016: &str = include_str!("../../scaffoldry-core/migrations/0016_record_search.sql");
const SCHEMA_0021: &str = include_str!("../../scaffoldry-core/migrations/0021_positions.sql");
const SCHEMA_0022: &str =
    include_str!("../../scaffoldry-core/migrations/0022_record_created_by.sql");
const SCHEMA_0023: &str =
    include_str!("../../scaffoldry-core/migrations/0023_workspace_guards.sql");
const SCHEMA_0019: &str = include_str!("../../scaffoldry-core/migrations/0019_rule_versions.sql");
const SCHEMA_0024: &str = include_str!("../../scaffoldry-core/migrations/0024_proposal_rules.sql");
const SCHEMA_0011: &str = include_str!("../../scaffoldry-core/migrations/0011_app_proposals.sql");
const SCHEMA_0027: &str = include_str!("../../scaffoldry-core/migrations/0027_record_history.sql");
const SCHEMA_0026: &str = include_str!("../../scaffoldry-core/migrations/0026_jobs.sql");
const SCHEMA_0046: &str = include_str!("../../scaffoldry-core/migrations/0046_calc_status.sql");
const SCHEMA_0047: &str = include_str!("../../scaffoldry-core/migrations/0047_view_as_token.sql");
const SCHEMA_0048: &str = include_str!("../../scaffoldry-core/migrations/0048_disclosure_log.sql");
const SCHEMA_0049: &str = include_str!("../../scaffoldry-core/migrations/0049_app_views.sql");
const SCHEMA_0050: &str = include_str!("../../scaffoldry-core/migrations/0050_view_anchors.sql");
const SCHEMA_0051: &str = include_str!("../../scaffoldry-core/migrations/0051_files.sql");
const SCHEMA_0052: &str = include_str!("../../scaffoldry-core/migrations/0052_file_scans.sql");
const SCHEMA_0053: &str = include_str!("../../scaffoldry-core/migrations/0053_cache_versions.sql");
const SCHEMA_0054: &str = include_str!("../../scaffoldry-core/migrations/0054_people_indexes.sql");
const SCHEMA_0055: &str =
    include_str!("../../scaffoldry-core/migrations/0055_member_app_scope.sql");
const SCHEMA_0056: &str = include_str!("../../scaffoldry-core/migrations/0056_imports.sql");
const SCHEMA_0057: &str = include_str!("../../scaffoldry-core/migrations/0057_hierarchies.sql");
const SCHEMA_0058: &str = include_str!("../../scaffoldry-core/migrations/0058_coordinates.sql");
const SCHEMA_0059: &str = include_str!("../../scaffoldry-core/migrations/0059_access_grants.sql");
const SCHEMA_0060: &str = include_str!("../../scaffoldry-core/migrations/0060_synthetic.sql");
const SCHEMA_0061: &str = include_str!("../../scaffoldry-core/migrations/0061_page_settings.sql");
const SCHEMA_0068: &str = include_str!("../../scaffoldry-core/migrations/0068_acted_by.sql");
const SCHEMA_0070: &str = include_str!("../../scaffoldry-core/migrations/0070_policy_library.sql");
const SCHEMA_0071: &str = include_str!("../../scaffoldry-core/migrations/0071_authority.sql");
const SCHEMA_0072: &str = include_str!("../../scaffoldry-core/migrations/0072_access_requests.sql");
const SCHEMA_0073: &str = include_str!("../../scaffoldry-core/migrations/0073_access_drafts.sql");
const SCHEMA_0074: &str = include_str!("../../scaffoldry-core/migrations/0074_service_identity.sql");
const SCHEMA_0075: &str = include_str!("../../scaffoldry-core/migrations/0075_revoke_default_scim_credential.sql");
const SCHEMA_0076: &str = include_str!("../../scaffoldry-core/migrations/0076_client_usage.sql");
const SCHEMA_0077: &str = include_str!("../../scaffoldry-core/migrations/0077_proposal_trials.sql");
const SCHEMA_0078: &str = include_str!("../../scaffoldry-core/migrations/0078_app_templates.sql");
const SCHEMA_0079: &str = include_str!("../../scaffoldry-core/migrations/0079_app_snapshots.sql");
const SCHEMA_0080: &str = include_str!("../../scaffoldry-core/migrations/0080_archives.sql");
const SCHEMA_0081: &str = include_str!("../../scaffoldry-core/migrations/0081_retention.sql");
const SCHEMA_0082: &str = include_str!("../../scaffoldry-core/migrations/0082_legal_holds.sql");
const SCHEMA_0083: &str = include_str!("../../scaffoldry-core/migrations/0083_secrets.sql");
const SCHEMA_0084: &str = include_str!("../../scaffoldry-core/migrations/0084_policy_fetch.sql");
const SCHEMA_0085: &str = include_str!("../../scaffoldry-core/migrations/0085_library_health.sql");
const SCHEMA_0086: &str = include_str!("../../scaffoldry-core/migrations/0086_notifications.sql");
const SCHEMA_0087: &str = include_str!("../../scaffoldry-core/migrations/0087_email_outbox.sql");
const SCHEMA_0088: &str = include_str!("../../scaffoldry-core/migrations/0088_me_events.sql");
const SCHEMA_0089: &str = include_str!("../../scaffoldry-core/migrations/0089_delegations.sql");
const SCHEMA_0090: &str = include_str!("../../scaffoldry-core/migrations/0090_notification_prefs.sql");
const SCHEMA_0091: &str = include_str!("../../scaffoldry-core/migrations/0091_process_v2.sql");
const SCHEMA_0092: &str = include_str!("../../scaffoldry-core/migrations/0092_flows.sql");
const SCHEMA_0093: &str = include_str!("../../scaffoldry-core/migrations/0093_flow_state.sql");
const SCHEMA_0094: &str = include_str!("../../scaffoldry-core/migrations/0094_process_timers.sql");
const SCHEMA_0095: &str = include_str!("../../scaffoldry-core/migrations/0095_process_votes.sql");
const SCHEMA_0096: &str = include_str!("../../scaffoldry-core/migrations/0096_task_grants.sql");
const SCHEMA_0097: &str = include_str!("../../scaffoldry-core/migrations/0097_work_items.sql");
const SCHEMA_0099: &str = include_str!("../../scaffoldry-core/migrations/0099_webhooks.sql");
const SCHEMA_0100: &str = include_str!("../../scaffoldry-core/migrations/0100_webhook_finished.sql");
const SCHEMA_0101: &str = include_str!("../../scaffoldry-core/migrations/0101_connections.sql");
const SCHEMA_0102: &str = include_str!("../../scaffoldry-core/migrations/0102_connection_drift.sql");
const SCHEMA_0103: &str = include_str!("../../scaffoldry-core/migrations/0103_view_shares.sql");
const SCHEMA_0104: &str = include_str!("../../scaffoldry-core/migrations/0104_guests.sql");
const SCHEMA_0105: &str = include_str!("../../scaffoldry-core/migrations/0105_drop_dataset_relationships.sql");
const SCHEMA_0106: &str = include_str!("../../scaffoldry-core/migrations/0106_form_exposures.sql");
const SCHEMA_0107: &str = include_str!("../../scaffoldry-core/migrations/0107_guest_stops.sql");
const SCHEMA_0108: &str = include_str!("../../scaffoldry-core/migrations/0108_guest_operations.sql");
const SCHEMA_0109: &str = include_str!("../../scaffoldry-core/migrations/0109_data_labels.sql");
const SCHEMA_0110: &str = include_str!("../../scaffoldry-core/migrations/0110_content_findings.sql");
const SCHEMA_0111: &str = include_str!("../../scaffoldry-core/migrations/0111_content_guard.sql");
const SCHEMA_0112: &str = include_str!("../../scaffoldry-core/migrations/0112_policy_versions.sql");
const SCHEMA_0113: &str = include_str!("../../scaffoldry-core/migrations/0113_ledger_filters.sql");
const SCHEMA_0114: &str = include_str!("../../scaffoldry-core/migrations/0114_datasets.sql");
const SCHEMA_0115: &str = include_str!("../../scaffoldry-core/migrations/0115_session_toolsets.sql");
const SCHEMA_0116: &str = include_str!("../../scaffoldry-core/migrations/0116_record_keys.sql");
const SCHEMA_0117: &str = include_str!("../../scaffoldry-core/migrations/0117_record_units.sql");
const SCHEMA_0118: &str = include_str!("../../scaffoldry-core/migrations/0118_catalog.sql");
const SCHEMA_0119: &str = include_str!("../../scaffoldry-core/migrations/0119_catalog_requests.sql");
const SCHEMA_0120: &str = include_str!("../../scaffoldry-core/migrations/0120_row_labels.sql");
const SCHEMA_0121: &str = include_str!("../../scaffoldry-core/migrations/0121_review_findings.sql");
const SCHEMA_0122: &str = include_str!("../../scaffoldry-core/migrations/0122_label_changes.sql");
const SCHEMA_0123: &str = include_str!("../../scaffoldry-core/migrations/0123_label_change_schedule.sql");
const SCHEMA_0124: &str = include_str!("../../scaffoldry-core/migrations/0124_row_shares.sql");
const SCHEMA_0125: &str = include_str!("../../scaffoldry-core/migrations/0125_record_audience.sql");
const SCHEMA_0126: &str = include_str!("../../scaffoldry-core/migrations/0126_system_users.sql");
const SCHEMA_0098: &str = include_str!("../../scaffoldry-core/migrations/0098_flow_runs.sql");
const SCHEMA_0069: &str = include_str!("../../scaffoldry-core/migrations/0069_grant_review.sql");
const SCHEMA_0062: &str = include_str!("../../scaffoldry-core/migrations/0062_proposal_digest.sql");
const SCHEMA_0063: &str = include_str!("../../scaffoldry-core/migrations/0063_token_scope.sql");
const SCHEMA_0064: &str = include_str!("../../scaffoldry-core/migrations/0064_app_clients.sql");
const SCHEMA_0065: &str = include_str!("../../scaffoldry-core/migrations/0065_oauth.sql");
const SCHEMA_0066: &str = include_str!("../../scaffoldry-core/migrations/0066_agent_sessions.sql");
const SCHEMA_0067: &str = include_str!("../../scaffoldry-core/migrations/0067_access_receipts.sql");
const SCHEMA_0045: &str = include_str!("../../scaffoldry-core/migrations/0045_index_status.sql");
const SCHEMA_0028: &str = include_str!("../../scaffoldry-core/migrations/0028_record_comments.sql");
const SCHEMA_0030: &str =
    include_str!("../../scaffoldry-core/migrations/0030_member_principals.sql");
const SCHEMA_0031: &str = include_str!("../../scaffoldry-core/migrations/0031_record_links.sql");
const SCHEMA_0032: &str = include_str!("../../scaffoldry-core/migrations/0032_trash_links.sql");
const SCHEMA_0042: &str = include_str!("../../scaffoldry-core/migrations/0042_lifecycle.sql");
const SCHEMA_0044: &str = include_str!("../../scaffoldry-core/migrations/0044_job_schedules.sql");

#[derive(Debug, thiserror::Error)]
pub enum RepositoryError {
    #[error("Database error: {0}")]
    Db(postgres::Error),
    #[error("Ledger verification error: {0}")]
    Ledger(#[from] LedgerError),
    #[error("Cryptographic tamper detected in ledger: {0}")]
    TamperDetected(String),
    #[error("Serialization error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Not found: {0}")]
    NotFound(String),
    #[error("Conflict: {0}")]
    Conflict(String),
    /// A change would leave a workspace with no owner. The text is a plain sentence for the person.
    #[error("{0}")]
    LastOwner(String),
    #[error("Constraint violation on '{field}': {message}")]
    ConstraintViolation {
        message: String,
        field: String,
        constraint: String,
    },
    /// A limit on queued or running jobs. The text is a plain sentence for the person.
    #[error("{0}")]
    Quota(String),
    /// A key was declared over rows that already share it. The text lists the groups, for the steward.
    #[error("{0}")]
    KeyDuplicates(String),
    /// A unit column was named over rows whose value is not a unit. The text lists the rows, for the steward.
    #[error("{0}")]
    UnitValues(String),
}

/// A second row taking a key is a constraint violation that says nothing about the row that holds it (data layer
/// phase 2b). Any other database error stays one.
impl From<postgres::Error> for RepositoryError {
    fn from(e: postgres::Error) -> Self {
        if scaffoldry_data::keys::is_taken(&e) {
            RepositoryError::ConstraintViolation { message: scaffoldry_data::keys::TAKEN.to_string(), field: "key".to_string(), constraint: "unique_key".to_string() }
        } else if let Some(r) = scaffoldry_data::units::refusal(&e) {
            // A value that is not a unit, from a door that does not know who is asking: no unit is named.
            let message = scaffoldry_data::units::sentence(&r.value, &r.hierarchy, &[]);
            RepositoryError::ConstraintViolation { message, field: r.field, constraint: scaffoldry_data::units::REFUSED.to_string() }
        } else if let Some((field, hierarchy)) = scaffoldry_data::units::required_missing(&e) {
            RepositoryError::ConstraintViolation { message: scaffoldry_data::units::required_sentence(&field, &hierarchy), field, constraint: scaffoldry_data::units::REQUIRED.to_string() }
        } else {
            RepositoryError::Db(e)
        }
    }
}

type WorkerJob = Box<dyn FnOnce(&mut Client) + Send>;

pub use scaffoldry_data::records::{FIRST_PAGE_SQL, PAGE_SQL};

/// Who wrote a record, and how. Every write takes one, so a change cannot go unattributed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActorKind {
    User,
    Agent,
    Automation,
    Import,
    Sync,
    System,
    Guest,
}

impl ActorKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Agent => "agent",
            Self::Automation => "automation",
            Self::Import => "import",
            Self::Sync => "sync",
            Self::System => "system",
            Self::Guest => "guest",
        }
    }
}

/// Records read, records raised, and the last `(created_at, id)` of a flag catch-up batch.
pub type FlagBatch = (usize, u64, Option<(String, String)>);

static PAGE_STATEMENTS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// How many statements this process has run to read a page of records. A test reads it before and
/// after a request to show that a page costs a fixed number of statements.
pub fn page_statements() -> u64 {
    PAGE_STATEMENTS.load(std::sync::atomic::Ordering::SeqCst)
}

pub(crate) fn count_page_statement() {
    PAGE_STATEMENTS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
}

/// The attribution of one record write. The history row is built from it, in the same
/// transaction as the write.
#[derive(Debug, Clone)]
pub struct WriteCtx {
    pub actor: String,
    pub kind: ActorKind,
    pub token_label: Option<String>,
    /// The administrator who held the keyboard, when the actor was impersonated.
    pub acted_by: Option<String>,
    /// Groups the records written by one action: a paste, an import batch, an automation run.
    pub batch_id: uuid::Uuid,
    /// Fields a person cannot write. A computed value follows from the others, so it is not recorded.
    pub computed_fields: Vec<String>,
    /// Set when this write undoes another batch.
    pub reverts_batch: Option<uuid::Uuid>,
    /// The indexed fields of the record's table. Every write keeps their index rows current.
    pub index_fields: Vec<scaffoldry_engine::FieldSpec>,
    /// The table's `Link` fields. Every write keeps their `record_links` rows current, and mirrors two-way links.
    pub links: Vec<crate::repository_links::LinkSpec>,
    /// Every `Rollup` and `Count` of the app. A write that touches the records they go through recomputes them.
    pub computed: Vec<crate::repository_links::ComputedSpec>,
    /// The formulas of the record's table that are stored, as `(field, expression)`, in field order.
    pub formulas: Vec<(String, String)>,
    /// What each table of the app needs when one of its records is recomputed because another changed:
    /// its stored formulas in run order, and its indexed fields.
    pub calc: std::sync::Arc<std::collections::HashMap<String, crate::repository_links::TableCalc>>,
    /// The action the history row names, when it is not the usual one. A restore says `restore`.
    pub action: Option<&'static str>,
    /// The person whose action started the flow that makes this write (workflows phase 1). The actor is the flow.
    pub on_behalf_of: Option<String>,
    /// A flow effect: its dedupe key and the run's instance id. The key is recorded in `flow_effects` in the same
    /// transaction as the write, and a write whose key is already there is skipped, so a retry never writes twice.
    pub effect: Option<(String, String)>,
    /// Integrations phase 4: the app's approved webhooks. A write that matches one queues a delivery in its own
    /// transaction. The list is the live manifest's, which an approval replaces.
    pub webhooks: std::sync::Arc<Vec<scaffoldry_engine::Webhook>>,
}

impl WriteCtx {
    pub fn new(actor: impl Into<String>, kind: ActorKind) -> Self {
        Self {
            actor: actor.into(),
            kind,
            token_label: None,
            acted_by: None,
            batch_id: uuid::Uuid::new_v4(),
            computed_fields: Vec::new(),
            reverts_batch: None,
            index_fields: Vec::new(),
            links: Vec::new(),
            computed: Vec::new(),
            formulas: Vec::new(),
            calc: Default::default(),
            action: None,
            on_behalf_of: None,
            effect: None,
            webhooks: Default::default(),
        }
    }

    /// A write by the platform itself, such as a fixture or a repair.
    pub fn system(actor: &str) -> Self {
        Self::new(actor, ActorKind::System)
    }
}

/// One row of `record_history`.
#[derive(Debug, Clone, serde::Serialize)]
pub struct HistoryEntry {
    pub id: i64,
    pub app_slug: String,
    pub table_id: String,
    pub record_id: String,
    pub version: i32,
    pub action: String,
    pub changes: Value,
    pub actor: String,
    pub actor_kind: String,
    pub token_label: Option<String>,
    pub acted_by: Option<String>,
    pub batch_id: String,
    pub reverts_batch: Option<String>,
    pub proposal_id: Option<String>,
    pub at: String,
    pub on_behalf_of: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct HistoryFilter {
    pub record_id: Option<String>,
    pub table_id: Option<String>,
    pub actor: Option<String>,
    pub kind: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
}

/// The fields that differ, as `{ field: { old, new } }`. A field missing on one side has no `old`
/// or no `new`. Keys that start with `_` belong to the platform, and computed fields follow from
/// the rest, so neither is recorded. The one exception is `_tags` (data layer phase 3): a change to who may read a row is a change
/// a history must show, and a write that only changes tags is a write.
pub fn diff_fields(
    old: Option<&Value>,
    new: Option<&Value>,
    computed: &[String],
) -> serde_json::Map<String, Value> {
    let empty = serde_json::Map::new();
    let (is_create, is_delete) = (old.is_none(), new.is_none());
    let old = old.and_then(|v| v.as_object()).unwrap_or(&empty);
    let new = new.and_then(|v| v.as_object()).unwrap_or(&empty);
    let mut keys: Vec<&String> = old.keys().chain(new.keys()).collect();
    keys.sort();
    keys.dedup();
    let mut out = serde_json::Map::new();
    for key in keys {
        if (key.starts_with('_') && key != "_tags") || computed.iter().any(|c| c == key) {
            continue;
        }
        let (o, n) = (old.get(key), new.get(key));
        if o == n {
            continue;
        }
        let mut change = serde_json::Map::new();
        if !is_create {
            change.insert("old".to_string(), o.cloned().unwrap_or(Value::Null));
        }
        if !is_delete {
            change.insert("new".to_string(), n.cloned().unwrap_or(Value::Null));
        }
        out.insert(key.clone(), Value::Object(change));
    }
    out
}

/// What a history row says about a record: where it is, which version, and what was done.
pub(crate) struct Touched<'a> {
    pub(crate) app_slug: &'a str,
    pub(crate) table_id: &'a str,
    pub(crate) record_id: &'a str,
    pub(crate) version: i32,
    pub(crate) action: &'a str,
}

/// Replaces a record's JSON without raising its version. For derived changes, such as the mirror side
/// of a link. The caller writes the history row in the same transaction.
pub(crate) fn set_record_data_in_tx(
    tx: &mut postgres::Transaction<'_>,
    app_slug: &str,
    id: &str,
    data: &Value,
) -> Result<(), postgres::Error> {
    scaffoldry_data::records::set_data(tx, app_slug, id, data)
}

/// Writes the stored formulas of the table into the record's data. A value the caller sent for one is replaced.
pub(crate) fn apply_formulas(data: &mut Value, ctx: &WriteCtx) {
    apply_formula_list(data, &ctx.formulas);
}

/// The same for a list of `(field, expression)`, in the order given.
pub(crate) fn apply_formula_list(data: &mut Value, formulas: &[(String, String)]) {
    for (field, expression) in formulas {
        if scaffoldry_engine::is_formula_volatile(expression) && data.get(field).is_some() {
            continue;
        }
        let value = scaffoldry_engine::evaluate_formula(expression, data);
        if let Some(map) = data.as_object_mut() {
            if value.is_null() {
                map.remove(field);
            } else {
                map.insert(field.clone(), value);
            }
        }
    }
}

/// A new record, in the caller's transaction. The history row is written with it.
pub(crate) fn insert_record_in_tx(
    tx: &mut postgres::Transaction<'_>,
    rec: &DatasetRecord,
    ctx: &WriteCtx,
) -> Result<(), postgres::Error> {
    let mut rec = rec.clone();
    apply_formulas(&mut rec.data, ctx);
    let table = table_id_of(&rec.data);
    scaffoldry_data::records::insert(tx, &new_record(&rec, &table))?;
    scaffoldry_data::specs::write(tx, &rec.app_slug, &table, &rec.id, &rec.data)?;
    crate::repository_index::write_record_index(
        tx,
        &rec.app_slug,
        &table,
        &rec.id,
        &rec.data,
        &ctx.index_fields,
    )?;
    crate::repository_links::write_record_links(tx, &rec.app_slug, &rec.id, None, &rec.data, ctx)?;
    let changes = diff_fields(None, Some(&rec.data), &ctx.computed_fields);
    let action = ctx.action.unwrap_or("create");
    write_history(
        tx,
        Touched {
            app_slug: &rec.app_slug,
            table_id: &table,
            record_id: &rec.id,
            version: 1,
            action,
        },
        &changes,
        ctx,
    )?;
    Ok(())
}

/// One update, in the caller's transaction. With `expected_version`, a record at another version is
/// left alone and reported as a conflict. A write that changes nothing is skipped.
pub(crate) fn update_record_in_tx(
    tx: &mut postgres::Transaction<'_>,
    slug: &str,
    id: &str,
    data: &Value,
    expected_version: Option<i32>,
    ctx: &WriteCtx,
) -> Result<RecordWrite, postgres::Error> {
    let mut data = data.clone();
    apply_formulas(&mut data, ctx);
    let Some((old, version)) = scaffoldry_data::records::live_for_update(tx, slug, id)? else {
        return Ok(RecordWrite::Missing);
    };
    if expected_version.is_some_and(|expected| expected != version) {
        return Ok(RecordWrite::Conflict(version));
    }
    let changes = diff_fields(Some(&old), Some(&data), &ctx.computed_fields);
    if changes.is_empty() {
        return Ok(RecordWrite::Saved(version));
    }
    let new_table = table_id_of(&data);
    let next = scaffoldry_data::records::save_data(tx, slug, id, &data, &new_table)?;
    scaffoldry_data::specs::write(tx, slug, &new_table, id, &data)?;
    crate::repository_index::write_record_index(
        tx,
        slug,
        &new_table,
        id,
        &data,
        &ctx.index_fields,
    )?;
    crate::repository_links::write_record_links(tx, slug, id, Some(&old), &data, ctx)?;
    let action = ctx.action.unwrap_or("update");
    write_history(
        tx,
        Touched {
            app_slug: slug,
            table_id: &new_table,
            record_id: id,
            version: next,
            action,
        },
        &changes,
        ctx,
    )?;
    Ok(RecordWrite::Saved(next))
}

/// One delete, in the caller's transaction. The record goes to trash and stays there until a
/// retention job destroys it. Its index rows and links are removed, and the links are remembered so a
/// restore can bring them back. With `expected_version`, a record at another version is left alone and
/// reported as a conflict.
pub(crate) fn delete_record_in_tx(
    tx: &mut postgres::Transaction<'_>,
    slug: &str,
    id: &str,
    expected_version: Option<i32>,
    ctx: &WriteCtx,
) -> Result<RecordWrite, postgres::Error> {
    let batch = ctx.batch_id;
    let moved = scaffoldry_data::records::soft_delete(tx, slug, id, expected_version, &ctx.actor, Some(batch))?;
    if let Some(scaffoldry_data::records::Deleted { data: old, version, table_id: table }) = moved {
        scaffoldry_data::index::delete_for_record(tx, id)?;
        scaffoldry_data::keys::clear(tx, id)?;
        crate::repository_links::delete_record_links(tx, slug, id, ctx)?;
        let changes = diff_fields(Some(&old), None, &ctx.computed_fields);
        let action = ctx.action.unwrap_or("delete");
        write_history(
            tx,
            Touched {
                app_slug: slug,
                table_id: &table,
                record_id: id,
                version,
                action,
            },
            &changes,
            ctx,
        )?;
        return Ok(RecordWrite::Saved(version));
    }
    let current = scaffoldry_data::records::live_version(tx, slug, id)?;
    Ok(match current {
        Some(version) => RecordWrite::Conflict(version),
        None => RecordWrite::Missing,
    })
}

/// A record in trash, with who put it there and when.
#[derive(Debug, Clone)]
pub struct TrashRow {
    pub record: DatasetRecord,
    pub deleted_by: String,
    pub deleted_at: String,
    pub delete_batch: Option<uuid::Uuid>,
    /// Whole days left before a retention job may destroy it.
    pub days_left: i64,
}

/// Brings one record out of trash, in the caller's transaction: the flags clear and the index rows
/// are written again. Its links come back in a second pass (`restore_links_in_tx`), once every
/// record of the batch is live again.
pub(crate) fn restore_record_in_tx(
    tx: &mut postgres::Transaction<'_>,
    slug: &str,
    id: &str,
    ctx: &WriteCtx,
) -> Result<bool, postgres::Error> {
    let Some(scaffoldry_data::records::Deleted { data, version, table_id: table }) = scaffoldry_data::records::restore(tx, slug, id)? else {
        return Ok(false);
    };
    scaffoldry_data::specs::write(tx, slug, &table, id, &data)?;
    crate::repository_index::write_record_index(tx, slug, &table, id, &data, &ctx.index_fields)?;
    let action = ctx.action.unwrap_or("restore");
    write_history(
        tx,
        Touched {
            app_slug: slug,
            table_id: &table,
            record_id: id,
            version,
            action,
        },
        &serde_json::Map::new(),
        ctx,
    )?;
    Ok(true)
}

/// Records a flow effect's dedupe key, in the transaction of its write. False when the key is already there: the effect
/// was made by an earlier attempt of the same run, so the write is skipped. A write that is not a flow effect claims
/// nothing and goes ahead.
fn claim_effect(tx: &mut postgres::Transaction<'_>, ctx: &WriteCtx) -> Result<bool, postgres::Error> {
    let Some((key, instance)) = &ctx.effect else { return Ok(true) };
    Ok(tx.execute("INSERT INTO flow_effects (dedupe_key, instance_id) VALUES ($1, $2) ON CONFLICT (dedupe_key) DO NOTHING", &[key, instance])? == 1)
}

pub(crate) fn write_history(
    tx: &mut postgres::Transaction<'_>,
    at: Touched<'_>,
    changes: &serde_json::Map<String, Value>,
    ctx: &WriteCtx,
) -> Result<(), postgres::Error> {
    tx.execute(
        "INSERT INTO record_history (app_slug, table_id, record_id, version, action, changes, actor, actor_kind, token_label, batch_id, reverts_batch, acted_by, on_behalf_of) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)",
        &[
            &at.app_slug,
            &at.table_id,
            &at.record_id,
            &at.version,
            &at.action,
            &Value::Object(changes.clone()),
            &ctx.actor,
            &ctx.kind.as_str(),
            &ctx.token_label,
            &ctx.batch_id,
            &ctx.reverts_batch,
            &ctx.acted_by,
            &ctx.on_behalf_of,
        ],
    )?;
    // Real-time phase 1: every open stream of the app hears of the change. NOTIFY is delivered only when this
    // transaction commits, so a rolled-back write sends nothing. Five keys, ids and a version, never a value.
    // A comment changes no value and no version, so it is not a change to the record.
    let kind = match at.action {
        "comment" => return Ok(()),
        "create" | "delete" | "restore" => at.action,
        _ => "update",
    };
    // Integrations phase 4: a delivery for each webhook the write matches, in this transaction.
    crate::webhooks::enqueue_in_tx(tx, &ctx.webhooks, at.app_slug, at.table_id, at.record_id, at.version, at.action, changes)?;
    let notice = serde_json::json!({ "app": at.app_slug, "table": at.table_id, "record": at.record_id, "version": at.version, "kind": kind }).to_string();
    tx.execute("SELECT pg_notify('scaffoldry_changes', $1)", &[&notice])?;
    Ok(())
}

/// Where a page after a cursor starts. `key` is the sort value of the last row, when sorted.
#[derive(Debug, Clone)]
pub struct RecordCursor {
    pub created_at: String,
    pub id: String,
    pub key: Option<Value>,
}

/// A page that filters or sorts. The caller has checked every field name against the manifest.
/// Even so, a name or a value enters the statement only as a bound parameter.
#[derive(Debug, Clone)]
pub struct RecordQuery {
    pub table_id: String,
    /// True joins the clauses with OR. False joins them with AND.
    pub any: bool,
    pub clauses: Vec<(String, scaffoldry_engine::FilterOperator, String)>,
    /// The sort field, and true for descending.
    pub sort: Option<(String, bool)>,
    pub after: Option<RecordCursor>,
    pub limit: usize,
    /// Only the records inside this scope.
    pub scope: Option<ScopePlan>,
    /// Full-text search string.
    pub search: Option<String>,
    /// A filter tree, read from each record's JSON. Used instead of `clauses` when set.
    pub expr: Option<crate::repository_index::Expr>,
    /// Only the records whose unit column holds this unit id (data layer phase 2c).
    pub unit: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum SqlParam {
    Text(String),
    Texts(Vec<String>),
    Float(f64),
    Floats(Vec<f64>),
    Int(i64),
}

/// A row scope for a statement over one table: the predicate, and the indexed fields it may read.
#[derive(Debug, Clone)]
pub struct ScopePlan {
    pub pred: scaffoldry_core::access::Pred,
    pub indexed: Vec<scaffoldry_engine::FieldSpec>,
    /// What the reader must be covered for by each row's effective label (data layer phase 3). Empty for a reader with nothing
    /// to meet. Each gate is one more condition on the row, read from its `unit_id` and `tags` columns.
    pub labels: Vec<scaffoldry_data::gate::Gate>,
    /// The reader's live row shares on this table (data layer phase 10), for a statement that serves a list or a count. A row a share covers
    /// is read even when the rows and the gates above do not read it. `None` for a reader with no live share, who adds nothing.
    pub shared: Option<Shared>,
    /// The reader's principals and the audience fields that reach what the statement reads (data layer phase 3b). A row that names one of
    /// the principals in one of those fields is read when the gates read it, even when the rows' predicate does not. `None` for a table
    /// with no audience fields, or a statement none of them covers, which adds nothing.
    pub audience: Option<Audience>,
}

/// The way into a scope that a row's own audience fields give: "the row names one of my principals".
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Audience {
    /// The reader, their positions as `key@unit-id`, their units and their groups, in lower case. A small set that one request knows.
    pub principals: Vec<String>,
    /// The audience fields whose policy reaches every field the statement reads, so a name in another field opens nothing to it.
    pub fields: Vec<String>,
    /// True when the rows the reader's rules select, with the rows the audience names, are few (`FEW_ROWS` or fewer). A statement then reads
    /// them as one small set and joins it to the records. Otherwise it keeps the early stop of the page and the single scan of a count. The
    /// scope builder works this out once for a request (`ScopePlan::sizing`).
    pub few: bool,
}

/// The most rows, rules and audience together, that a statement reads as one set and joins to the records.
///
/// ponytail: measured on 1,000,000 rows. A first page of 101 that walks the records in order and probes each one costs about
/// 700,000 / n ms for n matching rows, which is 233 ms at 3,080 rows. The same page read as one set and sorted costs about 15 microseconds
/// for each row: 46 ms at 3,080 rows and 11 ms at 2,081, in psql. The two cross near 6,900. 5,000 is a little before that.
pub const FEW_ROWS: i64 = 5_000;

/// The one way into a scope besides its rows and gates: "the row is shared with me".
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shared {
    /// The person the shares are for, lower case.
    pub grantee: String,
    /// The fields the statement reads values of: its filter, its sort and the fields it totals or groups. A share opens a row to this
    /// statement only when the share covers all of them, so a filter cannot show what the share does not.
    pub needs: Vec<String>,
}

/// How many values a scope may name before a statement that reads every match is planned for a large set.
///
/// ponytail: measured on 1,000,000 rows with 505 rows in each unit, a grouped count over a scope of N units took, with the
/// planner free to choose and with nested loops off: 50 units 149 ms and 392 ms, 100 units 296 ms and 439 ms, 200 units
/// 607 ms and 582 ms, 495 units 2,190 ms and 721 ms. The planner estimates a membership list at one-seventeenth of its
/// real size, so it keeps choosing a probe for each id. The two cross near 200 units. 150 is a little before that.
pub const LARGE_SCOPE_VALUES: usize = 150;

impl ScopePlan {
    /// True when the scope names enough values that the planner should hash them and not probe for each.
    pub fn is_large(&self) -> bool {
        fn values(p: &scaffoldry_core::access::Pred) -> usize {
            use scaffoldry_core::access::{Operand, Pred};
            match p {
                Pred::True => 0,
                Pred::Cmp { value: Operand::Literal(serde_json::Value::Array(items)), .. } => items.len(),
                Pred::Cmp { .. } => 1,
                Pred::And(ps) | Pred::Or(ps) => ps.iter().map(values).sum(),
                Pred::Not(p) => values(p),
            }
        }
        values(&self.pred) >= LARGE_SCOPE_VALUES
    }

    /// The `AND` fragment for a statement that names the record id as `id_expr`, with placeholders
    /// from `first_param`, and the parameters it needs. A scope the engine cannot compile reads nothing.
    pub fn clause_at(
        &self,
        id_expr: &str,
        app_slug: &str,
        table_id: &str,
        first_param: usize,
    ) -> (String, Vec<SqlParam>) {
        let rows = self.clause_at_rows(id_expr, app_slug, table_id, first_param);
        let gated = self.with_labels(rows, id_expr, app_slug, table_id, first_param);
        self.with_share(gated, id_expr, app_slug, table_id, first_param)
    }

    /// The same, for a statement that reads records in order and stops after a page. An OR of memberships is probed
    /// record by record there, which lets the page stop early. A statement that reads every match must use `clause_at`.
    pub fn clause_for_page(
        &self,
        id_expr: &str,
        app_slug: &str,
        table_id: &str,
        first_param: usize,
    ) -> (String, Vec<SqlParam>) {
        use scaffoldry_engine::access::to_sql_probes_or;
        let way = |next: usize| self.audience_sql(first_param, id_expr, true, next);
        // A page whose rows are few is read as one small set, which is faster than walking the table in order to find them.
        let few = self.audience.as_ref().is_some_and(|a| a.few) && self.audience_on();
        let probed = if few { Ok(None) } else { to_sql_probes_or(&self.pred, &self.indexed, id_expr, app_slug, table_id, first_param, self.audience_on().then_some(&way)) };
        let rows = match probed {
            Ok(Some(compiled)) => Self::wrap(Ok(compiled), first_param),
            Ok(None) => self.clause_at_rows(id_expr, app_slug, table_id, first_param),
            Err(e) => Self::wrap(Err(e), first_param),
        };
        let gated = self.with_labels(rows, id_expr, app_slug, table_id, first_param);
        self.with_share(gated, id_expr, app_slug, table_id, first_param)
    }

    fn clause_at_rows(&self, id_expr: &str, app_slug: &str, table_id: &str, first_param: usize) -> (String, Vec<SqlParam>) {
        use scaffoldry_engine::access::{to_sql, to_sql_or};
        if self.audience_on() {
            let as_union = self.audience.as_ref().is_some_and(|a| a.few);
            return Self::wrap(to_sql_or(&self.pred, &self.indexed, id_expr, app_slug, table_id, first_param, &|next| self.audience_sql(first_param, id_expr, false, next), as_union), first_param);
        }
        Self::wrap(to_sql(&self.pred, &self.indexed, id_expr, app_slug, table_id, first_param), first_param)
    }

    /// A statement that counts, with a limit, the rows the audience names and the rows the rules select (when they are one test or an OR of
    /// equality and membership tests, the shape the index answers at once). It returns two numbers: whether the audience names any row at all,
    /// and how many rows rules and audience reach together, up to `FEW_ROWS + 1`, which is `None` when the rules are of another shape and
    /// cannot be counted this way. The parameters are the app and the table, then the rules', then the principals and the fields.
    /// `None` when the plan has no audience.
    pub fn sizing(&self, app_slug: &str, table_id: &str) -> Option<(String, Vec<SqlParam>, bool)> {
        use scaffoldry_engine::access::{probe_sets, Param};
        let audience = self.audience.as_ref()?;
        let never = scaffoldry_core::access::never();
        let (mut sets, mut params) = (Vec::new(), vec![Param::Text(app_slug.to_string()), Param::Text(table_id.to_string())]);
        let countable = if self.pred == never {
            true
        } else {
            match probe_sets(&self.pred, &self.indexed, app_slug, table_id, 1) {
                Ok(Some((found, bound))) => {
                    sets = found;
                    params = bound;
                    true
                }
                _ => false,
            }
        };
        let next = params.len() + 1;
        let (principals, fields) = (format!("${next}::text[]"), format!("${}::text[]", next + 1));
        let named = scaffoldry_data::audience::set_sql("$1", "$2", &principals, &fields);
        params.push(Param::Texts(audience.principals.clone()));
        params.push(Param::Texts(audience.fields.clone()));
        sets.push(named.clone());
        let all = sets.iter().map(|s| format!("({s})")).collect::<Vec<_>>().join(" UNION ALL ");
        let sql = format!(
            "SELECT (SELECT count(*) FROM (SELECT 1 FROM ({named}) a LIMIT 1) x)::bigint, (SELECT count(*) FROM (SELECT 1 FROM ({all}) u LIMIT {}) y)::bigint",
            FEW_ROWS + 1
        );
        let bound = params
            .into_iter()
            .map(|p| match p {
                Param::Text(t) => SqlParam::Text(t),
                Param::Texts(t) => SqlParam::Texts(t),
                Param::Num(n) => SqlParam::Float(n),
                Param::Nums(n) => SqlParam::Floats(n),
            })
            .collect();
        Some((sql, bound, countable))
    }

    /// True when the audience is one more way into the rows' predicate. A predicate that selects every row has nothing to widen.
    fn audience_on(&self) -> bool {
        self.audience.is_some() && self.pred != scaffoldry_core::access::Pred::True
    }

    /// The audience as a fragment and its parameters, for the predicate to take in. It names the principals and the fields in two
    /// parameters that start at `next`, and the app and the table by the first two placeholders, which the predicate bound. `probe` is the
    /// test of the record `id_expr` names, for a statement that reads in order. Otherwise it is the set of record ids.
    fn audience_sql(&self, first_param: usize, id_expr: &str, probe: bool, next: usize) -> (String, Vec<scaffoldry_engine::access::Param>) {
        use scaffoldry_engine::access::Param;
        let Some(audience) = &self.audience else { return (String::new(), Vec::new()) };
        let (app, table) = (format!("${first_param}"), format!("${}", first_param + 1));
        let (principals, fields) = (format!("${next}::text[]"), format!("${}::text[]", next + 1));
        let sql = if probe { scaffoldry_data::audience::probe_sql(id_expr, &app, &table, &principals, &fields) } else { scaffoldry_data::audience::set_sql(&app, &table, &principals, &fields) };
        (sql, vec![Param::Texts(audience.principals.clone()), Param::Texts(audience.fields.clone())])
    }

    fn wrap(
        compiled: Result<(String, Vec<scaffoldry_engine::access::Param>), scaffoldry_engine::access::CompileError>,
        first_param: usize,
    ) -> (String, Vec<SqlParam>) {
        use scaffoldry_engine::access::Param;
        match compiled {
            Ok((sql, added)) => {
                // A scope that selects nothing names no placeholder. Postgres refuses a parameter it cannot give a type, so
                // a statement that carries parameters nothing refers to fails. Those parameters go.
                let added = if sql.contains(&format!("${first_param}")) { added } else { Vec::new() };
                let params = added
                    .into_iter()
                    .map(|p| match p {
                        Param::Text(t) => SqlParam::Text(t),
                        Param::Texts(t) => SqlParam::Texts(t),
                        Param::Num(n) => SqlParam::Float(n),
                        Param::Nums(n) => SqlParam::Floats(n),
                    })
                    .collect();
                (format!(" AND ({sql})"), params)
            }
            Err(_) => (" AND FALSE".to_string(), Vec::new()),
        }
    }

    /// Adds the label gates after the rows' clause. Each gate names the app and the table by two placeholders, bound after the rows'
    /// own, and every other value in one is a unit id or a category id of the allowed shape. A scope that only has gates (its predicate
    /// is `True`) leaves out the clause for the rows, which would match all.
    fn with_labels(&self, rows: (String, Vec<SqlParam>), id_expr: &str, app_slug: &str, table_id: &str, first_param: usize) -> (String, Vec<SqlParam>) {
        if self.labels.is_empty() {
            return rows;
        }
        let (mut sql, mut params) = if self.pred == scaffoldry_core::access::Pred::True { (String::new(), Vec::new()) } else { rows };
        let (app, table) = (first_param + params.len(), first_param + params.len() + 1);
        let (app_ph, table_ph) = (format!("${app}"), format!("${table}"));
        let gates: String = self.labels.iter().map(|g| format!(" AND ({})", g.sql(id_expr, &app_ph, &table_ph))).collect();
        // Postgres refuses a parameter nothing refers to. A gate made only of tag conditions names neither placeholder.
        if gates.contains(&app_ph) {
            params.push(SqlParam::Text(app_slug.to_string()));
            params.push(SqlParam::Text(table_id.to_string()));
        }
        sql.push_str(&gates);
        (sql, params)
    }

    /// Adds the one way in a share gives (data layer phase 10): the row is read when the rows and the gates read it, or when the reader holds
    /// an approved share on it that has not reached its date and covers the fields the statement reads. The share is a membership in a
    /// small keyed lookup (`scaffoldry_data::shares::live_sql`), bound by four parameters after the rest. It opens only the rows the
    /// lookup names, and a reader with no share has no `shared`, so their statement is the one they had.
    fn with_share(&self, built: (String, Vec<SqlParam>), id_expr: &str, app_slug: &str, table_id: &str, first_param: usize) -> (String, Vec<SqlParam>) {
        let Some(shared) = &self.shared else { return built };
        let (sql, mut params) = built;
        let Some(inner) = sql.strip_prefix(" AND ") else { return (sql, params) };
        let at = first_param + params.len();
        let lookup = scaffoldry_data::shares::live_sql(id_expr, &format!("${at}"), &format!("${}", at + 1), &format!("${}", at + 2), &format!("${}::text[]", at + 3));
        params.push(SqlParam::Text(shared.grantee.clone()));
        params.push(SqlParam::Text(app_slug.to_string()));
        params.push(SqlParam::Text(table_id.to_string()));
        params.push(SqlParam::Texts(shared.needs.clone()));
        (format!(" AND (({inner}) OR {lookup})"), params)
    }

    /// The same, appended to a statement's parameters.
    pub fn clause(
        &self,
        id_expr: &str,
        app_slug: &str,
        table_id: &str,
        params: &mut Vec<SqlParam>,
    ) -> String {
        let (sql, added) = self.clause_at(id_expr, app_slug, table_id, params.len() + 1);
        params.extend(added);
        sql
    }
}

/// Boxes parameters for the driver.
pub(crate) fn to_sql_params(params: Vec<SqlParam>) -> Vec<Box<dyn postgres::types::ToSql + Sync>> {
    params
        .into_iter()
        .map(|p| -> Box<dyn postgres::types::ToSql + Sync> {
            match p {
                SqlParam::Text(t) => Box::new(t),
                SqlParam::Texts(t) => Box::new(t),
                SqlParam::Float(f) => Box::new(f),
                SqlParam::Floats(f) => Box::new(f),
                SqlParam::Int(i) => Box::new(i),
            }
        })
        .collect()
}

/// The statement for a `RecordQuery`, and its parameters in order. Pure, so it can be tested
/// without a database.
pub fn build_record_query(app_slug: &str, q: &RecordQuery) -> (String, Vec<SqlParam>) {
    fn push(params: &mut Vec<SqlParam>, p: SqlParam) -> usize {
        params.push(p);
        params.len()
    }
    let mut params = vec![
        SqlParam::Text(app_slug.to_string()),
        SqlParam::Text(q.table_id.clone()),
    ];
    let joined = match &q.expr {
        Some(e) => json_expr(&mut params, e),
        None => {
            let mut preds: Vec<String> = Vec::new();
            for (field, op, value) in &q.clauses {
                if let Some(pred) = json_clause(&mut params, field, *op, value, None) {
                    preds.push(pred);
                }
            }
            if preds.is_empty() {
                "TRUE".to_string()
            } else {
                preds.join(if q.any { " OR " } else { " AND " })
            }
        }
    };

    let key = q.sort.as_ref().map(|(field, _)| {
        let f = push(&mut params, SqlParam::Text(field.clone()));
        format!("COALESCE(data -> ${f}::text, 'null'::jsonb)")
    });
    let desc = q.sort.as_ref().is_some_and(|(_, d)| *d);
    let dir = if desc { "DESC" } else { "ASC" };
    let order = match &key {
        Some(k) => format!("{k} {dir}, created_at {dir}, id {dir}"),
        None => "created_at, id".to_string(),
    };
    let after = match &q.after {
        None => String::new(),
        Some(c) => {
            let at = push(&mut params, SqlParam::Text(c.created_at.clone()));
            let id = push(&mut params, SqlParam::Text(c.id.clone()));
            let cmp = if desc { "<" } else { ">" };
            match &key {
                Some(k) => {
                    let v = push(
                        &mut params,
                        SqlParam::Text(c.key.clone().unwrap_or(Value::Null).to_string()),
                    );
                    format!(" AND ({k}, created_at, id) {cmp} (${v}::text::jsonb, ${at}::text::timestamptz, ${id}::text)")
                }
                None => {
                    format!(" AND (created_at, id) {cmp} (${at}::text::timestamptz, ${id}::text)")
                }
            }
        }
    };
    let search_clause = match &q.search {
        Some(s) if !s.trim().is_empty() => {
            let sp = push(&mut params, SqlParam::Text(s.clone()));
            format!(" AND search @@ plainto_tsquery('simple', ${sp})")
        }
        _ => String::new(),
    };
    let unit_clause = match &q.unit {
        Some(u) => {
            let n = push(&mut params, SqlParam::Text(u.clone()));
            format!(" AND unit_id = ${n}::text::uuid")
        }
        None => String::new(),
    };
    let scope = match &q.scope {
        Some(plan) => {
            let (app, table) = (
                match &params[0] {
                    SqlParam::Text(t) => t.clone(),
                    _ => String::new(),
                },
                q.table_id.clone(),
            );
            let (sql, added) = plan.clause_for_page("dataset_records.id", &app, &table, params.len() + 1);
            params.extend(added);
            sql
        }
        None => String::new(),
    };
    let limit = push(
        &mut params,
        SqlParam::Int(i64::try_from(q.limit).unwrap_or(i64::MAX)),
    );
    let sql = format!(
        "SELECT id, app_slug, data, ceds_mapping, is_ferpa_sensitive, created_at::text AS created_at_text, created_by, version \
         FROM dataset_records WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NULL AND ({joined}){search_clause}{unit_clause}{after}{scope} \
         ORDER BY {order} LIMIT ${limit}::bigint"
    );
    (sql, params)
}

fn push_sql(params: &mut Vec<SqlParam>, p: SqlParam) -> usize {
    params.push(p);
    params.len()
}

/// A date in a record's JSON, as an instant. A plain date is midnight UTC, as the index reads it.
fn json_instant(f: usize) -> String {
    format!(
        "(CASE WHEN data ->> ${f}::text ~ '^[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}$' THEN ((data ->> ${f}::text) || 'T00:00:00+00:00')::timestamptz \
         WHEN data ->> ${f}::text ~ '^[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}T[0-9]{{2}}:[0-9]{{2}}:[0-9]{{2}}(\\.[0-9]+)?(Z|[+-][0-9]{{2}}:[0-9]{{2}})$' THEN (data ->> ${f}::text)::timestamptz \
         ELSE NULL END)"
    )
}

/// The condition one clause puts on a record's JSON, or `None` for a clause that has no value and so is no clause.
/// The newer operators need the column of the field to know whether the cell is a number or a date.
fn json_clause(
    params: &mut Vec<SqlParam>,
    field: &str,
    op: scaffoldry_engine::FilterOperator,
    value: &str,
    column: Option<scaffoldry_engine::IndexColumn>,
) -> Option<String> {
    use scaffoldry_engine::{list_of, parse_instant, range_of, FilterOperator as Op, IndexColumn};
    // The older evaluator treats a clause with no value as no clause. So does this.
    if value.trim().is_empty() && !matches!(op, Op::IsEmpty | Op::IsNotEmpty) {
        return None;
    }
    Some(match op {
        Op::IsEmpty | Op::IsNotEmpty => {
            let f = push_sql(params, SqlParam::Text(field.to_string()));
            let empty = format!("((data -> ${f}::text) IS NULL OR (data -> ${f}::text) = 'null'::jsonb OR data ->> ${f}::text = '')");
            if matches!(op, Op::IsEmpty) {
                empty
            } else {
                format!("NOT {empty}")
            }
        }
        Op::Equals | Op::NotEquals | Op::Contains | Op::NotContains => {
            let f = push_sql(params, SqlParam::Text(field.to_string()));
            let v = push_sql(params, SqlParam::Text(value.to_string()));
            let cell = format!("lower(COALESCE(data ->> ${f}::text, ''))");
            let want = format!("lower(${v}::text)");
            match op {
                Op::Equals => format!("{cell} = {want}"),
                Op::NotEquals => format!("{cell} <> {want}"),
                Op::Contains => format!("strpos({cell}, {want}) > 0"),
                _ => format!("strpos({cell}, {want}) = 0"),
            }
        }
        Op::GreaterThan | Op::LessThan => match value.parse::<f64>() {
            Ok(n) if n.is_finite() => {
                let f = push_sql(params, SqlParam::Text(field.to_string()));
                let v = push_sql(params, SqlParam::Float(n));
                let sign = if matches!(op, Op::GreaterThan) {
                    ">"
                } else {
                    "<"
                };
                format!("CASE WHEN jsonb_typeof(data -> ${f}::text) = 'number' THEN (data ->> ${f}::text)::float8 {sign} ${v}::float8 ELSE FALSE END")
            }
            _ => "FALSE".to_string(),
        },
        Op::In => {
            let list: Vec<String> = list_of(value)
                .into_iter()
                .map(|v| v.to_lowercase())
                .collect();
            if list.is_empty() {
                return Some("FALSE".to_string());
            }
            let f = push_sql(params, SqlParam::Text(field.to_string()));
            let l = push_sql(params, SqlParam::Texts(list));
            format!(
                "(lower(COALESCE(data ->> ${f}::text, '')) = ANY(${l}::text[]) OR (jsonb_typeof(data -> ${f}::text) = 'array' AND EXISTS \
                 (SELECT 1 FROM jsonb_array_elements_text(data -> ${f}::text) e WHERE lower(e) = ANY(${l}::text[]))))"
            )
        }
        Op::Between => match (column, range_of(value)) {
            (Some(IndexColumn::Num), Some((low, high))) => {
                match (low.parse::<f64>(), high.parse::<f64>()) {
                    (Ok(a), Ok(b)) if a.is_finite() && b.is_finite() => {
                        let f = push_sql(params, SqlParam::Text(field.to_string()));
                        let (a, b) = (
                            push_sql(params, SqlParam::Float(a)),
                            push_sql(params, SqlParam::Float(b)),
                        );
                        format!("CASE WHEN jsonb_typeof(data -> ${f}::text) = 'number' THEN (data ->> ${f}::text)::float8 BETWEEN ${a}::float8 AND ${b}::float8 ELSE FALSE END")
                    }
                    _ => "FALSE".to_string(),
                }
            }
            (Some(IndexColumn::Ts), Some((low, high))) => {
                match (parse_instant(low), parse_instant(high)) {
                    (Some(a), Some(b)) => {
                        let f = push_sql(params, SqlParam::Text(field.to_string()));
                        let (a, b) = (
                            push_sql(params, SqlParam::Text(a)),
                            push_sql(params, SqlParam::Text(b)),
                        );
                        format!("COALESCE({} BETWEEN ${a}::text::timestamptz AND ${b}::text::timestamptz, FALSE)", json_instant(f))
                    }
                    _ => "FALSE".to_string(),
                }
            }
            _ => "FALSE".to_string(),
        },
        Op::Before | Op::After => match (column, parse_instant(value.trim())) {
            (Some(IndexColumn::Ts), Some(t)) => {
                let f = push_sql(params, SqlParam::Text(field.to_string()));
                let v = push_sql(params, SqlParam::Text(t));
                let sign = if matches!(op, Op::Before) { "<" } else { ">" };
                format!(
                    "COALESCE({} {sign} ${v}::text::timestamptz, FALSE)",
                    json_instant(f)
                )
            }
            _ => "FALSE".to_string(),
        },
    })
}

/// A filter tree as a condition on a record's JSON.
fn json_expr(params: &mut Vec<SqlParam>, e: &crate::repository_index::Expr) -> String {
    use crate::repository_index::Expr;
    match e {
        Expr::Leaf(c) => json_clause(params, &c.field, c.op, &c.value, Some(c.column))
            .unwrap_or_else(|| "TRUE".to_string()),
        Expr::And(v) if v.is_empty() => "TRUE".to_string(),
        Expr::Or(v) if v.is_empty() => "FALSE".to_string(),
        Expr::And(v) => format!(
            "({})",
            v.iter()
                .map(|x| json_expr(params, x))
                .collect::<Vec<_>>()
                .join(" AND ")
        ),
        Expr::Or(v) => format!(
            "({})",
            v.iter()
                .map(|x| json_expr(params, x))
                .collect::<Vec<_>>()
                .join(" OR ")
        ),
    }
}

/// The table a record belongs to, as the column holds it. The key also stays in the JSON.
/// The data layer's view of a record to store.
fn new_record<'a>(rec: &'a DatasetRecord, table: &'a str) -> scaffoldry_data::records::NewRecord<'a> {
    scaffoldry_data::records::NewRecord {
        id: &rec.id,
        app_slug: &rec.app_slug,
        data: &rec.data,
        ceds_mapping: &rec.ceds_mapping,
        is_ferpa_sensitive: rec.is_ferpa_sensitive,
        created_by: rec.created_by.as_deref(),
        table_id: table,
    }
}

pub(crate) fn table_id_of(data: &Value) -> String {
    data.get("_table_id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

/// The result of a conditional write.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecordWrite {
    /// Written. The new version.
    Saved(i32),
    /// The stored version was not the one given. The current version.
    Conflict(i32),
    Missing,
}

pub(crate) fn record_from_row(r: &postgres::Row) -> DatasetRecord {
    DatasetRecord {
        id: r.get(0),
        app_slug: r.get(1),
        data: r.get(2),
        ceds_mapping: r.get(3),
        is_ferpa_sensitive: r.get(4),
        created_at: r.get(5),
        created_by: r.get(6),
        version: r.get(7),
    }
}

/// What `move_organization` did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrgMove {
    Moved,
    /// The new parent is the unit or below it. Nothing changed.
    Cycle,
    /// The unit, or its new parent, is not in the table. Nothing changed.
    Missing,
    /// The unit and its new parent belong to different hierarchies. Nothing changed.
    BadHierarchy,
}

#[derive(Clone)]
pub struct PostgresRepository {
    worker_tx: Sender<WorkerJob>,
    worker_count: usize,
    db_url: std::sync::Arc<String>,
    /// How many times work went to the database through `with_client`. A test reads it to count the statements a
    /// request makes.
    statements: std::sync::Arc<std::sync::atomic::AtomicU64>,
    /// How many app definitions this repository has parsed from stored JSON. A test reads it to show that approving one
    /// app among many reads one.
    manifests_parsed: std::sync::Arc<std::sync::atomic::AtomicU64>,
    /// Raised when a job finds its connection closed, before its caller hears back, so the next job on any worker sees
    /// it and checks its own connection.
    lost: std::sync::Arc<std::sync::atomic::AtomicU64>,
}

impl std::fmt::Debug for PostgresRepository {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PostgresRepository").finish()
    }
}

impl PostgresRepository {
    pub fn connect(url: Option<&str>) -> Result<Self, RepositoryError> {
        let db_url = url
            .map(str::to_string)
            .unwrap_or_else(crate::testing::database_url);

        let num_workers: usize = std::env::var("SCAFFOLDRY_DB_WORKERS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(8);

        let (worker_tx, worker_rx) = channel::<WorkerJob>();
        let worker_rx = std::sync::Arc::new(std::sync::Mutex::new(worker_rx));
        let (init_tx, init_rx) = sync_channel::<Result<(), RepositoryError>>(1);

        let db_url_0 = db_url.clone();
        let init_tx_0 = init_tx;
        let rx_0 = worker_rx.clone();
        // Raised by a worker that finds its connection dead. The others check theirs before their next job.
        let lost = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
        let lost_0 = lost.clone();

        std::thread::Builder::new()
            .name("scaffoldry-db-worker-0".to_string())
            .spawn(move || {
                let mut client = match Client::connect(&db_url_0, NoTls) {
                    Ok(c) => c,
                    Err(e) => {
                        let _ = init_tx_0.send(Err(RepositoryError::Db(e)));
                        return;
                    }
                };

                // Run migrations with advisory lock to prevent concurrent DDL deadlocks
                let mig_res = (|| -> Result<bool, postgres::Error> {
                    client.execute("SELECT pg_advisory_lock(742199)", &[])?;
                    let res = (|| -> Result<bool, postgres::Error> {
                        client.batch_execute(SCHEMA_0008)?;

                        let rows = client.query("SELECT filename FROM schema_migrations", &[])?;
                        let applied: std::collections::HashSet<String> =
                            rows.into_iter().map(|r| r.get(0)).collect();

                        let migrations: &[(&str, &str)] = &[
                            ("0001_initial_schema.sql", SCHEMA_0001),
                            ("0002_workspaces_and_ledger.sql", SCHEMA_0002),
                            ("0003_persist_apps_and_datasets.sql", SCHEMA_0003),
                            ("0004_organization_scope.sql", SCHEMA_0004),
                            ("0005_process_instances.sql", SCHEMA_0005),
                            ("0006_role_source.sql", SCHEMA_0006),
                            ("0008_schema_migrations.sql", SCHEMA_0008),
                            ("0009_ledger_append_only.sql", SCHEMA_0009),
                            ("0010_app_workspace.sql", SCHEMA_0010),
                            ("0012_api_tokens.sql", SCHEMA_0012),
                            ("0013_platform_settings.sql", SCHEMA_0013),
                            ("0014_record_table_id.sql", SCHEMA_0014),
                            ("0015_record_index.sql", SCHEMA_0015),
                            ("0016_record_search.sql", SCHEMA_0016),
                            ("0021_positions.sql", SCHEMA_0021),
                            ("0022_record_created_by.sql", SCHEMA_0022),
                            ("0007_record_version.sql", SCHEMA_0007),
                            ("0023_workspace_guards.sql", SCHEMA_0023),
                            ("0026_jobs.sql", SCHEMA_0026),
                            ("0028_record_comments.sql", SCHEMA_0028),
                            ("0030_member_principals.sql", SCHEMA_0030),
                            ("0031_record_links.sql", SCHEMA_0031),
                            ("0032_trash_links.sql", SCHEMA_0032),
                            ("0042_lifecycle.sql", SCHEMA_0042),
                            ("0044_job_schedules.sql", SCHEMA_0044),
                            ("0045_index_status.sql", SCHEMA_0045),
                            ("0046_calc_status.sql", SCHEMA_0046),
                            ("0047_view_as_token.sql", SCHEMA_0047),
                            ("0048_disclosure_log.sql", SCHEMA_0048),
                            ("0049_app_views.sql", SCHEMA_0049),
                            ("0050_view_anchors.sql", SCHEMA_0050),
                            ("0051_files.sql", SCHEMA_0051),
                            ("0052_file_scans.sql", SCHEMA_0052),
                            ("0053_cache_versions.sql", SCHEMA_0053),
                            ("0054_people_indexes.sql", SCHEMA_0054),
                            ("0055_member_app_scope.sql", SCHEMA_0055),
                            ("0056_imports.sql", SCHEMA_0056),
                            ("0057_hierarchies.sql", SCHEMA_0057),
                            ("0058_coordinates.sql", SCHEMA_0058),
                            ("0059_access_grants.sql", SCHEMA_0059),
                            ("0060_synthetic.sql", SCHEMA_0060),
                            ("0061_page_settings.sql", SCHEMA_0061),
                            ("0027_record_history.sql", SCHEMA_0027),
                            ("0011_app_proposals.sql", SCHEMA_0011),
                            ("0019_rule_versions.sql", SCHEMA_0019),
                            ("0024_proposal_rules.sql", SCHEMA_0024),
                            ("0062_proposal_digest.sql", SCHEMA_0062),
                            ("0063_token_scope.sql", SCHEMA_0063),
                            ("0064_app_clients.sql", SCHEMA_0064),
                            ("0065_oauth.sql", SCHEMA_0065),
                            ("0066_agent_sessions.sql", SCHEMA_0066),
                            ("0067_access_receipts.sql", SCHEMA_0067),
                            ("0068_acted_by.sql", SCHEMA_0068),
                            ("0069_grant_review.sql", SCHEMA_0069),
                            ("0070_policy_library.sql", SCHEMA_0070),
                            ("0071_authority.sql", SCHEMA_0071),
                            ("0072_access_requests.sql", SCHEMA_0072),
                            ("0073_access_drafts.sql", SCHEMA_0073),
                            ("0074_service_identity.sql", SCHEMA_0074),
                            ("0075_revoke_default_scim_credential.sql", SCHEMA_0075),
                            ("0076_client_usage.sql", SCHEMA_0076),
                            ("0077_proposal_trials.sql", SCHEMA_0077),
                            ("0078_app_templates.sql", SCHEMA_0078),
                            ("0079_app_snapshots.sql", SCHEMA_0079),
                            ("0080_archives.sql", SCHEMA_0080),
                            ("0081_retention.sql", SCHEMA_0081),
                            ("0082_legal_holds.sql", SCHEMA_0082),
                            ("0083_secrets.sql", SCHEMA_0083),
                            ("0084_policy_fetch.sql", SCHEMA_0084),
                            ("0085_library_health.sql", SCHEMA_0085),
                            ("0086_notifications.sql", SCHEMA_0086),
                            ("0087_email_outbox.sql", SCHEMA_0087),
                            ("0088_me_events.sql", SCHEMA_0088),
                            ("0089_delegations.sql", SCHEMA_0089),
                            ("0090_notification_prefs.sql", SCHEMA_0090),
                            ("0091_process_v2.sql", SCHEMA_0091),
                            ("0092_flows.sql", SCHEMA_0092),
                            ("0093_flow_state.sql", SCHEMA_0093),
                            ("0094_process_timers.sql", SCHEMA_0094),
                            ("0095_process_votes.sql", SCHEMA_0095),
                            ("0096_task_grants.sql", SCHEMA_0096),
                            ("0097_work_items.sql", SCHEMA_0097),
                            ("0099_webhooks.sql", SCHEMA_0099),
                            ("0100_webhook_finished.sql", SCHEMA_0100),
                            ("0101_connections.sql", SCHEMA_0101),
                            ("0102_connection_drift.sql", SCHEMA_0102),
                            ("0103_view_shares.sql", SCHEMA_0103),
                            ("0104_guests.sql", SCHEMA_0104),
                            ("0105_drop_dataset_relationships.sql", SCHEMA_0105),
                            ("0106_form_exposures.sql", SCHEMA_0106),
                            ("0107_guest_stops.sql", SCHEMA_0107),
                            ("0108_guest_operations.sql", SCHEMA_0108),
                            ("0109_data_labels.sql", SCHEMA_0109),
                            ("0110_content_findings.sql", SCHEMA_0110),
                            ("0111_content_guard.sql", SCHEMA_0111),
                            ("0112_policy_versions.sql", SCHEMA_0112),
                            ("0113_ledger_filters.sql", SCHEMA_0113),
                            ("0114_datasets.sql", SCHEMA_0114),
                            ("0115_session_toolsets.sql", SCHEMA_0115),
                            ("0116_record_keys.sql", SCHEMA_0116),
                            ("0117_record_units.sql", SCHEMA_0117),
                            ("0118_catalog.sql", SCHEMA_0118),
                            ("0119_catalog_requests.sql", SCHEMA_0119),
                            ("0120_row_labels.sql", SCHEMA_0120),
                            ("0121_review_findings.sql", SCHEMA_0121),
                            ("0122_label_changes.sql", SCHEMA_0122),
                            ("0123_label_change_schedule.sql", SCHEMA_0123),
                            ("0124_row_shares.sql", SCHEMA_0124),
                            ("0125_record_audience.sql", SCHEMA_0125),
                            ("0126_system_users.sql", SCHEMA_0126),
                            ("0098_flow_runs.sql", SCHEMA_0098),
                        ];

                        let mut fresh_install = false;
                        for &(filename, sql) in migrations {
                            if applied.contains(filename) {
                                continue;
                            }
                            let mut tx = client.transaction()?;
                            tx.batch_execute(sql)?;
                            tx.execute(
                                "INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING",
                                &[&filename],
                            )?;
                            tx.commit()?;
                            if filename == "0002_workspaces_and_ledger.sql" {
                                fresh_install = true;
                            }
                        }

                        let _ = client.execute("DELETE FROM auth_sessions WHERE token LIKE 'sct_%'", &[]);
                        Ok(fresh_install)
                    })();
                    res
                })();

                // Verify (and on a fresh install seed) the ledger before the lock is released.
                // Otherwise a concurrent boot sees the migrated schema, treats it as an existing
                // install, and reports the not yet seeded ledger as tampering.
                let verified = match mig_res {
                    Ok(fresh_install) => Self::verify_client_ledger(&mut client, fresh_install).map(|_| ()),
                    Err(e) => Err(RepositoryError::Db(e)),
                };
                let _ = client.execute("SELECT pg_advisory_unlock(742199)", &[]);
                if let Err(e) = verified {
                    let _ = init_tx_0.send(Err(e));
                    return;
                }

                let _ = init_tx_0.send(Ok(()));

                let mut lost_seen = lost_0.load(std::sync::atomic::Ordering::SeqCst);
                loop {
                    let job = {
                        let rx = match rx_0.lock() {
                            Ok(g) => g,
                            Err(_) => break,
                        };
                        match rx.recv() {
                            Ok(j) => j,
                            Err(_) => break,
                        }
                    };
                    prepare_connection(&mut client, &db_url_0, &lost_0, &mut lost_seen);
                    job(&mut client);
                }
            })
            .map_err(|e| RepositoryError::NotFound(format!("Failed to spawn db worker thread 0: {e}")))?;

        init_rx
            .recv()
            .map_err(|_| RepositoryError::NotFound("Worker init hung up".to_string()))??;

        for w_idx in 1..num_workers {
            let db_url_w = db_url.clone();
            let rx_w = worker_rx.clone();
            let lost_w = lost.clone();
            std::thread::Builder::new()
                .name(format!("scaffoldry-db-worker-{w_idx}"))
                .spawn(move || {
                    let mut client = match Client::connect(&db_url_w, NoTls) {
                        Ok(c) => c,
                        Err(e) => {
                            eprintln!("Warning: db worker {w_idx} connection failed: {e}");
                            return;
                        }
                    };
                    let mut lost_seen = lost_w.load(std::sync::atomic::Ordering::SeqCst);
                    loop {
                        let job = {
                            let rx = match rx_w.lock() {
                                Ok(g) => g,
                                Err(_) => break,
                            };
                            match rx.recv() {
                                Ok(j) => j,
                                Err(_) => break,
                            }
                        };
                        prepare_connection(&mut client, &db_url_w, &lost_w, &mut lost_seen);
                        job(&mut client);
                    }
                })
                .map_err(|e| {
                    RepositoryError::NotFound(format!(
                        "Failed to spawn db worker thread {w_idx}: {e}"
                    ))
                })?;
        }

        let repo = Self {
            worker_tx,
            worker_count: num_workers,
            db_url: std::sync::Arc::new(db_url),
            statements: std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)),
            manifests_parsed: std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)),
            lost,
        };
        Ok(repo)
    }

    /// The database this repository talks to. The real-time listener opens its own connection to it.
    pub fn database_url(&self) -> String {
        self.db_url.as_str().to_string()
    }

    /// The number of calls to `with_client` so far.
    /// App definitions parsed from storage so far. Every parse goes through `parse_manifest`.
    pub fn manifests_parsed(&self) -> u64 {
        self.manifests_parsed.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Parses one stored app definition and counts it.
    pub fn parse_manifest(&self, value: Value) -> Result<AppManifest, serde_json::Error> {
        self.manifests_parsed.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        serde_json::from_value(value)
    }

    pub fn statements(&self) -> u64 {
        self.statements.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Every cache counter, in one statement.
    pub fn cache_versions(&self) -> Result<Vec<(String, i64)>, RepositoryError> {
        self.with_client(|c| {
            Ok(c.query("SELECT name, version FROM cache_versions", &[])?
                .iter()
                .map(|r| (r.get(0), r.get(1)))
                .collect())
        })
    }

    pub fn worker_count(&self) -> usize {
        self.worker_count
    }

    pub fn get_applied_migrations(&self) -> Result<Vec<String>, RepositoryError> {
        self.with_client(|client| {
            let rows = client.query(
                "SELECT filename FROM schema_migrations ORDER BY filename ASC",
                &[],
            )?;
            Ok(rows.into_iter().map(|r| r.get::<_, String>(0)).collect())
        })
    }

    /// A new connection that the caller owns. Job workers use one each, so a long job never
    /// holds up the request workers.
    pub fn dedicated_client(&self) -> Result<Client, RepositoryError> {
        Ok(Client::connect(&self.db_url, NoTls)?)
    }

    pub fn with_client<R: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Client) -> Result<R, RepositoryError> + Send + 'static,
    ) -> Result<R, RepositoryError> {
        self.statements
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let (tx, rx) = sync_channel(1);
        let lost = self.lost.clone();
        self.worker_tx
            .send(Box::new(move |client| {
                let res = f(client);
                // Told before the caller hears back: the caller's next request may go to another worker at once, and
                // that worker must know to check its connection first.
                note_if_lost(client, &lost);
                let _ = tx.send(res);
            }))
            .map_err(|_| RepositoryError::NotFound("Postgres worker channel closed".to_string()))?;
        rx.recv()
            .map_err(|_| RepositoryError::NotFound("Postgres worker response lost".to_string()))?
    }

    /// Walks the chain from the start and stops at the first entry that does not hold. It reads a batch at a time, and
    /// says how many entries held, the hash of the last good one, and the first bad sequence with the reason.
    pub(crate) fn check_chain(client: &mut Client) -> Result<ChainCheck, RepositoryError> {
        let mut check = ChainCheck { entries: 0, largest_batch: 0, head_hash: None, first_bad: None };
        let mut prev_hash = GENESIS_PREVIOUS_HASH.to_string();
        let mut after: i64 = -1;
        loop {
            // The chain is read a batch at a time. Appends only add at the head, so a batch never changes under the check.
            let rows = client.query(
                "SELECT sequence, entry_hash, previous_hash, timestamp_iso, principal, organization_code, app_slug, decision_type, \
                        oscal_control_id, rationale, payload, COALESCE(payload_hash, '') \
                 FROM governance_ledger WHERE sequence > $1 ORDER BY sequence ASC LIMIT $2",
                &[&after, &LEDGER_BATCH],
            )?;
            if rows.is_empty() {
                break;
            }
            check.largest_batch = check.largest_batch.max(rows.len());
            for row in &rows {
                let entry = match ledger_entry_of(row) {
                    Ok(e) => e,
                    Err(e) => {
                        check.first_bad = Some((row.get::<_, i64>(0) as u64, e.to_string()));
                        return Ok(check);
                    }
                };
                // Chain continuity: the first entry follows the genesis hash, each later one the hash before it.
                let broken = if entry.sequence == 0 {
                    (entry.previous_hash != GENESIS_PREVIOUS_HASH)
                        .then(|| format!("Genesis block (sequence 0) has invalid previous hash: {}", entry.previous_hash))
                } else if entry.previous_hash != prev_hash {
                    Some(format!(
                        "Ledger hash chain broken at sequence {}: expected previous hash {}, got {}",
                        entry.sequence, prev_hash, entry.previous_hash
                    ))
                } else {
                    None
                }
                .or_else(|| {
                    (entry.sequence != check.entries).then(|| format!("Ledger sequence broken: expected {}, found {}", check.entries, entry.sequence))
                })
                .or_else(|| {
                    entry
                        .verify()
                        .err()
                        .map(|e| format!("Cryptographic tamper detected at sequence {}: {}", entry.sequence, e))
                });
                if let Some(message) = broken {
                    check.first_bad = Some((entry.sequence, message));
                    return Ok(check);
                }
                prev_hash = entry.entry_hash.clone();
                check.head_hash = Some(prev_hash.clone());
                check.entries += 1;
                after = entry.sequence as i64;
            }
        }
        Ok(check)
    }

    fn verify_client_ledger(client: &mut Client, fresh_install: bool) -> Result<ChainReport, RepositoryError> {
        let check = Self::check_chain(client)?;
        if let Some((_, message)) = check.first_bad {
            return Err(RepositoryError::TamperDetected(message));
        }
        let report = ChainReport { entries: check.entries, largest_batch: check.largest_batch };
        if report.entries == 0 {
            if fresh_install {
                Self::seed_client_genesis_ledger(client)?;
                return Ok(ChainReport { entries: 1, largest_batch: 1 });
            }
            return Err(RepositoryError::TamperDetected("Empty ledger on existing database installation".to_string()));
        }
        Ok(report)
    }

    /// Verifies the cryptographic SHA-256 block chain from sequence 0 to N.
    /// Fails closed if any block hash mismatch or chain discontinuity is found.
    pub fn verify_and_initialize_ledger(&self, fresh_install: bool) -> Result<(), RepositoryError> {
        self.with_client(move |client| Self::verify_client_ledger(client, fresh_install).map(|_| ()))
    }

    /// The chain check on its own: every entry, in batches of `LEDGER_BATCH`. Says how many it read and the most it held.
    pub fn verify_ledger_chain(&self) -> Result<ChainReport, RepositoryError> {
        self.with_client(|client| Self::verify_client_ledger(client, false))
    }

    fn seed_client_genesis_ledger(client: &mut Client) -> Result<(), RepositoryError> {
        let now = Utc::now().to_rfc3339();

        let genesis = LedgerEntry::new(scaffoldry_core::NewLedgerEntryParams {
            sequence: 0,
            timestamp_iso: now.clone(),
            previous_hash: GENESIS_PREVIOUS_HASH.to_string(),
            principal: "system".to_string(),
            organization_code: "DIV-SECURITY-CENTRAL".to_string(),
            app_slug: None,
            decision_type: DecisionType::PolicyRevision,
            oscal_control_id: "PL-02".to_string(),
            rationale: "Ledger initialized".to_string(),
            payload: &serde_json::json!({ "status": "genesis" }),
        });

        let entry_1 = LedgerEntry::new(scaffoldry_core::NewLedgerEntryParams {
            sequence: 1,
            timestamp_iso: now.clone(),
            previous_hash: genesis.entry_hash.clone(),
            principal: "prof.curie@science.state.edu".to_string(),
            organization_code: "DIV-SCIENCES".to_string(),
            app_slug: Some("biology-lab-inventory".to_string()),
            decision_type: DecisionType::AppPublished,
            oscal_control_id: "CM-03".to_string(),
            rationale: "Initial publication of Biology Research Chemical Inventory".to_string(),
            payload: &serde_json::json!({"status": "Published", "domain": "inventory.biology.state.edu"}),
        });

        let entry_2 = LedgerEntry::new(scaffoldry_core::NewLedgerEntryParams {
            sequence: 2,
            timestamp_iso: now.clone(),
            previous_hash: entry_1.entry_hash.clone(),
            principal: "prof.curie@science.state.edu".to_string(),
            organization_code: "DIV-SCIENCES".to_string(),
            app_slug: Some("biology-lab-inventory".to_string()),
            decision_type: DecisionType::VanityDnsBound,
            oscal_control_id: "SC-07".to_string(),
            rationale: "Vanity DNS alias bound with sovereign gateway validation".to_string(),
            payload: &serde_json::json!({"domain": "inventory.biology.state.edu", "verified": true}),
        });

        let entry_3 = LedgerEntry::new(scaffoldry_core::NewLedgerEntryParams {
            sequence: 3,
            timestamp_iso: now.clone(),
            previous_hash: entry_2.entry_hash.clone(),
            principal: "dr.watson@science.state.edu".to_string(),
            organization_code: "DIV-COMPLIANCE".to_string(),
            app_slug: Some("physics-admissions-review".to_string()),
            decision_type: DecisionType::WorkflowRuleApproved,
            oscal_control_id: "AC-03".to_string(),
            rationale: "FERPA compliance and GPA threshold auto-admit rule approved".to_string(),
            payload: &serde_json::json!({"rule": "auto-physics-honors-admit", "policy": "policy-ferpa-34cfr99"}),
        });

        let entry_4 = LedgerEntry::new(scaffoldry_core::NewLedgerEntryParams {
            sequence: 4,
            timestamp_iso: now,
            previous_hash: entry_3.entry_hash.clone(),
            principal: "dr.watson@science.state.edu".to_string(),
            organization_code: "DIV-COMPLIANCE".to_string(),
            app_slug: Some("compliance-ferpa-requests".to_string()),
            decision_type: DecisionType::StatutoryAttestation,
            oscal_control_id: "AU-02".to_string(),
            rationale: "Institutional statutory compliance attestation for 34 CFR Part 99"
                .to_string(),
            payload: &serde_json::json!({"framework": "FERPA", "standard": "34 CFR Part 99"}),
        });

        let entries = vec![
            (genesis, serde_json::json!({"status": "genesis"})),
            (
                entry_1,
                serde_json::json!({"status": "Published", "domain": "inventory.biology.state.edu"}),
            ),
            (
                entry_2,
                serde_json::json!({"domain": "inventory.biology.state.edu", "verified": true}),
            ),
            (
                entry_3,
                serde_json::json!({"rule": "auto-physics-honors-admit", "policy": "policy-ferpa-34cfr99"}),
            ),
            (
                entry_4,
                serde_json::json!({"framework": "FERPA", "standard": "34 CFR Part 99"}),
            ),
        ];

        for (e, payload) in entries {
            let seq = e.sequence as i64;
            let dec_str = format!("{:?}", e.decision_type);
            client.execute(
                "INSERT INTO governance_ledger (sequence, entry_hash, previous_hash, timestamp_iso,                         principal, organization_code, app_slug, decision_type, oscal_control_id,                         rationale, payload_hash, payload)                  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
                &[
                    &seq,
                    &e.entry_hash,
                    &e.previous_hash,
                    &e.timestamp_iso,
                    &e.principal,
                    &e.organization_code,
                    &e.app_slug,
                    &dec_str,
                    &e.oscal_control_id,
                    &e.rationale,
                    &e.payload_hash,
                    &payload,
                ],
            )?;
        }
        Ok(())
    }

    pub fn seed_genesis_ledger(&self) -> Result<(), RepositoryError> {
        self.with_client(Self::seed_client_genesis_ledger)
    }
    // -------------------------------------------------------------------------
    // WORKSPACES
    // -------------------------------------------------------------------------

    pub fn list_workspaces(&self) -> Result<Vec<WorkspaceRecord>, RepositoryError> {
        self.with_client(|client| {
            let rows = client.query(
                "SELECT id, name, code, organization, department, description, icon, lead, \
                        visibility, data_classification, \
                        created_at::text, organization_id, synthetic \
                 FROM workspaces ORDER BY created_at ASC",
                &[],
            )?;
            let mut coordinates = workspace_coordinates(client)?;

            let mut workspaces = Vec::new();
            for r in rows {
                let id: String = r.get(0);
                workspaces.push(WorkspaceRecord {
                    coordinates: coordinates.remove(&id).unwrap_or_default(),
                    id,
                    name: r.get(1),
                    code: r.get(2),
                    organization: r.get(3),
                    department: r.get(4),
                    description: r.get(5),
                    icon: r.get(6),
                    lead: r.get(7),
                    visibility: r.get(8),
                    data_classification: r.get(9),
                    created_at: r.get(10),
                    organization_id: r.get(11),
                    synthetic: r.get(12),
                });
            }
            Ok(workspaces)
        })
    }

    pub fn get_workspace(&self, id: &str) -> Result<Option<WorkspaceRecord>, RepositoryError> {
        let id_str = id.to_string();
        self.with_client(move |client| {
            let row = client.query_opt(
                "SELECT id, name, code, organization, department, description, icon, lead, \
                        visibility, data_classification, \
                        created_at::text, organization_id, synthetic \
                 FROM workspaces WHERE id = $1",
                &[&id_str],
            )?;
            let mut coordinates = workspace_coordinates(client)?;

            Ok(row.map(|r| {
                let id: String = r.get(0);
                WorkspaceRecord {
                    coordinates: coordinates.remove(&id).unwrap_or_default(),
                    id,
                    name: r.get(1),
                    code: r.get(2),
                    organization: r.get(3),
                    department: r.get(4),
                    description: r.get(5),
                    icon: r.get(6),
                    lead: r.get(7),
                    visibility: r.get(8),
                    data_classification: r.get(9),
                    created_at: r.get(10),
                    organization_id: r.get(11),
                    synthetic: r.get(12),
                }
            }))
        })
    }

    pub fn upsert_workspace(&self, ws: &WorkspaceRecord) -> Result<(), RepositoryError> {
        let ws = ws.clone();
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            tx.execute(
                "INSERT INTO workspaces (id, name, code, organization, department, description, \
                        icon, lead, visibility, data_classification, organization_id, synthetic) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) \
                 ON CONFLICT (id) DO UPDATE SET \
                    name = EXCLUDED.name, \
                    code = EXCLUDED.code, \
                    organization = EXCLUDED.organization, \
                    department = EXCLUDED.department, \
                    description = EXCLUDED.description, \
                    icon = EXCLUDED.icon, \
                    lead = EXCLUDED.lead, \
                    visibility = EXCLUDED.visibility, \
                    data_classification = EXCLUDED.data_classification, \
                    organization_id = EXCLUDED.organization_id, \
                    synthetic = EXCLUDED.synthetic",
                &[
                    &ws.id,
                    &ws.name,
                    &ws.code,
                    &ws.organization,
                    &ws.department,
                    &ws.description,
                    &ws.icon,
                    &ws.lead,
                    &ws.visibility,
                    &ws.data_classification,
                    &ws.organization_id,
                    &ws.synthetic,
                ],
            )?;
            write_workspace_coordinates(&mut tx, &ws.id, &ws.coordinates)?;
            crate::cache::bump(&mut tx, "workspaces")?;
            tx.commit()?;
            Ok(())
        })
    }

    pub fn persist_workspaces_batch(
        &self,
        batch: &[WorkspaceRecord],
    ) -> Result<(), RepositoryError> {
        let batch = batch.to_vec();
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            for ws in batch {
                tx.execute(
                    "INSERT INTO workspaces (id, name, code, organization, department, description, \
                            icon, lead, visibility, data_classification, organization_id) \
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) \
                     ON CONFLICT (id) DO UPDATE SET \
                        name = EXCLUDED.name, \
                        code = EXCLUDED.code, \
                        organization = EXCLUDED.organization, \
                        department = EXCLUDED.department, \
                        description = EXCLUDED.description, \
                        icon = EXCLUDED.icon, \
                        lead = EXCLUDED.lead, \
                        visibility = EXCLUDED.visibility, \
                        data_classification = EXCLUDED.data_classification, \
                        organization_id = EXCLUDED.organization_id",
                    &[
                        &ws.id,
                        &ws.name,
                        &ws.code,
                        &ws.organization,
                        &ws.department,
                        &ws.description,
                        &ws.icon,
                        &ws.lead,
                        &ws.visibility,
                        &ws.data_classification,
                        &ws.organization_id,
                    ],
                )?;
                write_workspace_coordinates(&mut tx, &ws.id, &ws.coordinates)?;
            }
            crate::cache::bump(&mut tx, "workspaces")?;
            tx.commit()?;
            Ok(())
        })
    }

    /// Records a change to a workspace's coordinates. `Applied` writes the coordinates at once. `Pending` waits for a
    /// second person (`decide_coordinate_change`).
    pub fn record_coordinate_change(
        &self,
        workspace_id: &str,
        coordinates: &scaffoldry_core::coordinates::Coordinates,
        reason: &str,
        proposed_by: &str,
        apply: bool,
    ) -> Result<uuid::Uuid, RepositoryError> {
        let (workspace_id, coordinates, reason, proposed_by) = (workspace_id.to_string(), coordinates.clone(), reason.to_string(), proposed_by.to_string());
        self.with_client(move |client| {
            let id = uuid::Uuid::new_v4();
            let mut tx = client.transaction()?;
            let status = if apply { "Applied" } else { "Pending" };
            let json = serde_json::to_value(&coordinates).unwrap_or(Value::Null);
            tx.execute(
                "INSERT INTO workspace_coordinate_changes (id, workspace_id, coordinates, reason, proposed_by, status) VALUES ($1, $2, $3, $4, $5, $6)",
                &[&id, &workspace_id, &json, &reason, &proposed_by, &status],
            )?;
            if apply {
                write_workspace_coordinates(&mut tx, &workspace_id, &coordinates)?;
                crate::cache::bump(&mut tx, "workspaces")?;
            }
            tx.commit()?;
            Ok(id)
        })
    }

    /// The changes to a workspace's coordinates that wait for a second person, oldest first.
    pub fn pending_coordinate_changes(&self, workspace_id: &str) -> Result<Vec<Value>, RepositoryError> {
        let workspace_id = workspace_id.to_string();
        self.with_client(move |client| {
            let rows = client.query(
                "SELECT id, coordinates, reason, proposed_by, proposed_at::text FROM workspace_coordinate_changes \
                 WHERE workspace_id = $1 AND status = 'Pending' ORDER BY proposed_at, id",
                &[&workspace_id],
            )?;
            Ok(rows
                .iter()
                .map(|r| {
                    let id: uuid::Uuid = r.get(0);
                    serde_json::json!({ "change_id": id, "coordinates": r.get::<_, Value>(1), "reason": r.get::<_, String>(2), "proposed_by": r.get::<_, String>(3), "proposed_at": r.get::<_, String>(4) })
                })
                .collect())
        })
    }

    /// One change to a workspace's coordinates, with the workspace it is for and where it stands.
    pub fn coordinate_change(&self, change: uuid::Uuid) -> Result<Option<(String, scaffoldry_core::coordinates::Coordinates, String)>, RepositoryError> {
        self.with_client(move |client| {
            Ok(client
                .query_opt("SELECT workspace_id, coordinates, status FROM workspace_coordinate_changes WHERE id = $1", &[&change])?
                .map(|r| (r.get::<_, String>(0), serde_json::from_value(r.get::<_, Value>(1)).unwrap_or_default(), r.get::<_, String>(2))))
        })
    }

    /// Decides a pending change. The row is locked, so two people deciding at once decide it once. The person who
    /// proposed a change cannot confirm it.
    pub fn decide_coordinate_change(&self, workspace_id: &str, change: uuid::Uuid, decider: &str, confirm: bool) -> Result<CoordinateDecision, RepositoryError> {
        let (workspace_id, decider) = (workspace_id.to_string(), decider.to_string());
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let Some(row) = tx.query_opt(
                "SELECT coordinates, proposed_by, status FROM workspace_coordinate_changes WHERE id = $1 AND workspace_id = $2 FOR UPDATE",
                &[&change, &workspace_id],
            )? else {
                return Ok(CoordinateDecision::Missing);
            };
            let (json, proposed_by, status): (Value, String, String) = (row.get(0), row.get(1), row.get(2));
            if status != "Pending" {
                return Ok(CoordinateDecision::AlreadyDecided);
            }
            if confirm && proposed_by == decider {
                return Ok(CoordinateDecision::OwnChange);
            }
            let new_status = if confirm { "Confirmed" } else { "Rejected" };
            tx.execute(
                "UPDATE workspace_coordinate_changes SET status = $2, decided_by = $3, decided_at = NOW() WHERE id = $1",
                &[&change, &new_status, &decider],
            )?;
            if confirm {
                let coordinates: scaffoldry_core::coordinates::Coordinates = serde_json::from_value(json).unwrap_or_default();
                write_workspace_coordinates(&mut tx, &workspace_id, &coordinates)?;
                crate::cache::bump(&mut tx, "workspaces")?;
            }
            tx.commit()?;
            Ok(CoordinateDecision::Done)
        })
    }

    pub fn count_workspaces(&self) -> Result<usize, RepositoryError> {
        self.with_client(|client| {
            let row = client.query_one("SELECT COUNT(*) FROM workspaces", &[])?;
            let count: i64 = row.get(0);
            Ok(count as usize)
        })
    }

    // -------------------------------------------------------------------------
    // COLLABORATORS
    // -------------------------------------------------------------------------

    pub fn get_collaborators(
        &self,
        workspace_id: &str,
    ) -> Result<Vec<CollaboratorRecord>, RepositoryError> {
        let ws_id = workspace_id.to_string();
        self.with_client(move |client| {
            let rows = client.query(
                "SELECT id, workspace_id, eppn, name, role, scoped_affiliation, department, added_at::text, app_slug \
                 FROM workspace_collaborators WHERE workspace_id = $1 ORDER BY added_at ASC",
                &[&ws_id],
            )?;

            Ok(rows.iter().map(|r| CollaboratorRecord {
                id: r.get(0),
                workspace_id: r.get(1),
                eppn: r.get(2),
                name: r.get(3),
                role: r.get(4),
                scoped_affiliation: r.get(5),
                department: r.get(6),
                added_at: r.get(7),
                app_slug: r.get(8),
            }).collect())
        })
    }

    pub fn upsert_collaborator(&self, c: &CollaboratorRecord) -> Result<(), RepositoryError> {
        let c = c.clone();
        let (kind, id) = crate::service::members::split_principal(&c.eppn);
        let (kind, id) = (kind.as_str().to_string(), id.to_string());
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            guard_last_owner(&mut tx, &c.workspace_id, &c.eppn, &c.app_slug, Some(&c.role))?;
            tx.execute(
                "INSERT INTO workspace_collaborators (id, workspace_id, eppn, name, role, scoped_affiliation, department, principal_type, principal_id, app_slug) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) \
                 ON CONFLICT (workspace_id, eppn, app_slug) DO UPDATE SET \
                    role = EXCLUDED.role, \
                    name = EXCLUDED.name, \
                    scoped_affiliation = EXCLUDED.scoped_affiliation, \
                    department = EXCLUDED.department, \
                    principal_type = EXCLUDED.principal_type, \
                    principal_id = EXCLUDED.principal_id",
                &[&c.id, &c.workspace_id, &c.eppn, &c.name, &c.role, &c.scoped_affiliation, &c.department, &kind, &id, &c.app_slug],
            )?;
            crate::cache::bump(&mut tx, "workspaces")?;
            tx.commit()?;
            Ok(())
        })
    }

    /// Removes one membership: the workspace-wide one when `app` is empty, else the one limited to that app.
    pub fn remove_collaborator(
        &self,
        workspace_id: &str,
        eppn: &str,
        app: &str,
    ) -> Result<(), RepositoryError> {
        let ws_id = workspace_id.to_string();
        let eppn_str = eppn.to_string();
        let app = app.to_string();
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            guard_last_owner(&mut tx, &ws_id, &eppn_str, &app, None)?;
            tx.execute(
                "DELETE FROM workspace_collaborators WHERE workspace_id = $1 AND eppn = $2 AND app_slug = $3",
                &[&ws_id, &eppn_str, &app],
            )?;
            crate::cache::bump(&mut tx, "workspaces")?;
            tx.commit()?;
            Ok(())
        })
    }

    // -------------------------------------------------------------------------
    // RECORDS
    // -------------------------------------------------------------------------

    pub fn list_records(&self, app_slug: &str) -> Result<Vec<DatasetRecord>, RepositoryError> {
        let app_slug = scaffoldry_engine::stored_slug(app_slug);
        let slug = app_slug.to_string();
        self.with_client(move |client| {
            let rows = client.query(
                "SELECT id, app_slug, data, ceds_mapping, is_ferpa_sensitive, created_at::text AS created_at_text, created_by, version \
                 FROM dataset_records WHERE app_slug = $1 AND deleted_at IS NULL ORDER BY created_at ASC, id ASC",
                &[&slug],
            )?;
            Ok(rows.iter().map(record_from_row).collect())
        })
    }

    /// One page of a table, in `(created_at, id)` order. `cursor` is the last row of the previous
    /// page. There is no `OFFSET`, so the cost does not grow with how far a reader has paged.
    pub fn list_records_page(
        &self,
        app_slug: &str,
        table_id: &str,
        limit: usize,
        cursor: Option<(String, String)>,
    ) -> Result<Vec<DatasetRecord>, RepositoryError> {
        let app_slug = scaffoldry_engine::stored_slug(app_slug);
        let (slug, table) = (app_slug.to_string(), table_id.to_string());
        let limit = i64::try_from(limit).unwrap_or(i64::MAX);
        self.with_client(move |client| {
            count_page_statement();
            let rows = match cursor {
                Some((created_at, id)) => {
                    client.query(PAGE_SQL, &[&slug, &table, &created_at, &id, &limit])?
                }
                None => client.query(FIRST_PAGE_SQL, &[&slug, &table, &limit])?,
            };
            Ok(rows.iter().map(record_from_row).collect())
        })
    }

    /// One page that filters or sorts. Use `list_records_page` when there is neither.
    pub fn aggregate_records(
        &self,
        plan: &AggregatePlan,
    ) -> Result<AggregateResultRaw, RepositoryError> {
        let (sql, params) = build_aggregate_sql(plan);
        let is_group_by = plan.group_by.is_some();
        let large_scope = plan.scope.as_ref().is_some_and(ScopePlan::is_large);
        self.with_client(move |client| {
            let boxed = to_sql_params(params);
            let refs: Vec<&(dyn postgres::types::ToSql + Sync)> =
                boxed.iter().map(|b| b.as_ref()).collect();
            // A scope of many units is read whole. The planner expects a fraction of it and probes for each id, so the
            // statement is planned for the real size: hash the set and read the grouped field once.
            let mut tx = client.transaction()?;
            if large_scope {
                tx.batch_execute("SET LOCAL enable_nestloop = off")?;
            }
            let client = &mut tx;
            if is_group_by {
                let rows = client.query(&sql, &refs)?;
                let mut groups = Vec::new();
                for r in rows {
                    let key: String = r.get(0);
                    let key2: Option<String> = r.get(1);
                    let val: Option<f64> = r.get(2);
                    groups.push(AggregateGroupRow {
                        key,
                        key2,
                        value: val.unwrap_or(0.0),
                    });
                }
                let has_more = groups.len() > 200;
                groups.truncate(200);
                Ok(AggregateResultRaw {
                    value: None,
                    groups: Some(groups),
                    has_more,
                })
            } else {
                let row = client.query_one(&sql, &refs)?;
                let val: Option<f64> = row.get(0);
                Ok(AggregateResultRaw {
                    value: val,
                    groups: None,
                    has_more: false,
                })
            }
        })
    }

    pub fn query_records(
        &self,
        app_slug: &str,
        query: &RecordQuery,
    ) -> Result<Vec<DatasetRecord>, RepositoryError> {
        let app_slug = scaffoldry_engine::stored_slug(app_slug);
        let (sql, params) = build_record_query(app_slug, query);
        self.with_client(move |client| {
            count_page_statement();
            let boxed = to_sql_params(params);
            let refs: Vec<&(dyn postgres::types::ToSql + Sync)> =
                boxed.iter().map(|b| b.as_ref()).collect();
            let rows = client.query(&sql, &refs)?;
            Ok(rows.iter().map(record_from_row).collect())
        })
    }

    /// True when the table holds more than `limit` rows. It reads at most `limit + 1` index entries.
    pub fn table_has_more_than(
        &self,
        app_slug: &str,
        table_id: &str,
        limit: i64,
    ) -> Result<bool, RepositoryError> {
        let app_slug = scaffoldry_engine::stored_slug(app_slug);
        let (slug, table) = (app_slug.to_string(), table_id.to_string());
        self.with_client(move |client| {
            let n: i64 = client
                .query_one(
                    "SELECT count(*) FROM (SELECT 1 FROM dataset_records WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NULL LIMIT $3) t",
                    &[&slug, &table, &(limit + 1)],
                )?
                .get(0);
            Ok(n > limit)
        })
    }

    pub fn count_scoped_records(
        &self,
        app_slug: &str,
        table_id: &str,
        scope: Option<&ScopePlan>,
    ) -> Result<u64, RepositoryError> {
        let app_slug = scaffoldry_engine::stored_slug(app_slug);
        let (slug, table) = (app_slug.to_string(), table_id.to_string());
        let mut params = vec![SqlParam::Text(slug), SqlParam::Text(table)];
        let scope_clause = match scope {
            Some(s) => s.clause("id", app_slug, table_id, &mut params),
            None => String::new(),
        };
        let sql = format!(
            "SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NULL{scope_clause}"
        );
        self.with_client(move |client| {
            let boxed = to_sql_params(params);
            let refs: Vec<&(dyn postgres::types::ToSql + Sync)> =
                boxed.iter().map(|b| b.as_ref()).collect();
            let row = client.query_one(&sql, &refs)?;
            let count: i64 = row.get(0);
            Ok(count as u64)
        })
    }

    pub fn get_record(
        &self,
        app_slug: &str,
        id: &str,
    ) -> Result<Option<DatasetRecord>, RepositoryError> {
        let app_slug = scaffoldry_engine::stored_slug(app_slug);
        let (slug, id) = (app_slug.to_string(), id.to_string());
        self.with_client(move |client| {
            let row = client.query_opt(
                "SELECT id, app_slug, data, ceds_mapping, is_ferpa_sensitive, created_at::text AS created_at_text, created_by, version \
                 FROM dataset_records WHERE app_slug = $1 AND id = $2 AND deleted_at IS NULL",
                &[&slug, &id],
            )?;
            Ok(row.as_ref().map(record_from_row))
        })
    }

    /// A new record. The version starts at 1. The history row commits with it.
    pub fn advisory_hash(app_slug: &str, table_id: &str, field: &str, value: &str) -> i64 {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        (app_slug, table_id, field, value).hash(&mut hasher);
        hasher.finish() as i64
    }

    pub fn check_unique_constraints(
        tx: &mut postgres::Transaction<'_>,
        app_slug: &str,
        table: &str,
        record_id: &str,
        data: &Value,
        fields: &[scaffoldry_engine::FieldSpec],
    ) -> Result<(), RepositoryError> {
        for f in fields {
            if f.constraints.as_ref().is_some_and(|c| c.unique) {
                if let Some(val) = data.get(&f.name) {
                    if !val.is_null() {
                        let val_str = match val {
                            Value::String(s) => s.to_lowercase(),
                            Value::Number(n) => n.to_string(),
                            Value::Bool(b) => b.to_string(),
                            _ => val.to_string(),
                        };
                        let lock_key = Self::advisory_hash(app_slug, table, &f.name, &val_str);
                        tx.query_one("SELECT pg_advisory_xact_lock($1)", &[&lock_key])?;

                        let clash: Option<String> = match val {
                            Value::Number(n) => {
                                let num = n.as_f64().unwrap_or(0.0);
                                tx.query_opt(
                                "SELECT record_id FROM record_index WHERE app_slug = $1 AND table_id = $2 AND field = $3 AND num = $4 AND record_id != $5 LIMIT 1",
                                &[&app_slug, &table, &f.name, &num, &record_id],
                            )?.map(|r| r.get(0))
                            }
                            Value::String(s) => {
                                let s_lower = s.to_lowercase();
                                tx.query_opt(
                                "SELECT record_id FROM record_index WHERE app_slug = $1 AND table_id = $2 AND field = $3 AND txt = $4 AND record_id != $5 LIMIT 1",
                                &[&app_slug, &table, &f.name, &s_lower, &record_id],
                            )?.map(|r| r.get(0))
                            }
                            _ => None,
                        };
                        if clash.is_some() {
                            return Err(RepositoryError::ConstraintViolation {
                                message: format!("field '{}' violates unique constraint", f.name),
                                field: f.name.clone(),
                                constraint: "unique".to_string(),
                            });
                        }
                    }
                }
            }
        }
        Ok(())
    }

    pub fn insert_record(
        &self,
        rec: &DatasetRecord,
        ctx: &WriteCtx,
    ) -> Result<(), RepositoryError> {
        let (rec, ctx) = (rec.clone(), ctx.clone());
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let table = table_id_of(&rec.data);
            if !claim_effect(&mut tx, &ctx)? {
                return Ok(());
            }
            Self::check_unique_constraints(
                &mut tx,
                &rec.app_slug,
                &table,
                &rec.id,
                &rec.data,
                &ctx.index_fields,
            )?;
            insert_record_in_tx(&mut tx, &rec, &ctx)?;
            tx.commit()?;
            Ok(())
        })
    }

    /// One conditional update. A write that changes nothing is skipped. The history row commits
    /// with the write, or neither does.
    pub fn update_record_checked(
        &self,
        app_slug: &str,
        id: &str,
        data: &Value,
        expected_version: i32,
        ctx: &WriteCtx,
    ) -> Result<RecordWrite, RepositoryError> {
        let (slug, id, data, ctx) = (
            app_slug.to_string(),
            id.to_string(),
            data.clone(),
            ctx.clone(),
        );
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let table = table_id_of(&data);
            Self::check_unique_constraints(&mut tx, &slug, &table, &id, &data, &ctx.index_fields)?;
            let outcome =
                update_record_in_tx(&mut tx, &slug, &id, &data, Some(expected_version), &ctx)?;
            tx.commit()?;
            Ok(outcome)
        })
    }

    /// A write by the system, such as an automation. It always applies and still bumps the version,
    /// unless it changes nothing.
    pub fn overwrite_record_data(
        &self,
        app_slug: &str,
        id: &str,
        data: &Value,
        ctx: &WriteCtx,
    ) -> Result<Option<i32>, RepositoryError> {
        let (slug, id, data, ctx) = (
            app_slug.to_string(),
            id.to_string(),
            data.clone(),
            ctx.clone(),
        );
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            if !claim_effect(&mut tx, &ctx)? {
                return Ok(None);
            }
            let outcome = update_record_in_tx(&mut tx, &slug, &id, &data, None, &ctx)?;
            tx.commit()?;
            Ok(match outcome {
                RecordWrite::Saved(version) => Some(version),
                RecordWrite::Missing | RecordWrite::Conflict(_) => None,
            })
        })
    }

    pub fn delete_record(
        &self,
        app_slug: &str,
        id: &str,
        ctx: &WriteCtx,
    ) -> Result<bool, RepositoryError> {
        let (slug, id, ctx) = (app_slug.to_string(), id.to_string(), ctx.clone());
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let outcome = delete_record_in_tx(&mut tx, &slug, &id, None, &ctx)?;
            tx.commit()?;
            Ok(matches!(outcome, RecordWrite::Saved(_)))
        })
    }

    /// Deletes a record only if it is still at `expected_version`.
    pub fn delete_record_checked(
        &self,
        app_slug: &str,
        id: &str,
        expected_version: i32,
        ctx: &WriteCtx,
    ) -> Result<RecordWrite, RepositoryError> {
        let (slug, id, ctx) = (app_slug.to_string(), id.to_string(), ctx.clone());
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let outcome = delete_record_in_tx(&mut tx, &slug, &id, Some(expected_version), &ctx)?;
            tx.commit()?;
            Ok(outcome)
        })
    }

    /// One batch of a flag catch-up: raises the stored flag of each record after `after` that holds one
    /// of `fields`. Returns the records read, the records raised, and the last `(created_at, id)`.
    /// A flag is only raised here. This is a derived value, so it writes no history row.
    pub fn raise_flags_batch(
        &self,
        app_slug: &str,
        table_id: &str,
        fields: &[String],
        after: Option<&(String, String)>,
        limit: i64,
    ) -> Result<FlagBatch, RepositoryError> {
        let (slug, table, names, from) = (
            app_slug.to_string(),
            table_id.to_string(),
            fields.to_vec(),
            after.cloned(),
        );
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let rows = match &from {
                None => tx.query(
                    "SELECT id, created_at::text FROM dataset_records WHERE app_slug = $1 AND table_id = $2 \
                     ORDER BY created_at, id LIMIT $3",
                    &[&slug, &table, &limit],
                )?,
                Some((at, id)) => tx.query(
                    "SELECT id, created_at::text FROM dataset_records WHERE app_slug = $1 AND table_id = $2 \
                     AND (created_at, id) > ($3::text::timestamptz, $4::text) ORDER BY created_at, id LIMIT $5",
                    &[&slug, &table, at, id, &limit],
                )?,
            };
            let ids: Vec<String> = rows.iter().map(|r| r.get(0)).collect();
            let changed = tx.execute(
                "UPDATE dataset_records SET is_ferpa_sensitive = true \
                 WHERE id = ANY($1) AND NOT is_ferpa_sensitive AND EXISTS ( \
                     SELECT 1 FROM unnest($2::text[]) AS f(name) \
                     WHERE data->f.name IS NOT NULL AND data->f.name NOT IN ('null'::jsonb, '\"\"'::jsonb, '[]'::jsonb))",
                &[&ids, &names],
            )?;
            tx.commit()?;
            Ok((rows.len(), changed, rows.last().map(|r| (r.get::<_, String>(1), r.get::<_, String>(0)))))
        })
    }

    /// Inserts the record, or replaces the stored one and bumps its version. For fixtures.
    pub fn upsert_record(
        &self,
        rec: &DatasetRecord,
        ctx: &WriteCtx,
    ) -> Result<(), RepositoryError> {
        let (mut rec, ctx) = (rec.clone(), ctx.clone());
        apply_formulas(&mut rec.data, &ctx);
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let old: Option<Value> = scaffoldry_data::records::data_for_update(&mut tx, &rec.id)?;
            let table = table_id_of(&rec.data);
            let version = scaffoldry_data::records::upsert(&mut tx, &new_record(&rec, &table))?;
            scaffoldry_data::specs::write(&mut tx, &rec.app_slug, &table, &rec.id, &rec.data)?;
            crate::repository_index::write_record_index(&mut tx, &rec.app_slug, &table, &rec.id, &rec.data, &ctx.index_fields)?;
            crate::repository_links::write_record_links(&mut tx, &rec.app_slug, &rec.id, old.as_ref(), &rec.data, &ctx)?;
            let changes = diff_fields(old.as_ref(), Some(&rec.data), &ctx.computed_fields);
            if old.is_none() || !changes.is_empty() {
                let action = if old.is_none() { "create" } else { "update" };
                write_history(&mut tx, Touched { app_slug: &rec.app_slug, table_id: &table, record_id: &rec.id, version, action }, &changes, &ctx)?;
            }
            tx.commit()?;
            Ok(())
        })
    }

    /// History rows, newest first. `before` is the id of the last row of the previous page.
    pub fn list_history(
        &self,
        app_slug: &str,
        filter: &HistoryFilter,
        before: Option<i64>,
        limit: usize,
    ) -> Result<Vec<HistoryEntry>, RepositoryError> {
        let (slug, f) = (app_slug.to_string(), filter.clone());
        let limit = i64::try_from(limit).unwrap_or(i64::MAX);
        self.with_client(move |client| {
            let rows = client.query(
                "SELECT id, app_slug, table_id, record_id, version, action, changes, actor, actor_kind, token_label, \
                        batch_id::text, reverts_batch::text, proposal_id::text, \
                        to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), acted_by, on_behalf_of \
                 FROM record_history WHERE app_slug = $1 \
                   AND ($2::text IS NULL OR record_id = $2) \
                   AND ($3::text IS NULL OR table_id = $3) \
                   AND ($4::text IS NULL OR actor = $4) \
                   AND ($5::text IS NULL OR actor_kind = $5) \
                   AND ($6::text IS NULL OR at >= $6::text::timestamptz) \
                   AND ($7::text IS NULL OR at <= $7::text::timestamptz) \
                   AND ($8::bigint IS NULL OR id < $8) \
                 ORDER BY id DESC LIMIT $9",
                &[&slug, &f.record_id, &f.table_id, &f.actor, &f.kind, &f.from, &f.to, &before, &limit],
            )?;
            Ok(rows
                .iter()
                .map(|r| HistoryEntry {
                    id: r.get(0),
                    app_slug: r.get(1),
                    table_id: r.get(2),
                    record_id: r.get(3),
                    version: r.get(4),
                    action: r.get(5),
                    changes: r.get(6),
                    actor: r.get(7),
                    actor_kind: r.get(8),
                    token_label: r.get(9),
                    batch_id: r.get(10),
                    reverts_batch: r.get(11),
                    proposal_id: r.get(12),
                    at: r.get(13),
                    acted_by: r.get(14),
                    on_behalf_of: r.get(15),
                })
                .collect())
        })
    }

    pub fn count_records_by_app_slugs(
        &self,
        app_slugs: &[String],
    ) -> Result<HashMap<String, usize>, RepositoryError> {
        if app_slugs.is_empty() {
            return Ok(HashMap::new());
        }
        let slugs = app_slugs.to_vec();
        self.with_client(move |client| {
            let rows = client.query(
                "SELECT app_slug, count(*)::bigint FROM dataset_records WHERE app_slug = ANY($1) AND deleted_at IS NULL GROUP BY app_slug",
                &[&slugs],
            )?;
            let mut map = HashMap::new();
            for r in rows {
                let slug: String = r.get(0);
                let count: i64 = r.get(1);
                map.insert(slug, count as usize);
            }
            Ok(map)
        })
    }

    // -------------------------------------------------------------------------
    // SESSIONS
    // -------------------------------------------------------------------------

    pub fn list_sessions(&self) -> Result<HashMap<String, AuthSession>, RepositoryError> {
        self.with_client(|client| {
            let rows = client.query(
                "SELECT token, user_eppn, user_name, user_role_title, user_affiliation, user_department, \
                        original_admin, created_at::text \
                 FROM auth_sessions",
                &[],
            )?;

            let mut sessions = HashMap::new();
            for r in rows {
                let orig_admin: Option<Value> = r.get(6);
                let user = AuthUser {
                    eppn: r.get(1),
                    name: r.get(2),
                    role_title: r.get(3),
                    affiliation: r.get(4),
                    department: r.get(5),
        view_as_by: None, via_client: None, shared_link: None,
                };
                let original_admin = orig_admin.and_then(|v| serde_json::from_value(v).ok());
                let session = AuthSession {
                    token: r.get(0),
                    user,
                    original_admin,
                    created_at: r.get(7),
                };
                sessions.insert(session.token.clone(), session);
            }
            Ok(sessions)
        })
    }

    pub fn upsert_session(&self, s: &AuthSession) -> Result<(), RepositoryError> {
        let s = s.clone();
        self.with_client(move |client| {
            let orig_admin_json = serde_json::to_value(&s.original_admin)?;
            client.execute(
                "INSERT INTO auth_sessions (token, user_eppn, user_name, user_role_title, user_affiliation, \
                        user_department, original_admin) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7) \
                 ON CONFLICT (token) DO UPDATE SET \
                    user_eppn = EXCLUDED.user_eppn, \
                    user_name = EXCLUDED.user_name, \
                    user_role_title = EXCLUDED.user_role_title, \
                    user_affiliation = EXCLUDED.user_affiliation, \
                    user_department = EXCLUDED.user_department, \
                    original_admin = EXCLUDED.original_admin",
                &[
                    &s.token,
                    &s.user.eppn,
                    &s.user.name,
                    &s.user.role_title,
                    &s.user.affiliation,
                    &s.user.department,
                    &orig_admin_json,
                ],
            )?;
            Ok(())
        })
    }

    pub fn delete_session(&self, token: &str) -> Result<(), RepositoryError> {
        let tok = token.to_string();
        self.with_client(move |client| {
            client.execute("DELETE FROM auth_sessions WHERE token = $1", &[&tok])?;
            Ok(())
        })
    }

    // -------------------------------------------------------------------------
    // LEDGER
    // -------------------------------------------------------------------------

    /// One page of the ledger, newest first. `before` is a cursor: the sequence the page starts under.
    pub fn ledger_page(&self, before: Option<u64>, limit: i64) -> Result<Vec<LedgerEntry>, RepositoryError> {
        let before = before.map(|b| b as i64).unwrap_or(i64::MAX);
        self.with_client(move |client| {
            let rows = client.query(
                "SELECT sequence, entry_hash, previous_hash, timestamp_iso, principal, organization_code, app_slug, decision_type, \
                        oscal_control_id, rationale, payload, COALESCE(payload_hash, '') \
                 FROM governance_ledger WHERE sequence < $1 ORDER BY sequence DESC LIMIT $2",
                &[&before, &limit],
            )?;
            rows.iter().map(ledger_entry_of).collect()
        })
    }

    /// The entries one principal is named on, newest first.
    pub fn ledger_by_principal(&self, principal: &str, limit: i64) -> Result<Vec<LedgerEntry>, RepositoryError> {
        let principal = principal.to_string();
        self.with_client(move |client| {
            let rows = client.query(
                "SELECT sequence, entry_hash, previous_hash, timestamp_iso, principal, organization_code, app_slug, decision_type, \
                        oscal_control_id, rationale, payload, COALESCE(payload_hash, '') \
                 FROM governance_ledger WHERE lower(principal) = lower($1) ORDER BY sequence DESC LIMIT $2",
                &[&principal, &limit],
            )?;
            rows.iter().map(ledger_entry_of).collect()
        })
    }

    /// How many entries the ledger holds, and the hash at its head.
    pub fn ledger_summary(&self) -> Result<(i64, Option<String>), RepositoryError> {
        self.with_client(|client| {
            let row = client.query_one(
                "SELECT (SELECT count(*) FROM governance_ledger), \
                        (SELECT entry_hash FROM governance_ledger ORDER BY sequence DESC LIMIT 1)",
                &[],
            )?;
            Ok((row.get(0), row.get(1)))
        })
    }

    /// Whether an entry of this type has a rationale containing `needle`.
    pub fn ledger_has_rationale(&self, decision_type: DecisionType, needle: &str) -> Result<bool, RepositoryError> {
        let (dec, like) = (format!("{decision_type:?}"), format!("%{needle}%"));
        self.with_client(move |client| {
            Ok(client.query_one("SELECT EXISTS (SELECT 1 FROM governance_ledger WHERE decision_type = $1 AND rationale LIKE $2)", &[&dec, &like])?.get(0))
        })
    }

    // -------------------------------------------------------------------------
    // APP MANIFESTS
    // -------------------------------------------------------------------------

    pub fn list_app_manifests(&self) -> Result<Vec<AppManifest>, RepositoryError> {
        let parsed = self.manifests_parsed.clone();
        self.with_client(move |client| {
            let rows = client.query(
                "SELECT manifest FROM app_manifests ORDER BY updated_at ASC",
                &[],
            )?;
            let mut manifests = Vec::new();
            for r in rows {
                let val: Value = r.get(0);
                parsed.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let m: AppManifest = serde_json::from_value(val)?;
                manifests.push(m);
            }
            Ok(manifests)
        })
    }

    pub fn get_app_manifest(&self, slug: &str) -> Result<Option<AppManifest>, RepositoryError> {
        let slug = slug.to_string();
        let parsed = self.manifests_parsed.clone();
        self.with_client(move |client| {
            let row = client.query_opt(
                "SELECT manifest FROM app_manifests WHERE slug = $1",
                &[&slug],
            )?;
            match row {
                Some(r) => {
                    let val: Value = r.get(0);
                    parsed.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let m: AppManifest = serde_json::from_value(val)?;
                    Ok(Some(m))
                }
                None => Ok(None),
            }
        })
    }

    /// The stored version of every app definition, in one statement and without reading any definition. A server
    /// compares these with the versions it holds to find what changed.
    pub fn app_manifest_versions(&self) -> Result<Vec<(String, i32)>, RepositoryError> {
        self.with_client(|client| Ok(client.query("SELECT slug, version FROM app_manifests", &[])?.iter().map(|r| (r.get(0), r.get(1))).collect()))
    }

    /// One stored definition with its version, not parsed. The caller parses it with `parse_manifest`, so a definition
    /// that no longer parses is its own problem and not the repository's.
    pub fn get_app_manifest_row(&self, slug: &str) -> Result<Option<(i32, Value)>, RepositoryError> {
        let slug = slug.to_string();
        self.with_client(move |client| Ok(client.query_opt("SELECT version, manifest FROM app_manifests WHERE slug = $1", &[&slug])?.map(|r| (r.get(0), r.get(1)))))
    }

    /// Every stored definition with its slug and version, not parsed.
    pub fn list_app_manifest_rows(&self) -> Result<Vec<(String, i32, Value)>, RepositoryError> {
        self.with_client(|client| {
            Ok(client
                .query("SELECT slug, version, manifest FROM app_manifests ORDER BY updated_at ASC", &[])?
                .iter()
                .map(|r| (r.get(0), r.get(1), r.get(2)))
                .collect())
        })
    }

    pub fn app_manifest_version(&self, slug: &str) -> Result<Option<i32>, RepositoryError> {
        let slug = slug.to_string();
        self.with_client(move |client| {
            let row = client.query_opt(
                "SELECT version FROM app_manifests WHERE slug = $1",
                &[&slug],
            )?;
            Ok(row.map(|r| r.get(0)))
        })
    }

    /// Saves a manifest only when the stored version is the one the caller read.
    pub fn update_app_manifest_checked(
        &self,
        m: &AppManifest,
        expected_version: i32,
    ) -> Result<RecordWrite, RepositoryError> {
        let m = m.clone();
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let manifest_json = serde_json::to_value(&m)?;
            let updated = tx.query_opt(
                "UPDATE app_manifests SET title = $2, description = $3, organization_code = $4, department = $5, \
                        herm_capability_id = $6, custom_domain = $7, custom_domain_verified = $8, workspace_id = $9, \
                        manifest = $10, version = version + 1, updated_at = NOW() \
                 WHERE slug = $1 AND version = $11 RETURNING version",
                &[
                    &m.slug,
                    &m.title,
                    &m.description,
                    &m.organization_code,
                    &m.department,
                    &m.herm_capability_id,
                    &m.custom_domain,
                    &m.custom_domain_verified,
                    &m.workspace_id,
                    &manifest_json,
                    &expected_version,
                ],
            )?;
            if let Some(row) = updated {
                crate::repository_datasets::ensure_datasets_in_tx(&mut tx, &m)?;
                crate::cache::bump(&mut tx, "manifests")?;
                tx.commit()?;
                return Ok(RecordWrite::Saved(row.get(0)));
            }
            let current = tx.query_opt("SELECT version FROM app_manifests WHERE slug = $1", &[&m.slug])?;
            Ok(match current {
                Some(row) => RecordWrite::Conflict(row.get(0)),
                None => RecordWrite::Missing,
            })
        })
    }

    pub fn upsert_app_manifest(&self, m: &AppManifest) -> Result<(), RepositoryError> {
        let m = m.clone();
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let manifest_json = serde_json::to_value(&m)?;
            tx.execute(
                "INSERT INTO app_manifests (slug, title, description, organization_code, department, \
                        herm_capability_id, custom_domain, custom_domain_verified, workspace_id, manifest, updated_at) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW()) \
                 ON CONFLICT (slug) DO UPDATE SET \
                    title = EXCLUDED.title, \
                    description = EXCLUDED.description, \
                    organization_code = EXCLUDED.organization_code, \
                    department = EXCLUDED.department, \
                    herm_capability_id = EXCLUDED.herm_capability_id, \
                    custom_domain = EXCLUDED.custom_domain, \
                    custom_domain_verified = EXCLUDED.custom_domain_verified, \
                    workspace_id = EXCLUDED.workspace_id, \
                    manifest = EXCLUDED.manifest, \
                    version = app_manifests.version + 1, \
                    updated_at = NOW()",
                &[
                    &m.slug,
                    &m.title,
                    &m.description,
                    &m.organization_code,
                    &m.department,
                    &m.herm_capability_id,
                    &m.custom_domain,
                    &m.custom_domain_verified,
                    &m.workspace_id,
                    &manifest_json,
                ],
            )?;
            crate::repository_datasets::ensure_datasets_in_tx(&mut tx, &m)?;
            crate::cache::bump(&mut tx, "manifests")?;
            tx.commit()?;
            Ok(())
        })
    }

    // -------------------------------------------------------------------------
    // PUBLISHED DATASETS
    // -------------------------------------------------------------------------

    pub fn list_published_datasets(&self) -> Result<Vec<PublishedDataset>, RepositoryError> {
        self.with_client(|client| {
            let rows = client.query(
                "SELECT payload FROM published_datasets ORDER BY updated_at ASC",
                &[],
            )?;
            let mut datasets = Vec::new();
            for r in rows {
                let val: Value = r.get(0);
                let ds: PublishedDataset = serde_json::from_value(val)?;
                datasets.push(ds);
            }
            Ok(datasets)
        })
    }

    pub fn upsert_published_dataset(&self, ds: &PublishedDataset) -> Result<(), RepositoryError> {
        let ds = ds.clone();
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let payload_json = serde_json::to_value(&ds)?;
            tx.execute(
                "INSERT INTO published_datasets (id, name, description, department, organization, \
                        sensitivity_level, herm_capability_id, payload, updated_at) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW()) \
                 ON CONFLICT (id) DO UPDATE SET \
                    name = EXCLUDED.name, \
                    description = EXCLUDED.description, \
                    department = EXCLUDED.department, \
                    organization = EXCLUDED.organization, \
                    sensitivity_level = EXCLUDED.sensitivity_level, \
                    herm_capability_id = EXCLUDED.herm_capability_id, \
                    payload = EXCLUDED.payload, \
                    updated_at = NOW()",
                &[
                    &ds.id,
                    &ds.name,
                    &ds.description,
                    &ds.department,
                    &ds.organization,
                    &ds.sensitivity_level,
                    &ds.herm_capability_id,
                    &payload_json,
                ],
            )?;
            crate::repository_catalog::ensure_published_in_tx(&mut tx, &ds.id)?;
            crate::cache::bump(&mut tx, "datasets")?;
            tx.commit()?;
            Ok(())
        })
    }

    // -------------------------------------------------------------------------
    // WORKFLOW AUTOMATIONS
    // -------------------------------------------------------------------------

    pub fn list_workflow_automations(
        &self,
        app_slug: Option<&str>,
    ) -> Result<Vec<AutomationRule>, RepositoryError> {
        let slug_opt = app_slug.map(str::to_string);
        self.with_client(move |client| {
            let rows = match slug_opt {
                Some(slug) => client.query(
                    "SELECT rule_json FROM workflow_automations WHERE app_slug = $1 ORDER BY updated_at ASC",
                    &[&slug],
                )?,
                None => client.query(
                    "SELECT rule_json FROM workflow_automations ORDER BY updated_at ASC",
                    &[],
                )?,
            };
            let mut rules = Vec::new();
            for r in rows {
                let val: Value = r.get(0);
                let rule: AutomationRule = serde_json::from_value(val)?;
                rules.push(rule);
            }
            Ok(rules)
        })
    }

    pub fn upsert_workflow_automation(&self, rule: &AutomationRule) -> Result<(), RepositoryError> {
        let rule = rule.clone();
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let rule_json = serde_json::to_value(&rule)?;
            tx.execute(
                "INSERT INTO workflow_automations (id, app_slug, name, rule_json, enabled, updated_at) \
                 VALUES ($1, $2, $3, $4, $5, NOW()) \
                 ON CONFLICT (id) DO UPDATE SET \
                    app_slug = EXCLUDED.app_slug, \
                    name = EXCLUDED.name, \
                    rule_json = EXCLUDED.rule_json, \
                    enabled = EXCLUDED.enabled, \
                    updated_at = NOW()",
                &[
                    &rule.id,
                    &rule.app_slug,
                    &rule.name,
                    &rule_json,
                    &rule.enabled,
                ],
            )?;
            crate::cache::bump(&mut tx, "rules")?;
            tx.commit()?;
            Ok(())
        })
    }

    // -------------------------------------------------------------------------
    // PROCESS INSTANCES
    // -------------------------------------------------------------------------

    pub fn list_process_instances(
        &self,
        app_slug: Option<&str>,
        status: Option<&str>,
    ) -> Result<Vec<ProcessInstance>, RepositoryError> {
        let slug_opt = app_slug.map(str::to_string);
        let status_opt = status.map(str::to_string);
        self.with_client(move |client| {
            let rows = match (&slug_opt, &status_opt) {
                (Some(slug), Some(st)) => client.query(
                    "SELECT instance_json FROM process_instances WHERE app_slug = $1 AND status = $2 ORDER BY updated_at ASC",
                    &[&slug, &st],
                )?,
                (Some(slug), None) => client.query(
                    "SELECT instance_json FROM process_instances WHERE app_slug = $1 ORDER BY updated_at ASC",
                    &[&slug],
                )?,
                (None, Some(st)) => client.query(
                    "SELECT instance_json FROM process_instances WHERE status = $1 ORDER BY updated_at ASC",
                    &[&st],
                )?,
                (None, None) => client.query(
                    "SELECT instance_json FROM process_instances ORDER BY updated_at ASC",
                    &[],
                )?,
            };
            let mut instances = Vec::new();
            for r in rows {
                let val: Value = r.get(0);
                let inst: ProcessInstance = serde_json::from_value(val)?;
                instances.push(inst);
            }
            Ok(instances)
        })
    }

    pub fn upsert_process_instance(&self, inst: &ProcessInstance) -> Result<(), RepositoryError> {
        let inst = inst.clone();
        self.with_client(move |client| {
            let inst_json = serde_json::to_value(&inst)?;
            let status_str = status_name(&inst.status);
            let mut tx = client.transaction()?;
            tx.execute(
                "INSERT INTO process_instances (id, app_slug, rule_id, status, instance_json, updated_at)                  VALUES ($1, $2, $3, $4, $5, NOW())                  ON CONFLICT (id) DO UPDATE SET                     app_slug = EXCLUDED.app_slug,                     rule_id = EXCLUDED.rule_id,                     status = EXCLUDED.status,                     instance_json = EXCLUDED.instance_json,                     updated_at = NOW()",
                &[
                    &inst.id,
                    &inst.app_slug,
                    &inst.rule_id,
                    &status_str,
                    &inst_json,
                ],
            )?;
            // Workflows phase 4: an instance that is no longer waiting holds no task grants.
            if inst.status != ProcessStatus::Waiting {
                crate::repository_task_grants::close_task_grants_in_tx(&mut tx, &inst.id)?;
                crate::repository_work::close_work_in_tx(&mut tx, &inst.id, "ended")?;
            }
            tx.commit()?;
            Ok(())
        })
    }

    /// Stores an instance a rule has just started. An instance that is already waiting is left as it is, so a second
    /// start for the same record does not reset a step someone may be deciding. Returns whether it was stored.
    /// Starts an instance waiting at its step, and writes its `started`, `step_entered` and `waiting` events in the same
    /// transaction (process v2, phase 1). `approvers` is how many people may decide the step now.
    /// Process v2 phase 3: the step's `timers` are written in the same transaction, after any left from an earlier run.
    /// Workflows phase 4: the step's task `grants` open in the same transaction, after closing any left from before.
    pub fn start_process_instance(
        &self,
        inst: &ProcessInstance,
        approvers: usize,
        timers: &[crate::repository_timers::NewTimer],
        grants: &[crate::repository_task_grants::NewGrant],
        work: &[crate::repository_work::NewWork],
    ) -> Result<bool, RepositoryError> {
        let (inst, timers, grants, work) = (inst.clone(), timers.to_vec(), grants.to_vec(), work.to_vec());
        self.with_client(move |client| {
            let json = serde_json::to_value(&inst)?;
            let mut tx = client.transaction()?;
            let n = tx.execute(
                "INSERT INTO process_instances (id, app_slug, rule_id, status, instance_json, updated_at) VALUES ($1, $2, $3, $4, $5, NOW()) \
                 ON CONFLICT (id) DO UPDATE SET app_slug = EXCLUDED.app_slug, rule_id = EXCLUDED.rule_id, status = EXCLUDED.status, \
                     instance_json = EXCLUDED.instance_json, updated_at = NOW() \
                 WHERE process_instances.status <> 'Waiting'",
                &[&inst.id, &inst.app_slug, &inst.rule_id, &status_name(&inst.status), &json],
            )?;
            if n > 0 {
                let step = inst.waiting_step_id.clone();
                let actor = inst.started_by.clone();
                for (kind, step, detail) in [
                    ("started", None, serde_json::json!({})),
                    ("step_entered", step.clone(), serde_json::json!({})),
                    ("waiting", step.clone(), serde_json::json!({ "approvers": approvers })),
                ] {
                    process_event_in_tx(&mut tx, &inst, step.as_deref(), kind, actor.as_deref(), &detail)?;
                }
                crate::repository_timers::cancel_timers_in_tx(&mut tx, &inst.id)?;
                crate::repository_timers::insert_timers_in_tx(&mut tx, &inst.id, &timers)?;
                crate::repository_votes::clear_votes_in_tx(&mut tx, &inst.id)?;
                crate::repository_task_grants::close_task_grants_in_tx(&mut tx, &inst.id)?;
                if let Some(step) = inst.waiting_step_id.as_deref() {
                    crate::repository_task_grants::open_task_grants_in_tx(&mut tx, &inst.id, step, &grants)?;
                }
                // Workflows phase 5: the step's work items, for who acts and who waits.
                crate::repository_work::close_work_in_tx(&mut tx, &inst.id, "restarted")?;
                crate::repository_work::open_work_in_tx(&mut tx, &work)?;
            }
            tx.commit()?;
            Ok(n > 0)
        })
    }

    /// Rewrites an instance that is still waiting at the same step: the flag that says no one can decide it, or its
    /// assignee. An instance someone has decided since it was read is not touched. Returns whether it was written.
    pub fn update_waiting_instance(&self, inst: &ProcessInstance) -> Result<bool, RepositoryError> {
        let inst = inst.clone();
        self.with_client(move |client| {
            let json = serde_json::to_value(&inst)?;
            let step = inst.waiting_step_id.clone().unwrap_or_default();
            let n = client.execute(
                "UPDATE process_instances SET instance_json = $2, updated_at = NOW() \
                 WHERE id = $1 AND status = 'Waiting' AND instance_json->>'waiting_step_id' = $3",
                &[&inst.id, &json, &step],
            )?;
            Ok(n > 0)
        })
    }

    /// Admin console phase 6: ends a waiting instance as `Failed`. In one transaction it locks the row, checks it still waits at
    /// the step the caller read, writes the new state and a `cancelled` event, and stops the step's timers, task grants and work
    /// items. No record is touched. Returns false when the instance had already moved on.
    pub fn cancel_waiting_instance(&self, next: &ProcessInstance, waiting_step: &str, actor: &str) -> Result<bool, RepositoryError> {
        let (next, step, actor) = (next.clone(), waiting_step.to_string(), actor.to_string());
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let Some(row) = tx.query_opt("SELECT instance_json FROM process_instances WHERE id = $1 FOR UPDATE", &[&next.id])? else {
                return Ok(false);
            };
            let stored: ProcessInstance = serde_json::from_value(row.get(0))?;
            if stored.status != ProcessStatus::Waiting || stored.waiting_step_id.as_deref() != Some(step.as_str()) {
                return Ok(false);
            }
            let json = serde_json::to_value(&next)?;
            tx.execute(
                "UPDATE process_instances SET status = $2, instance_json = $3, updated_at = NOW() WHERE id = $1",
                &[&next.id, &status_name(&next.status), &json],
            )?;
            process_event_in_tx(&mut tx, &next, Some(&step), "cancelled", Some(&actor), &serde_json::json!({}))?;
            process_event_in_tx(&mut tx, &next, Some(&step), "step_left", Some(&actor), &serde_json::json!({}))?;
            process_event_in_tx(&mut tx, &next, None, "completed", Some(&actor), &serde_json::json!({ "status": status_name(&next.status) }))?;
            crate::repository_timers::cancel_timers_in_tx(&mut tx, &next.id)?;
            crate::repository_task_grants::close_task_grants_in_tx(&mut tx, &next.id)?;
            crate::repository_work::close_work_in_tx(&mut tx, &next.id, "cancelled")?;
            tx.commit()?;
            Ok(true)
        })
    }

    /// Who saved the newest version of each rule named, and when, as `(rule id, who, when)`.
    pub fn rule_last_changes(&self, rule_ids: &[String]) -> Result<Vec<(String, String, chrono::DateTime<chrono::Utc>)>, RepositoryError> {
        let ids = rule_ids.to_vec();
        self.with_client(move |client| {
            let rows = client.query(
                "SELECT DISTINCT ON (rule_id) rule_id, changed_by, changed_at FROM workflow_rule_versions WHERE rule_id = ANY($1) ORDER BY rule_id, version DESC",
                &[&ids],
            )?;
            Ok(rows.iter().map(|r| (r.get(0), r.get(1), r.get(2))).collect())
        })
    }

    /// How many instances have this status.
    pub fn count_process_instances(&self, status: ProcessStatus) -> Result<i64, RepositoryError> {
        self.with_client(move |client| Ok(client.query_one("SELECT count(*) FROM process_instances WHERE status = $1", &[&status_name(&status)])?.get(0)))
    }

    /// Decides a waiting step. In one transaction it locks the instance row, checks the instance is still waiting at the
    /// step the caller named, writes the record the decision changes, the new state of the instance, and the ledger
    /// entry, and commits. A decision that finds the step already decided writes nothing and returns `Stale`.
    pub fn decide_process_instance(
        &self,
        next: &ProcessInstance,
        waiting_step: &str,
        record: Option<(String, String, Value, WriteCtx)>,
        ledger: AppendDecisionParams,
    ) -> Result<Decided, RepositoryError> {
        let (next, step) = (next.clone(), waiting_step.to_string());
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let Some(row) = tx.query_opt("SELECT instance_json FROM process_instances WHERE id = $1 FOR UPDATE", &[&next.id])? else {
                return Ok(Decided::Stale);
            };
            let stored: ProcessInstance = serde_json::from_value(row.get(0))?;
            if stored.status != ProcessStatus::Waiting || stored.waiting_step_id.as_deref() != Some(step.as_str()) {
                return Ok(Decided::Stale);
            }
            if let Some((slug, id, data, ctx)) = &record {
                update_record_in_tx(&mut tx, slug, id, data, None, ctx)?;
            }
            let json = serde_json::to_value(&next)?;
            tx.execute(
                "UPDATE process_instances SET status = $2, instance_json = $3, updated_at = NOW() WHERE id = $1",
                &[&next.id, &status_name(&next.status), &json],
            )?;
            // Process v2, phase 1: the decision, the step left, and how the instance ended.
            let actor = ledger.principal.clone();
            let decision = if next.status == ProcessStatus::Completed { "approve" } else { "reject" };
            let status = status_name(&next.status);
            process_event_in_tx(&mut tx, &next, Some(&step), "decided", Some(&actor), &serde_json::json!({ "decision": decision }))?;
            process_event_in_tx(&mut tx, &next, Some(&step), "step_left", Some(&actor), &serde_json::json!({}))?;
            process_event_in_tx(&mut tx, &next, None, "completed", Some(&actor), &serde_json::json!({ "status": status }))?;
            // Process v2 phase 3: a decided step never escalates.
            crate::repository_timers::cancel_timers_in_tx(&mut tx, &next.id)?;
            // Workflows phase 4: nor does anyone keep a task grant on it.
            crate::repository_task_grants::close_task_grants_in_tx(&mut tx, &next.id)?;
            crate::repository_work::close_work_in_tx(&mut tx, &next.id, "decided")?;
            append_ledger_in_tx(&mut tx, ledger)?;
            tx.commit()?;
            Ok(Decided::Done)
        })
    }

    pub fn get_process_instance(&self, id: &str) -> Result<Option<ProcessInstance>, RepositoryError> {
        let id = id.to_string();
        self.with_client(move |client| {
            let row = client.query_opt(
                "SELECT instance_json FROM process_instances WHERE id = $1",
                &[&id],
            )?;
            match row {
                Some(r) => {
                    let val: Value = r.get(0);
                    let inst: ProcessInstance = serde_json::from_value(val)?;
                    Ok(Some(inst))
                }
                None => Ok(None),
            }
        })
    }

    // -------------------------------------------------------------------------
    // SCIM USERS AND GROUPS
    // -------------------------------------------------------------------------

    pub fn list_scim_users(&self) -> Result<Vec<ScimUser>, RepositoryError> {
        self.with_client(|client| {
            let rows = client.query(
                "SELECT payload, synthetic FROM scim_users ORDER BY updated_at ASC",
                &[],
            )?;
            let mut users = Vec::new();
            for r in rows {
                let val: Value = r.get(0);
                let mut u: ScimUser = serde_json::from_value(val)?;
                u.synthetic = r.get(1);
                users.push(u);
            }
            Ok(users)
        })
    }

    pub fn upsert_scim_user(&self, user: &ScimUser) -> Result<(), RepositoryError> {
        let user = user.clone();
        self.with_client(move |client| {
            let payload_json = serde_json::to_value(&user)?;
            client.execute(
                "INSERT INTO scim_users (id, user_name, active, payload, synthetic, updated_at) \
                 VALUES ($1, $2, $3, $4, $5, NOW()) \
                 ON CONFLICT (id) DO UPDATE SET \
                    user_name = EXCLUDED.user_name, \
                    active = EXCLUDED.active, \
                    payload = EXCLUDED.payload, \
                    synthetic = EXCLUDED.synthetic, \
                    updated_at = NOW()",
                &[&user.id, &user.user_name, &user.active, &payload_json, &user.synthetic],
            )?;
            Ok(())
        })
    }

    pub fn delete_scim_user(&self, id: &str) -> Result<(), RepositoryError> {
        let id_str = id.to_string();
        self.with_client(move |client| {
            client.execute("DELETE FROM scim_users WHERE id = $1", &[&id_str])?;
            Ok(())
        })
    }

    pub fn list_domains(&self) -> Result<Vec<(String, Option<String>)>, RepositoryError> {
        self.with_client(|c| Ok(c.query("SELECT key, parent_key FROM access_domains ORDER BY key", &[])?.iter().map(|r| (r.get(0), r.get(1))).collect()))
    }

    pub fn list_hierarchies(&self) -> Result<Vec<crate::state::HierarchyRecord>, RepositoryError> {
        self.with_client(|client| {
            let rows = client.query(
                "SELECT key, name, kind, source, status, created_by, created_at::text, retired_at::text \
                 FROM hierarchies ORDER BY key ASC",
                &[],
            )?;
            let mut list = Vec::new();
            for r in rows {
                list.push(crate::state::HierarchyRecord {
                    key: r.get(0),
                    name: r.get(1),
                    kind: r.get(2),
                    source: r.get(3),
                    status: r.get(4),
                    created_by: r.get(5),
                    created_at: r.get(6),
                    retired_at: r.get(7),
                });
            }
            Ok(list)
        })
    }

    pub fn get_hierarchy(
        &self,
        key: &str,
    ) -> Result<Option<crate::state::HierarchyRecord>, RepositoryError> {
        let key_str = key.to_string();
        self.with_client(move |client| {
            let row = client.query_opt(
                "SELECT key, name, kind, source, status, created_by, created_at::text, retired_at::text \
                 FROM hierarchies WHERE key = $1",
                &[&key_str],
            )?;
            Ok(row.map(|r| crate::state::HierarchyRecord {
                key: r.get(0),
                name: r.get(1),
                kind: r.get(2),
                source: r.get(3),
                status: r.get(4),
                created_by: r.get(5),
                created_at: r.get(6),
                retired_at: r.get(7),
            }))
        })
    }

    pub fn list_org_closure(
        &self,
    ) -> Result<Vec<scaffoldry_core::tree::OrgClosureRow>, RepositoryError> {
        self.with_client(|client| {
            let rows = client.query(
                "SELECT hierarchy_key, ancestor, descendant, depth \
                 FROM org_closure ORDER BY depth ASC",
                &[],
            )?;
            let mut list = Vec::new();
            for r in rows {
                list.push(scaffoldry_core::tree::OrgClosureRow {
                    hierarchy_key: r.get(0),
                    ancestor: r.get(1),
                    descendant: r.get(2),
                    depth: r.get(3),
                });
            }
            Ok(list)
        })
    }

    pub fn list_organizations(&self) -> Result<Vec<OrganizationNode>, RepositoryError> {
        self.with_client(|client| {
            let rows = client.query(
                "SELECT id, parent_id, name, code, org_type, hierarchy_key, synthetic FROM organizations ORDER BY name ASC",
                &[],
            )?;
            let mut orgs = Vec::new();
            for r in rows {
                orgs.push(OrganizationNode {
                    id: r.get(0),
                    parent_id: r.get(1),
                    name: r.get(2),
                    code: r.get(3),
                    org_type: r.get(4),
                    hierarchy_key: r.get(5),
                    synthetic: r.get(6),
                });
            }
            Ok(orgs)
        })
    }

    pub fn upsert_organization(&self, org: &OrganizationNode) -> Result<(), RepositoryError> {
        const TREE_LOCK: i64 = 0x5343_4f52_4754_5245; // "SCORGTRE"
        let org = org.clone();
        let hierarchy_key = if org.hierarchy_key.is_empty() {
            "academic".to_string()
        } else {
            org.hierarchy_key
        };
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            tx.query_one("SELECT pg_advisory_xact_lock($1)", &[&TREE_LOCK])?;
            tx.execute(
                "INSERT INTO organizations (id, parent_id, name, code, org_type, hierarchy_key, synthetic) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7) \
                 ON CONFLICT (code) DO UPDATE SET \
                    parent_id = EXCLUDED.parent_id, \
                    name = EXCLUDED.name, \
                    org_type = EXCLUDED.org_type, \
                    hierarchy_key = EXCLUDED.hierarchy_key, \
                    synthetic = EXCLUDED.synthetic",
                &[
                    &org.id,
                    &org.parent_id,
                    &org.name,
                    &org.code,
                    &org.org_type,
                    &hierarchy_key,
                    &org.synthetic,
                ],
            )?;

            // Self-row at depth 0
            tx.execute(
                "INSERT INTO org_closure (hierarchy_key, ancestor, descendant, depth) \
                 VALUES ($1, $2, $2, 0) \
                 ON CONFLICT (ancestor, descendant) DO NOTHING",
                &[&hierarchy_key, &org.id],
            )?;

            // If parent_id is set, copy parent's ancestors
            if let Some(parent_id) = org.parent_id {
                tx.execute(
                    "INSERT INTO org_closure (hierarchy_key, ancestor, descendant, depth) \
                     SELECT $1, ancestor, $2, (depth + 1)::smallint \
                     FROM org_closure \
                     WHERE descendant = $3 \
                     ON CONFLICT (ancestor, descendant) DO NOTHING",
                    &[&hierarchy_key, &org.id, &parent_id],
                )?;
            }

            crate::cache::bump(&mut tx, "organizations")?;
            tx.commit()?;
            Ok(())
        })
    }

    /// Changes a unit's parent or name. The unit's row is locked and the tree is checked for a cycle inside the same
    /// transaction, so two moves made at once cannot each pass a check made before the other committed.
    ///
    /// `ponytail:` one advisory lock serializes every change to the shape of the tree. Moving a unit is rare, and a lock on
    /// the unit and its ancestors would have to be taken in an order that two moves in opposite directions share.
    pub fn move_organization(&self, org: &OrganizationNode) -> Result<OrgMove, RepositoryError> {
        const TREE_LOCK: i64 = 0x5343_4f52_4754_5245; // "SCORGTRE"
        let org = org.clone();
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            tx.query_one("SELECT pg_advisory_xact_lock($1)", &[&TREE_LOCK])?;

            let unit_row = match tx.query_opt(
                "SELECT hierarchy_key, parent_id FROM organizations WHERE id = $1 FOR UPDATE",
                &[&org.id],
            )? {
                Some(r) => r,
                None => return Ok(OrgMove::Missing),
            };
            let unit_hierarchy: String = unit_row.get(0);
            let old_parent: Option<uuid::Uuid> = unit_row.get(1);

            if org.parent_id == old_parent {
                // Name or org_type change only
                tx.execute(
                    "UPDATE organizations SET name = $2, org_type = $3 WHERE id = $1",
                    &[&org.id, &org.name, &org.org_type],
                )?;
                crate::cache::bump(&mut tx, "organizations")?;
                tx.commit()?;
                return Ok(OrgMove::Moved);
            }

            if let Some(new_parent_id) = org.parent_id {
                if new_parent_id == org.id {
                    return Ok(OrgMove::Cycle);
                }
                let parent_row = match tx.query_opt(
                    "SELECT hierarchy_key FROM organizations WHERE id = $1",
                    &[&new_parent_id],
                )? {
                    Some(r) => r,
                    None => return Ok(OrgMove::Missing),
                };
                let parent_hierarchy: String = parent_row.get(0);
                if parent_hierarchy != unit_hierarchy {
                    return Ok(OrgMove::BadHierarchy);
                }

                // Check cycle using org_closure: is new_parent a descendant of org.id?
                let is_descendant = tx
                    .query_opt(
                        "SELECT 1 FROM org_closure WHERE ancestor = $1 AND descendant = $2",
                        &[&org.id, &new_parent_id],
                    )?
                    .is_some();
                if is_descendant {
                    return Ok(OrgMove::Cycle);
                }
            }

            tx.execute(
                "UPDATE organizations SET parent_id = $2, name = $3, org_type = $4 WHERE id = $1",
                &[&org.id, &org.parent_id, &org.name, &org.org_type],
            )?;

            // 1. Delete closure rows connecting ancestors strictly above org.id to any node in org.id's subtree
            tx.execute(
                "DELETE FROM org_closure \
                 WHERE descendant IN (SELECT descendant FROM org_closure WHERE ancestor = $1) \
                   AND ancestor NOT IN (SELECT descendant FROM org_closure WHERE ancestor = $1)",
                &[&org.id],
            )?;

            // 2. If moving under a new parent, connect ancestors of new_parent to descendants of org.id
            if let Some(new_parent_id) = org.parent_id {
                tx.execute(
                    "INSERT INTO org_closure (hierarchy_key, ancestor, descendant, depth) \
                     SELECT \
                         p_anc.hierarchy_key, \
                         p_anc.ancestor, \
                         sub_desc.descendant, \
                         (p_anc.depth + 1 + sub_desc.depth)::smallint \
                     FROM org_closure p_anc \
                     CROSS JOIN org_closure sub_desc \
                     WHERE p_anc.descendant = $1 AND sub_desc.ancestor = $2 \
                     ON CONFLICT (ancestor, descendant) DO NOTHING",
                    &[&new_parent_id, &org.id],
                )?;
            }

            crate::cache::bump(&mut tx, "organizations")?;
            tx.commit()?;
            Ok(OrgMove::Moved)
        })
    }

    pub fn list_roles(&self) -> Result<Vec<RoleRow>, RepositoryError> {
        self.with_client(|client| {
            let rows = client.query(
                "SELECT r.id, r.person_id, p.eppn, r.organization_id, r.role_title, \
                        r.scoped_affiliation, r.is_primary, COALESCE(r.source, 'api'), r.position_key \
                 FROM roles r \
                 JOIN persons p ON r.person_id = p.id",
                &[],
            )?;
            let mut roles = Vec::new();
            for r in rows {
                roles.push(RoleRow {
                    id: r.get(0),
                    person_id: r.get(1),
                    eppn: r.get(2),
                    organization_id: r.get(3),
                    role_title: r.get(4),
                    scoped_affiliation: r.get(5),
                    is_primary: r.get(6),
                    source: r.get(7),
                    position_key: r.get(8),
                });
            }
            Ok(roles)
        })
    }

    pub fn upsert_role(&self, role: &RoleRow) -> Result<(), RepositoryError> {
        let role = role.clone();
        self.with_client(move |client| upsert_role_in(client, &role))
    }

    pub fn list_position_types(&self) -> Result<Vec<crate::state::PositionType>, RepositoryError> {
        self.with_client(|client| {
            let rows = client.query(
                "SELECT key, name, description, org_types, max_holders, retired_at::text, created_by, created_at::text \
                 FROM position_types ORDER BY key",
                &[],
            )?;
            Ok(rows
                .iter()
                .map(|r| crate::state::PositionType {
                    key: r.get(0),
                    name: r.get(1),
                    description: r.get(2),
                    org_types: serde_json::from_value(r.get::<_, serde_json::Value>(3)).unwrap_or_default(),
                    max_holders: r.get(4),
                    retired_at: r.get(5),
                    created_by: r.get(6),
                    created_at: r.get(7),
                })
                .collect())
        })
    }

    pub fn upsert_position_type(
        &self,
        pt: &crate::state::PositionType,
    ) -> Result<(), RepositoryError> {
        let pt = pt.clone();
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let org_types = serde_json::to_value(&pt.org_types).unwrap_or(serde_json::Value::Null);
            let retired = pt.retired_at.is_some();
            tx.execute(
                "INSERT INTO position_types (key, name, description, org_types, max_holders, retired_at, created_by) \
                 VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::bool THEN NOW() END, $7) \
                 ON CONFLICT (key) DO UPDATE SET \
                    name = EXCLUDED.name, \
                    description = EXCLUDED.description, \
                    org_types = EXCLUDED.org_types, \
                    max_holders = EXCLUDED.max_holders, \
                    retired_at = CASE WHEN $6::bool THEN COALESCE(position_types.retired_at, NOW()) END",
                &[&pt.key, &pt.name, &pt.description, &org_types, &pt.max_holders, &retired, &pt.created_by],
            )?;
            crate::cache::bump(&mut tx, "position_types")?;
            tx.commit()?;
            Ok(())
        })
    }

    pub fn delete_role(&self, id: uuid::Uuid) -> Result<(), RepositoryError> {
        self.with_client(move |client| {
            client.execute("DELETE FROM roles WHERE id = $1", &[&id])?;
            Ok(())
        })
    }

    /// Removes the roles SCIM holds for a person, before a sync writes the ones it now reports. A `platform_admin` or
    /// `unit_admin` row that SCIM wrote before SCIM stopped granting them is kept when `keep_admin_rows` is set. A
    /// Platform Admin re-appoints or removes it. A person who is deactivated or deleted loses it with the rest.
    pub fn delete_scim_roles_for_user(
        &self,
        eppn: &str,
        keep_admin_rows: bool,
    ) -> Result<(), RepositoryError> {
        let eppn_str = eppn.to_string();
        self.with_client(move |client| {
            client.execute(
                "DELETE FROM roles r USING persons p \
                 WHERE r.person_id = p.id AND p.eppn = $1 AND r.source = 'scim' \
                   AND ($2::bool = false OR r.scoped_affiliation NOT IN ('platform_admin', 'unit_admin'))",
                &[&eppn_str, &keep_admin_rows],
            )?;
            Ok(())
        })
    }

    pub fn list_scim_groups(&self) -> Result<Vec<ScimGroup>, RepositoryError> {
        self.with_client(|client| {
            let rows = client.query(
                "SELECT payload FROM scim_groups ORDER BY updated_at ASC",
                &[],
            )?;
            let mut groups = Vec::new();
            for r in rows {
                let val: Value = r.get(0);
                let g: ScimGroup = serde_json::from_value(val)?;
                groups.push(g);
            }
            Ok(groups)
        })
    }

    pub fn upsert_scim_group(&self, group: &ScimGroup) -> Result<(), RepositoryError> {
        let group = group.clone();
        self.with_client(move |client| {
            let payload_json = serde_json::to_value(&group)?;
            client.execute(
                "INSERT INTO scim_groups (id, display_name, payload, updated_at) \
                 VALUES ($1, $2, $3, NOW()) \
                 ON CONFLICT (id) DO UPDATE SET \
                    display_name = EXCLUDED.display_name, \
                    payload = EXCLUDED.payload, \
                    updated_at = NOW()",
                &[&group.id, &group.display_name, &payload_json],
            )?;
            Ok(())
        })
    }

    pub fn delete_scim_group(&self, id: &str) -> Result<(), RepositoryError> {
        let id_str = id.to_string();
        self.with_client(move |client| {
            client.execute("DELETE FROM scim_groups WHERE id = $1", &[&id_str])?;
            Ok(())
        })
    }
}

/// Sets the stored sensitivity flag of every record of one table from the names of its effective sensitive fields: a record is flagged when it
/// holds a value (not `null`, not empty text, not an empty list) in any of them, when it carries a tag whose category is in `keep`
/// (the categories settings mark protected), or when the dataset's floor holds one (data layer phase 3). It changes no data and no
/// version, so it writes no history. Records are written only in this file, so this statement lives here.
pub(crate) fn reflag_table(tx: &mut postgres::Transaction<'_>, app_slug: &str, table_id: &str, names: &[String], keep: &[String]) -> Result<u64, postgres::Error> {
    tx.execute(
        "UPDATE dataset_records SET is_ferpa_sensitive = ( \
             EXISTS (SELECT 1 FROM unnest($3::text[]) AS f(name) \
                     WHERE data->f.name IS NOT NULL AND data->f.name NOT IN ('null'::jsonb, '\"\"'::jsonb, '[]'::jsonb)) \
             OR tags && $4::text[] \
             OR COALESCE((SELECT d.label_floor && $4::text[] FROM datasets d WHERE d.app_slug = $1 AND d.table_id = $2), false)) \
         WHERE app_slug = $1 AND table_id = $2",
        &[&app_slug, &table_id, &names, &keep],
    )
}

#[derive(Debug, Clone)]
pub struct AppendDecisionParams {
    pub principal: String,
    pub organization_code: String,
    pub app_slug: Option<String>,
    pub decision_type: DecisionType,
    pub oscal_control_id: String,
    pub rationale: String,
    pub payload: Value,
}

impl PostgresRepository {
    pub fn append_ledger_decision(
        &self,
        params: AppendDecisionParams,
    ) -> Result<LedgerEntry, RepositoryError> {
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            let entry = append_ledger_in_tx(&mut tx, params)?;
            tx.commit()?;
            Ok(entry)
        })
    }
}

/// The settings a locked update wrote, and the ledger entry written with them.
pub type SettingsUpdate = (Vec<(String, serde_json::Value)>, LedgerEntry);

fn upsert_setting(
    tx: &mut postgres::Transaction<'_>,
    key: &str,
    value: &serde_json::Value,
    by: &str,
) -> Result<(), RepositoryError> {
    tx.execute(
        "INSERT INTO platform_settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, NOW()) \
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()",
        &[&key, value, &by],
    )?;
    Ok(())
}

/// Appends one ledger entry inside the caller's transaction, so a caller can keep it or lose it
/// together with its own writes.
pub(crate) fn append_ledger_in_tx(
    tx: &mut postgres::Transaction<'_>,
    params: AppendDecisionParams,
) -> Result<LedgerEntry, RepositoryError> {
    tx.execute("LOCK TABLE governance_ledger IN EXCLUSIVE MODE", &[])?;

    let row = tx.query_opt(
        "SELECT sequence, entry_hash FROM governance_ledger ORDER BY sequence DESC LIMIT 1",
        &[],
    )?;
    let (sequence, previous_hash) = match row {
        Some(r) => {
            let last_seq: i64 = r.get(0);
            let last_hash: String = r.get(1);
            ((last_seq + 1) as u64, last_hash)
        }
        None => (0, GENESIS_PREVIOUS_HASH.to_string()),
    };

    let now = Utc::now().to_rfc3339();
    let entry = LedgerEntry::new(scaffoldry_core::NewLedgerEntryParams {
        sequence,
        timestamp_iso: now,
        previous_hash,
        principal: params.principal,
        organization_code: params.organization_code,
        app_slug: params.app_slug,
        decision_type: params.decision_type,
        oscal_control_id: params.oscal_control_id,
        rationale: params.rationale,
        payload: &params.payload,
    });

    let seq = entry.sequence as i64;
    let dec_str = format!("{:?}", entry.decision_type);
    tx.execute(
        "INSERT INTO governance_ledger (sequence, entry_hash, previous_hash, timestamp_iso, \
                principal, organization_code, app_slug, decision_type, oscal_control_id, \
                rationale, payload_hash, payload) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
        &[
            &seq,
            &entry.entry_hash,
            &entry.previous_hash,
            &entry.timestamp_iso,
            &entry.principal,
            &entry.organization_code,
            &entry.app_slug,
            &dec_str,
            &entry.oscal_control_id,
            &entry.rationale,
            &entry.payload_hash,
            &params.payload,
        ],
    )?;
    Ok(entry)
}

/// A worker's connection ends when the database restarts or drops it. The synchronous client only learns that when it
/// next uses the connection, so the worker that finds out raises `lost`, and every other worker checks its own
/// connection before its next job. A dead one is replaced, so a database that comes back is served again without
/// restarting this process. When it cannot connect, the job runs on the closed connection and fails with the
/// database's own error, which the request reports as `storage_unavailable`.
fn prepare_connection(client: &mut Client, url: &str, lost: &std::sync::atomic::AtomicU64, seen: &mut u64) {
    let now = lost.load(std::sync::atomic::Ordering::SeqCst);
    if !client.is_closed() && *seen == now {
        return;
    }
    if client.is_closed() || client.is_valid(std::time::Duration::from_secs(2)).is_err() {
        // The loss counts as handled only once this worker holds a working connection. If the database is still away,
        // `seen` stays behind, so the next job checks again instead of trusting a dead connection that looks open.
        if let Ok(fresh) = Client::connect(url, NoTls) {
            *client = fresh;
            *seen = now;
        }
    } else {
        *seen = now;
    }
}

/// After a job, before its result goes back: a connection that has closed is told to the other workers.
fn note_if_lost(client: &Client, lost: &std::sync::atomic::AtomicU64) {
    if client.is_closed() {
        lost.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
}

/// The outcome of a decision on a pending change to a workspace's coordinates.
pub enum CoordinateDecision {
    Done,
    Missing,
    AlreadyDecided,
    OwnChange,
}

/// The outcome of a decision on a waiting step.
pub enum Decided {
    Done,
    /// The instance is gone, or no longer waiting at that step.
    Stale,
}

/// The coordinates every workspace names, by workspace id.
fn workspace_coordinates(client: &mut Client) -> Result<HashMap<String, scaffoldry_core::coordinates::Coordinates>, RepositoryError> {
    let rows = client.query("SELECT workspace_id, axis, value FROM workspace_coordinates ORDER BY workspace_id, axis", &[])?;
    let mut grouped: HashMap<String, Vec<(String, String)>> = HashMap::new();
    for r in rows {
        grouped.entry(r.get(0)).or_default().push((r.get(1), r.get(2)));
    }
    Ok(grouped.into_iter().map(|(id, axes)| (id, scaffoldry_core::coordinates::Coordinates::from_axes(axes))).collect())
}

/// Replaces the coordinate rows of a workspace inside the caller's transaction.
fn write_workspace_coordinates(tx: &mut postgres::Transaction<'_>, workspace_id: &str, coordinates: &scaffoldry_core::coordinates::Coordinates) -> Result<(), RepositoryError> {
    tx.execute("DELETE FROM workspace_coordinates WHERE workspace_id = $1", &[&workspace_id])?;
    for (axis, value) in coordinates.to_axes() {
        tx.execute("INSERT INTO workspace_coordinates (workspace_id, axis, value) VALUES ($1, $2, $3)", &[&workspace_id, &axis, &value])?;
    }
    Ok(())
}

pub(crate) fn status_name(status: &ProcessStatus) -> &'static str {
    match status {
        ProcessStatus::Waiting => "Waiting",
        ProcessStatus::Completed => "Completed",
        ProcessStatus::Rejected => "Rejected",
        ProcessStatus::Failed => "Failed",
    }
}

/// How many ledger entries one read of the chain holds.
pub const LEDGER_BATCH: i64 = 1000;

/// What a chain check read: how many entries, and the most it held at once.
#[derive(Debug, Clone, Copy)]
pub struct ChainReport {
    pub entries: u64,
    pub largest_batch: usize,
}

/// What a walk of the chain found: how many entries held, the hash of the last good one, and the first entry that did not.
#[derive(Debug, Clone)]
pub struct ChainCheck {
    pub entries: u64,
    pub largest_batch: usize,
    pub head_hash: Option<String>,
    /// The sequence of the first bad entry, and why.
    pub first_bad: Option<(u64, String)>,
}

/// A ledger row, in the column order every ledger read selects.
pub(crate) fn ledger_entry_of(row: &postgres::Row) -> Result<LedgerEntry, RepositoryError> {
    let dec_str: String = row.get(7);
    let payload: Value = row.get(10);
    let raw_payload_hash: String = row.get(11);
    let payload_hash = if raw_payload_hash.is_empty() { LedgerEntry::compute_payload_hash(&payload) } else { raw_payload_hash };
    let sequence: i64 = row.get(0);
    Ok(LedgerEntry {
        sequence: sequence as u64,
        entry_hash: row.get(1),
        previous_hash: row.get(2),
        timestamp_iso: row.get(3),
        principal: row.get(4),
        organization_code: row.get(5),
        app_slug: row.get(6),
        decision_type: parse_decision_type(&dec_str)?,
        oscal_control_id: row.get(8),
        rationale: row.get(9),
        payload_hash,
    })
}

fn parse_decision_type(s: &str) -> Result<DecisionType, RepositoryError> {
    DecisionType::parse(s)
        .ok_or_else(|| RepositoryError::TamperDetected(format!("Unknown decision type: {s}")))
}

impl PostgresRepository {
    pub fn insert_api_token(&self, token: &crate::state::ApiToken) -> Result<(), RepositoryError> {
        let token = token.clone();
        self.with_client(move |client| {
            client.execute(
                "INSERT INTO api_tokens (token_hash, id, kind, eppn, label, original_admin, created_at, expires_at, last_used_at, revoked_at, app_slug, scope)                  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)                  ON CONFLICT (token_hash) DO UPDATE SET                     label = EXCLUDED.label,                     last_used_at = EXCLUDED.last_used_at,                     revoked_at = EXCLUDED.revoked_at",
                &[
                    &token.token_hash,
                    &token.id,
                    &token.kind,
                    &token.eppn,
                    &token.label,
                    &token.original_admin,
                    &token.created_at,
                    &token.expires_at,
                    &token.last_used_at,
                    &token.revoked_at,
                    &token.app_slug,
                    &token.scope.as_ref().and_then(|s| serde_json::to_value(s).ok()),
                ],
            )?;
            Ok(())
        })
    }

    pub fn get_api_token(
        &self,
        token_hash: &str,
    ) -> Result<Option<crate::state::ApiToken>, RepositoryError> {
        let hash = token_hash.to_string();
        self.with_client(move |client| {
            let row_opt = client.query_opt(
                "SELECT token_hash, id, kind, eppn, label, original_admin,                         created_at, expires_at, last_used_at, revoked_at, app_slug, scope                  FROM api_tokens WHERE token_hash = $1",
                &[&hash],
            )?;
            match row_opt {
                Some(r) => Ok(Some(crate::state::ApiToken {
                    token_hash: r.get(0),
                    id: r.get(1),
                    kind: r.get(2),
                    eppn: r.get(3),
                    label: r.get(4),
                    original_admin: r.get(5),
                    created_at: r.get(6),
                    expires_at: r.get(7),
                    last_used_at: r.get(8),
                    revoked_at: r.get(9),
                    app_slug: r.get(10),
                    scope: token_scope_of(r.get(11)),
                })),
                None => Ok(None),
            }
        })
    }

    pub fn update_token_last_used(
        &self,
        token_hash: &str,
        now: chrono::DateTime<chrono::Utc>,
    ) -> Result<(), RepositoryError> {
        let hash = token_hash.to_string();
        self.with_client(move |client| {
            client.execute(
                "UPDATE api_tokens SET last_used_at = $2 WHERE token_hash = $1",
                &[&hash, &now],
            )?;
            Ok(())
        })
    }

    pub fn revoke_api_token(
        &self,
        id: uuid::Uuid,
        caller_eppn: &str,
        is_platform_admin: bool,
    ) -> Result<bool, RepositoryError> {
        let caller_eppn = caller_eppn.to_string();
        self.with_client(move |client| {
            let rows_affected = if is_platform_admin {
                client.execute(
                    "UPDATE api_tokens SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL",
                    &[&id],
                )?
            } else {
                client.execute(
                    "UPDATE api_tokens SET revoked_at = NOW() WHERE id = $1 AND eppn = $2 AND revoked_at IS NULL",
                    &[&id, &caller_eppn],
                )?
            };
            Ok(rows_affected > 0)
        })
    }

    pub fn revoke_api_token_by_hash(&self, token_hash: &str) -> Result<bool, RepositoryError> {
        let hash = token_hash.to_string();
        self.with_client(move |client| {
            let rows_affected = client.execute(
                "UPDATE api_tokens SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL",
                &[&hash],
            )?;
            Ok(rows_affected > 0)
        })
    }

    pub fn list_api_tokens_for_eppn(
        &self,
        eppn: &str,
    ) -> Result<Vec<crate::state::ApiToken>, RepositoryError> {
        let eppn = eppn.to_string();
        self.with_client(move |client| {
            let rows = client.query(
                "SELECT token_hash, id, kind, eppn, label, original_admin,                         created_at::text, expires_at::text, last_used_at::text, revoked_at::text, app_slug, scope                  FROM api_tokens WHERE eppn = $1 AND kind = 'agent' AND revoked_at IS NULL ORDER BY created_at DESC",
                &[&eppn],
            )?;
            let parse_time = |s: &str| -> chrono::DateTime<chrono::Utc> {
                chrono::DateTime::parse_from_rfc3339(s)
                    .or_else(|_| chrono::DateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f%#z"))
                    .map(|d| d.with_timezone(&chrono::Utc))
                    .unwrap_or_else(|_| chrono::Utc::now())
            };
            let mut list = Vec::new();
            for r in rows {
                let created_str: String = r.get(6);
                let expires_str: String = r.get(7);
                let last_used_str: Option<String> = r.get(8);
                let revoked_str: Option<String> = r.get(9);
                list.push(crate::state::ApiToken {
                    token_hash: r.get(0),
                    id: r.get(1),
                    kind: r.get(2),
                    eppn: r.get(3),
                    label: r.get(4),
                    original_admin: r.get(5),
                    created_at: parse_time(&created_str),
                    expires_at: parse_time(&expires_str),
                    last_used_at: last_used_str.map(|s| parse_time(&s)),
                    revoked_at: revoked_str.map(|s| parse_time(&s)),
                    app_slug: r.get(10),
                    scope: token_scope_of(r.get(11)),
                });
            }
            Ok(list)
        })
    }

    pub fn list_all_api_tokens_for_eppn(
        &self,
        eppn: &str,
    ) -> Result<Vec<crate::state::ApiToken>, RepositoryError> {
        let eppn = eppn.to_string();
        self.with_client(move |client| {
            let rows = client.query(
                "SELECT token_hash, id, kind, eppn, label, original_admin,                         created_at::text, expires_at::text, last_used_at::text, revoked_at::text, app_slug, scope                  FROM api_tokens WHERE eppn = $1  ORDER BY created_at DESC",
                &[&eppn],
            )?;
            let parse_time = |s: &str| -> chrono::DateTime<chrono::Utc> {
                chrono::DateTime::parse_from_rfc3339(s)
                    .or_else(|_| chrono::DateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f%#z"))
                    .map(|d| d.with_timezone(&chrono::Utc))
                    .unwrap_or_else(|_| chrono::Utc::now())
            };
            let mut list = Vec::new();
            for r in rows {
                let created_str: String = r.get(6);
                let expires_str: String = r.get(7);
                let last_used_str: Option<String> = r.get(8);
                let revoked_str: Option<String> = r.get(9);
                list.push(crate::state::ApiToken {
                    token_hash: r.get(0),
                    id: r.get(1),
                    kind: r.get(2),
                    eppn: r.get(3),
                    label: r.get(4),
                    original_admin: r.get(5),
                    created_at: parse_time(&created_str),
                    expires_at: parse_time(&expires_str),
                    last_used_at: last_used_str.map(|s| parse_time(&s)),
                    revoked_at: revoked_str.map(|s| parse_time(&s)),
                    app_slug: r.get(10),
                    scope: token_scope_of(r.get(11)),
                });
            }
            Ok(list)
        })
    }

    pub fn count_api_tokens(&self) -> Result<i64, RepositoryError> {
        self.with_client(|client| {
            let row = client.query_one("SELECT COUNT(*) FROM api_tokens", &[])?;
            let cnt: i64 = row.get(0);
            Ok(cnt)
        })
    }

    pub fn revoke_setup_tokens(&self) -> Result<(), RepositoryError> {
        self.with_client(|client| {
            client.execute(
                "UPDATE api_tokens SET revoked_at = NOW() WHERE kind = 'setup' AND revoked_at IS NULL",
                &[],
            )?;
            Ok(())
        })
    }

    pub fn get_scim_user_by_username(
        &self,
        user_name: &str,
    ) -> Result<Option<crate::state::ScimUser>, RepositoryError> {
        let name = user_name.to_string();
        self.with_client(move |client| {
            let row_opt = client.query_opt(
                "SELECT payload, active, synthetic FROM scim_users WHERE LOWER(user_name) = LOWER($1) ORDER BY updated_at DESC LIMIT 1",
                &[&name],
            )?;
            match row_opt {
                Some(r) => {
                    let val: serde_json::Value = r.get(0);
                    let mut user: crate::state::ScimUser = serde_json::from_value(val)?;
                    user.active = r.get(1);
                    user.synthetic = r.get(2);
                    Ok(Some(user))
                }
                None => Ok(None),
            }
        })
    }

    pub fn get_platform_settings(
        &self,
    ) -> Result<std::collections::HashMap<String, serde_json::Value>, RepositoryError> {
        self.with_client(|client| {
            let rows = client.query("SELECT key, value FROM platform_settings", &[])?;
            let mut map = std::collections::HashMap::new();
            for r in rows {
                let k: String = r.get(0);
                let v: serde_json::Value = r.get(1);
                map.insert(k, v);
            }
            Ok(map)
        })
    }

    /// Writes a setting, raises the `settings` counter, and appends the ledger entry, in one transaction. A server that
    /// reads the counter after the commit reloads the setting.
    pub fn put_platform_setting(
        &self,
        key: &str,
        value: &serde_json::Value,
        updated_by: &str,
        ledger: AppendDecisionParams,
    ) -> Result<LedgerEntry, RepositoryError> {
        let (k, val, by) = (key.to_string(), value.clone(), updated_by.to_string());
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            upsert_setting(&mut tx, &k, &val, &by)?;
            crate::cache::bump(&mut tx, "settings")?;
            let entry = append_ledger_in_tx(&mut tx, ledger)?;
            tx.commit()?;
            Ok(entry)
        })
    }

    /// Changes two settings that depend on each other. Both rows are locked first, so two requests that change them
    /// take turns on any number of server instances. `decide` sees the current values and returns what to write and the
    /// ledger entry, or a refusal, which writes nothing.
    pub fn update_settings_locked<E: Send + 'static>(
        &self,
        updated_by: &str,
        keys: [&'static str; 2],
        decide: impl FnOnce(
                [serde_json::Value; 2],
            )
                -> Result<(Vec<(String, serde_json::Value)>, AppendDecisionParams), E>
            + Send
            + 'static,
    ) -> Result<Result<SettingsUpdate, E>, RepositoryError> {
        let by = updated_by.to_string();
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            for k in keys {
                tx.execute(
                    "INSERT INTO platform_settings (key, value, updated_by, updated_at) VALUES ($1, '[]'::jsonb, $2, NOW()) ON CONFLICT (key) DO NOTHING",
                    &[&k, &by],
                )?;
            }
            let rows = tx.query(
                "SELECT key, value FROM platform_settings WHERE key = ANY($1) ORDER BY key FOR UPDATE",
                &[&keys.to_vec()],
            )?;
            let value_of = |k: &str| -> serde_json::Value {
                rows.iter().find(|r| r.get::<_, String>(0) == k).map(|r| r.get(1)).unwrap_or(serde_json::json!([]))
            };
            let current = [value_of(keys[0]), value_of(keys[1])];
            match decide(current) {
                Err(refusal) => {
                    tx.rollback()?;
                    Ok(Err(refusal))
                }
                Ok((updates, ledger)) => {
                    for (k, v) in &updates {
                        upsert_setting(&mut tx, k, v, &by)?;
                    }
                    crate::cache::bump(&mut tx, "settings")?;
                    let entry = append_ledger_in_tx(&mut tx, ledger)?;
                    tx.commit()?;
                    Ok(Ok((updates, entry)))
                }
            }
        })
    }

    pub fn count_legacy_workspace_guards(&self) -> Result<i64, RepositoryError> {
        self.with_client(|client| {
            let row = client.query_one("SELECT COUNT(*) FROM workspace_guards_legacy", &[])?;
            let count: i64 = row.get(0);
            Ok(count)
        })
    }

    pub fn list_all_workspace_guards(
        &self,
    ) -> Result<Vec<scaffoldry_core::WorkspaceGuardRecord>, RepositoryError> {
        self.with_client(|client| {
            let rows = client.query(
                "SELECT workspace_id, version, rules, compiled, reason, created_by, created_at::text                  FROM workspace_guards ORDER BY workspace_id ASC, version ASC",
                &[],
            )?;
            let mut list = Vec::new();
            for r in rows {
                list.push(scaffoldry_core::WorkspaceGuardRecord {
                    workspace_id: r.get(0),
                    version: r.get(1),
                    rules: r.get(2),
                    compiled: r.get(3),
                    reason: r.get(4),
                    created_by: r.get(5),
                    created_at: r.get(6),
                });
            }
            Ok(list)
        })
    }

    pub fn get_workspace_guards(
        &self,
        workspace_id: &str,
    ) -> Result<Vec<scaffoldry_core::WorkspaceGuardRecord>, RepositoryError> {
        let ws_id = workspace_id.to_string();
        self.with_client(move |client| {
            let rows = client.query(
                "SELECT workspace_id, version, rules, compiled, reason, created_by, created_at::text                  FROM workspace_guards WHERE workspace_id = $1 ORDER BY version ASC",
                &[&ws_id],
            )?;
            let mut list = Vec::new();
            for r in rows {
                list.push(scaffoldry_core::WorkspaceGuardRecord {
                    workspace_id: r.get(0),
                    version: r.get(1),
                    rules: r.get(2),
                    compiled: r.get(3),
                    reason: r.get(4),
                    created_by: r.get(5),
                    created_at: r.get(6),
                });
            }
            Ok(list)
        })
    }

    pub fn insert_workspace_guard(
        &self,
        guard: &scaffoldry_core::WorkspaceGuardRecord,
    ) -> Result<(), RepositoryError> {
        let g = guard.clone();
        self.with_client(move |client| {
            let mut tx = client.transaction()?;
            tx.execute(
                "INSERT INTO workspace_guards (workspace_id, version, rules, compiled, reason, created_by, created_at)                  VALUES ($1, $2, $3, $4, $5, $6, NOW())",
                &[&g.workspace_id, &g.version, &g.rules, &g.compiled, &g.reason, &g.created_by],
            )?;
            crate::cache::bump(&mut tx, "guards")?;
            tx.commit()?;
            Ok(())
        })
    }
}

/// A token row read with its times as text: `token_hash, id, kind, eppn, label, original_admin, created_at, expires_at,
/// last_used_at, revoked_at, app_slug`.
pub(crate) fn api_token_of_text_row(
    r: &postgres::Row,
) -> Result<crate::state::ApiToken, RepositoryError> {
    let parse_time = |s: &str| -> chrono::DateTime<chrono::Utc> {
        chrono::DateTime::parse_from_rfc3339(s)
            .or_else(|_| chrono::DateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f%#z"))
            .map(|d| d.with_timezone(&chrono::Utc))
            .unwrap_or_else(|_| chrono::Utc::now())
    };
    let created: String = r.get(6);
    let expires: String = r.get(7);
    let last_used: Option<String> = r.get(8);
    let revoked: Option<String> = r.get(9);
    Ok(crate::state::ApiToken {
        token_hash: r.get(0),
        id: r.get(1),
        kind: r.get(2),
        eppn: r.get(3),
        label: r.get(4),
        original_admin: r.get(5),
        created_at: parse_time(&created),
        expires_at: parse_time(&expires),
        last_used_at: last_used.map(|s| parse_time(&s)),
        revoked_at: revoked.map(|s| parse_time(&s)),
        app_slug: r.get(10),
        scope: token_scope_of(r.get(11)),
    })
}

/// Writes one appointment or holding, and the person it belongs to when the platform has not met them. It runs on
/// a connection or inside a transaction.
pub(crate) fn upsert_role_in(
    client: &mut impl postgres::GenericClient,
    role: &RoleRow,
) -> Result<(), RepositoryError> {
    let person_rows = client.query("SELECT id FROM persons WHERE eppn = $1", &[&role.eppn])?;
    let person_id = if let Some(row) = person_rows.first() {
        row.get::<_, uuid::Uuid>(0)
    } else {
        let new_pid = role.person_id;
        let email = role.eppn.clone();
        client.execute(
            "INSERT INTO persons (id, first_name, last_name, email, eppn) \
             VALUES ($1, 'User', 'User', $2, $3) \
             ON CONFLICT (eppn) DO NOTHING",
            &[&new_pid, &email, &role.eppn],
        )?;
        // Another server may have added the person a moment ago, under another id.
        client
            .query_one("SELECT id FROM persons WHERE eppn = $1", &[&role.eppn])?
            .get::<_, uuid::Uuid>(0)
    };

    client.execute(
        "INSERT INTO roles (id, person_id, organization_id, role_title, scoped_affiliation, is_primary, source, position_key) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) \
         ON CONFLICT (id) DO UPDATE SET \
            organization_id = EXCLUDED.organization_id, \
            role_title = EXCLUDED.role_title, \
            scoped_affiliation = EXCLUDED.scoped_affiliation, \
            is_primary = EXCLUDED.is_primary, \
            source = EXCLUDED.source, \
            position_key = EXCLUDED.position_key",
        &[
            &role.id,
            &person_id,
            &role.organization_id,
            &role.role_title,
            &role.scoped_affiliation,
            &role.is_primary,
            &role.source,
            &role.position_key,
        ],
    )?;
    Ok(())
}

/// The scope a stored token carries. A value that does not parse is no scope, which would widen the token, so it is
/// read as a scope that allows nothing.
fn token_scope_of(stored: Option<serde_json::Value>) -> Option<scaffoldry_core::TokenScope> {
    let value = stored?;
    Some(serde_json::from_value(value).unwrap_or(scaffoldry_core::TokenScope { apps: Vec::new(), tables: Default::default(), tools: Some(Vec::new()), max_rows_per_call: Some(1), level: None, toolsets: None }))
}

/// A workspace keeps at least one owner. This runs inside every membership writer's transaction, so a route added later
/// cannot skip it. A user who owns a workspace-wide may not be removed (`new_role` None) or given another role when no
/// other user owner would remain. The workspace row is locked, so two changes at once cannot each leave the other behind.
fn guard_last_owner(
    tx: &mut postgres::Transaction<'_>,
    workspace_id: &str,
    eppn: &str,
    app_slug: &str,
    new_role: Option<&str>,
) -> Result<(), RepositoryError> {
    if !app_slug.is_empty() || new_role == Some("owner") {
        return Ok(());
    }
    let Some(ws) = tx.query_opt("SELECT name FROM workspaces WHERE id = $1 FOR NO KEY UPDATE", &[&workspace_id])? else {
        return Ok(());
    };
    let name: String = ws.get(0);
    let holds = tx
        .query_opt(
            "SELECT 1 FROM workspace_collaborators WHERE workspace_id = $1 AND lower(eppn) = lower($2) AND app_slug = '' AND role = 'owner' AND principal_type = 'user'",
            &[&workspace_id, &eppn],
        )?
        .is_some();
    if !holds {
        return Ok(());
    }
    let others: i64 = tx
        .query_one(
            "SELECT count(*) FROM workspace_collaborators WHERE workspace_id = $1 AND lower(eppn) <> lower($2) AND app_slug = '' AND role = 'owner' AND principal_type = 'user'",
            &[&workspace_id, &eppn],
        )?
        .get(0);
    if others == 0 {
        return Err(RepositoryError::LastOwner(format!(
            "{name} would be left with no owner. Make someone else an owner first, or use Ownership in the console to hand it over."
        )));
    }
    Ok(())
}

/// One process event, in the caller's transaction. It names the instance, the rule and the step, never a value.
pub(crate) fn process_event_in_tx(tx: &mut postgres::Transaction<'_>, inst: &ProcessInstance, step: Option<&str>, kind: &str, actor: Option<&str>, detail: &Value) -> Result<(), RepositoryError> {
    tx.execute(
        "INSERT INTO process_events (instance_id, app_slug, rule_id, rule_version, step_id, kind, actor, detail) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        &[&inst.id, &inst.app_slug, &inst.rule_id, &(inst.rule_version as i32), &step, &kind, &actor, detail],
    )?;
    Ok(())
}
