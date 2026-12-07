//! The flow runner (workflows phase 1). A flow acts as the service identity `flow:{rule_id}`, on behalf of the person
//! whose action started it, inside the grants stored with its version.
//!
//! It names records by address: the trigger record, the records it links to, and records earlier steps of the same run
//! created or found. A find matches one indexed field through the index and never scans. There is no step that removes
//! a record. Every effect has a dedupe key recorded in the transaction of its write, so a retry never writes twice.
//! Row and column rules do not apply to the records a flow addresses: the grants and the addressing are the limit.

use crate::repository::ActorKind;
use crate::state::{DatasetRecord, SharedState};
use scaffoldry_core::workflow::{ActionType, AutomationRule, Expr, FlowGrant, StepKind, Target};
use scaffoldry_core::{ProcessInstance, ProcessStatus};
use scaffoldry_engine::flow::{expr_refs, trigger_table};
use scaffoldry_engine::{AppManifest, HostRouter, LinkCardinality};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

pub use crate::repository_index::FIND_SQL;

/// The most steps a flow may hold, unless the setting `flows.max_steps` says otherwise.
pub const DEFAULT_MAX_STEPS: i64 = 50;
/// The most writes one run may make, unless the setting `flows.max_writes_per_run` says otherwise.
pub const DEFAULT_MAX_WRITES: i64 = 1_000;

fn setting(state: &SharedState, key: &str, default: i64) -> i64 {
    state.settings.read().ok().and_then(|s| s.get(key).and_then(Value::as_i64)).unwrap_or(default)
}

pub fn max_steps(state: &SharedState) -> i64 {
    setting(state, "flows.max_steps", DEFAULT_MAX_STEPS)
}

pub fn max_writes(state: &SharedState) -> i64 {
    setting(state, "flows.max_writes_per_run", DEFAULT_MAX_WRITES)
}

/// The identity a flow acts as.
pub fn actor_of(rule_id: &str) -> String {
    format!("flow:{rule_id}")
}

/// The manifests a flow names: its own app's and every app a step reaches into.
pub fn manifests_for(state: &SharedState, rule: &AutomationRule) -> Vec<AppManifest> {
    let mut slugs = vec![rule.app_slug.clone()];
    for s in &rule.steps {
        if let StepKind::Service { action: ActionType::FindRecord { app, .. } | ActionType::CreateRecord { app, .. } } = &s.kind {
            if !slugs.contains(app) {
                slugs.push(app.clone());
            }
        }
    }
    let Ok(eng) = state.engine.read() else { return Vec::new() };
    slugs.iter().filter_map(|s| eng.resolve_by_slug(s).cloned()).collect()
}

/// The manifests a flow names, with `manifest` standing in for its own app: the version under review, which may not be
/// live yet.
pub fn manifests_with(state: &SharedState, manifest: &AppManifest, rule: &AutomationRule) -> Vec<AppManifest> {
    let mut ms = manifests_for(state, rule);
    ms.retain(|m| m.slug != manifest.slug);
    ms.insert(0, manifest.clone());
    ms
}

/// Derives the rule's grants from its steps, as the version will store them. Every save and every proposal does this,
/// so a single-app rule gets its grants when its next version is saved.
pub fn derive(state: &SharedState, manifest: &AppManifest, rule: &mut AutomationRule) {
    rule.grants = scaffoldry_engine::flow::derive_grants(rule, &manifests_with(state, manifest, rule));
}

/// True when a rule holds a step that finds, creates, updates or links records.
pub fn is_flow(rule: &AutomationRule) -> bool {
    rule.steps.iter().any(|s| matches!(&s.kind, StepKind::Service { action } if action.is_flow()))
}

/// Up to `limit` records of a table whose indexed field equals `value`, case-insensitive as the index is. The match
/// reads the index only; only the matching records are then read.
pub fn find_records(state: &SharedState, app_slug: &str, table_id: &str, field: &str, value: &Value, limit: usize) -> Result<Vec<DatasetRecord>, String> {
    let spec = {
        let eng = state.engine.read().map_err(|e| e.to_string())?;
        eng.resolve_by_slug(app_slug)
            .and_then(|m| m.tables.iter().find(|t| t.id == table_id))
            .and_then(|t| t.fields.iter().find(|f| f.name == field && f.indexed))
            .cloned()
            .ok_or_else(|| format!("the field '{field}' of '{table_id}' is not indexed"))?
    };
    let (num, txt, _) = scaffoldry_engine::index_value(&spec, value);
    if num.is_none() && txt.is_none() {
        return Ok(Vec::new());
    }
    let limit = limit.min(scaffoldry_core::workflow::MAX_FIND as usize) as i64;
    let ids = state.repository.find_by_index(app_slug, table_id, field, txt, num, limit).map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(rec) = state.find_record(app_slug, &id)? {
            out.push(rec);
        }
    }
    Ok(out)
}

/// Why a run stopped.
struct Stop(String);

fn exceeded(what: String) -> Stop {
    Stop(format!("flow_grant_exceeded: {what}, which is outside the flow's approved grants"))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Reads one record a flow addresses. The flow's grants and addressing are its limit, not the reader's row rules, so
/// this reads by id with no scope; every field it then reads or writes is checked against the grants first.
fn load(state: &SharedState, app_slug: &str, id: &str) -> Result<Option<DatasetRecord>, Stop> {
    state.find_record(app_slug, id).map_err(Stop)
}

/// A run in progress: what it found and created, and how many writes it made.
struct Run<'a> {
    state: &'a SharedState,
    rule: &'a AutomationRule,
    run_id: &'a str,
    instance_id: String,
    started_by: &'a str,
    started_at: String,
    trigger: DatasetRecord,
    trigger_table: String,
    /// Each finding or creating step's records, and the table they are in.
    produced: HashMap<String, (String, String, Vec<DatasetRecord>)>,
    writes: i64,
    max_writes: i64,
    /// Whether the run has a trigger record. A scheduled or called flow has none.
    has_trigger: bool,
    /// The values a `Called` flow was started with, by input name.
    inputs: Map<String, Value>,
    /// The names of the flows in this chain, this one last.
    chain: Vec<String>,
    /// Workflows phase 9: a test run. Reads and finds happen; nothing is written, started or sent. Each step says what
    /// it did or would do in `notes` instead.
    dry: bool,
    notes: Vec<DryNote>,
    /// Data layer phase 9: the system user a run reads as. Every row the run addresses must pass its category gates, so a row that asks for
    /// a position is closed to it. `None` for a flow with no system user, and for a test run.
    system_user: Option<crate::state::AuthUser>,
}

/// What one step of a test run did or would do: a sentence, and the records it found or would create.
pub struct DryNote {
    pub sentence: String,
    /// True for a step that only reads.
    pub read_only: bool,
    /// The app and table the records belong to, and the records.
    pub records: Option<(String, String, Vec<DatasetRecord>)>,
}

impl Run<'_> {
    fn grant(&self, app: &str, table: &str) -> Option<&FlowGrant> {
        self.rule.grants.iter().find(|g| g.app_slug == app && g.table_id == table)
    }

    /// Whether the system user the run reads as may see this row: the category gates close it when they ask for something it does not
    /// hold. A flow with no system user reads as it always did.
    fn admitted(&self, app: &str, table: &str, rec: &DatasetRecord) -> bool {
        self.system_user.as_ref().is_none_or(|u| crate::service::row_labels::admits(u, app, table, &rec.data, self.state))
    }

    fn may_read(&self, app: &str, table: &str, field: &str) -> Result<(), Stop> {
        if field == "id" || self.grant(app, table).is_some_and(|g| g.read.iter().any(|f| f == field)) {
            Ok(())
        } else {
            Err(exceeded(format!("it reads {table}.{field}")))
        }
    }

    fn may_write(&self, app: &str, table: &str, field: &str) -> Result<(), Stop> {
        if self.grant(app, table).is_some_and(|g| g.write.iter().any(|f| f == field)) {
            Ok(())
        } else {
            Err(exceeded(format!("it sets {table}.{field}")))
        }
    }

    /// The value of an expression. Each field it names is checked against the grants before it is read.
    fn eval(&self, expr: &Expr) -> Result<Value, Stop> {
        let mut ctx = Map::new();
        for (scope, field) in expr_refs(expr) {
            let key = format!("{scope}.{field}");
            let value = match scope.as_str() {
                "run" => match field.as_str() {
                    "id" => Value::String(self.run_id.to_string()),
                    "started_at" => Value::String(self.started_at.clone()),
                    _ => Value::Null,
                },
                "trigger" if !self.has_trigger => return Err(Stop(format!("{{{key}}} names the trigger record, and this run has none"))),
                "trigger" => {
                    self.may_read(&self.trigger.app_slug, &self.trigger_table, &field)?;
                    value_of(&self.trigger, &field)
                }
                "input" => self.inputs.get(&field).cloned().unwrap_or(Value::Null),
                step => {
                    let Some((app, table, recs)) = self.produced.get(step) else { return Err(Stop(format!("{{{key}}} names a step that has not run"))) };
                    self.may_read(app, table, &field)?;
                    recs.first().map(|r| value_of(r, &field)).unwrap_or(Value::Null)
                }
            };
            ctx.insert(key, value);
        }
        Ok(scaffoldry_engine::evaluate_formula(expr, &Value::Object(ctx)))
    }

    /// The app, table and records a target names, read now.
    fn records(&self, t: &Target) -> Result<(String, String, Vec<DatasetRecord>), Stop> {
        match t {
            Target::Trigger => {
                let fresh = load(self.state, &self.trigger.app_slug, &self.trigger.id)?.unwrap_or_else(|| self.trigger.clone());
                Ok((self.trigger.app_slug.clone(), self.trigger_table.clone(), vec![fresh]))
            }
            Target::Created { step } | Target::Found { step } => {
                let (app, table, recs) = self.produced.get(step).cloned().ok_or_else(|| Stop(format!("step '{step}' has not run")))?;
                // A test run created nothing, so its records are the ones it would have created.
                if self.dry {
                    return Ok((app, table, recs));
                }
                let mut fresh = Vec::with_capacity(recs.len());
                for r in recs {
                    if let Some(now) = load(self.state, &app, &r.id)? {
                        fresh.push(now);
                    }
                }
                Ok((app, table, fresh))
            }
            Target::Linked { link_field } => {
                self.may_read(&self.trigger.app_slug, &self.trigger_table, link_field)?;
                let (_, target) = link_target(self.state, &self.trigger.app_slug, &self.trigger_table, link_field).ok_or_else(|| Stop(format!("'{link_field}' is not a link field")))?;
                let mut out = Vec::new();
                for id in crate::repository_links::linked_ids(self.trigger.data.get(link_field)) {
                    if let Some(r) = load(self.state, &self.trigger.app_slug, &id)? {
                        if self.admitted(&self.trigger.app_slug, &target, &r) {
                            out.push(r);
                        }
                    }
                }
                Ok((self.trigger.app_slug.clone(), target, out))
            }
        }
    }

    /// The dedupe key of one effect: the run, the step, the record, and the fields it sets.
    fn key(&self, step: &str, target: &str, fields: &[&str]) -> String {
        let mut h = Sha256::new();
        h.update(format!("{}\u{1f}{step}\u{1f}{target}\u{1f}{}", self.run_id, fields.join(",")));
        hex(&h.finalize())
    }

    /// Counts one more write. A write past the limit is refused and not counted, so `writes` is what the run made.
    fn count_write(&mut self) -> Result<(), Stop> {
        let next = self.writes + 1;
        if next > self.max_writes {
            return Err(Stop(format!("the run would make {next} writes, and the limit is {} writes per run", self.max_writes)));
        }
        self.writes = next;
        Ok(())
    }

    fn ctx(&self, app: &str, data: &Value, key: String) -> crate::repository::WriteCtx {
        let mut ctx = crate::service::history::ctx_for(&actor_of(&self.rule.id), ActorKind::Automation, app, data, self.state);
        ctx.on_behalf_of = Some(self.started_by.to_string());
        ctx.batch_id = uuid::Uuid::from_bytes(Sha256::digest(self.run_id.as_bytes())[..16].try_into().unwrap_or([0; 16]));
        ctx.effect = Some((key, self.instance_id.clone()));
        ctx
    }

    fn step(&mut self, step: &str, action: &ActionType) -> Result<(), Stop> {
        match action {
            ActionType::FindRecord { id, app, table, field, equals, limit } => {
                self.may_read(app, table, field)?;
                let value = self.eval(equals)?;
                let mut found = find_records(self.state, app, table, field, &value, *limit as usize).map_err(Stop)?;
                found.retain(|r| self.admitted(app, table, r));
                let n = found.len();
                self.note(format!("found {n} {} in {}", plural(n, "record"), place(self.state, app, table)), true, Some((app.clone(), table.clone(), found.clone())));
                self.produced.insert(id.clone(), (app.clone(), table.clone(), found));
            }
            ActionType::CreateRecord { id, app, table, fields } => {
                if !self.grant(app, table).is_some_and(|g| g.create) {
                    return Err(exceeded(format!("it creates a record in {table}")));
                }
                let mut data = Map::new();
                data.insert("_table_id".to_string(), Value::String(table.clone()));
                for (f, e) in fields {
                    self.may_write(app, table, f)?;
                    data.insert(f.clone(), self.eval(e)?);
                }
                // The record's id follows from the run and the step, so a retry names the same record.
                let names: Vec<&str> = fields.iter().map(|(f, _)| f.as_str()).collect();
                let key = self.key(step, "new", &names);
                let record_id = uuid::Uuid::from_bytes(Sha256::digest(key.as_bytes())[..16].try_into().unwrap_or([0; 16])).to_string();
                self.count_write()?;
                let data = Value::Object(data);
                if self.dry {
                    let rec = DatasetRecord { id: record_id, app_slug: app.clone(), data, ceds_mapping: Value::Object(Map::new()), is_ferpa_sensitive: false, created_at: chrono::Utc::now().to_rfc3339(), created_by: Some(actor_of(&self.rule.id)), version: 0 };
                    self.note(format!("would create 1 record in {} and set {}", place(self.state, app, table), labels(self.state, app, table, &names)), false, Some((app.clone(), table.clone(), vec![rec.clone()])));
                    self.produced.insert(id.clone(), (app.clone(), table.clone(), vec![rec]));
                    return Ok(());
                }
                let rec = DatasetRecord {
                    id: record_id.clone(),
                    app_slug: app.clone(),
                    data: data.clone(),
                    ceds_mapping: Value::Object(Map::new()),
                    is_ferpa_sensitive: false,
                    created_at: chrono::Utc::now().to_rfc3339(),
                    created_by: Some(actor_of(&self.rule.id)),
                    version: 1,
                };
                let again = self.done_before(&key);
                crate::service::connections::ensure_writable(app, self.state).map_err(|e| Stop(e.message().to_string()))?;
                let ctx = self.ctx(app, &data, key);
                self.state.insert_record(&rec, &ctx).map_err(|e| Stop(e.to_string()))?;
                let stored = load(self.state, app, &record_id)?.unwrap_or(rec);
                self.note(format!("{again}created 1 record in {} and set {}", place(self.state, app, table), labels(self.state, app, table, &names)), false, Some((app.clone(), table.clone(), vec![stored.clone()])));
                self.produced.insert(id.clone(), (app.clone(), table.clone(), vec![stored]));
            }
            ActionType::UpdateRecord { target, fields } => {
                let (app, table, recs) = self.records(target)?;
                for (f, _) in fields {
                    self.may_write(&app, &table, f)?;
                }
                let names: Vec<&str> = fields.iter().map(|(f, _)| f.as_str()).collect();
                if self.dry {
                    for (_, e) in fields {
                        self.eval(e)?;
                    }
                    for _ in &recs {
                        self.count_write()?;
                    }
                    let n = recs.len();
                    self.note(format!("would set {} on {n} {} in {}", labels(self.state, &app, &table, &names), plural(n, "record"), place(self.state, &app, &table)), false, None);
                    return Ok(());
                }
                for rec in recs {
                    let mut data = rec.data.clone();
                    for (f, e) in fields {
                        let v = self.eval(e)?;
                        if let Some(map) = data.as_object_mut() {
                            map.insert(f.clone(), v);
                        }
                    }
                    self.count_write()?;
                    let key = self.key(step, &rec.id, &names);
                    let again = self.done_before(&key);
                    let ctx = self.ctx(&app, &data, key);
                    self.state.overwrite_record_data(&app, &rec.id, &data, &ctx).map_err(Stop)?;
                    self.note(format!("{again}set {} on 1 record in {}", labels(self.state, &app, &table, &names), place(self.state, &app, &table)), false, Some((app.clone(), table.clone(), vec![rec.clone()])));
                }
            }
            ActionType::SetLink { target, link_field, to } => {
                let (app, table, recs) = self.records(target)?;
                if !self.grant(&app, &table).is_some_and(|g| g.link.iter().any(|f| f == link_field)) {
                    return Err(exceeded(format!("it links {table}.{link_field}")));
                }
                let (_, _, others) = self.records(to)?;
                let ids: Vec<Value> = others.iter().map(|r| Value::String(r.id.clone())).collect();
                let one = link_target(self.state, &app, &table, link_field).is_some_and(|(c, _)| c == LinkCardinality::One);
                let value = if one { ids.first().cloned().unwrap_or(Value::Null) } else { Value::Array(ids) };
                if self.dry {
                    for _ in &recs {
                        self.count_write()?;
                    }
                    let (n, m) = (recs.len(), others.len());
                    self.note(format!("would link {n} {} in {} through {} to {m} {}", plural(n, "record"), place(self.state, &app, &table), labels(self.state, &app, &table, &[link_field.as_str()]), plural(m, "record")), false, None);
                    return Ok(());
                }
                for rec in recs {
                    let mut data = rec.data.clone();
                    if let Some(map) = data.as_object_mut() {
                        map.insert(link_field.clone(), value.clone());
                    }
                    self.count_write()?;
                    let key = self.key(step, &rec.id, &[link_field.as_str()]);
                    let again = self.done_before(&key);
                    let ctx = self.ctx(&app, &data, key);
                    self.state.overwrite_record_data(&app, &rec.id, &data, &ctx).map_err(Stop)?;
                    self.note(format!("{again}linked 1 record in {} through {}", place(self.state, &app, &table), labels(self.state, &app, &table, &[link_field.as_str()])), false, Some((app.clone(), table.clone(), vec![rec.clone()])));
                }
            }
            // Workflows phase 3: a new run of a called flow, one level deeper in the chain. It is not waited on: its outcome
            // is its own.
            ActionType::StartFlow { flow_id, inputs } => {
                let target = find_flow(self.state, flow_id).ok_or_else(|| Stop(format!("step '{step}' starts the flow '{flow_id}', which is not live")))?;
                let mut values = Map::new();
                for (name, e) in inputs {
                    values.insert(name.clone(), self.eval(e)?);
                }
                if self.dry {
                    self.note(format!("would start the flow \"{}\"", target.name), false, None);
                    return Ok(());
                }
                // The called flow's outcome, failed or not, is in its own instance. This run goes on.
                start_flow(self.state, &target, None, values, self.started_by, &uuid::Uuid::new_v4().to_string(), &self.chain);
                self.note(format!("started the flow \"{}\"", target.name), false, None);
            }
            // Notices, status updates and ledger notes run through the rule engine as before. A test run says what they
            // would do.
            ActionType::UpdateRecordStatus { new_status } if self.dry => self.note(format!("would set the status to {new_status}"), false, None),
            ActionType::NotifyCollaborator { role, .. } if self.dry => self.note(format!("would notify {role}"), false, None),
            ActionType::CreateLedgerAuditEntry { summary, .. } if self.dry => self.note(format!("would add an audit entry: {summary}"), false, None),
            ActionType::WebhookDispatch { webhook_id } if self.dry => self.note(format!("would send the webhook '{webhook_id}'"), false, None),
            _ => {}
        }
        Ok(())
    }

    /// "already done in an earlier attempt: " when an effect's dedupe key is recorded, so the timeline of a retry says
    /// which effects the retry skipped.
    fn done_before(&self, key: &str) -> &'static str {
        if self.state.repository.effect_recorded(key).unwrap_or(false) { "already done in an earlier attempt: " } else { "" }
    }

    fn note(&mut self, sentence: String, read_only: bool, records: Option<(String, String, Vec<DatasetRecord>)>) {
        self.notes.push(DryNote { sentence, read_only, records });
    }
}

fn plural(n: usize, word: &str) -> String {
    if n == 1 { word.to_string() } else { format!("{word}s") }
}

/// `App / Table`, in the names people see.
pub(crate) fn place(state: &SharedState, app: &str, table: &str) -> String {
    let Ok(eng) = state.engine.read() else { return format!("{app} / {table}") };
    let Some(m) = eng.resolve_by_slug(app) else { return format!("{app} / {table}") };
    let t = m.tables.iter().find(|t| t.id == table).map(|t| t.name.clone()).unwrap_or_else(|| table.to_string());
    format!("{} / {t}", m.title)
}

/// Field labels joined in words: `Amount and Student`.
fn labels(state: &SharedState, app: &str, table: &str, fields: &[&str]) -> String {
    let named: Vec<String> = {
        let eng = state.engine.read().ok();
        let t = eng.as_ref().and_then(|e| e.resolve_by_slug(app).and_then(|m| m.tables.iter().find(|t| t.id == table).cloned()));
        fields.iter().map(|f| t.as_ref().and_then(|t| t.fields.iter().find(|x| x.name == *f)).map(|x| x.label.clone()).filter(|l| !l.is_empty()).unwrap_or_else(|| f.to_string())).collect()
    };
    match named.as_slice() {
        [] => "nothing".to_string(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

fn value_of(rec: &DatasetRecord, field: &str) -> Value {
    if field == "id" {
        return Value::String(rec.id.clone());
    }
    rec.data.get(field).cloned().unwrap_or(Value::Null)
}

/// A link field's cardinality and target table.
fn link_target(state: &SharedState, app: &str, table: &str, field: &str) -> Option<(LinkCardinality, String)> {
    let eng = state.engine.read().ok()?;
    let f = eng.resolve_by_slug(app)?.tables.iter().find(|t| t.id == table)?.fields.iter().find(|f| f.name == field)?.clone();
    Some((f.link_cardinality, f.link_target_table?))
}

/// Runs steps in order. Every condition reads the trigger record inside the grants, like any other read. A branch runs
/// its first arm whose conditions hold, or `otherwise`. Returns true when a decision step stopped the run: it waits in
/// its own instance, and this phase runs the record steps before it.
fn run_steps(run: &mut Run<'_>, inst: &mut ProcessInstance, steps: &[scaffoldry_core::ProcessStep]) -> Result<bool, Stop> {
    let holds = |run: &Run<'_>, when: &[scaffoldry_core::FieldPredicate]| -> Result<bool, Stop> {
        for p in when {
            run.may_read(&run.trigger.app_slug, &run.trigger_table, &p.field_name)?;
        }
        Ok(when.iter().all(|p| scaffoldry_engine::AutomationEngine::evaluate_predicate(p, &run.trigger.data)))
    };
    // Workflows phase 10: each step leaves an event for the run's timeline. It names records by id, never a value.
    let event = |run: &Run<'_>, step: &str, detail: Value| {
        let _ = run.state.repository.record_process_event(&run.instance_id, run.rule, step, "flow_step", detail);
    };
    let failed = |run: &Run<'_>, step: &str, e: Stop| -> Stop {
        event(run, step, serde_json::json!({ "outcome": "failed", "error": e.0 }));
        e
    };
    for s in steps {
        if !holds(run, &s.when).map_err(|e| failed(run, &s.id, e))? {
            event(run, &s.id, serde_json::json!({ "outcome": "skipped" }));
            continue;
        }
        match &s.kind {
            StepKind::Service { action } => {
                run.notes.clear();
                run.step(&s.id, action).map_err(|e| failed(run, &s.id, e))?;
                let effects = effects_of(std::mem::take(&mut run.notes));
                event(run, &s.id, serde_json::json!({ "outcome": "done", "effects": effects }));
                inst.log.push(format!("Step '{}' done", s.id));
            }
            StepKind::Branch { branches, otherwise } => {
                let mut chosen: Option<(usize, &[scaffoldry_core::ProcessStep])> = None;
                for (i, b) in branches.iter().enumerate() {
                    if holds(run, &b.when).map_err(|e| failed(run, &s.id, e))? {
                        chosen = Some((i + 1, &b.steps));
                        break;
                    }
                }
                let (arm, next) = chosen.map_or(("otherwise".to_string(), otherwise.as_slice()), |(i, st)| (i.to_string(), st));
                inst.log.push(format!("Branch '{}' took {arm}", s.id));
                let took = if arm == "otherwise" { "took otherwise".to_string() } else { format!("took condition {arm}") };
                event(run, &s.id, serde_json::json!({ "outcome": "done", "effects": [{ "sentence": took }] }));
                if run_steps(run, inst, next)? {
                    return Ok(true);
                }
            }
            StepKind::UserTask { .. } => {
                event(run, &s.id, serde_json::json!({ "outcome": "waiting" }));
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// A step's effects for its event: each sentence, and the records by app, table and id. Never a value.
fn effects_of(notes: Vec<DryNote>) -> Vec<Value> {
    notes
        .into_iter()
        .map(|n| {
            let records: Vec<Value> = n.records.map(|(app, table, recs)| recs.iter().map(|r| serde_json::json!({ "app": app, "table": table, "id": r.id })).collect()).unwrap_or_default();
            serde_json::json!({ "sentence": n.sentence, "records": records })
        })
        .collect()
}

/// Runs a flow for one trigger record, as one run with the id `run_id`. A run with an id that already ran is a retry:
/// effects it made before are skipped by their dedupe keys. The instance is stored `Completed`, or `Failed` with the
/// reason in its log, and returned.
pub fn run_flow(state: &SharedState, rule: &AutomationRule, trigger: &DatasetRecord, started_by: &str, run_id: &str) -> ProcessInstance {
    start_flow(state, rule, Some(trigger), Map::new(), started_by, run_id, &[])
}

/// The live flow with this id, in any app.
pub fn find_flow(state: &SharedState, flow_id: &str) -> Option<AutomationRule> {
    state.automations.read().ok()?.values().flatten().find(|r| r.id == flow_id).cloned()
}

/// How many failures in a row turn a flow off.
pub const BREAKER_FAILURES: i32 = 20;
/// The most runs one flow starts in a minute, unless the setting `flows.max_runs_per_minute` says otherwise.
pub const DEFAULT_MAX_RUNS_PER_MINUTE: i64 = 600;

/// A flow's failures in a row, and whether its breaker has turned it off.
pub fn breaker(state: &SharedState, flow_id: &str) -> (i32, bool) {
    state.repository.flow_breaker(flow_id).unwrap_or((0, false))
}

/// Starts one run of a flow. `trigger` is the record that started it, or `None` for a scheduled or called flow; `inputs`
/// are a called flow's values; `chain` names the flows that led here. The run is refused, and says why in its log, when
/// the breaker has turned the flow off, when it is past `flows.max_runs_per_minute`, or when the chain is too deep. A
/// failed run counts toward the breaker and a completed one clears it. When the run ends, the flows that wait for it
/// start.
pub fn start_flow(state: &SharedState, rule: &AutomationRule, trigger: Option<&DatasetRecord>, inputs: Map<String, Value>, started_by: &str, run_id: &str, chain: &[String]) -> ProcessInstance {
    start_flow_at(state, rule, trigger, inputs, started_by, run_id, chain, None)
}

/// Starts or, with `started_at` from an earlier attempt, resumes a run. A retry keeps the run's id and its start.
#[allow(clippy::too_many_arguments)]
fn start_flow_at(state: &SharedState, rule: &AutomationRule, trigger: Option<&DatasetRecord>, inputs: Map<String, Value>, started_by: &str, run_id: &str, chain: &[String], started_at: Option<String>) -> ProcessInstance {
    let started_at = started_at.unwrap_or_else(|| chrono::Utc::now().to_rfc3339());
    let none = DatasetRecord {
        id: String::new(),
        app_slug: rule.app_slug.clone(),
        data: Value::Object(Map::new()),
        ceds_mapping: Value::Object(Map::new()),
        is_ferpa_sensitive: false,
        created_at: started_at.clone(),
        created_by: None,
        version: 0,
    };
    let trigger_rec = trigger.cloned().unwrap_or(none);
    let mut inst = ProcessInstance {
        id: format!("{}:{run_id}", rule.id),
        rule_id: rule.id.clone(),
        app_slug: rule.app_slug.clone(),
        record_id: trigger_rec.id.clone(),
        status: ProcessStatus::Completed,
        waiting_step_id: None,
        role: None,
        prompt: None,
        log: Vec::new(),
        started_by: Some(started_by.to_string()),
        started_at: started_at.clone(),
        assigned_to: None,
        no_approver: None,
        rule_version: rule.version, escalated_to: vec![], escalated_unit: None, voters: vec![],
    };
    let mut names: Vec<String> = chain.to_vec();
    names.push(rule.name.clone());
    // Refusals that are not the flow's failure: nothing ran, and the breaker does not count them.
    // Data layer phase 9: a flow that is a system user runs only on grants that are approved and have not reached their review date.
    let admission = crate::service::system_users::admit(state, rule);
    let refused = if let crate::service::system_users::Admission::Refused(why) = &admission {
        Some(why.clone())
    } else if breaker(state, &rule.id).1 {
        Some(format!("The flow is turned off after {BREAKER_FAILURES} failed runs in a row. Save a new version of it to turn it on again"))
    } else if chain.len() >= scaffoldry_core::workflow::MAX_CHAIN_DEPTH {
        None
    } else if !state.repository.flow_rate_slot(&rule.id, max_runs_per_minute(state)).unwrap_or(true) {
        Some(format!("rate_limited: the flow started {} runs in the last minute, the most it may", max_runs_per_minute(state)))
    } else {
        None
    };
    if let Some(reason) = refused {
        inst.status = ProcessStatus::Failed;
        inst.log.push(reason);
        let _ = state.repository.upsert_process_instance(&inst);
        return inst;
    }
    let manifests = manifests_for(state, rule);
    let table = trigger_rec.data.get("_table_id").and_then(Value::as_str).map(str::to_string).or_else(|| trigger_table(rule, &manifests)).unwrap_or_default();
    let mut run = Run {
        state,
        rule,
        run_id,
        instance_id: inst.id.clone(),
        started_by,
        started_at,
        trigger: trigger_rec.clone(),
        trigger_table: table,
        produced: HashMap::new(),
        writes: 0,
        max_writes: max_writes(state),
        has_trigger: trigger.is_some(),
        inputs,
        chain: names.clone(),
        dry: false,
        notes: Vec::new(),
        system_user: match admission {
            crate::service::system_users::Admission::Gated(u) => Some(*u),
            _ => None,
        },
    };
    let outcome = (|| {
        if chain.len() >= scaffoldry_core::workflow::MAX_CHAIN_DEPTH {
            return Err(Stop(format!(
                "the chain is too long: {}. A flow may start another at most {} levels deep",
                names.join(" > "),
                scaffoldry_core::workflow::MAX_CHAIN_DEPTH
            )));
        }
        if trigger.is_some() && !run.admitted(&run.trigger.app_slug, &run.trigger_table, &run.trigger) {
            return Err(Stop("system_user_category: the record that started the run is in a category the automation's system user does not hold, so it did not run".to_string()));
        }
        let limit = max_steps(state);
        let count = scaffoldry_core::workflow::all_steps(&rule.steps).len();
        if count as i64 > limit {
            return Err(Stop(format!("the flow has {count} steps, and the limit is {limit}")));
        }
        run_steps(&mut run, &mut inst, &rule.steps).map(|_| ())
    })();
    if let Err(Stop(reason)) = outcome {
        inst.status = ProcessStatus::Failed;
        inst.log.push(reason);
    }
    inst.log.push(format!("{} writes", run.writes));
    let error = (inst.status == ProcessStatus::Failed).then(|| inst.log.iter().rev().nth(1).cloned()).flatten();
    let _ = state.repository.record_process_event(&inst.id, rule, "", "flow_end", serde_json::json!({ "status": format!("{:?}", inst.status), "writes": run.writes, "error": error }));
    if let Err(e) = state.repository.upsert_process_instance(&inst) {
        eprintln!("the flow run {} was not stored: {e}", inst.id);
    }
    // The breaker counts failures in a row. The twentieth turns the flow off and tells its owners.
    if inst.status == ProcessStatus::Failed {
        if let Ok((_, true)) = state.repository.flow_failed(&rule.id, BREAKER_FAILURES) {
            tell_tripped(state, rule, &run.trigger_table);
        }
    } else {
        let _ = state.repository.flow_succeeded(&rule.id);
    }
    crate::service::flow_chains::on_completed(state, rule, &inst, trigger, &names);
    inst
}

/// The most runs one flow starts in a minute.
pub fn max_runs_per_minute(state: &SharedState) -> i64 {
    setting(state, "flows.max_runs_per_minute", DEFAULT_MAX_RUNS_PER_MINUTE)
}

/// The owners and admins of the flow's workspace are told it was turned off. The notice names the app and table only.
fn tell_tripped(state: &SharedState, rule: &AutomationRule, table: &str) {
    let workspace = rule.home_workspace.clone().or_else(|| {
        let eng = state.engine.read().ok()?;
        eng.resolve_by_slug(&rule.app_slug).and_then(|m| m.workspace_id.clone())
    });
    let Some(workspace) = workspace else { return };
    let notice = crate::notifications::Notice::ProcessNotice { app: crate::notifications::AppRef(rule.app_slug.clone()), table: crate::notifications::TableRef(table.to_string()) };
    let to = crate::notifications::Recipients::Workspace { workspace, roles: vec!["owner".into(), "admin".into()] };
    let _ = crate::notifications::notify(state, &to, None, &notice);
}

/// Workflows phase 9: what a test run reports. Each trace entry has the step's id and path, its outcome (`ran`,
/// `skipped (condition was false)`, `would write` or `failed`), a sentence, and for a decision the people it would go
/// to. Records found or to be created are kept with their app, so the caller decides which values the tester may see.
pub struct TestRun {
    pub trace: Vec<TraceStep>,
    pub first_failure: Option<(String, Vec<usize>, String)>,
    pub writes: i64,
}

pub struct TraceStep {
    pub step: String,
    pub path: Vec<usize>,
    pub outcome: &'static str,
    pub sentence: String,
    pub approvers: Option<Vec<String>>,
    pub records: Option<(String, Vec<DatasetRecord>)>,
}

pub const SKIPPED: &str = "skipped (condition was false)";

/// Runs a flow in dry mode. Conditions and expressions are evaluated and finds read real data, inside the flow's grants
/// as in a real run. Nothing is written, started, sent or stored. A decision is taken as decided with the outcome
/// `outcomes` names for its step, or else `approve`; `approvers` says who it would go to.
pub fn test_run(
    state: &SharedState,
    rule: &AutomationRule,
    trigger: Option<&DatasetRecord>,
    started_by: &str,
    outcomes: &Map<String, Value>,
    approvers: &dyn Fn(&scaffoldry_core::ProcessStep) -> Vec<String>,
) -> TestRun {
    let started_at = chrono::Utc::now().to_rfc3339();
    let trigger_rec = trigger.cloned().unwrap_or(DatasetRecord {
        id: String::new(),
        app_slug: rule.app_slug.clone(),
        data: Value::Object(Map::new()),
        ceds_mapping: Value::Object(Map::new()),
        is_ferpa_sensitive: false,
        created_at: started_at.clone(),
        created_by: None,
        version: 0,
    });
    let manifests = manifests_for(state, rule);
    let table = trigger_rec.data.get("_table_id").and_then(Value::as_str).map(str::to_string).or_else(|| trigger_table(rule, &manifests)).unwrap_or_default();
    let run_id = format!("test-{}", uuid::Uuid::new_v4());
    let mut run = Run {
        state,
        rule,
        run_id: &run_id,
        instance_id: format!("{}:{run_id}", rule.id),
        started_by,
        started_at,
        trigger: trigger_rec,
        trigger_table: table,
        produced: HashMap::new(),
        writes: 0,
        max_writes: max_writes(state),
        has_trigger: trigger.is_some(),
        inputs: Map::new(),
        chain: vec![rule.name.clone()],
        dry: true,
        notes: Vec::new(),
        system_user: None,
    };
    let mut out = TestRun { trace: Vec::new(), first_failure: None, writes: 0 };
    // Pilot readiness phase 6: a dry run reads as the system user a real run reads as, and stops where a real run is refused. It tells
    // nobody. The refusal belongs to no step, so it names none.
    let refused = match crate::service::system_users::check(state, rule) {
        crate::service::system_users::Admission::Refused(why) => Some(why),
        crate::service::system_users::Admission::Gated(u) => {
            run.system_user = Some(*u);
            (trigger.is_some() && !run.admitted(&run.trigger.app_slug, &run.trigger_table, &run.trigger))
                .then(|| "system_user_category: the record that started the run is in a category the automation's system user does not hold, so it would not run".to_string())
        }
        crate::service::system_users::Admission::Open => None,
    };
    if let Some(reason) = refused {
        skip_all(&rule.steps, &[], &mut out.trace);
        out.first_failure = Some((String::new(), Vec::new(), reason));
        return out;
    }
    if let Err((step, path, reason)) = dry_steps(&mut run, &rule.steps, &[], outcomes, approvers, &mut out.trace) {
        out.trace.push(TraceStep { step: step.clone(), path: path.clone(), outcome: "failed", sentence: reason.clone(), approvers: None, records: None });
        out.first_failure = Some((step, path, reason));
    }
    out.writes = run.writes;
    out
}

type DryFail = (String, Vec<usize>, String);

/// Marks every step in `steps`, and every step inside them, as skipped.
fn skip_all(steps: &[scaffoldry_core::ProcessStep], prefix: &[usize], trace: &mut Vec<TraceStep>) {
    for (i, s) in steps.iter().enumerate() {
        let path = [prefix, &[i]].concat();
        trace.push(TraceStep { step: s.id.clone(), path: path.clone(), outcome: SKIPPED, sentence: "This step would not run: its condition was false.".into(), approvers: None, records: None });
        if let StepKind::Branch { branches, otherwise } = &s.kind {
            for (k, b) in branches.iter().enumerate() {
                skip_all(&b.steps, &[path.as_slice(), &[k]].concat(), trace);
            }
            skip_all(otherwise, &[path.as_slice(), &[branches.len()]].concat(), trace);
        }
    }
}

fn dry_steps(
    run: &mut Run<'_>,
    steps: &[scaffoldry_core::ProcessStep],
    prefix: &[usize],
    outcomes: &Map<String, Value>,
    approvers: &dyn Fn(&scaffoldry_core::ProcessStep) -> Vec<String>,
    trace: &mut Vec<TraceStep>,
) -> Result<(), DryFail> {
    let holds = |run: &Run<'_>, when: &[scaffoldry_core::FieldPredicate]| -> Result<bool, Stop> {
        for p in when {
            run.may_read(&run.trigger.app_slug, &run.trigger_table, &p.field_name)?;
        }
        Ok(when.iter().all(|p| scaffoldry_engine::AutomationEngine::evaluate_predicate(p, &run.trigger.data)))
    };
    for (i, s) in steps.iter().enumerate() {
        let path = [prefix, &[i]].concat();
        let fail = |Stop(reason): Stop| (s.id.clone(), path.clone(), reason);
        if !holds(run, &s.when).map_err(fail)? {
            skip_all(std::slice::from_ref(s), prefix_of(&path), trace);
            continue;
        }
        match &s.kind {
            StepKind::Service { action } => {
                run.notes.clear();
                run.step(&s.id, action).map_err(fail)?;
                let notes = std::mem::take(&mut run.notes);
                let read_only = notes.iter().all(|n| n.read_only);
                let sentence = notes.iter().map(|n| n.sentence.clone()).collect::<Vec<_>>().join(". ");
                let records = notes.into_iter().find_map(|n| n.records).map(|(app, _, recs)| (app, recs));
                trace.push(TraceStep { step: s.id.clone(), path: path.clone(), outcome: if read_only { "ran" } else { "would write" }, sentence, approvers: None, records });
            }
            StepKind::Branch { branches, otherwise } => {
                let mut chosen = branches.len();
                for (k, b) in branches.iter().enumerate() {
                    if holds(run, &b.when).map_err(fail)? {
                        chosen = k;
                        break;
                    }
                }
                let sentence = if chosen == branches.len() { "No condition held, so it took otherwise.".to_string() } else { format!("Condition {} held, so it took that branch.", chosen + 1) };
                trace.push(TraceStep { step: s.id.clone(), path: path.clone(), outcome: "ran", sentence, approvers: None, records: None });
                let arms: Vec<&[scaffoldry_core::ProcessStep]> = branches.iter().map(|b| b.steps.as_slice()).chain(std::iter::once(otherwise.as_slice())).collect();
                for (k, arm) in arms.iter().enumerate() {
                    let arm_path = [path.as_slice(), &[k]].concat();
                    if k == chosen {
                        dry_steps(run, arm, &arm_path, outcomes, approvers, trace)?;
                    } else {
                        skip_all(arm, &arm_path, trace);
                    }
                }
            }
            StepKind::UserTask { approve, reject, .. } => {
                let who = approvers(s);
                let outcome = outcomes.get(&s.id).and_then(Value::as_str).unwrap_or("approve");
                let actions = if matches!(outcome, "reject" | "decline") { reject } else { approve };
                run.notes.clear();
                for a in actions {
                    run.step(&s.id, a).map_err(fail)?;
                }
                let then: Vec<String> = std::mem::take(&mut run.notes).into_iter().map(|n| n.sentence).collect();
                let to = if who.is_empty() { "nobody can decide it today".to_string() } else { format!("it would go to {}", who.join(", ")) };
                let mut sentence = format!("A decision: {to}. Taken as {outcome}");
                if !then.is_empty() {
                    sentence.push_str(&format!(": {}", then.join(". ")));
                }
                trace.push(TraceStep { step: s.id.clone(), path: path.clone(), outcome: "ran", sentence, approvers: Some(who), records: None });
            }
        }
    }
    Ok(())
}

fn prefix_of(path: &[usize]) -> &[usize] {
    &path[..path.len() - 1]
}

/// Workflows phase 10: runs a failed run again under its own id, from its first step, with the flow's live version.
/// Each effect the earlier attempt made is skipped by its dedupe key, so nothing is written twice and the run goes on
/// from the step that failed. The retry is an event on the run's timeline.
pub fn retry_run(state: &SharedState, inst: &ProcessInstance, rule: &AutomationRule, by: &str, reason: &str) -> ProcessInstance {
    let _ = state.repository.record_process_event(&inst.id, rule, "", "flow_retry", serde_json::json!({ "by": by, "reason": reason }));
    let run_id = inst.id.strip_prefix(&format!("{}:", rule.id)).unwrap_or(&inst.id).to_string();
    let trigger = if inst.record_id.is_empty() { None } else { state.find_record(&inst.app_slug, &inst.record_id).ok().flatten() };
    let started_by = inst.started_by.clone().unwrap_or_else(|| by.to_string());
    start_flow_at(state, rule, trigger.as_ref(), Map::new(), &started_by, &run_id, &[], Some(inst.started_at.clone()))
}
