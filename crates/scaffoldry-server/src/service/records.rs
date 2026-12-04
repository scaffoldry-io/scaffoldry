//! Sovereign Tabular Record Service Layer with Cedar Policy Enforcement

pub use crate::repository_index::AggregateFunction;
use scaffoldry_engine::HostRouter;

use crate::service::scope;
use crate::service::ServiceError;
use scaffoldry_core::access::RowOp;
use crate::service::access::{authorize_app, AppAction};
use crate::service::history::{write_ctx, Origin};
use crate::state::{AuthUser, DatasetRecord, SharedState};
use chrono::Utc;
use scaffoldry_core::standards::eduperson::{EduPersonAffiliation, EduPersonIdentity};
use scaffoldry_core::TriggerEvent;
use crate::repository::{IndexedClause, IndexedQuery, IndexedSort, IndexedValue};
use crate::repository_index::Expr;
use scaffoldry_engine::{AppManifest, AutomationEngine, CompoundFilter, EngineError, FieldSpec, FieldType, FilterConjunction, FilterOperator, IndexColumn};
use serde_json::{json, Value};

/// True when `field` of the record's table holds one record.
fn mirror_is_one(app_slug: &str, record: &DatasetRecord, field: &str, state: &SharedState) -> bool {
    let table = record.data.get("_table_id").and_then(Value::as_str).unwrap_or("");
    let (fields, _) = table_fields_lenient(app_slug, table, state);
    fields.iter().any(|f| f.name == field && f.link_cardinality == scaffoldry_engine::LinkCardinality::One)
}

/// A link field's ids to check: `(field, target table, ids, mirror field, target app)`.
type LinkCheck = (String, String, Vec<String>, Option<String>, Option<String>);

/// Checks the link fields of a record about to be written. Each id must name a record of the target
/// table of this app, a `One` field takes at most one id, and no id repeats. A record that is missing,
/// in another table, or in an app the writer has no part in is refused with the same sentence, so the
/// answer does not tell them apart. Every problem names its field.
fn validate_links(caller: &AuthUser, app_slug: &str, id: Option<&str>, current: Option<&Value>, data: &Value, state: &SharedState) -> Result<(), ServiceError> {
    use crate::repository_links::{linked_ids, MAX_LINKS_PER_FIELD};
    use scaffoldry_engine::{FieldType, LinkCardinality};
    let table = data.get("_table_id").and_then(Value::as_str).unwrap_or("");
    let (fields, _) = table_fields_lenient(app_slug, table, state);
    let mut bad = std::collections::BTreeMap::new();
    let mut mirror_added: std::collections::HashMap<String, Vec<String>> = std::collections::HashMap::new();
    // `(field, target table, ids, mirror field, target app)`. The target app is the dataset a link to a dataset names.
    let mut to_check: Vec<LinkCheck> = Vec::new();
    for f in fields.iter().filter(|f| f.field_type == FieldType::Link) {
        let value = data.get(&f.name);
        let shaped = match value {
            None | Some(Value::Null) => true,
            Some(Value::String(_)) => true,
            Some(Value::Array(a)) => a.iter().all(Value::is_string),
            Some(_) => false,
        };
        if !shaped {
            bad.insert(f.name.clone(), "must be a record id or a list of record ids".to_string());
            continue;
        }
        let ids = linked_ids(value);
        if f.link_cardinality == LinkCardinality::One && ids.len() > 1 {
            bad.insert(f.name.clone(), format!("holds one record, and {} were given", ids.len()));
            continue;
        }
        if ids.len() > MAX_LINKS_PER_FIELD {
            bad.insert(f.name.clone(), format!("holds at most {MAX_LINKS_PER_FIELD} records, and {} were given", ids.len()));
            continue;
        }
        let unique: std::collections::HashSet<&String> = ids.iter().collect();
        if unique.len() != ids.len() {
            bad.insert(f.name.clone(), "names the same record twice".to_string());
            continue;
        }
        if let (false, Some(target)) = (ids.is_empty(), f.link_target_table.clone()) {
            let added: Vec<String> = {
                let before = linked_ids(current.and_then(|c| c.get(&f.name)));
                ids.iter().filter(|x| !before.contains(x)).cloned().collect()
            };
            to_check.push((f.name.clone(), target, ids, f.link_related_field.clone().filter(|_| !added.is_empty()), f.link_target_app.clone()));
            mirror_added.insert(f.name.clone(), added);
        }
    }
    for (name, target, ids, related, target_app) in to_check {
        // A link to a dataset names records of that app, which the writer must be able to read. Without that, the record
        // is refused in the same words as one that does not exist.
        let home = match &target_app {
            Some(dataset) => {
                if authorize_app(caller, dataset, AppAction::Read, state).is_err() {
                    bad.insert(name, format!("links to a record that does not exist or cannot be seen: {}", ids[0]));
                    continue;
                }
                dataset.as_str()
            }
            None => app_slug,
        };
        let found = state.existing_record_ids(home, &target, &ids).map_err(ServiceError::Internal)?;
        if let Some(missing) = ids.iter().find(|id| !found.contains(id)) {
            bad.insert(name, format!("links to a record that does not exist or cannot be seen: {missing}"));
            continue;
        }
        // A two-way link into a field that holds one record cannot take a record that is taken.
        let Some(related) = related else { continue };
        let Some(this) = id else { continue };
        for other in mirror_added.get(&name).into_iter().flatten() {
            let Some(theirs) = state.find_record(app_slug, other).map_err(ServiceError::Internal)? else { continue };
            let one = !matches!(theirs.data.get(&related), Some(Value::Array(_)));
            let taken = linked_ids(theirs.data.get(&related));
            if one && !taken.is_empty() && taken.iter().any(|x| x != this) && mirror_is_one(app_slug, &theirs, &related, state) {
                bad.insert(name.clone(), format!("links to a record that already links to another record through '{related}': {other}"));
                break;
            }
        }
    }
    if bad.is_empty() {
        Ok(())
    } else {
        Err(ServiceError::Invalid { message: "A linked record could not be used.".to_string(), fields: bad })
    }
}

fn apply_defaults_and_set_on_create(
    app_slug: &str,
    table: &str,
    data: &mut Value,
    state: &SharedState,
) {
    let (fields, _) = table_fields_lenient(app_slug, table, state);
    for f in &fields {
        let is_missing = data.get(&f.name).is_none_or(Value::is_null);
        if is_missing {
            let val = if let Some(ref def) = f.default {
                match def {
                    Value::String(s) => {
                        let res = scaffoldry_engine::evaluate_formula(s, data);
                        if res.is_null() { Value::String(s.clone()) } else { res }
                    }
                    other => other.clone(),
                }
            } else if f.set_on == Some(scaffoldry_engine::SetOn::Create) {
                f.formula_expression.as_ref().map(|expr| scaffoldry_engine::evaluate_formula(expr, data)).unwrap_or(Value::Null)
            } else {
                Value::Null
            };
            if !val.is_null() {
                if let Some(map) = data.as_object_mut() {
                    map.insert(f.name.clone(), val);
                }
            }
        }
    }
}

fn apply_set_on_change(
    app_slug: &str,
    table: &str,
    current: &Value,
    new_data: &mut Value,
    state: &SharedState,
) {
    let (fields, _) = table_fields_lenient(app_slug, table, state);
    for f in &fields {
        if let Some(scaffoldry_engine::SetOn::Change { ref fields }) = f.set_on {
            let changed = fields.iter().any(|target| {
                new_data.get(target).is_some() && current.get(target) != new_data.get(target)
            });
            if changed {
                let val = if let Some(ref expr) = f.formula_expression {
                    scaffoldry_engine::evaluate_formula(expr, new_data)
                } else if let Some(ref def) = f.default {
                    match def {
                        Value::String(s) => {
                            let res = scaffoldry_engine::evaluate_formula(s, new_data);
                            if res.is_null() { Value::String(s.clone()) } else { res }
                        }
                        other => other.clone(),
                    }
                } else {
                    Value::Null
                };
                if !val.is_null() {
                    if let Some(map) = new_data.as_object_mut() {
                        map.insert(f.name.clone(), val);
                    }
                }
            } else if new_data.get(&f.name).is_none() {
                if let Some(old_val) = current.get(&f.name) {
                    if let Some(map) = new_data.as_object_mut() {
                        map.insert(f.name.clone(), old_val.clone());
                    }
                }
            }
        }
    }
}

/// What an import job needs to know of a table's unit column (data layer phase 2c): the field and its hierarchy, the unit the
/// dataset sits at in that hierarchy, which a blank value takes, and the units the caller may see, which a refusal may name.
/// `None` for a table that names no unit column. The job has no access to the server's state, so it is given this.
pub fn unit_column_context(caller: &AuthUser, app_slug: &str, table: &str, state: &SharedState) -> Option<Value> {
    use scaffoldry_engine::HostRouter;
    let (manifest, table_id, field, hierarchy, required) = {
        let engine = state.engine.read().ok()?;
        let m = engine.resolve_by_slug(app_slug)?.clone();
        let t = m.tables.iter().find(|t| t.id == table || t.slug == table)?.clone();
        let field = t.unit_field.clone()?;
        let hierarchy = t.fields.iter().find(|f| f.name == field)?.hierarchy.clone()?;
        (m, t.id, field, hierarchy, t.unit_required)
    };
    let workspace = manifest.workspace_id.as_ref().and_then(|id| state.workspaces.read().ok().and_then(|w| w.get(id).cloned()));
    let unit = workspace.and_then(|ws| {
        crate::service::coordinates::with_world(state, |places, tree| crate::service::coordinates::table_place(places, tree, &ws, &manifest, &table_id).0.get(&hierarchy).copied()).ok().flatten()
    });
    let unit_name = unit.and_then(|u| state.organizations.read().ok().and_then(|o| o.get(&u).map(|n| n.name.clone())));
    let who = crate::service::organizations::OrgCaller { eppn: caller.eppn.clone(), affiliation: caller.affiliation.clone() };
    let visible = {
        let tree = state.tree.read().unwrap_or_else(|p| p.into_inner());
        crate::service::organizations::visible_units(&who, &tree, &state.roles_of(&caller.eppn))
    };
    Some(json!({
        "field": field,
        "hierarchy": hierarchy,
        // A table that requires a unit takes none for a blank value.
        "default_unit": unit.filter(|_| !required).map(|u| u.to_string()),
        "default_unit_name": unit_name.filter(|_| !required),
        "required": required,
        "visible": match visible {
            scaffoldry_data::units::Visible::All => json!("all"),
            scaffoldry_data::units::Visible::Under(roots) => json!(roots.iter().map(|r| r.to_string()).collect::<Vec<_>>()),
        },
    }))
}

/// The refusal of a value that is not a unit of the hierarchy. It names the nearest units the caller may see (data layer
/// phase 2c), and none the caller may not.
pub(crate) fn unit_refusal(caller: &AuthUser, hierarchy: &str, field: &str, value: &str, state: &SharedState) -> ServiceError {
    let who = crate::service::organizations::OrgCaller { eppn: caller.eppn.clone(), affiliation: caller.affiliation.clone() };
    let visible = {
        let tree = state.tree.read().unwrap_or_else(|p| p.into_inner());
        crate::service::organizations::visible_units(&who, &tree, &state.roles_of(&caller.eppn))
    };
    let (h, v) = (hierarchy.to_string(), value.to_string());
    let near = state.repository.with_client(move |c| Ok(scaffoldry_data::units::nearest(c, &h, &v, &visible)?)).unwrap_or_default();
    ServiceError::ConstraintViolation {
        message: format!("field '{field}': {}", scaffoldry_data::units::sentence(value, hierarchy, &near)),
        field: field.to_string(),
        constraint: scaffoldry_data::units::REFUSED.to_string(),
    }
}

fn validate_record_constraints(
    caller: &AuthUser,
    app_slug: &str,
    table: &str,
    data: &Value,
    skip_required: &[String],
    state: &SharedState,
) -> Result<(), ServiceError> {
    let (fields, _) = table_fields_lenient(app_slug, table, state);
    // A table that requires its unit column refuses a row that names no unit (data layer phase 3).
    let unit_required: Option<String> = {
        use scaffoldry_engine::HostRouter;
        let engine = state.engine.read().unwrap_or_else(|p| p.into_inner());
        engine.resolve_by_slug(app_slug).and_then(|m| m.tables.iter().find(|t| t.id == table || t.slug == table)).filter(|t| t.unit_required).and_then(|t| t.unit_field.clone())
    };
    for f in &fields {
        let val = data.get(&f.name);
        if unit_required.as_deref() == Some(f.name.as_str()) && val.is_none_or(|v| v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty())) {
            return Err(ServiceError::ConstraintViolation {
                message: format!("field '{}': {}", f.name, scaffoldry_data::units::required_sentence(&f.name, f.hierarchy.as_deref().unwrap_or_default())),
                field: f.name.clone(),
                constraint: scaffoldry_data::units::REQUIRED.to_string(),
            });
        }
        let is_req = (f.required || f.constraints.as_ref().is_some_and(|c| c.required)) && !skip_required.contains(&f.name);
        if is_req {
            let empty = match val {
                None | Some(Value::Null) => true,
                Some(Value::String(s)) => s.trim().is_empty(),
                _ => false,
            };
            if empty {
                return Err(ServiceError::ConstraintViolation {
                    message: format!("field '{}' violates required constraint", f.name),
                    field: f.name.clone(),
                    constraint: "required".to_string(),
                });
            }
        }
        if f.field_type == scaffoldry_engine::FieldType::Unit {
            if let (Some(hierarchy), Some(unit)) = (f.hierarchy.as_deref(), val.and_then(Value::as_str).map(str::trim).filter(|u| !u.is_empty())) {
                let there = crate::service::coordinates::with_places(state, |p| p.unit_within(hierarchy, unit, unit))?;
                if !there {
                    return Err(unit_refusal(caller, hierarchy, &f.name, unit, state));
                }
            }
        }
        if let Some(ref c) = f.constraints {
            if let Some(val) = val {
                if let Some(num) = val.as_f64() {
                    if let Some(min_val) = c.min {
                        if num < min_val {
                            return Err(ServiceError::ConstraintViolation {
                                message: format!("field '{}' violates min constraint", f.name),
                                field: f.name.clone(),
                                constraint: "min".to_string(),
                            });
                        }
                    }
                    if let Some(max_val) = c.max {
                        if num > max_val {
                            return Err(ServiceError::ConstraintViolation {
                                message: format!("field '{}' violates max constraint", f.name),
                                field: f.name.clone(),
                                constraint: "max".to_string(),
                            });
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

/// A write names fields the table has, and each value fits what the field stores. Computed fields are not written, so
/// their values are not checked. `null` clears a field. A number may arrive as digits and a boolean as `true` or `false`.
fn validate_known_fields_and_types(app_slug: &str, table_id: &str, data: &Value, state: &SharedState) -> Result<(), ServiceError> {
    let (fields, table_name) = table_fields_lenient(app_slug, table_id, state);
    let Some(map) = data.as_object() else { return Ok(()) };
    if fields.is_empty() {
        return Ok(());
    }
    for (key, value) in map {
        if key.starts_with('_') {
            continue;
        }
        let Some(field) = fields.iter().find(|f| f.name == *key) else {
            if retired_field_names(app_slug, table_id, state).contains(key) {
                return Err(ServiceError::BadRequest(format!("Field '{key}' is retired. A proposal can restore it, with its values, before it is written again")));
            }
            return Err(ServiceError::BadRequest(format!("Field '{key}' is not a field of table '{table_name}'")));
        };
        if value.is_null() || field.field_type.is_computed() {
            continue;
        }
        let digits = |v: &Value| v.as_str().is_some_and(|s| s.trim().parse::<f64>().is_ok());
        let (fits, stores) = match field.field_type {
            FieldType::Text | FieldType::LongText | FieldType::Email | FieldType::Phone | FieldType::Url | FieldType::Select | FieldType::Date | FieldType::DateTime | FieldType::Unit => {
                (value.is_string(), "text")
            }
            FieldType::Number | FieldType::Currency | FieldType::Percent | FieldType::Rating => (value.is_number() || digits(value), "a number"),
            FieldType::Boolean | FieldType::Checkbox => (value.is_boolean() || matches!(value.as_str(), Some("true" | "false")), "true or false"),
            FieldType::MultiSelect => (value.is_array(), "a list of option ids"),
            _ => (true, ""),
        };
        if !fits {
            return Err(ServiceError::BadRequest(format!("Field '{}' stores {stores}, so that value does not fit", field.name)));
        }
    }
    Ok(())
}

fn validate_select_options(
    app_slug: &str,
    table_id: &str,
    data: &Value,
    state: &SharedState,
) -> Result<(), ServiceError> {
    let manifest = state
        .get_app_manifest(app_slug)
        .or_else(|| state.engine.read().ok().and_then(|e| e.resolve_by_slug(app_slug).cloned()));
    let Some(manifest) = manifest else { return Ok(()); };
    let Some(table) = manifest.tables.iter().find(|t| t.id == table_id || t.slug == table_id) else {
        return Ok(());
    };
    for field in &table.fields {
        match field.field_type {
            FieldType::Select => {
                if field.select_options.is_empty() {
                    continue;
                }
                if let Some(val) = data.get(&field.name) {
                    if !val.is_null() {
                        if let Some(s) = val.as_str() {
                            if !s.is_empty() && !field.select_options.iter().any(|o| o.id == s) {
                                return Err(ServiceError::BadRequest(format!(
                                    "Field '{}' has invalid option id '{}'",
                                    field.name, s
                                )));
                            }
                        }
                    }
                }
            }
            FieldType::MultiSelect => {
                if field.select_options.is_empty() {
                    continue;
                }
                if let Some(val) = data.get(&field.name) {
                    if !val.is_null() {
                        if let Some(arr) = val.as_array() {
                            for item in arr {
                                if let Some(s) = item.as_str() {
                                    if !s.is_empty() && !field.select_options.iter().any(|o| o.id == s) {
                                        return Err(ServiceError::BadRequest(format!(
                                            "Field '{}' has invalid option id '{}'",
                                            field.name, s
                                        )));
                                    }
                                }
                            }
                        } else if let Some(s) = val.as_str() {
                            if !s.is_empty() && !field.select_options.iter().any(|o| o.id == s) {
                                return Err(ServiceError::BadRequest(format!(
                                    "Field '{}' has invalid option id '{}'",
                                    field.name, s
                                )));
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    Ok(())
}


/// The people a record's collaborator fields name.
fn collaborators_in(app_slug: &str, table_id: &str, data: &Value, state: &SharedState) -> Vec<String> {
    let manifest = state.get_app_manifest(app_slug).or_else(|| state.engine.read().ok().and_then(|e| e.resolve_by_slug(app_slug).cloned()));
    let Some(table) = manifest.as_ref().and_then(|m| m.tables.iter().find(|t| t.id == table_id || t.slug == table_id).cloned()) else { return Vec::new() };
    let mut out = Vec::new();
    for field in &table.fields {
        if matches!(field.field_type, FieldType::Collaborator { .. }) {
            match data.get(&field.name) {
                Some(Value::String(s)) if !s.trim().is_empty() => out.push(s.clone()),
                Some(Value::Array(a)) => out.extend(a.iter().filter_map(Value::as_str).map(str::to_string)),
                _ => {}
            }
        }
    }
    out
}

/// Notifications phase 4: a collaborator field that adds someone tells that person. Names only.
fn tell_assigned(caller: &AuthUser, app_slug: &str, table: &str, record_id: &str, before: Option<&Value>, after: &Value, state: &SharedState) {
    let had = before.map(|b| collaborators_in(app_slug, table, b, state)).unwrap_or_default();
    let added: Vec<String> = collaborators_in(app_slug, table, after, state).into_iter().filter(|p| !had.iter().any(|h| h.eq_ignore_ascii_case(p))).collect();
    if added.is_empty() {
        return;
    }
    let notice = crate::notifications::Notice::Assigned {
        by: crate::notifications::PersonRef(caller.eppn.clone()),
        app: crate::notifications::AppRef(app_slug.to_string()),
        table: crate::notifications::TableRef(table.to_string()),
        record: crate::notifications::RecordRef(record_id.to_string()),
    };
    let _ = crate::notifications::notify(state, &crate::notifications::Recipients::People(added), Some(&caller.eppn), &notice);
}

fn validate_collaborators(
    app_slug: &str,
    table_id: &str,
    data: &Value,
    state: &SharedState,
) -> Result<(), ServiceError> {
    let manifest = state
        .get_app_manifest(app_slug)
        .or_else(|| state.engine.read().ok().and_then(|e| e.resolve_by_slug(app_slug).cloned()));
    let Some(manifest) = manifest else { return Ok(()); };
    let Some(table) = manifest.tables.iter().find(|t| t.id == table_id || t.slug == table_id) else {
        return Ok(());
    };
    for field in &table.fields {
        if let FieldType::Collaborator { allow_multiple } = field.field_type {
            let Some(val) = data.get(&field.name) else { continue };
            if val.is_null() { continue };
            let addresses: Vec<&str> = match val {
                Value::String(s) => if s.trim().is_empty() { vec![] } else { vec![s.as_str()] },
                Value::Array(arr) => {
                    if !allow_multiple && arr.len() > 1 {
                        return Err(ServiceError::BadRequest(format!(
                            "Field '{}' only allows a single collaborator, but {} were provided",
                            field.name, arr.len()
                        )));
                    }
                    arr.iter().filter_map(Value::as_str).collect()
                }
                _ => return Err(ServiceError::BadRequest(format!(
                    "Field '{}' must be an address string or list of addresses", field.name
                ))),
            };
            for addr in addresses {
                let user = crate::service::people::find_by_user_name(state, addr);
                let Some(user) = user else {
                    return Err(ServiceError::BadRequest(format!(
                        "Unknown collaborator address: '{addr}'"
                    )));
                };
                if user.admin_hold {
                    return Err(ServiceError::BadRequest(format!(
                        "Collaborator '{addr}' is on administrative hold"
                    )));
                }
                if !user.active {
                    return Err(ServiceError::BadRequest(format!(
                        "Collaborator '{addr}' is inactive"
                    )));

}
            }
        }
    }
    Ok(())
}

/// The attachment fields a write sets: each field, with the ids of the files it lists.
type Attachments = Vec<(String, Vec<uuid::Uuid>)>;

/// Checks every attachment field in a write. A value is a list of `{ref_id, name}`. Each file must exist in this app,
/// must not have been let go of, and must be one the writer uploaded and no record holds yet, or one this record
/// already holds. The names are replaced by the stored ones, so a client cannot rename a file by writing the record.
fn validate_attachments(
    caller: &AuthUser,
    app_slug: &str,
    table_id: &str,
    record_id: Option<&str>,
    data: &mut Value,
    state: &SharedState,
) -> Result<Attachments, ServiceError> {
    let (fields, _) = table_fields_lenient(app_slug, table_id, state);
    let mut out: Attachments = Vec::new();
    for field in fields.iter().filter(|f| matches!(f.field_type, FieldType::Attachment { .. })) {
        let FieldType::Attachment { allow_multiple } = field.field_type else { continue };
        let Some(val) = data.get(&field.name).cloned() else { continue };
        let bad = |why: &str| ServiceError::Invalid {
            message: format!("'{}': {why}", field.label),
            fields: std::collections::BTreeMap::from([(field.name.clone(), why.to_string())]),
        };
        let items = match val {
            Value::Null => Vec::new(),
            Value::Array(items) => items,
            _ => return Err(bad("must be a list of files")),
        };
        if !allow_multiple && items.len() > 1 {
            return Err(bad("holds one file"));
        }
        let mut ids: Vec<uuid::Uuid> = Vec::new();
        for item in &items {
            let id = item
                .get("ref_id")
                .and_then(Value::as_str)
                .and_then(|s| s.parse::<uuid::Uuid>().ok())
                .ok_or_else(|| bad("each file needs a ref_id from an upload"))?;
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
        let refs = if ids.is_empty() {
            Vec::new()
        } else {
            let repo = &*state.repository;
            repo.file_refs(app_slug, &ids).map_err(|e| ServiceError::Internal(e.to_string()))?
        };
        let mut clean: Vec<Value> = Vec::new();
        for id in &ids {
            let file = refs.iter().find(|r| r.id == *id).filter(|r| !r.deleted).ok_or_else(|| bad("a file was not found"))?;
            if file.scan_state == "pending" {
                return Err(bad("a file is still being scanned"));
            }
            let held_here = record_id.is_some() && file.record_id.as_deref() == record_id && file.field.as_deref() == Some(field.name.as_str());
            let free = !file.attached && file.uploaded_by == caller.eppn;
            if !held_here && !free {
                return Err(bad("a file is not yours to attach"));
            }
            clean.push(json!({ "ref_id": file.id, "name": file.name, "size": file.size, "media_type": file.media_type }));
        }
        if let Some(map) = data.as_object_mut() {
            map.insert(field.name.clone(), Value::Array(clean));
        }
        out.push((field.name.clone(), ids));
    }
    Ok(out)
}

/// The files a record holds in the attachment fields the caller may read, with their size, type and scan state, and
/// the names of those fields. A field the caller may not read is not named.
pub fn record_files(caller: &AuthUser, app_slug: &str, id: &str, state: &SharedState) -> Result<Value, ServiceError> {
    let record = get_record(caller, app_slug, id, state)?;
    let table = record.data.get("_table_id").and_then(Value::as_str).unwrap_or("").to_string();
    let (fields, canonical) = table_fields_lenient(app_slug, &table, state);
    let hidden = hidden_fields(caller, app_slug, &canonical, &fields, state);
    let names: Vec<String> = fields
        .iter()
        .filter(|f| matches!(f.field_type, FieldType::Attachment { .. }) && !hidden.contains(&f.name))
        .map(|f| f.name.clone())
        .collect();
    let mut ids: Vec<uuid::Uuid> = Vec::new();
    for name in &names {
        let listed = record.data.get(name).and_then(Value::as_array).into_iter().flatten();
        ids.extend(listed.filter_map(|i| i.get("ref_id").and_then(Value::as_str).and_then(|s| s.parse::<uuid::Uuid>().ok())));
    }
    let refs = if ids.is_empty() { Vec::new() } else { state.repository.file_refs(app_slug, &ids).map_err(|e| ServiceError::Internal(e.to_string()))? };
    let files: Vec<Value> = refs
        .iter()
        .filter(|r| !r.deleted && r.record_id.as_deref() == Some(id))
        .filter_map(|r| {
            let field = r.field.as_ref().filter(|f| names.contains(f))?;
            Some(json!({ "ref_id": r.id, "field": field, "name": r.name, "size": r.size, "media_type": r.media_type, "scan_state": r.scan_state, "content_scan_state": r.content_scan_state }))
        })
        .collect();
    Ok(json!({ "fields": names, "files": files }))
}

/// Ties the files a write listed to the record, and lets go of the ones it dropped.
fn attach_attachments(app_slug: &str, table_id: &str, record_id: &str, attachments: &Attachments, state: &SharedState) -> Result<(), ServiceError> {
    let repo = &state.repository;
    for (field, ids) in attachments {
        repo.attach_file_refs(app_slug, table_id, record_id, field, ids).map_err(|e| ServiceError::Internal(format!("Files could not be attached: {e}")))?;
        // A file a record holds is read for sensitive content once the antivirus scan is past. The job checks that, and reads each file once.
        for id in ids {
            crate::content_scan::enqueue_file(repo, *id);
        }
    }
    Ok(())
}

fn validate_and_normalize_durations_and_datetimes(
    app_slug: &str,
    table: &str,
    data: &mut Value,
    state: &SharedState,
) -> Result<(), ServiceError> {
    let (fields, _) = table_fields_lenient(app_slug, table, state);
    let map = match data.as_object_mut() {
        Some(m) => m,
        None => return Ok(()),
    };

    for field in &fields {
        match &field.field_type {
            scaffoldry_engine::FieldType::Duration { .. } => {
                if let Some(val) = map.get(&field.name).cloned() {
                    match val {
                        Value::Null => {}
                        Value::Number(n) => {
                            if let Some(i) = n.as_i64() {
                                if i < 0 {
                                    return Err(ServiceError::BadRequest(format!(
                                        "Duration field '{}' cannot be negative",
                                        field.name
                                    )));
                                }
                                map.insert(field.name.clone(), Value::from(i));
                            } else if let Some(f) = n.as_f64() {
                                if f < 0.0 {
                                    return Err(ServiceError::BadRequest(format!(
                                        "Duration field '{}' cannot be negative",
                                        field.name
                                    )));
                                }
                                map.insert(field.name.clone(), Value::from(f.round() as i64));
                            }
                        }
                        Value::String(s) => {
                            if s.trim().is_empty() {
                                map.insert(field.name.clone(), Value::Null);
                            } else if let Some(secs) = scaffoldry_engine::duration::parse_duration(&s) {
                                map.insert(field.name.clone(), Value::from(secs));
                            } else {
                                return Err(ServiceError::BadRequest(format!(
                                    "Invalid duration format for field '{}': '{}'",
                                    field.name, s
                                )));
                            }
                        }
                        _ => {
                            return Err(ServiceError::BadRequest(format!(
                                "Field '{}' must be a duration string or number",
                                field.name
                            )));
                        }
                    }
                }
            }
            scaffoldry_engine::FieldType::DateTime => {
                if let Some(val) = map.get(&field.name).cloned() {
                    match val {
                        Value::Null => {}
                        Value::String(s) => {
                            if s.trim().is_empty() {
                                map.insert(field.name.clone(), Value::Null);
                            } else if let Some(iso) = scaffoldry_engine::index::parse_instant(&s) {
                                let normalized = if iso.ends_with("+00:00") {
                                    format!("{}Z", &iso[..iso.len() - 6])
                                } else {
                                    iso
                                };
                                map.insert(field.name.clone(), Value::from(normalized));
                            } else {
                                return Err(ServiceError::BadRequest(format!(
                                    "Invalid DateTime format for field '{}': '{}'",
                                    field.name, s
                                )));
                            }
                        }
                        _ => {
                            return Err(ServiceError::BadRequest(format!(
                                "Field '{}' must be an ISO DateTime string",
                                field.name
                            )));
                        }
                    }
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn validate_long_text(
    app_slug: &str,
    table: &str,
    data: &Value,
    state: &SharedState,
) -> Result<(), ServiceError> {
    let (fields, _) = table_fields_lenient(app_slug, table, state);
    for field in fields.iter().filter(|f| f.field_type == scaffoldry_engine::FieldType::LongText) {
        if let Some(val) = data.get(&field.name) {
            match val {
                Value::Null => {}
                Value::String(s) => {
                    if s.chars().count() > 100_000 {
                        return Err(ServiceError::BadRequest(format!(
                            "Field '{}' exceeds the 100,000 character limit",
                            field.name
                        )));
                    }
                }
                _ => return Err(ServiceError::BadRequest(format!(
                    "Field '{}' must be a text string",
                    field.name
                ))),
            }
        }
    }
    Ok(())
}

fn format_actor_value(actor: &str, kind: crate::repository::ActorKind, token_label: Option<&str>, state: &SharedState) -> Value {
    use crate::repository::ActorKind;
    let user = crate::service::people::find_by_user_name(state, actor);
    let user_name = user.as_ref().map(crate::service::people::display_name);
    let (name, detail) = match kind {
        ActorKind::User | ActorKind::Guest => (user_name.unwrap_or_else(|| actor.to_string()), token_label.map(str::to_string)),
        ActorKind::Agent => (user_name.unwrap_or_else(|| actor.to_string()), token_label.map(str::to_string)),
        ActorKind::Automation => ("Automation".to_string(), token_label.map(str::to_string).or_else(|| Some(actor.to_string()))),
        ActorKind::Import => ("Import".to_string(), token_label.map(str::to_string)),
        ActorKind::Sync => ("Sync".to_string(), token_label.map(str::to_string).or_else(|| Some(actor.to_string()))),
        ActorKind::System => ("System".to_string(), token_label.map(str::to_string)),
    };
    let kind_str = match kind {
        ActorKind::User => "User",
        ActorKind::Agent => "Agent",
        ActorKind::Automation => "Automation",
        ActorKind::Import => "Import",
        ActorKind::Sync => "Sync",
        ActorKind::System => "System",
        ActorKind::Guest => "Guest",
    };
    json!({
        "actor": actor,
        "importer": actor,
        "kind": kind_str,
        "name": name,
        "detail": detail,
    })
}

/// What the detectors made of the fields a write changed, held until the write has been stored.
struct Guarded {
    flags: Vec<crate::content_scan::Hit>,
    warns: Vec<crate::content_scan::Hit>,
}

impl Guarded {
    /// The write was stored. Flagged matches leave findings, and warned ones go back to the writer as notes. Neither holds a value. A failure to
    /// leave a finding does not undo the write.
    fn settle(self, app_slug: &str, table: &str, record_id: &str, state: &SharedState) -> Vec<Value> {
        let scope = crate::content_scan::Scope { app_slug: app_slug.to_string(), table_id: table.to_string() };
        let _ = crate::content_scan::record_hits(&state.repository, &scope, &self.flags, Some(record_id), "write");
        self.warns.iter().map(|h| json!({ "field": h.field, "detector": h.detector_id, "category": h.category })).collect()
    }
}

/// Reads the fields a write changed with the organization's detectors. A field that was not changed is not read. A `block` detector refuses the
/// write, naming the field, the detector and where the category may live, and never the value.
fn guard_content(app_slug: &str, table: &str, new_data: &Value, stored: Option<&Value>, state: &SharedState) -> Result<Guarded, ServiceError> {
    use scaffoldry_engine::detect::Action;
    let scope = crate::content_scan::Scope { app_slug: app_slug.to_string(), table_id: table.to_string() };
    let Ok(plan) = crate::content_scan::plan(state, &scope) else { return Ok(Guarded { flags: Vec::new(), warns: Vec::new() }) };
    let changed: serde_json::Map<String, Value> = new_data
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(k, v)| !k.starts_with('_') && stored.and_then(|s| s.get(*k)) != Some(*v))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let hits = plan.check(&changed);
    if let Some(h) = hits.iter().find(|h| h.action == Action::Block) {
        let places = crate::content_scan::stores_in_words(state, &h.category);
        let where_ = if places.is_empty() { "No place is designated for it yet. Ask a compliance officer.".to_string() } else { format!("It may be kept in: {}.", places.join("; ")) };
        return Err(ServiceError::SensitiveContentBlocked(format!(
            "'{}' looks like it holds data of the kind '{}' (found by the detector '{}'). This institution does not allow that here. {where_}",
            h.field, h.category, h.detector_id
        )));
    }
    let (mut flags, mut warns) = (Vec::new(), Vec::new());
    for h in hits {
        match h.action {
            Action::Warn => warns.push(h),
            _ => flags.push(h),
        }
    }
    Ok(Guarded { flags, warns })
}

/// The keys the server sets on a record made through a guest form: the guest, and the form.
const GUEST_KEYS: [&str; 2] = ["_submitter", "_form"];

pub fn create_record(
    caller: &AuthUser,
    origin: &Origin,
    app_slug: &str,
    data: &Value,
    state: &SharedState,
) -> Result<DatasetRecord, ServiceError> {
    create_record_skipping(caller, origin, app_slug, data, &[], state)
}

/// `create_record`, with the table's required rule left off for the named fields. A form view passes the fields its
/// conditions hid for these answers: a field the person was never shown cannot be required of them. Every other rule stands.
pub fn create_record_skipping(
    caller: &AuthUser,
    origin: &Origin,
    app_slug: &str,
    data: &Value,
    skip_required: &[String],
    state: &SharedState,
) -> Result<DatasetRecord, ServiceError> {
    create_record_noted(caller, origin, app_slug, data, skip_required, state).map(|(record, _)| record)
}

/// `create_record_skipping`, with what the detectors said of the write. A `warn` detector is a note for the writer: the field, the detector
/// and the category, never the value. A `block` detector refuses the write with `sensitive_content_blocked`, and a `flag` detector leaves a finding.
pub fn create_record_noted(
    caller: &AuthUser,
    origin: &Origin,
    app_slug: &str,
    data: &Value,
    skip_required: &[String],
    state: &SharedState,
) -> Result<(DatasetRecord, Vec<Value>), ServiceError> {
    authorize_app(caller, app_slug, AppAction::WriteRecords, state)?;
    crate::service::connections::ensure_writable(app_slug, state)?;
    let affiliation = match caller.affiliation.to_lowercase().as_str() {
        "faculty" => EduPersonAffiliation::Faculty,
        "student" => EduPersonAffiliation::Student,
        "staff" => EduPersonAffiliation::Staff,
        "employee" => EduPersonAffiliation::Employee,
        _ => EduPersonAffiliation::Member,
    };

    let realm = caller
        .eppn
        .split('@')
        .nth(1)
        .unwrap_or("university.edu")
        .to_string();

    let identity = EduPersonIdentity {
        eppn: caller.eppn.clone(),
        realm,
        affiliations: vec![affiliation],
    };


    let data_payload = data.get("data").unwrap_or(data);
    let mut cleaned = strip_lookups(app_slug, data_payload, state);
    // Only a guest form sets these, and it sets them itself. Anyone else who sends them is not believed.
    if caller.affiliation != "guest" {
        if let Some(map) = cleaned.as_object_mut() {
            for key in GUEST_KEYS {
                map.remove(key);
            }
        }
    }
    let table = cleaned.get("_table_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    apply_defaults_and_set_on_create(app_slug, &table, &mut cleaned, state);
    // The row's own tags (data layer phase 3): a list of categories of this organization, which a guest never sets.
    crate::service::row_labels::prepare_tags(caller, None, &mut cleaned, state)?;
    validate_known_fields_and_types(app_slug, &table, &cleaned, state)?;
    validate_record_constraints(caller, app_slug, &table, &cleaned, skip_required, state)?;
    let data_payload = &cleaned;
    validate_links(caller, app_slug, None, None, data_payload, state)?;
    let guarded = guard_content(app_slug, &table, data_payload, None, state)?;

    let floor = crate::service::row_labels::floor_for(app_slug, &table, state);
    let mut submitted = {
        let engine = state
            .engine
            .read()
            .map_err(|e| ServiceError::Internal(e.to_string()))?;
        let labels = state.labels.read().map_err(|e| ServiceError::Internal(e.to_string()))?;
        let categories = state.sensitivity_categories();
        engine
            .submit_record_floored(&identity, app_slug, data_payload, &labels, &categories, &floor)
            .map_err(|e| match e {
                EngineError::AccessDenied(msg) => ServiceError::Forbidden {
                    message: format!("403 Forbidden: Cedar Policy denies record mutation: {msg}"),
                    reasons: vec![msg],
                    diagnostics: Vec::new(),
                    policy: None,
                    action: None,
                    request: None,
                },
                other => ServiceError::BadRequest(other.to_string()),
            })?
    };

    let table = submitted.data.get("_table_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    validate_select_options(app_slug, &table, &submitted.data, state)?;
    validate_collaborators(app_slug, &table, &submitted.data, state)?;
    validate_long_text(app_slug, &table, &submitted.data, state)?;
    validate_and_normalize_durations_and_datetimes(app_slug, &table, &mut submitted.data, state)?;
    let attachments = validate_attachments(caller, app_slug, &table, None, &mut submitted.data, state)?;
    if !scope::allows_data(caller, app_slug, &table, &submitted.data, RowOp::Create, state) {
        return Err(outside_scope());
    }
    check_read_only(caller, app_slug, &table, &submitted.data, None, state)?;

    let (fields, _) = table_fields_lenient(app_slug, &table, state);
    let mut final_data = submitted.data;
    if let Some(map) = final_data.as_object_mut() {
        let actor_val = format_actor_value(&caller.eppn, origin.kind, origin.token_label.as_deref(), state);
        for f in &fields {
            if f.field_type == FieldType::CreatedBy || f.field_type == FieldType::LastModifiedBy {
                map.insert(f.name.clone(), actor_val.clone());
            }
        }
    }

    let record = DatasetRecord {
        id: submitted.id.to_string(),
        app_slug: app_slug.to_string(),
        data: final_data,
        ceds_mapping: submitted.ceds_mapping,
        is_ferpa_sensitive: submitted.is_ferpa_sensitive,
        created_at: Utc::now().to_rfc3339(),
        created_by: Some(caller.eppn.clone()),
        version: 1,
    };

    let ctx = write_ctx(&caller.eppn, origin, app_slug, &record.data, state);
    state
        .insert_record(&record, &ctx)
        .map_err(|e| match e {
            crate::repository::RepositoryError::ConstraintViolation { message, field, constraint } => {
                ServiceError::ConstraintViolation { message, field, constraint }
            }
            other => ServiceError::Internal(format!("Failed to store the record: {other}")),
        })?;
    attach_attachments(app_slug, &table, &record.id, &attachments, state)?;
    let notes = guarded.settle(app_slug, &table, &record.id, state);

    let mut record_val = record.data.clone();
    if let Some(map) = record_val.as_object_mut() {
        map.insert("id".to_string(), Value::String(record.id.clone()));
    }
    let mut applied_rule_ids = Vec::new();
    run_automations(
        state,
        app_slug,
        TriggerEvent::RecordCreated,
        &record_val,
        &Actor { identity: &identity, department: &caller.department },
        0,
        &mut applied_rule_ids,
    );

    // Reload the record in case automations updated it
    let final_record = fetch_record(caller, app_slug, &record.id, state).unwrap_or(record);
    tell_assigned(caller, app_slug, &table, &final_record.id, None, &final_record.data, state);

    crate::service::clients::note_usage(caller, state, 0, 0, 1);
    Ok((final_record, notes))
}

/// A field the caller cannot see or change keeps its stored value when the write leaves it out. A write that sends a
/// record back without a field it never saw must not blank that field.
fn keep_what_the_caller_cannot_touch(caller: &AuthUser, app_slug: &str, table: &str, stored: &Value, new_data: &mut Value, state: &SharedState) {
    let visibility = crate::service::scope::field_visibility_of(caller, app_slug, table, state);
    let Some(map) = new_data.as_object_mut() else { return };
    for denial in visibility.hidden.iter().chain(&visibility.read_only) {
        if let (false, Some(old)) = (map.contains_key(&denial.field), stored.get(&denial.field)) {
            map.insert(denial.field.clone(), old.clone());
        }
    }
}

/// Fields the caller may not change that a write sets. On create, any value counts. On update, a
/// value that differs from the stored one counts, so sending a record back unchanged is not a write.
fn check_read_only(caller: &AuthUser, app_slug: &str, table: &str, new_data: &Value, stored: Option<&Value>, state: &SharedState) -> Result<(), ServiceError> {
    let denied = crate::service::scope::field_visibility_of(caller, app_slug, table, state).read_only;
    let touched: Vec<&scaffoldry_core::access::Denial> = denied
        .iter()
        .filter(|d| {
            let new = new_data.get(&d.field).filter(|v| !v.is_null() && *v != "");
            match stored {
                None => new.is_some(),
                Some(old) => new != old.get(&d.field).filter(|v| !v.is_null() && *v != ""),
            }
        })
        .collect();
    let Some(first) = touched.first() else { return Ok(()) };
    let names: Vec<String> = touched.iter().map(|d| d.field.clone()).collect();
    Err(ServiceError::FieldReadOnly {
        message: format!("You cannot change {}.", names.iter().map(|n| format!("'{n}'")).collect::<Vec<_>>().join(", ")),
        fields: names,
        reason: first.reason.clone(),
        remedy: first.remedy.clone(),
    })
}

/// A copy of the manifest without the fields the caller may not see, so nothing tells them they exist.
pub fn without_hidden_fields(caller: &AuthUser, app_slug: &str, manifest: &mut AppManifest, state: &SharedState) {
    for table in &mut manifest.tables {
        let hidden = left_out_fields(caller, app_slug, &table.id, &table.fields, state);
        if hidden.is_empty() {
            continue;
        }
        table.fields.retain(|f| !hidden.contains(&f.name));
        for view in manifest.views.iter_mut().filter(|v| v.table_id.as_deref() == Some(table.id.as_str())) {
            view.fields.retain(|f| !hidden.contains(&f.name));
        }
    }
}

/// A write that would leave a record outside the person's own scope. It names no row and no rule.
fn outside_scope() -> ServiceError {
    ServiceError::forbidden("You cannot save a record that is outside the rows you have access to.")
}

pub fn list_records(
    caller: &AuthUser,
    app_slug: &str,
    state: &SharedState,
) -> Result<Vec<DatasetRecord>, ServiceError> {
    authorize_app(caller, app_slug, AppAction::Read, state)?;
    let rows = state.list_app_records(app_slug).map_err(ServiceError::Internal)?;
    let rows = scope::retain_readable(caller, app_slug, rows, state);
    let rows = redact_records(caller, app_slug, rows, state);
    crate::service::clients::note_usage(caller, state, 0, rows.len() as i64, 0);
    Ok(rows)
}

/// A record the caller asked to read. An outside app's panel counts it.
pub fn get_record(
    caller: &AuthUser,
    app_slug: &str,
    id: &str,
    state: &SharedState,
) -> Result<DatasetRecord, ServiceError> {
    let record = fetch_record(caller, app_slug, id, state)?;
    crate::service::clients::note_usage(caller, state, 0, 1, 0);
    Ok(record)
}

/// A record the caller may read, fetched for the server's own use, such as the answer to a save. It is not counted as a read.
pub fn fetch_record(
    caller: &AuthUser,
    app_slug: &str,
    id: &str,
    state: &SharedState,
) -> Result<DatasetRecord, ServiceError> {
    let allowed = authorize_app(caller, app_slug, AppAction::Read, state);
    if allowed.is_ok() {
        let found = state.find_record(app_slug, id).map_err(ServiceError::Internal)?;
        if let Some(record) = found {
            if scope::allows(caller, app_slug, &record, RowOp::Read, state) {
                return Ok(redact_records(caller, app_slug, vec![record], state).remove(0));
            }
            // A row share (data layer phase 10) reaches this one row, and shows only the fields it lists.
            if let Some(fields) = scope::share_cover(caller, app_slug, id, false, state) {
                return Ok(scope::through_share(redact_records(caller, app_slug, vec![record], state).remove(0), &fields));
            }
        }
    }
    // Workflows phase 4: an open task grant reaches this one record, and shows only the fields it lists.
    if let Some(grant) = crate::service::task_grants::open_grant(caller, app_slug, id, state) {
        if let Some(record) = state.find_record(app_slug, id).map_err(ServiceError::Internal)? {
            return Ok(crate::service::task_grants::through_grant(record, &grant));
        }
    }
    allowed?;
    Err(ServiceError::NotFound(format!("Record '{id}' not found")))
}

pub fn update_record(
    caller: &AuthUser,
    origin: &Origin,
    app_slug: &str,
    id: &str,
    payload: &Value,
    state: &SharedState,
) -> Result<DatasetRecord, ServiceError> {
    update_record_noted(caller, origin, app_slug, id, payload, state).map(|(record, _)| record)
}

/// `update_record`, with what the detectors said of the fields the write changed. A field it left as it was is not read.
pub fn update_record_noted(
    caller: &AuthUser,
    origin: &Origin,
    app_slug: &str,
    id: &str,
    payload: &Value,
    state: &SharedState,
) -> Result<(DatasetRecord, Vec<Value>), ServiceError> {
    // Workflows phase 4: a person without the right to write may still fill the fields an open task grant lists, on that
    // one record.
    // Data layer phase 10: a person whose own rights do not reach the row may still write the fields of a live row share that lets them write.
    let mut shared: Option<std::collections::BTreeSet<String>> = None;
    let task = match authorize_app(caller, app_slug, AppAction::WriteRecords, state).and_then(|()| crate::service::connections::ensure_writable(app_slug, state)) {
        Ok(()) => None,
        Err(e) => match crate::service::task_grants::open_grant(caller, app_slug, id, state) {
            Some(grant) if !grant.write_fields.is_empty() => Some(grant),
            _ => {
                // The share reaches the app only for a person who may read it, and never a connection that cannot be written.
                shared = authorize_app(caller, app_slug, AppAction::Read, state).ok().and_then(|()| crate::service::connections::ensure_writable(app_slug, state).ok()).and_then(|()| scope::share_cover(caller, app_slug, id, true, state));
                if shared.is_none() {
                    return Err(e);
                }
                None
            }
        },
    };

    // A save names the version it read. Without one there is nothing to check it against.
    let expected_version = match payload.get("version") {
        Some(v) => v
            .as_i64()
            .and_then(|n| i32::try_from(n).ok())
            .ok_or_else(|| version_required("version must be a whole number"))?,
        None => return Err(version_required("version is required: send the version you read")),
    };

    let found = state.find_record(app_slug, id).map_err(ServiceError::Internal)?;
    if let Some(r) = &found {
        if task.is_none() && shared.is_none() && !scope::allows(caller, app_slug, r, RowOp::Update, state) {
            shared = scope::share_cover(caller, app_slug, id, true, state);
        }
    }
    let current = found
        .filter(|r| task.is_some() || shared.is_some() || scope::allows(caller, app_slug, r, RowOp::Update, state))
        .ok_or_else(|| ServiceError::NotFound(format!("Record '{id}' not found")))?;

    let mut new_data = match payload.get("data") {
        Some(d) => d.clone(),
        None => {
            let mut rest = payload.clone();
            if let Some(map) = rest.as_object_mut() {
                map.remove("version");
            }
            rest
        }
    };
    // A write through a task grant names only the fields the grant lets the person fill. The rest of the record stays.
    if let Some(grant) = &task {
        let refused = crate::service::task_grants::unwritable(&new_data, grant);
        if !refused.is_empty() {
            return Err(ServiceError::forbidden(format!(
                "This task lets you fill {}. It does not let you change {}.",
                grant.write_fields.join(", "),
                refused.join(", ")
            )));
        }
        let mut merged = current.data.clone();
        if let (Some(m), Some(fill)) = (merged.as_object_mut(), new_data.as_object()) {
            for (k, v) in fill {
                m.insert(k.clone(), v.clone());
            }
        }
        new_data = merged;
    }
    // A write through a row share names only the fields the share lets the person write. The rest of the record stays.
    if let Some(fields) = &shared {
        let refused: Vec<&str> = new_data.as_object().map(|m| m.keys().map(String::as_str).filter(|k| *k != "_table_id" && !fields.contains(*k)).collect()).unwrap_or_default();
        if !refused.is_empty() {
            return Err(ServiceError::forbidden(format!(
                "This share lets you change {}. It does not let you change {}.",
                fields.iter().cloned().collect::<Vec<_>>().join(", "),
                refused.join(", ")
            )));
        }
        let mut merged = current.data.clone();
        if let (Some(m), Some(sent)) = (merged.as_object_mut(), new_data.as_object()) {
            for (k, v) in sent {
                m.insert(k.clone(), v.clone());
            }
        }
        new_data = merged;
    }
    if let (Some(tid), Some(map)) = (current.data.get("_table_id").cloned(), new_data.as_object_mut()) {
        map.entry("_table_id".to_string()).or_insert(tid);
    }
    // Who made a record through a guest form is the server's to say. A save by anyone keeps it as it was, so editing a guest's
    // record in the grid cannot cut the guest off from it, and nobody can hand a record to a guest.
    if let (Some(from), Some(map)) = (current.data.as_object(), new_data.as_object_mut()) {
        for key in GUEST_KEYS {
            match from.get(key) {
                Some(v) => map.insert(key.to_string(), v.clone()),
                None => map.remove(key),
            };
        }
    }

    let mut new_data = strip_lookups(app_slug, &new_data, state);
    let table = new_data.get("_table_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let (fields, _) = table_fields_lenient(app_slug, &table, state);
    for f in &fields {
        if f.field_type == scaffoldry_engine::FieldType::Formula {
            if let Some(ref expr) = f.formula_expression {
                if scaffoldry_engine::is_formula_volatile(expr)
                    && new_data.get(&f.name).is_none()
                {
                    if let Some(old_val) = current.data.get(&f.name) {
                        if let Some(map) = new_data.as_object_mut() {
                            map.insert(f.name.clone(), old_val.clone());
                        }
                    }
                }
            }
        }
    }

    apply_set_on_change(app_slug, &table, &current.data, &mut new_data, state);
    // A write that leaves `_tags` out keeps the row's tags. One that names them may add, and may remove only what the caller's role may.
    crate::service::row_labels::prepare_tags(caller, Some(&current.data), &mut new_data, state)?;
    validate_known_fields_and_types(app_slug, &table, &new_data, state)?;
    validate_record_constraints(caller, app_slug, &table, &new_data, &[], state)?;
    validate_select_options(app_slug, &table, &new_data, state)?;
    validate_collaborators(app_slug, &table, &new_data, state)?;
    validate_long_text(app_slug, &table, &new_data, state)?;
    validate_and_normalize_durations_and_datetimes(app_slug, &table, &mut new_data, state)?;
    let attachments = validate_attachments(caller, app_slug, &table, Some(id), &mut new_data, state)?;
    // The person's own row and column rules apply to their own writes. A task grant's write was held to its fields above.
    // A row share writes the one row it names. The row stays where it was, in every field the share does not list, so the person's own rows
    // and gate are not asked again.
    if task.is_none() {
        if shared.is_none() && !scope::allows_data(caller, app_slug, &table, &new_data, RowOp::Update, state) {
            return Err(outside_scope());
        }
        keep_what_the_caller_cannot_touch(caller, app_slug, &table, &current.data, &mut new_data, state);
    }
    keep_retired_values(app_slug, &table, &current.data, &mut new_data, state);
    if task.is_none() {
        check_read_only(caller, app_slug, &table, &new_data, Some(&current.data), state)?;
    }
    validate_links(caller, app_slug, Some(id), Some(&current.data), &new_data, state)?;
    let guarded = guard_content(app_slug, &table, &new_data, Some(&current.data), state)?;

    let (fields, _) = table_fields_lenient(app_slug, &table, state);
    let mut final_new_data = new_data;
    if let Some(map) = final_new_data.as_object_mut() {
        let actor_val = format_actor_value(&caller.eppn, origin.kind, origin.token_label.as_deref(), state);
        for f in &fields {
            if f.field_type == FieldType::CreatedBy {
                if let Some(old_val) = current.data.get(&f.name) {
                    map.insert(f.name.clone(), old_val.clone());
                }
            } else if f.field_type == FieldType::LastModifiedBy {
                map.insert(f.name.clone(), actor_val.clone());
            }
        }
    }
    let new_data = final_new_data;

    let mut ctx = write_ctx(&caller.eppn, origin, app_slug, &new_data, state);
    if let Some(grant) = &task {
        // The history of a write through a task names the flow and the step.
        ctx.token_label = Some(crate::service::task_grants::label(state, grant));
    }
    let (outcome, saved) = state
        .save_record_checked(app_slug, id, &new_data, expected_version, &ctx)
        .map_err(|e| match e {
            crate::repository::RepositoryError::ConstraintViolation { message, field, constraint } => {
                ServiceError::ConstraintViolation { message, field, constraint }
            }
            other => ServiceError::Internal(other.to_string()),
        })?;
    let updated_rec = match (outcome, saved) {
        (crate::repository::RecordWrite::Saved(_), Some(rec)) => rec,
        (crate::repository::RecordWrite::Conflict(version), _) => {
            return Err(ServiceError::StaleVersion {
                message: "Someone else saved this record first. Reload it and try again.".to_string(),
                version,
            })
        }
        _ => return Err(ServiceError::NotFound(format!("Record '{id}' not found"))),
    };
    attach_attachments(app_slug, &table, id, &attachments, state)?;
    let notes = guarded.settle(app_slug, &table, id, state);
    // A row that now carries a protected label is flagged for Cedar (data layer phase 3).
    crate::service::row_labels::flag_after_update(app_slug, &table, id, &updated_rec.data, current.is_ferpa_sensitive, state);

    let affiliation = match caller.affiliation.to_lowercase().as_str() {
        "faculty" => EduPersonAffiliation::Faculty,
        "student" => EduPersonAffiliation::Student,
        "staff" => EduPersonAffiliation::Staff,
        "employee" => EduPersonAffiliation::Employee,
        _ => EduPersonAffiliation::Member,
    };
    let realm = caller
        .eppn
        .split('@')
        .nth(1)
        .unwrap_or("university.edu")
        .to_string();
    let identity = EduPersonIdentity {
        eppn: caller.eppn.clone(),
        realm,
        affiliations: vec![affiliation],
    };

    let mut record_val = updated_rec.data.clone();
    if let Some(map) = record_val.as_object_mut() {
        map.insert("id".to_string(), Value::String(updated_rec.id.clone()));
    }
    let mut applied_rule_ids = Vec::new();
    run_automations(
        state,
        app_slug,
        TriggerEvent::RecordUpdated,
        &record_val,
        &Actor { identity: &identity, department: &caller.department },
        0,
        &mut applied_rule_ids,
    );

    // A guest who made this record is told, by mail with no value in it, when its status changes (guests phase 3).
    crate::service::guest_forms::on_saved(app_slug, &current, &updated_rec, state);
    let final_rec = fetch_record(caller, app_slug, id, state).unwrap_or(updated_rec);
    tell_assigned(caller, app_slug, &table, id, Some(&current.data), &final_rec.data, state);
    crate::service::clients::note_usage(caller, state, 0, 0, 1);
    Ok((final_rec, notes))
}

pub fn delete_record(
    caller: &AuthUser,
    origin: &Origin,
    app_slug: &str,
    id: &str,
    state: &SharedState,
) -> Result<(), ServiceError> {
    authorize_app(caller, app_slug, AppAction::WriteRecords, state)?;
    crate::service::connections::ensure_writable(app_slug, state)?;
    let current = state
        .find_record(app_slug, id)
        .map_err(ServiceError::Internal)?
        .ok_or_else(|| ServiceError::NotFound(format!("Record '{id}' not found")))?;
    if !scope::allows(caller, app_slug, &current, RowOp::Delete, state) {
        return Err(ServiceError::NotFound(format!("Record '{id}' not found")));
    }
    check_not_restricted(app_slug, &current, state)?;
    let ctx = write_ctx(&caller.eppn, origin, app_slug, &current.data, state);
    if state.remove_record(app_slug, id, &ctx).map_err(ServiceError::Internal)? {
        crate::service::clients::note_usage(caller, state, 0, 0, 1);
        Ok(())
    } else {
        Err(ServiceError::NotFound(format!("Record '{id}' not found")))
    }
}

/// Deletes a record, but only at the version the caller read.
pub fn delete_record_checked(
    caller: &AuthUser,
    origin: &Origin,
    app_slug: &str,
    id: &str,
    version: i32,
    state: &SharedState,
) -> Result<(), ServiceError> {
    use crate::repository::RecordWrite;
    authorize_app(caller, app_slug, AppAction::WriteRecords, state)?;
    crate::service::connections::ensure_writable(app_slug, state)?;
    let current = state
        .find_record(app_slug, id)
        .map_err(ServiceError::Internal)?
        .ok_or_else(|| ServiceError::NotFound(format!("Record '{id}' not found")))?;
    if !scope::allows(caller, app_slug, &current, RowOp::Delete, state) {
        return Err(ServiceError::NotFound(format!("Record '{id}' not found")));
    }
    check_not_restricted(app_slug, &current, state)?;
    let ctx = write_ctx(&caller.eppn, origin, app_slug, &current.data, state);
    match state.remove_record_checked(app_slug, id, version, &ctx).map_err(ServiceError::Internal)? {
        RecordWrite::Saved(_) => {
            crate::service::clients::note_usage(caller, state, 0, 0, 1);
            Ok(())
        }
        RecordWrite::Conflict(current) => Err(ServiceError::StaleVersion {
            message: "Someone else saved this record first. Reload it and try again.".to_string(),
            version: current,
        }),
        RecordWrite::Missing => Err(ServiceError::NotFound(format!("Record '{id}' not found"))),
    }
}

// ---------------------------------------------------------------------------------------------
// Reading a page. The route and the tool both come here.
// ---------------------------------------------------------------------------------------------

pub const UNINDEXED_ROW_LIMIT: i64 = 10_000;
pub const TOO_LARGE: &str = "This table is too large to filter or sort on a field that is not indexed.";

#[derive(Clone)]
pub struct SortSpec {
    pub field_name: String,
    pub descending: bool,
}

pub struct PageQuery {
    pub table_id: String,
    pub filter: Option<CompoundFilter>,
    pub sort: Option<SortSpec>,
    pub limit: usize,
    pub cursor: Option<String>,
    /// Stop short of this many bytes of rows, and say where to continue.
    pub max_bytes: Option<usize>,
    /// True makes a table the manifest does not name a `NotFound`.
    pub must_exist: bool,
    /// Full-text search string.
    pub search: Option<String>,
}

/// Says in a page's response which fields are being calculated again and how far along they are:
/// `field_states: { "status": "calculating" }` and `field_progress: { "status": 63 }`. A page with
/// nothing calculating has neither key.
pub fn add_field_states(body: &mut Value, calculating: &[(String, i64)]) {
    if calculating.is_empty() {
        return;
    }
    body["field_states"] = Value::Object(calculating.iter().map(|(f, _)| (f.clone(), Value::String("calculating".to_string()))).collect());
    body["field_progress"] = Value::Object(calculating.iter().map(|(f, p)| (f.clone(), Value::from(*p))).collect());
}

pub struct RecordPage {
    /// Fields of the table that are being calculated again, each with the percent done.
    pub calculating: Vec<(String, i64)>,
    pub records: Vec<DatasetRecord>,
    pub next_cursor: Option<String>,
}

/// A page cursor is the last row's `(created_at, id)`, and its sort value when sorted. It is
/// opaque to the caller.
pub fn encode_cursor(row: &DatasetRecord, sort_field: Option<&str>) -> String {
    let key = sort_field.map(|field| row.data.get(field).cloned().unwrap_or(Value::Null));
    encode_cursor_key(row, key)
}

fn encode_cursor_key(row: &DatasetRecord, key: Option<Value>) -> String {
    use base64::Engine;
    let mut body = serde_json::json!({ "created_at": row.created_at, "id": row.id });
    if let Some(key) = key {
        body["key"] = key;
    }
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(body.to_string())
}

pub fn decode_cursor(cursor: &str) -> Result<crate::repository::RecordCursor, ServiceError> {
    use base64::Engine;
    let bad = || ServiceError::BadRequest("cursor is not one this server issued".to_string());
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(cursor).map_err(|_| bad())?;
    let body: Value = serde_json::from_slice(&bytes).map_err(|_| bad())?;
    let created_at = body.get("created_at").and_then(|v| v.as_str()).ok_or_else(bad)?;
    let id = body.get("id").and_then(|v| v.as_str()).ok_or_else(bad)?;
    // The timestamp is compared as a timestamp in SQL, so refuse anything that is not one.
    if created_at.len() > 40 || !created_at.chars().all(|c| c.is_ascii_digit() || " :-.+TZ".contains(c)) {
        return Err(bad());
    }
    Ok(crate::repository::RecordCursor { created_at: created_at.to_string(), id: id.to_string(), key: body.get("key").cloned() })
}

/// The fields of a table, and the table id the rows carry. An app with no tables is one untabled
/// table whose rows carry no table id.
fn table_fields(app_slug: &str, table_id: &str, must_exist: bool, state: &SharedState) -> Result<(Vec<FieldSpec>, String), ServiceError> {
    let engine = state.engine.read().map_err(|e| ServiceError::Internal(e.to_string()))?;
    let manifest = engine
        .resolve_by_slug(app_slug)
        .ok_or_else(|| ServiceError::NotFound(format!("App '{app_slug}' not found")))?;
    if manifest.tables.is_empty() {
        let mut fields: Vec<FieldSpec> = Vec::new();
        for f in manifest.views.iter().flat_map(|v| v.fields.iter()) {
            if !fields.iter().any(|x| x.name == f.name) {
                fields.push(f.clone());
            }
        }
        // A tool asks for the one untabled table. A route asks for the table id in its path.
        return Ok((fields, if must_exist { String::new() } else { table_id.to_string() }));
    }
    match manifest.tables.iter().find(|t| t.id == table_id || t.slug == table_id) {
        Some(table) => Ok((table.fields.clone(), table.id.clone())),
        None if must_exist => Err(ServiceError::NotFound(format!("Table '{table_id}' not found"))),
        // A route may ask for a table the manifest does not name. It has no fields to filter on.
        None => Ok((Vec::new(), table_id.to_string())),
    }
}

fn is_viewer(caller: &AuthUser, app_slug: &str, state: &SharedState) -> bool {
    let workspace = state
        .engine
        .read()
        .ok()
        .and_then(|e| e.resolve_by_slug(app_slug).and_then(|m| m.workspace_id.clone()));
    let Some(workspace) = workspace else { return false };
    matches!(
        crate::service::members::member_role_in_app(caller, &workspace, app_slug, state),
        Some(crate::service::members::Role::Viewer | crate::service::members::Role::Commenter)
    )
}

/// The fields a caller may not read in one table. Only a workspace viewer is held back, and the
/// effective flag decides what is sensitive, so a label counts.
pub(crate) fn hidden_fields_for(caller: &AuthUser, app_slug: &str, table: &str, fields: &[FieldSpec], state: &SharedState) -> Vec<String> {
    hidden_fields(caller, app_slug, table, fields, state)
}

/// The names of a table's retired fields (lifecycle phase 2). Their values stay in the records and are never served.
pub(crate) fn retired_field_names(app_slug: &str, table_id: &str, state: &SharedState) -> Vec<String> {
    let Ok(engine) = state.engine.read() else { return Vec::new() };
    engine
        .resolve_by_slug(app_slug)
        .and_then(|m| m.tables.iter().find(|t| t.id == table_id || t.slug == table_id))
        .map(|t| t.retired_fields.iter().map(|f| f.name.clone()).collect())
        .unwrap_or_default()
}

/// A write sends the fields it can see. A retired field is not one of them, so its stored value is put back and kept.
fn keep_retired_values(app_slug: &str, table: &str, stored: &Value, new_data: &mut Value, state: &SharedState) {
    let Some(map) = new_data.as_object_mut() else { return };
    for name in retired_field_names(app_slug, table, state) {
        if let Some(old) = stored.get(&name) {
            map.insert(name, old.clone());
        }
    }
}

/// The fields of a table, or none when the app or table is unknown. For readers that must not fail.
pub(crate) fn table_fields_lenient(app_slug: &str, table_id: &str, state: &SharedState) -> (Vec<FieldSpec>, String) {
    table_fields(app_slug, table_id, false, state).unwrap_or_else(|_| (Vec::new(), table_id.to_string()))
}

/// The fields of a table that follow from others. A history row does not record them.
pub(crate) fn computed_fields(app_slug: &str, table_id: &str, state: &SharedState) -> Vec<String> {
    let (fields, _) = table_fields_lenient(app_slug, table_id, state);
    fields
        .into_iter()
        .filter(|f| f.field_type.is_computed())
        .map(|f| f.name)
        .collect()
}

/// The indexed fields of a table. A write keeps their index rows current.
pub(crate) fn indexed_fields_of(app_slug: &str, table_id: &str, state: &SharedState) -> Vec<FieldSpec> {
    let (fields, table) = table_fields_lenient(app_slug, table_id, state);
    let names = indexed_names(app_slug, &table, state);
    fields.into_iter().filter(|f| names.contains(&f.name)).collect()
}

/// The `Link` fields of a table, each with the field that mirrors it on the other table. Every write
/// keeps their `record_links` rows current and mirrors the two-way ones.
pub(crate) fn link_specs_of(app_slug: &str, table_id: &str, state: &SharedState) -> Vec<crate::repository_links::LinkSpec> {
    let Ok(engine) = state.engine.read() else { return Vec::new() };
    let Some(manifest) = engine.resolve_by_slug(app_slug) else { return Vec::new() };
    crate::repository_links::link_specs_in(manifest, table_id)
}

/// The link fields, on any table of the app, that refuse the delete of a record of `table_id` while
/// records link to it. Each is `(field, name of the table that holds it)`.
fn restricting_fields(app_slug: &str, table_id: &str, state: &SharedState) -> Vec<(String, String, String)> {
    use scaffoldry_engine::{FieldType, HostRouter, LinkOnDelete};
    let Ok(engine) = state.engine.read() else { return Vec::new() };
    let Some(manifest) = engine.resolve_by_slug(app_slug) else { return Vec::new() };
    let target_name = manifest.tables.iter().find(|t| t.id == table_id).map(|t| t.name.clone()).unwrap_or_default();
    manifest
        .tables
        .iter()
        .flat_map(|t| t.fields.iter().map(move |f| (t, f)))
        .filter(|(_, f)| f.field_type == FieldType::Link && f.link_on_delete == LinkOnDelete::Restrict && f.link_target_table.as_deref() == Some(table_id))
        .map(|(t, f)| (f.name.clone(), t.name.clone(), target_name.clone()))
        .collect()
}

fn singular(name: &str) -> String {
    let n = name.to_lowercase();
    if let Some(stem) = n.strip_suffix("ies") {
        format!("{stem}y")
    } else if n.ends_with('s') && !n.ends_with("ss") {
        n[..n.len() - 1].to_string()
    } else {
        n
    }
}

/// Refuses the delete of a record that records still link to through a `Restrict` field.
fn check_not_restricted(app_slug: &str, record: &DatasetRecord, state: &SharedState) -> Result<(), ServiceError> {
    let table = record.data.get("_table_id").and_then(Value::as_str).unwrap_or("");
    for (field, holder, target) in restricting_fields(app_slug, table, state) {
        let n = state.count_links_to(app_slug, &record.id, std::slice::from_ref(&field)).map_err(ServiceError::Internal)?;
        if n > 0 {
            let who = if n == 1 { singular(&holder) } else { holder.to_lowercase() };
            let verb = if n == 1 { "still links" } else { "still link" };
            return Err(ServiceError::ConstraintViolated(format!("{n} {who} {verb} to this {}.", singular(&target))));
        }
    }
    Ok(())
}

/// Every `Rollup` and `Count` of the app, with what a write needs to recompute it.
pub(crate) fn computed_specs_of(app_slug: &str, state: &SharedState) -> Vec<crate::repository_links::ComputedSpec> {
    use scaffoldry_engine::{FieldType, HostRouter};
    let Ok(engine) = state.engine.read() else { return Vec::new() };
    let Some(manifest) = engine.resolve_by_slug(app_slug) else { return Vec::new() };
    let mut out = Vec::new();
    for table in &manifest.tables {
        let indexed = scaffoldry_engine::indexed_fields(manifest, &table.id);
        for f in &table.fields {
            let (true, Some(via)) = (matches!(f.field_type, FieldType::Rollup | FieldType::Count), f.computed_via.clone()) else { continue };
            out.push(crate::repository_links::ComputedSpec {
                owner_table: table.id.clone(),
                field: f.name.clone(),
                via,
                count: f.field_type == FieldType::Count,
                function: f.rollup_function.clone().unwrap_or_else(|| "sum".to_string()),
                target: f.target_display_field.clone(),
                indexed: indexed.contains(&f.name),
            });
        }
    }
    out
}

/// `(field, expression)` pairs: the formulas stored at write time, and the formulas added at read time.
pub(crate) type FormulaSplit = (Vec<(String, String)>, Vec<(String, String)>);

/// The formulas of a table, split by when they are computed. A formula that names a lookup field is
/// computed when a page is read, because the lookup is. Every other formula is stored when its
/// record is written. Each list holds `(field, expression)` in field order.
pub(crate) fn formula_specs_of(app_slug: &str, table_id: &str, state: &SharedState) -> FormulaSplit {
    use scaffoldry_engine::FieldType;
    let (fields, _) = table_fields_lenient(app_slug, table_id, state);
    let lookups: Vec<&str> = fields.iter().filter(|f| f.field_type == FieldType::Lookup).map(|f| f.name.as_str()).collect();
    let (mut at_write, mut at_read) = (Vec::new(), Vec::new());
    for f in fields.iter().filter(|f| f.field_type == FieldType::Formula) {
        let Some(expression) = f.formula_expression.clone() else { continue };
        let refs = scaffoldry_engine::formula_field_refs(&expression).unwrap_or_default();
        if refs.iter().any(|r| lookups.contains(&r.as_str())) {
            at_read.push((f.name.clone(), expression));
        } else {
            at_write.push((f.name.clone(), expression));
        }
    }
    // Each runs after everything it reads, whatever order the fields were declared in.
    let order = calc_order(app_slug, table_id, state);
    let rank = |name: &str| order.iter().position(|x| x == name).unwrap_or(usize::MAX);
    at_write.sort_by_key(|(name, _)| rank(name));
    at_read.sort_by_key(|(name, _)| rank(name));
    (at_write, at_read)
}

/// The fields of a table in the order they must be computed. Empty when the app is unknown or has a cycle,
/// which the manifest validator refuses before an app is stored.
fn calc_order(app_slug: &str, table_id: &str, state: &SharedState) -> Vec<String> {
    let Ok(engine) = state.engine.read() else { return Vec::new() };
    let Some(manifest) = engine.resolve_by_slug(app_slug) else { return Vec::new() };
    scaffoldry_engine::graph::build_graph(manifest).map(|g| g.order(table_id)).unwrap_or_default()
}

/// What every table of the app needs when one of its records is recomputed because another changed.
pub(crate) fn calc_tables_of(app_slug: &str, state: &SharedState) -> std::sync::Arc<std::collections::HashMap<String, crate::repository_links::TableCalc>> {
    use scaffoldry_engine::HostRouter;
    let ids: Vec<String> = state
        .engine
        .read()
        .ok()
        .and_then(|e| e.resolve_by_slug(app_slug).map(|m| m.tables.iter().map(|t| t.id.clone()).collect()))
        .unwrap_or_default();
    let tables = ids
        .into_iter()
        .map(|id| {
            let calc = crate::repository_links::TableCalc { formulas: formula_specs_of(app_slug, &id, state).0, index_fields: indexed_fields_of(app_slug, &id, state) };
            (id, calc)
        })
        .collect();
    std::sync::Arc::new(tables)
}

/// A lookup is never stored: it is added to the rows of a page when they are read. A value a caller sends
/// under a lookup field's name is dropped.
fn strip_lookups(app_slug: &str, data: &Value, state: &SharedState) -> Value {
    let table = data.get("_table_id").and_then(Value::as_str).unwrap_or("");
    let (fields, _) = table_fields_lenient(app_slug, table, state);
    let mut out = data.clone();
    if let Some(map) = out.as_object_mut() {
        for f in fields.iter().filter(|f| f.field_type == scaffoldry_engine::FieldType::Lookup) {
            map.remove(&f.name);
        }
        for (name, _) in formula_specs_of(app_slug, table, state).1 {
            map.remove(&name);
        }
    }
    out
}

/// Adds the lookup values to the rows of a page. One statement for each lookup field, however many
/// rows the page has. A value the reader may not see is not added.
fn fill_lookups(caller: &AuthUser, app_slug: &str, rows: &mut [DatasetRecord], state: &SharedState) {
    use scaffoldry_engine::FieldType;
    let repo = &state.repository;
    let mut by_table: std::collections::BTreeMap<String, Vec<usize>> = std::collections::BTreeMap::new();
    for (i, r) in rows.iter().enumerate() {
        by_table.entry(r.data.get("_table_id").and_then(Value::as_str).unwrap_or("").to_string()).or_default().push(i);
    }
    for (table, positions) in by_table {
        let (fields, _) = table_fields_lenient(app_slug, &table, state);
        for f in fields.iter().filter(|f| f.field_type == FieldType::Lookup) {
            let (Some(via), Some(target)) = (f.computed_via.as_deref(), f.target_display_field.as_deref()) else { continue };
            let Some(via_field) = fields.iter().find(|x| x.name == via) else { continue };
            let Some(target_table) = via_field.link_target_table.clone() else { continue };
            // A lookup through a link to a dataset reads the dataset, under the dataset's rules: the reader must be
            // able to read it, and a field hidden from them there is not shown here.
            let home = via_field.link_target_app.as_deref().unwrap_or(app_slug);
            if home != app_slug && authorize_app(caller, home, AppAction::Read, state).is_err() {
                continue;
            }
            let (target_fields, canonical) = table_fields_lenient(home, &target_table, state);
            if hidden_fields(caller, home, &canonical, &target_fields, state).iter().any(|h| h == target) {
                continue;
            }
            let owners: Vec<String> = positions.iter().map(|i| rows[*i].id.clone()).collect();
            let Ok(found) = repo.lookup_values(&owners, via, target) else { continue };
            let mut by_owner: std::collections::HashMap<String, Vec<Value>> = std::collections::HashMap::new();
            for (owner, value) in found {
                if !value.is_null() {
                    by_owner.entry(owner).or_default().push(value);
                }
            }
            for i in &positions {
                let Some(mut values) = by_owner.remove(&rows[*i].id) else { continue };
                let shown = if values.len() == 1 { values.remove(0) } else { Value::Array(values) };
                if let Some(map) = rows[*i].data.as_object_mut() {
                    map.insert(f.name.clone(), shown);
                }
            }
        }
        // A formula over a lookup is added now that the lookups are in the rows.
        for (name, expression) in formula_specs_of(app_slug, &table, state).1 {
            for i in &positions {
                let value = scaffoldry_engine::evaluate_formula(&expression, &rows[*i].data);
                if let (false, Some(map)) = (value.is_null(), rows[*i].data.as_object_mut()) {
                    map.insert(name.clone(), value);
                }
            }
        }
    }
}

/// The names of a table's indexed fields: marked, used by a view, or joined on.
fn indexed_names(app_slug: &str, table_id: &str, state: &SharedState) -> std::collections::BTreeSet<String> {
    let Ok(engine) = state.engine.read() else { return Default::default() };
    let mut names = engine.resolve_by_slug(app_slug).map(|m| scaffoldry_engine::indexed_fields(m, table_id)).unwrap_or_default();
    drop(engine);
    // A field a row rule reads is indexed, so the rule compiles to the index.
    names.extend(crate::service::scope::rule_fields(app_slug, table_id, state));
    names
}

/// The names of a table's fields that are effective-sensitive: marked in the manifest, or made so by a
/// label or a category. The disclosure log writes an entry only when a release includes one.
pub(crate) fn sensitive_fields_of(app_slug: &str, table: &str, state: &SharedState) -> Vec<String> {
    let Ok((fields, canonical)) = table_fields(app_slug, table, false, state) else { return Vec::new() };
    let categories = state.sensitivity_categories();
    let labels = state.labels.read().unwrap_or_else(|p| p.into_inner());
    fields
        .iter()
        .filter(|f| {
            let label = labels.get(&(app_slug.to_string(), canonical.clone(), f.name.clone()));
            scaffoldry_engine::effective_sensitivity(f, label, &categories).protected
        })
        .map(|f| f.name.clone())
        .collect()
}

fn hidden_fields(caller: &AuthUser, app_slug: &str, table: &str, fields: &[FieldSpec], state: &SharedState) -> Vec<String> {
    hidden_fields_on(caller, app_slug, table, fields, None, state)
}

/// The fields a caller may not read in full in one table, and what they see of each: `Hide` leaves the field out, any
/// other mask replaces its value. The app's column rules withhold a field from any member they name. A protected field
/// is withheld unless every grant that contributes rows clears it, and then it is shown as the field's mask, or its
/// category's default. A field two rules withhold is shown as whichever shows less. `page` is the unit of each row shown in
/// each hierarchy, or `None` for every row the caller reaches, which is what a filter or a sort works on. The effective
/// flag decides what is protected, so a label counts.
fn withheld_on(caller: &AuthUser, app_slug: &str, table: &str, fields: &[FieldSpec], page: Option<&[std::collections::BTreeMap<String, uuid::Uuid>]>, state: &SharedState) -> std::collections::BTreeMap<String, scaffoldry_core::mask::Mask> {
    use scaffoldry_core::mask::Mask;
    let visibility = crate::service::scope::field_visibility_of(caller, app_slug, table, state);
    let mut out: std::collections::BTreeMap<String, Mask> = std::collections::BTreeMap::new();
    let mut add = |name: String, mask: Mask| {
        let kept = out.get(&name).map_or(mask, |m| m.stronger(mask));
        out.insert(name, kept);
    };
    for name in visibility.hidden_names() {
        add(name, Mask::Hide);
    }
    for (name, mask) in visibility.masked_names() {
        add(name, mask);
    }
    let protected: Vec<(String, Mask)> = {
        let categories = state.sensitivity_categories();
        let labels = state.labels.read().unwrap_or_else(|p| p.into_inner());
        fields
            .iter()
            .filter(|f| scaffoldry_engine::effective_sensitivity(f, labels.get(&(app_slug.to_string(), table.to_string(), f.name.clone())), &categories).protected)
            .map(|f| (f.name.clone(), scaffoldry_engine::effective_mask(f, &categories)))
            .collect()
    };
    // A shared link never carries a protected field, whoever opens it: it is left out, not masked.
    if !protected.is_empty() && caller.shared_link.is_some() {
        for (name, _) in protected {
            add(name, Mask::Hide);
        }
    } else if !protected.is_empty() && protected_withheld(caller, app_slug, table, page, state) {
        for (name, mask) in protected {
            add(name, mask);
        }
    }
    out
}

/// Every field the caller may not read in full: the ones left out and the ones shown as a mask. A filter, a sort, a search
/// or a total on any of them is refused, so a mask cannot leak order or a sum.
fn hidden_fields_on(caller: &AuthUser, app_slug: &str, table: &str, fields: &[FieldSpec], page: Option<&[std::collections::BTreeMap<String, uuid::Uuid>]>, state: &SharedState) -> Vec<String> {
    withheld_on(caller, app_slug, table, fields, page, state).into_keys().collect()
}

/// The fields the caller does not see at all. A masked field is still in the schema, with its mask.
fn left_out_fields(caller: &AuthUser, app_slug: &str, table: &str, fields: &[FieldSpec], state: &SharedState) -> Vec<String> {
    withheld_on(caller, app_slug, table, fields, None, state).into_iter().filter(|(_, m)| m.is_hide()).map(|(n, _)| n).collect()
}

/// What an export may carry for one caller: the fields left out, the masks to apply, and the fields that count as released
/// to the disclosure log. A masked field is not a disclosure of its value.
pub struct ExportLimits {
    pub disallowed: Vec<String>,
    pub masks: Value,
    pub sensitive: Vec<String>,
}

pub fn export_limits(caller: &AuthUser, app_slug: &str, table: &str, fields: &[FieldSpec], state: &SharedState) -> ExportLimits {
    let withheld = withheld_on(caller, app_slug, table, fields, None, state);
    let masks: serde_json::Map<String, Value> = withheld.iter().filter(|(_, m)| !m.is_hide()).map(|(n, m)| (n.clone(), serde_json::to_value(m).unwrap_or(Value::Null))).collect();
    ExportLimits {
        disallowed: withheld.iter().filter(|(_, m)| m.is_hide()).map(|(n, _)| n.clone()).collect(),
        masks: Value::Object(masks),
        sensitive: sensitive_fields_of(app_slug, table, state).into_iter().filter(|f| !withheld.contains_key(f)).collect(),
    }
}

/// What the caller sees of each field they may not read in full, for a response that is not a page of records.
pub(crate) fn withheld_for(caller: &AuthUser, app_slug: &str, table: &str, fields: &[FieldSpec], state: &SharedState) -> std::collections::BTreeMap<String, scaffoldry_core::mask::Mask> {
    withheld_on(caller, app_slug, table, fields, None, state)
}

/// Whether the caller's grants withhold protected fields. A Platform Admin is never held back. A person with no grant
/// that reaches the table is not held back here, as before. For anyone else, a field is shown only if every grant that
/// contributes rows clears it: on the rows of `page`, or on everything reached when there is no page.
fn protected_withheld(caller: &AuthUser, app_slug: &str, table: &str, page: Option<&[std::collections::BTreeMap<String, uuid::Uuid>]>, state: &SharedState) -> bool {
    use scaffoldry_core::reach::{page_clears, PROTECTED_RANK};
    if caller.affiliation == "central_admin" {
        return false;
    }
    let workspace = state.engine.read().ok().and_then(|e| e.resolve_by_slug(app_slug).and_then(|m| m.workspace_id.clone()));
    let Some(workspace) = workspace else { return false };
    let Some(parts) = crate::service::members::contributions_to(&caller.eppn, &workspace, app_slug, table, state) else {
        return is_viewer(caller, app_slug, state);
    };
    match page {
        _ if parts.is_empty() => false,
        None => parts.iter().any(|c| c.clearance < PROTECTED_RANK),
        Some(rows) => !page_clears(&parts, rows, PROTECTED_RANK),
    }
}

/// The unit of each row in each hierarchy that places the rows of the table, read from the rows themselves.
fn units_of_rows(app_slug: &str, table: &str, rows: &[&DatasetRecord], state: &SharedState) -> Vec<std::collections::BTreeMap<String, uuid::Uuid>> {
    let place = crate::service::scope::row_place_of(app_slug, table, state);
    rows.iter()
        .map(|r| place.iter().filter_map(|(h, field)| r.data.get(field).and_then(Value::as_str).and_then(|u| uuid::Uuid::parse_str(u).ok()).map(|u| (h.clone(), u))).collect())
        .collect()
}

/// Removes, from each row, the fields the caller may not read. Rows of the same table are judged together, because a
/// field is shown only if every grant that contributes one of these rows clears it.
pub fn redact_records(caller: &AuthUser, app_slug: &str, mut rows: Vec<DatasetRecord>, state: &SharedState) -> Vec<DatasetRecord> {
    let mut by_table: std::collections::HashMap<String, Vec<usize>> = std::collections::HashMap::new();
    for (i, row) in rows.iter().enumerate() {
        by_table.entry(row.data.get("_table_id").and_then(|v| v.as_str()).unwrap_or("").to_string()).or_default().push(i);
    }
    for (table, indices) in by_table {
        // A table whose stored flags have not caught up with its labels is protected, whatever its rows say (bulk writes phase 3).
        // This comes first, so a table that cannot be read any further is still marked.
        if state.repository.flags_pending(app_slug, &table) {
            for i in &indices {
                rows[*i].is_ferpa_sensitive = true;
            }
        }
        let Ok((fields, canonical)) = table_fields(app_slug, &table, false, state) else { continue };
        let page = units_of_rows(app_slug, &canonical, &indices.iter().map(|i| &rows[*i]).collect::<Vec<_>>(), state);
        let withheld = withheld_on(caller, app_slug, &canonical, &fields, Some(&page), state);
        let retired = retired_field_names(app_slug, &canonical, state);
        // A read that returns a protected field in full leaves one receipt for the call, not one for each row. A field shown
        // as a mask is not in full.
        let protected: Vec<String> = {
            let categories = state.sensitivity_categories();
            let labels = state.labels.read().unwrap_or_else(|p| p.into_inner());
            fields
                .iter()
                .filter(|f| scaffoldry_engine::effective_sensitivity(f, labels.get(&(app_slug.to_string(), canonical.clone(), f.name.clone())), &categories).protected)
                .map(|f| f.name.clone())
                .filter(|n| !withheld.contains_key(n))
                .collect()
        };
        if !protected.is_empty() && indices.iter().any(|i| protected.iter().any(|n| rows[*i].data.get(n).is_some_and(|v| !v.is_null()))) {
            crate::service::receipts::record_protected_read(state, caller, crate::service::preview::stored_slug(app_slug), &canonical);
        }
        for i in indices {
            if let Some(map) = rows[i].data.as_object_mut() {
                for (name, mask) in &withheld {
                    // The one place a value is replaced by its mask. A field with no value stays without one.
                    match map.get(name) {
                        Some(value) if !mask.is_hide() => {
                            let shown = scaffoldry_core::mask::mask(value, *mask);
                            map.insert(name.clone(), shown);
                        }
                        _ => {
                            map.remove(name);
                        }
                    }
                }
                // A retired field is hidden from everyone. Its value stays in the stored record.
                for name in &retired {
                    map.remove(name);
                }
                // A preview shows the proposed table: a field the proposal removes is not there.
                if crate::service::preview::is_preview(app_slug) {
                    map.retain(|key, _| key.starts_with('_') || fields.iter().any(|f| f.name == *key));
                }
            }
        }
    }
    rows
}

/// A filter ready to run, with each relative date resolved to a range in the institution's zone at
/// this moment. A filter with no clause is no filter.
pub fn prepared_filter(filter: Option<&CompoundFilter>, state: &SharedState) -> Result<Option<CompoundFilter>, ServiceError> {
    let Some(f) = filter else { return Ok(None) };
    if scaffoldry_engine::clauses_of(f).is_empty() {
        return Ok(None);
    }
    Ok(Some(scaffoldry_engine::resolve_relative_dates(f, chrono::Utc::now(), &state.platform_timezone())))
}

fn is_multi(spec: &FieldSpec) -> bool {
    spec.field_type == scaffoldry_engine::FieldType::MultiSelect || matches!(spec.field_type, scaffoldry_engine::FieldType::Collaborator { allow_multiple: true })
}

/// A filter tree with typed leaves. A clause that names a field the table lacks reads as no clause here. The caller
/// has already refused that.
pub fn expr_of(fields: &[FieldSpec], f: &CompoundFilter) -> Expr {
    let mut kids: Vec<Expr> = Vec::new();
    for c in &f.clauses {
        let needs_value = !matches!(c.operator, FilterOperator::IsEmpty | FilterOperator::IsNotEmpty);
        match fields.iter().find(|s| s.name == c.field_name) {
            // The older evaluator treats a clause with no value as true. So does this.
            Some(_) if needs_value && c.value.trim().is_empty() => kids.push(Expr::And(Vec::new())),
            Some(spec) => kids.push(Expr::Leaf(IndexedClause {
                field: c.field_name.clone(),
                column: scaffoldry_engine::index_column(spec.field_type),
                multi: is_multi(spec),
                op: c.operator,
                value: c.value.clone(),
            })),
            None => kids.push(Expr::And(Vec::new())),
        }
    }
    kids.extend(f.groups.iter().map(|g| expr_of(fields, g)));
    match f.conjunction {
        FilterConjunction::And => Expr::And(kids),
        FilterConjunction::Or => Expr::Or(kids),
    }
}

/// Whether the index can answer one leaf.
fn leaf_indexable(c: &IndexedClause) -> bool {
    match c.op {
        FilterOperator::Equals | FilterOperator::In => true,
        FilterOperator::NotEquals | FilterOperator::GreaterThan | FilterOperator::LessThan | FilterOperator::IsEmpty | FilterOperator::IsNotEmpty | FilterOperator::Between | FilterOperator::Before | FilterOperator::After => !c.multi,
        FilterOperator::Contains | FilterOperator::NotContains => false,
    }
}

/// What a filter tree needs from the index: the sort its pages walk, or the field that stops it. With no sort given,
/// the pages walk the first single-valued field the tree names.
fn tree_plan(
    fields: &[FieldSpec],
    indexed: &std::collections::BTreeSet<String>,
    expr: &Expr,
    sort: Option<&SortSpec>,
) -> Result<(Vec<IndexedClause>, Option<IndexedSort>), String> {
    let leaves = expr.leaves();
    for c in &leaves {
        if !indexed.contains(&c.field) || !leaf_indexable(c) {
            return Err(c.field.clone());
        }
    }
    let walked = match sort {
        Some(s) => Some(s.clone()),
        None => leaves.iter().find(|c| !c.multi).map(|c| SortSpec { field_name: c.field.clone(), descending: false }),
    };
    let Some(walked) = walked else { return Err(leaves.first().map(|c| c.field.clone()).unwrap_or_default()) };
    let (_, isort) = indexed_plan(fields, indexed, None, Some(&walked))?;
    Ok((Vec::new(), isort))
}

/// What a filter or sort needs from the pivot index, or the field that stops it.
fn indexed_plan(
    fields: &[FieldSpec],
    indexed: &std::collections::BTreeSet<String>,
    filter: Option<&CompoundFilter>,
    sort: Option<&SortSpec>,
) -> Result<(Vec<IndexedClause>, Option<IndexedSort>), String> {
    use scaffoldry_engine::FieldType;
    let field = |name: &str| fields.iter().find(|f| f.name == name);
    let mut clauses = Vec::new();
    if let Some(f) = filter {
        if f.conjunction == FilterConjunction::Or && f.clauses.len() > 1 {
            return Err(f.clauses[0].field_name.clone());
        }
        for c in &f.clauses {
            let spec = field(&c.field_name).filter(|s| indexed.contains(&s.name)).ok_or_else(|| c.field_name.clone())?;
            let multi = spec.field_type == FieldType::MultiSelect || matches!(spec.field_type, FieldType::Collaborator { allow_multiple: true });
            let supported = match c.operator {
                FilterOperator::Equals | FilterOperator::In => true,
                FilterOperator::NotEquals | FilterOperator::GreaterThan | FilterOperator::LessThan | FilterOperator::IsEmpty | FilterOperator::IsNotEmpty | FilterOperator::Between | FilterOperator::Before | FilterOperator::After => !multi,
                FilterOperator::Contains | FilterOperator::NotContains => false,
            };
            if !supported {
                return Err(c.field_name.clone());
            }
            let needs_value = !matches!(c.operator, FilterOperator::IsEmpty | FilterOperator::IsNotEmpty);
            if needs_value && c.value.trim().is_empty() {
                continue;
            }
            clauses.push(IndexedClause {
                field: c.field_name.clone(),
                column: scaffoldry_engine::index_column(spec.field_type),
                multi,
                op: c.operator,
                value: c.value.clone(),
            });
        }
    }
    let sort = match sort {
        None => None,
        Some(s) => {
            let spec = field(&s.field_name).filter(|f| indexed.contains(&f.name) && f.field_type != FieldType::MultiSelect && !matches!(f.field_type, FieldType::Collaborator { allow_multiple: true })).ok_or_else(|| s.field_name.clone())?;
            Some(IndexedSort { field: s.field_name.clone(), column: scaffoldry_engine::index_column(spec.field_type), descending: s.descending })
        }
    };
    Ok((clauses, sort))
}

/// The cursor's key, read as the value type of the column the page walks.
fn indexed_after(after: &crate::repository::RecordCursor, column: IndexColumn) -> Result<(IndexedValue, String), ServiceError> {
    let bad = || ServiceError::BadRequest("cursor is not one this server issued".to_string());
    let value = match (&after.key, column) {
        (None, _) | (Some(Value::Null), _) => IndexedValue::Blank,
        (Some(Value::Number(n)), IndexColumn::Num) => IndexedValue::Num(n.as_f64().ok_or_else(bad)?),
        (Some(Value::String(t)), IndexColumn::Txt) => IndexedValue::Txt(t.clone()),
        (Some(Value::String(t)), IndexColumn::Ts) => IndexedValue::Ts(scaffoldry_engine::parse_instant(t).ok_or_else(bad)?),
        _ => return Err(bad()),
    };
    Ok((value, after.id.clone()))
}

/// The key a row has in the index column of `field`, for the cursor.
fn indexed_key(row: &DatasetRecord, spec: &FieldSpec) -> Value {
    let cols = scaffoldry_engine::index_rows(spec, row.data.get(&spec.name).unwrap_or(&Value::Null)).into_iter().next().unwrap_or((None, None, None));
    match cols {
        (Some(n), _, _) => serde_json::Number::from_f64(n).map(Value::Number).unwrap_or(Value::Null),
        (_, Some(t), _) => Value::String(t),
        (_, _, Some(t)) => Value::String(t),
        _ => Value::Null,
    }
}

/// A filter that asks for one unit of the table's unit column, split from the rest (data layer phase 2c). The filter must
/// be an AND of clauses, with no group, with a clause `Equals` on the unit field and a value that is a unit id. That clause becomes the unit, which
/// a page reads from the indexed column of the row, and the rest of the filter is what is left. Any other filter is left as
/// it is and reads the index of the field, as before.
fn split_unit_filter(app_slug: &str, table: &str, filter: Option<CompoundFilter>, state: &SharedState) -> (Option<CompoundFilter>, Option<String>) {
    let Some(mut f) = filter else { return (None, None) };
    let unit_field = state.engine.read().ok().and_then(|e| {
        use scaffoldry_engine::HostRouter;
        e.resolve_by_slug(app_slug).and_then(|m| m.tables.iter().find(|t| t.id == table || t.slug == table).and_then(|t| t.unit_field.clone()))
    });
    let Some(unit_field) = unit_field else { return (Some(f), None) };
    if !f.groups.is_empty() || (f.conjunction == FilterConjunction::Or && f.clauses.len() > 1) {
        return (Some(f), None);
    }
    let Some(at) = f.clauses.iter().position(|c| c.field_name == unit_field && c.operator == FilterOperator::Equals && uuid::Uuid::parse_str(c.value.trim()).is_ok()) else { return (Some(f), None) };
    let unit = uuid::Uuid::parse_str(f.clauses.remove(at).value.trim()).map(|u| u.to_string()).ok();
    (Some(f).filter(|f| !scaffoldry_engine::clauses_of(f).is_empty()), unit)
}

/// One page of a table. With no filter and no sort it walks the paging index. A filter or sort on
/// indexed fields reads the pivot index. Any other filter or sort is allowed only on a table of
/// 10,000 rows or fewer.
pub fn list_page(caller: &AuthUser, app_slug: &str, query: PageQuery, state: &SharedState) -> Result<RecordPage, ServiceError> {
    authorize_app(caller, app_slug, AppAction::Read, state)?;
    let (fields, table) = table_fields(app_slug, &query.table_id, query.must_exist, state)?;
    let hidden = hidden_fields(caller, app_slug, &table, &fields, state);
    let calculating: Vec<(String, i64)> = state.repository.calc_states(app_slug, &table).map_err(|e| ServiceError::Internal(e.to_string()))?;
    let check = |name: &str| -> Result<(), ServiceError> {
        if !fields.iter().any(|f| f.name == name) {
            Err(ServiceError::BadRequest(format!("'{name}' is not a field of this table")))
        } else if let Some((_, percent)) = calculating.iter().find(|(f, _)| f == name).filter(|_| !hidden.iter().any(|h| h == name)) {
            Err(ServiceError::Calculating(format!("This field is still being calculated. It is {percent}% done.")))
        } else if hidden.iter().any(|h| h == name) {
            let rule = crate::service::scope::field_visibility_of(caller, app_slug, &table, state).hidden.into_iter().find(|d| d.field == name);
            Err(ServiceError::FieldHidden {
                message: format!("You cannot filter or sort on '{name}' because you cannot see it."),
                reason: rule.as_ref().map_or_else(|| format!("'{name}' is hidden from you."), |d| d.reason.clone()),
                remedy: rule.map_or_else(|| "Choose a field you can see.".to_string(), |d| d.remedy),
                request: Some(crate::service::access::hidden_request(app_slug)),
            })
        } else {
            Ok(())
        }
    };
    let filter = prepared_filter(query.filter.as_ref(), state)?;
    for c in filter.iter().flat_map(scaffoldry_engine::clauses_of) {
        check(&c.field_name)?;
    }
    // A row share opens a row to this list only when it covers every field the list reads values of: its filter, its sort, and, for a
    // search, every field, because a search matches on any of them.
    let needs: Vec<String> = if query.search.as_ref().is_some_and(|s| !s.trim().is_empty()) {
        fields.iter().map(|f| f.name.clone()).collect()
    } else {
        filter.iter().flat_map(scaffoldry_engine::clauses_of).map(|c| c.field_name.clone()).chain(query.sort.iter().map(|s| s.field_name.clone())).collect()
    };
    let scope = crate::service::scope::plan_reading(caller, app_slug, &table, needs, state);
    // A filter that asks for one unit of the unit column reads the column, in SQL, and the rest of the filter reads the index.
    let (filter, unit_filter) = split_unit_filter(app_slug, &table, filter, state);
    let tree: Option<Expr> = filter.as_ref().filter(|f| !scaffoldry_engine::is_flat(f)).map(|f| expr_of(&fields, f));
    let clauses: Vec<_> = if tree.is_some() {
        Vec::new()
    } else {
        filter.as_ref().map(|f| f.clauses.iter().map(|c| (c.field_name.clone(), c.operator, c.value.clone())).collect()).unwrap_or_default()
    };
    if let Some(sort) = &query.sort {
        check(&sort.field_name)?;
    }
    let after = query.cursor.as_deref().map(decode_cursor).transpose()?;
    let sort_field = query.sort.as_ref().map(|s| s.field_name.clone());

    if query.search.as_ref().is_some_and(|s| !s.trim().is_empty()) {
        let sensitive_hidden = protected_withheld(caller, app_slug, &table, None, state) && {
            let categories = state.sensitivity_categories();
            let labels = state.labels.read().unwrap_or_else(|p| p.into_inner());
            fields.iter().any(|f| {
                let label = labels.get(&(app_slug.to_string(), table.to_string(), f.name.clone()));
                scaffoldry_engine::effective_sensitivity(f, label, &categories).protected
            })
        };
        if sensitive_hidden {
            return Err(ServiceError::FieldHidden {
                message: "Search is not available on this table for your role.".to_string(),
                reason: "The table has protected fields you may not read in full, and a search would match on them.".to_string(),
                remedy: "Filter on a field you can see, or ask an owner of the workspace for a grant that clears you.".to_string(),
                request: Some(crate::service::access::hidden_request(app_slug)),
            });
        }
    }

    let indexed = indexed_names(app_slug, &table, state);
    let plan = match &tree {
        Some(e) => tree_plan(&fields, &indexed, e, query.sort.as_ref()),
        None => indexed_plan(&fields, &indexed, filter.as_ref(), query.sort.as_ref()),
    };
    let has_search = query.search.as_ref().is_some_and(|s| !s.trim().is_empty());
    let mut walk_spec: Option<FieldSpec> = None;
    let mut rows = if clauses.is_empty() && tree.is_none() && query.sort.is_none() && !has_search {
        match (&scope, &unit_filter) {
            // The paging index cannot apply a scope or a unit, so a scoped or unit walk goes through the same statement
            // as a filtered one, in the same order. A unit reads the unit column through its index.
            (None, None) => state
                .list_records_page(app_slug, &table, query.limit + 1, after.map(|c| (c.created_at, c.id)))
                .map_err(ServiceError::Internal)?,
            _ => state
                .query_records(
                    app_slug,
                    &crate::repository::RecordQuery {
                        table_id: table.clone(),
                        any: false,
                        clauses: Vec::new(),
                        sort: None,
                        after,
                        limit: query.limit + 1,
                        scope: scope.clone(),
                        search: None,
                        expr: None,
                        unit: unit_filter.clone(),
                    },
                )
                .map_err(ServiceError::Internal)?,
        }
    } else if let Some((iclauses, isort)) = plan.as_ref().ok().filter(|(c, s)| !c.is_empty() || s.is_some()) {
        let named: Vec<String> = iclauses
            .iter()
            .map(|c| c.field.clone())
            .chain(isort.iter().map(|s| s.field.clone()))
            .chain(tree.iter().flat_map(|e| e.leaves().into_iter().map(|c| c.field.clone())))
            .collect();
        if let Some(percent) = state.index_building_percent(app_slug, &table, &named).map_err(ServiceError::Internal)? {
            return Err(ServiceError::IndexBuilding(format!("This field is still being prepared for sorting. It is {percent}% done.")));
        }
        let mut iq = IndexedQuery {
            app_slug: crate::service::preview::stored_slug(app_slug).to_string(),
            table_id: table.clone(),
            clauses: iclauses.clone(),
            sort: isort.clone(),
            after: None,
            limit: query.limit + 1,
            scope: scope.clone(),
            search: query.search.clone(),
            expr: tree.clone(),
            offset: 0,
            unit: unit_filter.clone(),
        };
        if let Some((name, column, _)) = crate::repository_index::walk_of(&iq) {
            walk_spec = fields.iter().find(|f| f.name == name).cloned();
            if let Some(a) = &after {
                iq.after = Some(indexed_after(a, column)?);
            }
        }
        state.indexed_page(&iq).map_err(ServiceError::Internal)?
    } else {
        if (!clauses.is_empty() || tree.is_some() || query.sort.is_some()) && state.table_has_more_than(app_slug, &table, UNINDEXED_ROW_LIMIT).map_err(ServiceError::Internal)? {
            let name = plan.err().unwrap_or_default();
            return Err(ServiceError::BadRequest(format!("{TOO_LARGE} Mark '{name}' as indexed in the app manifest to filter or sort on it.")));
        }
        let q = crate::repository::RecordQuery {
            table_id: table.clone(),
            any: filter.as_ref().is_some_and(|f| f.conjunction == FilterConjunction::Or),
            clauses,
            sort: query.sort.as_ref().map(|s| (s.field_name.clone(), s.descending)),
            after,
            limit: query.limit + 1,
            scope: scope.clone(),
            search: query.search.clone(),
            expr: tree.clone(),
            unit: unit_filter.clone(),
        };
        state.query_records(app_slug, &q).map_err(ServiceError::Internal)?
    };

    let mut more = rows.len() > query.limit;
    rows.truncate(query.limit);
    if let Some(max) = query.max_bytes {
        let mut total = 0usize;
        let mut keep = 0usize;
        for row in &rows {
            total += serde_json::to_string(row).map(|s| s.len()).unwrap_or(0);
            if total > max && keep > 0 {
                break;
            }
            keep += 1;
        }
        if keep < rows.len() {
            rows.truncate(keep);
            more = true;
        }
    }
    let next_cursor = if !more {
        None
    } else if let Some(spec) = &walk_spec {
        rows.last().map(|r| encode_cursor_key(r, Some(indexed_key(r, spec))))
    } else {
        rows.last().map(|r| encode_cursor(r, sort_field.as_deref()))
    };
    // A row the caller reads only through a share, or because its audience names them (data layer phase 3b), shows the fields the share or the
    // policy covers. This is worked out before the rows are redacted, because
    // the caller's own rights are judged on the whole row.
    let masks = match &scope {
        Some(p) if p.shared.is_some() || p.audience.is_some() => scope::way_in_masks(caller, app_slug, &rows, p.shared.is_some(), p.audience.as_ref(), state),
        _ => Default::default(),
    };
    fill_lookups(caller, app_slug, &mut rows, state);
    let records = redact_records(caller, app_slug, rows, state);
    let records = if masks.is_empty() { records } else { records.into_iter().map(|r| match masks.get(&r.id) { Some(fields) => scope::through_share(r, fields), None => r }).collect() };
    crate::service::clients::note_usage(caller, state, 0, records.len() as i64, 0);
    Ok(RecordPage { records, next_cursor, calculating })
}

/// Who triggered an automation: their identity and their stored department.
pub struct Actor<'a> {
    pub identity: &'a EduPersonIdentity,
    pub department: &'a str,
}

pub fn run_automations(
    state: &SharedState,
    app_slug: &str,
    event: TriggerEvent,
    record: &Value,
    actor: &Actor<'_>,
    depth: u8,
    applied_rule_ids: &mut Vec<String>,
) {
    // One run is one batch, including the runs its own writes set off.
    run_automations_in(uuid::Uuid::new_v4(), state, app_slug, event, record, actor, depth, applied_rule_ids)
}

#[allow(clippy::too_many_arguments)]
fn run_automations_in(
    batch: uuid::Uuid,
    state: &SharedState,
    app_slug: &str,
    event: TriggerEvent,
    record: &Value,
    actor: &Actor<'_>,
    depth: u8,
    applied_rule_ids: &mut Vec<String>,
) {
    if depth >= 3 {
        return;
    }

    let rules = {
        let automations = match state.automations.read() {
            Ok(m) => m,
            Err(_) => return,
        };
        automations.get(app_slug).cloned().unwrap_or_default()
    };

    let auto_engine = AutomationEngine;
    let mut modified = record.clone();
    let mut all_effects = Vec::new();

    for rule in &rules {
        // Workflows phase 2: a flow an administrator stopped through `flows.disabled` does not run.
        if !rule.enabled || applied_rule_ids.contains(&rule.id) || crate::service::flow_parties::is_disabled(state, &rule.id) {
            continue;
        }

        let res = auto_engine.evaluate_rule(rule, &event, &modified, actor.identity, actor.department, depth);
        if res.trigger_matched && res.conditions_met && res.cedar_authorized && !res.branches.is_empty() {
            // Process v2 phase 2: the arm each branch took is a process event. It holds the step and the arm only.
            let record_id = record.get("id").and_then(Value::as_str).unwrap_or("");
            let instance = res.waiting_instance.as_ref().map(|i| i.id.clone()).unwrap_or_else(|| format!("{}:{record_id}", rule.id));
            for (step, taken) in &res.branches {
                let _ = state.repository.record_process_event(&instance, rule, step, "branch", serde_json::json!({ "taken": taken }));
            }
        }
        if res.trigger_matched && res.conditions_met && res.cedar_authorized {
            let ws_id = {
                let eng = state.engine.read().ok();
                eng.and_then(|e| e.resolve_by_slug(app_slug).and_then(|a| a.workspace_id.clone()))
                    .unwrap_or_default()
            };
            let aff_str = actor.identity.affiliations.first().map(|a| match a {
                scaffoldry_core::standards::eduperson::EduPersonAffiliation::Faculty => "faculty",
                scaffoldry_core::standards::eduperson::EduPersonAffiliation::Student => "student",
                scaffoldry_core::standards::eduperson::EduPersonAffiliation::Staff => "staff",
                scaffoldry_core::standards::eduperson::EduPersonAffiliation::Employee => "employee",
                _ => "member",
            }).unwrap_or("member");

            let caller_auth = crate::state::AuthUser {
                eppn: actor.identity.eppn.clone(),
                name: actor.identity.eppn.clone(),
                role_title: String::new(),
                affiliation: aff_str.to_string(),
                department: actor.department.to_string(),
        view_as_by: None, via_client: None, shared_link: None,
            };
            let resource = scaffoldry_policy::entities::Resource::Record(scaffoldry_policy::entities::RecordCtx {
                app_slug: app_slug.to_string(),
                department: actor.department.to_string(),
                workspace_id: ws_id,
                is_ferpa_sensitive: false,
                categories: Default::default(),
            });
            let auto_dec = crate::service::access::decide(state, &caller_auth, "run_automation", &resource);
            if !auto_dec.allowed {
                continue;
            }
            applied_rule_ids.push(rule.id.clone());
            // Workflows phase 1: a flow finds, creates, updates and links records as `flow:{rule_id}`, on behalf of
            // the person whose write started it, inside its stored grants. Its writes do not set off more rules.
            if crate::service::flows::is_flow(rule) {
                let trigger = record
                    .get("id")
                    .and_then(Value::as_str)
                    .and_then(|id| state.find_record(app_slug, id).ok().flatten());
                if let Some(trigger) = trigger {
                    crate::service::flows::run_flow(state, rule, &trigger, &actor.identity.eppn, &uuid::Uuid::new_v4().to_string());
                }
            }
            // Integrations phase 4: a webhook step is queued for the app's approved webhook.
            if let Some(id) = record.get("id").and_then(Value::as_str) {
                let hooks: Vec<scaffoldry_core::workflow::ActionEffect> = res.effects.iter().filter(|e| matches!(e, scaffoldry_core::workflow::ActionEffect::Webhook { .. })).cloned().collect();
                if !hooks.is_empty() {
                    crate::webhooks::after_process(state, app_slug, id, &hooks, false);
                }
            }
            // Notifications phase 4: a Notify effect tells the people its role names, with names only.
            for effect in &res.effects {
                if let scaffoldry_core::workflow::ActionEffect::Notify { role, .. } = effect {
                    let table = record.get("_table_id").and_then(Value::as_str).unwrap_or("");
                    crate::notifications::notify_role(state, app_slug, table, role, &actor.identity.eppn);
                }
            }
            if !res.effects.is_empty() {
                scaffoldry_core::workflow::apply_field_effects(&mut modified, &res.effects);
                all_effects.extend(res.effects);
            }
            if let Some(inst) = res.waiting_instance {
                // An instance already waiting for this record is left as it is. The insert says so in one statement.
                let mut inst = inst;
                inst.started_by = Some(actor.identity.eppn.clone());
                inst.started_at = Utc::now().to_rfc3339();
                // Process v2 phase 4: a committee's voters are fixed now. Someone appointed later does not vote.
                if crate::service::approvers::is_committee(state, &inst) {
                    inst.voters = crate::service::process_votes::voters_for(state, &inst);
                }
                crate::service::approvers::refresh_no_approver(state, &mut inst);
                // Notifications phase 4: a step that starts waiting tells its approvers, delegates included.
                let approvers = crate::service::approvers::approver_count(state, &inst);
                // Process v2 phase 3: entering the step writes its timers with the instance.
                let timers = inst.waiting_step_id.as_deref().map(|step| crate::service::process_timers::timers_for_entry(state, rule, step, Utc::now())).unwrap_or_default();
                // Workflows phase 4: each person who may act on the step holds a grant on this record while it is open.
                let grants = crate::service::task_grants::grants_on_entry(state, rule, &inst);
                // Workflows phase 5: who acts on the step and who waits on it, as work items, due when its first timer is.
                let work = crate::service::work::work_items_for(state, rule, &inst, timers.first().map(|t| t.fire_at));
                if state.repository.start_process_instance(&inst, approvers, &timers, &grants, &work).unwrap_or(false) {
                    let table = record.get("_table_id").and_then(Value::as_str).unwrap_or("").to_string();
                    let notice = crate::notifications::Notice::DecisionWaiting {
                        app: crate::notifications::AppRef(app_slug.to_string()),
                        table: crate::notifications::TableRef(table),
                        step: crate::notifications::StepRef(inst.id.clone()),
                        waiting: crate::notifications::Count(1),
                    };
                    let _ = crate::notifications::notify(state, &crate::notifications::Recipients::Approvers(inst.id.clone()), Some(&actor.identity.eppn), &notice);
                }
            }
        }
    }

    if modified != *record {
        if let Some(record_id) = record.get("id").and_then(|v| v.as_str()) {
            let mut ctx = crate::service::history::ctx_for(&actor.identity.eppn, crate::repository::ActorKind::Automation, app_slug, &modified, state);
            ctx.batch_id = batch;
            let _ = state.overwrite_record_data(app_slug, record_id, &modified, &ctx);
        }

        if let Some(retrigger_event) = scaffoldry_core::workflow::effects_retrigger(&all_effects) {
            run_automations_in(
                batch,
                state,
                app_slug,
                retrigger_event,
                &modified,
                actor,
                depth + 1,
                applied_rule_ids,
            );
        }
    }
}

fn version_required(message: &str) -> ServiceError {
    ServiceError::Invalid {
        message: message.to_string(),
        fields: std::collections::BTreeMap::from([("version".to_string(), "required".to_string())]),
    }
}


// ---------------------------------------------------------------------------------------------
// Aggregate records (Totals & Groups)
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct AggregateGroup {
    pub key: String,
    /// The key of the second group, when the request had one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key2: Option<String>,
    pub group: String,
    pub value: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<f64>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct AggregateResult {
    pub function: AggregateFunction,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_by2: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bucket: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub groups: Option<Vec<AggregateGroup>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_more: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub more: Option<bool>,
}

#[derive(Debug, Clone, serde::Deserialize, Default)]
pub struct AggregateQuery {
    pub function: AggregateFunction,
    pub field: Option<String>,
    pub filter: Option<CompoundFilter>,
    pub group_by: Option<String>,
    /// A second field to group by, inside the first.
    #[serde(default)]
    pub group_by2: Option<String>,
    /// `day`, `week`, `month`, `quarter` or `year`, for a date `group_by`, in the institution's zone.
    #[serde(default)]
    pub bucket: Option<String>,
    /// Order the groups by key, so every measure of one table has the same groups.
    #[serde(default)]
    pub order_by_key: bool,
}

pub const BUCKETS: [&str; 5] = ["day", "week", "month", "quarter", "year"];

pub fn aggregate_records(
    caller: &AuthUser,
    app_slug: &str,
    table_id: &str,
    query: AggregateQuery,
    state: &SharedState,
) -> Result<AggregateResult, ServiceError> {
    authorize_app(caller, app_slug, AppAction::Read, state)?;
    if let Some(f) = &query.filter {
        scaffoldry_engine::check_filter(f).map_err(ServiceError::BadRequest)?;
    }
    let (fields, table) = table_fields(app_slug, table_id, true, state)?;
    let hidden = hidden_fields(caller, app_slug, &table, &fields, state);
    let indexed = indexed_names(app_slug, &table, state);

    if query.function != AggregateFunction::Count && query.field.is_none() {
        return Err(ServiceError::BadRequest(format!("'field' is required for {:?} aggregate", query.function)));
    }

    if let Some(ref f) = query.field {
        if !fields.iter().any(|s| s.name == *f) {
            return Err(ServiceError::BadRequest(format!("'{f}' is not a field of this table")));
        }
        if hidden.iter().any(|h| h == f) {
            let rule = crate::service::scope::field_visibility_of(caller, app_slug, &table, state).hidden.into_iter().find(|d| d.field == *f);
            return Err(ServiceError::FieldHidden {
                message: format!("You cannot aggregate on '{f}' because you cannot see it."),
                reason: rule.as_ref().map_or_else(|| format!("'{f}' is hidden from you."), |d| d.reason.clone()),
                remedy: rule.map_or_else(|| "Choose a field you can see.".to_string(), |d| d.remedy),
                request: Some(crate::service::access::hidden_request(app_slug)),
            });
        }
        if !indexed.contains(f) {
            return Err(ServiceError::BadRequest(format!("'{f}' is not in the indexed set")));
        }
        let spec = fields.iter().find(|s| s.name == *f).unwrap();
        let any_type = matches!(query.function, AggregateFunction::Filled | AggregateFunction::Empty | AggregateFunction::Unique);
        if !any_type && scaffoldry_engine::index_column(spec.field_type) != scaffoldry_engine::IndexColumn::Num {
            return Err(ServiceError::BadRequest(format!("'{f}' is not a numeric field (must be stored in num)")));
        }
    }

    if query.group_by.is_some() && matches!(query.function, AggregateFunction::Filled | AggregateFunction::Empty) {
        return Err(ServiceError::BadRequest(format!("{:?} cannot be grouped. Use count, count_distinct, sum, avg, min or max.", query.function)));
    }

    if let Some(ref g) = query.group_by {
        if !fields.iter().any(|s| s.name == *g) {
            return Err(ServiceError::BadRequest(format!("'{g}' is not a field of this table")));
        }
        if hidden.iter().any(|h| h == g) {
            let rule = crate::service::scope::field_visibility_of(caller, app_slug, &table, state).hidden.into_iter().find(|d| d.field == *g);
            return Err(ServiceError::FieldHidden {
                message: format!("You cannot group by '{g}' because you cannot see it."),
                reason: rule.as_ref().map_or_else(|| format!("'{g}' is hidden from you."), |d| d.reason.clone()),
                remedy: rule.map_or_else(|| "Choose a field you can see.".to_string(), |d| d.remedy),
                request: Some(crate::service::access::hidden_request(app_slug)),
            });
        }
        if !indexed.contains(g) {
            return Err(ServiceError::BadRequest(format!("'{g}' is not in the indexed set")));
        }
    }

    if query.group_by2.is_some() && query.group_by.is_none() {
        return Err(ServiceError::BadRequest("group_by2 needs group_by".to_string()));
    }
    if let Some(ref g2) = query.group_by2 {
        if query.group_by.as_ref() == Some(g2) {
            return Err(ServiceError::BadRequest("group_by2 must be a different field from group_by".to_string()));
        }
        if !fields.iter().any(|s| s.name == *g2) {
            return Err(ServiceError::BadRequest(format!("'{g2}' is not a field of this table")));
        }
        if hidden.iter().any(|h| h == g2) {
            let rule = crate::service::scope::field_visibility_of(caller, app_slug, &table, state).hidden.into_iter().find(|d| d.field == *g2);
            return Err(ServiceError::FieldHidden {
                message: format!("You cannot group by '{g2}' because you cannot see it."),
                reason: rule.as_ref().map_or_else(|| format!("'{g2}' is hidden from you."), |d| d.reason.clone()),
                remedy: rule.map_or_else(|| "Choose a field you can see.".to_string(), |d| d.remedy),
                request: Some(crate::service::access::hidden_request(app_slug)),
            });
        }
        if !indexed.contains(g2) {
            return Err(ServiceError::BadRequest(format!("'{g2}' is not in the indexed set")));
        }
    }
    let bucket = match (&query.bucket, &query.group_by) {
        (None, _) => None,
        (Some(_), None) => return Err(ServiceError::BadRequest("bucket needs group_by".to_string())),
        (Some(unit), Some(g)) => {
            if !BUCKETS.contains(&unit.as_str()) {
                return Err(ServiceError::BadRequest(format!("bucket must be one of {}", BUCKETS.join(", "))));
            }
            let is_date = fields.iter().find(|f| f.name == *g).is_some_and(|f| scaffoldry_engine::index_column(f.field_type) == IndexColumn::Ts);
            if !is_date {
                return Err(ServiceError::BadRequest(format!("'{g}' is not a date, so it cannot be put in {unit}s")));
            }
            Some(crate::repository_index::Bucket { unit: unit.clone(), zone: scaffoldry_engine::valid_zone(&state.platform_timezone()) })
        }
    };

    let mut iclauses = Vec::new();
    let mut tree: Option<Expr> = None;
    let filter = prepared_filter(query.filter.as_ref(), state)?;
    if let Some(ref filter) = filter {
        for c in scaffoldry_engine::clauses_of(filter) {
            if hidden.iter().any(|h| h == &c.field_name) {
                let rule = crate::service::scope::field_visibility_of(caller, app_slug, &table, state).hidden.into_iter().find(|d| d.field == c.field_name);
                return Err(ServiceError::FieldHidden {
                    message: format!("You cannot filter on '{}' because you cannot see it.", c.field_name),
                    reason: rule.as_ref().map_or_else(|| format!("'{}' is hidden from you.", c.field_name), |d| d.reason.clone()),
                    remedy: rule.map_or_else(|| "Choose a field you can see.".to_string(), |d| d.remedy),
                    request: Some(crate::service::access::hidden_request(app_slug)),
                });
            }
            if !fields.iter().any(|s| s.name == c.field_name) {
                return Err(ServiceError::BadRequest(format!("'{}' is not a field of this table", c.field_name)));
            }
        }
        if scaffoldry_engine::is_flat(filter) {
            match indexed_plan(&fields, &indexed, Some(filter), None) {
                Ok((clauses, _)) => iclauses = clauses,
                Err(name) => return Err(ServiceError::BadRequest(format!("'{name}' must be in the indexed set to filter aggregate"))),
            }
        } else {
            let e = expr_of(&fields, filter);
            if let Some(bad) = e.leaves().into_iter().find(|c| !indexed.contains(&c.field) || !leaf_indexable(c)) {
                return Err(ServiceError::BadRequest(format!("'{}' must be in the indexed set to filter aggregate", bad.field)));
            }
            tree = Some(e);
        }
    }

    let named: Vec<String> = query
        .field
        .iter()
        .chain(query.group_by.iter())
        .cloned()
        .chain(iclauses.iter().map(|c| c.field.clone()))
        .chain(tree.iter().flat_map(|e| e.leaves().into_iter().map(|c| c.field.clone())))
        .collect();
    if let Some(percent) = state.index_building_percent(app_slug, &table, &named).map_err(ServiceError::Internal)? {
        return Err(ServiceError::IndexBuilding(format!("This field is still being prepared. It is {percent}% done.")));
    }

    let mut driving_field = query.field.clone();
    if driving_field.is_none() && query.group_by.is_none() {
        if let Some(first_clause) = iclauses.first().or_else(|| tree.as_ref().and_then(|e| e.leaves().into_iter().next())) {
            driving_field = Some(first_clause.field.clone());
        } else if let Some(first_idx) = indexed.iter().next() {
            driving_field = Some(first_idx.clone());
        } else {
            return Err(ServiceError::BadRequest("Table has no indexed fields to aggregate".to_string()));
        }
    }

    // A row share opens a row to a total only when it covers every field the total reads: the filter, the field, and the groups.
    let needs: Vec<String> = query.filter.iter().flat_map(scaffoldry_engine::clauses_of).map(|c| c.field_name.clone()).chain(query.field.iter().chain(query.group_by.iter()).chain(query.group_by2.iter()).cloned()).collect();
    let scope = crate::service::scope::plan_reading(caller, app_slug, &table, needs, state);
    let plan = crate::repository_index::AggregatePlan {
        app_slug: crate::service::preview::stored_slug(app_slug).to_string(),
        table_id: table.clone(),
        function: query.function,
        field: query.field.clone(),
        driver: driving_field,
        group_by: query.group_by.clone(),
        group_by2: query.group_by2.clone(),
        bucket,
        order_by_key: query.order_by_key,
        clauses: iclauses,
        expr: tree,
        scope,
    };

    let raw = state.aggregate_records(&plan).map_err(ServiceError::Internal)?;
    let result = match query.group_by {
        Some(g) => {
            let groups: Vec<AggregateGroup> = raw.groups.unwrap_or_default().into_iter().map(|grp| AggregateGroup {
                group: grp.key.clone(),
                key: grp.key,
                key2: grp.key2,
                value: grp.value,
                count: if query.function == AggregateFunction::Count { Some(grp.value) } else { None },
            }).collect();
            AggregateResult {
                function: query.function,
                field: query.field,
                group_by: Some(g),
                group_by2: query.group_by2.clone(),
                bucket: query.bucket.clone(),
                value: None,
                count: None,
                groups: Some(groups),
                has_more: Some(raw.has_more),
                more: Some(raw.has_more),
            }
        }
        None => {
            let val = raw.value.unwrap_or(0.0);
            AggregateResult {
                function: query.function,
                field: query.field,
                group_by: None,
                group_by2: None,
                bucket: None,
                value: Some(val),
                count: if query.function == AggregateFunction::Count { Some(val) } else { None },
                groups: None,
                has_more: None,
                more: None,
            }
        }
    };
    Ok(result)
}

// ---------------------------------------------------------------------------------------------
// Windows and counts (views phase 3)
// ---------------------------------------------------------------------------------------------

/// What a window of a view asks for.
pub struct WindowQuery {
    pub table_id: String,
    pub filter: Option<CompoundFilter>,
    pub sort: Option<SortSpec>,
    /// Rows to skip from the front, up to `MAX_WINDOW_OFFSET`.
    pub offset: usize,
    pub limit: usize,
    /// The last `limit` rows, in order. `offset` is ignored.
    pub reverse: bool,
    /// The view, so its anchors can be used. A caller with a row scope never uses anchors.
    pub view_id: Option<uuid::Uuid>,
}

pub struct WindowPage {
    pub records: Vec<DatasetRecord>,
    /// How the rows were found: `offset` (skipped on the index), `anchor` (started at the nearest anchor), or `reverse`.
    pub strategy: &'static str,
}

pub enum RowCount {
    Exact(i64),
    AtLeast(i64),
}

/// The walk of a view: its order and filter, checked and compiled, with the caller's scope.
struct Walk {
    query: IndexedQuery,
    spec: crate::repository_index::AnchorSpec,
}

fn walk_of(caller: &AuthUser, app_slug: &str, q: &WindowQuery, state: &SharedState) -> Result<Walk, ServiceError> {
    authorize_app(caller, app_slug, AppAction::Read, state)?;
    let (fields, table) = table_fields(app_slug, &q.table_id, true, state)?;
    let hidden = hidden_fields(caller, app_slug, &table, &fields, state);
    let filter = prepared_filter(q.filter.as_ref(), state)?;
    let names: Vec<&str> = filter.iter().flat_map(scaffoldry_engine::clauses_of).map(|c| c.field_name.as_str()).chain(q.sort.iter().map(|s| s.field_name.as_str())).collect();
    for name in names {
        if !fields.iter().any(|f| f.name == name) {
            return Err(ServiceError::BadRequest(format!("'{name}' is not a field of this table")));
        }
        if hidden.iter().any(|h| h == name) {
            let rule = crate::service::scope::field_visibility_of(caller, app_slug, &table, state).hidden.into_iter().find(|d| d.field == name);
            return Err(ServiceError::FieldHidden {
                message: format!("You cannot filter or sort on '{name}' because you cannot see it."),
                reason: rule.as_ref().map_or_else(|| format!("'{name}' is hidden from you."), |d| d.reason.clone()),
                remedy: rule.map_or_else(|| "Choose a field you can see.".to_string(), |d| d.remedy),
                request: Some(crate::service::access::hidden_request(app_slug)),
            });
        }
    }
    let indexed = indexed_names(app_slug, &table, state);
    let expr = filter.as_ref().map(|f| expr_of(&fields, f));
    let planned = match &expr {
        Some(e) => tree_plan(&fields, &indexed, e, q.sort.as_ref()),
        None => indexed_plan(&fields, &indexed, None, q.sort.as_ref()),
    };
    let (clauses, sort) = planned.map_err(|name| ServiceError::BadRequest(format!("'{name}' must be in the indexed set to open this view in a window")))?;
    let sort = sort.ok_or_else(|| ServiceError::BadRequest("Sort the view by an indexed field to open it in a window.".to_string()))?;
    let mut named: Vec<String> = vec![sort.field.clone()];
    named.extend(expr.iter().flat_map(|e| e.leaves().into_iter().map(|c| c.field.clone())));
    if let Some(percent) = state.index_building_percent(app_slug, &table, &named).map_err(internal)? {
        return Err(ServiceError::IndexBuilding(format!("This field is still being prepared for sorting. It is {percent}% done.")));
    }
    let spec = crate::repository_index::AnchorSpec {
        app_slug: crate::service::preview::stored_slug(app_slug).to_string(),
        table_id: table.clone(),
        view_id: q.view_id.unwrap_or_default(),
        sort: sort.clone(),
        clauses: clauses.clone(),
        expr: expr.clone(),
    };
    let query = IndexedQuery {
        app_slug: crate::service::preview::stored_slug(app_slug).to_string(),
        table_id: table.clone(),
        clauses,
        sort: Some(sort),
        after: None,
        limit: q.limit,
        scope: crate::service::scope::plan_of(caller, app_slug, &table, state),
        search: None,
        expr,
        offset: 0,
        unit: None,
    };
    Ok(Walk { query, spec })
}

fn internal(e: impl std::fmt::Display) -> ServiceError {
    ServiceError::Internal(e.to_string())
}

fn repo_of(state: &SharedState) -> Result<&crate::repository::PostgresRepository, ServiceError> {
    Ok(&*state.repository)
}

/// Asks for the anchors of a view to be built. A repeat while one is queued or running is the same job. A person at
/// their job quota just waits for the next request.
fn ask_for_anchors(caller: &AuthUser, spec: &crate::repository_index::AnchorSpec, state: &SharedState) {
    let repo = &state.repository;
    let key = format!("build_anchors:{}:{}", spec.view_id, spec.hash());
    if let Ok(payload) = serde_json::to_value(spec) {
        let _ = crate::jobs::enqueue(repo, "build_anchors", payload, &caller.eppn, Some(&key));
    }
}

/// How old anchors may be before a request asks for new ones, in seconds.
const ANCHOR_REFRESH_SECS: f64 = 300.0;

/// One window of a view, over the person's own scope.
pub fn window_page(caller: &AuthUser, app_slug: &str, q: WindowQuery, state: &SharedState) -> Result<WindowPage, ServiceError> {
    use crate::repository_index::{ANCHOR_STEP, MAX_WINDOW_OFFSET};
    if q.offset > MAX_WINDOW_OFFSET {
        return Err(ServiceError::BadRequest(format!("A window may start at row {MAX_WINDOW_OFFSET} at most. Sort or filter to reach a row beyond it.")));
    }
    let walk = walk_of(caller, app_slug, &q, state)?;
    let repo = repo_of(state)?;
    let column = walk.query.sort.as_ref().map(|s| s.column).unwrap_or(IndexColumn::Num);
    let mut iq = walk.query.clone();
    let (strategy, mut rows) = if q.reverse {
        ("reverse", repo.indexed_window(&iq, true).map_err(internal)?.into_iter().rev().collect::<Vec<_>>())
    } else {
        let anchored = q.view_id.is_some() && iq.scope.is_none() && q.offset >= 2 * ANCHOR_STEP;
        let hash = walk.spec.hash();
        let found = match (anchored, q.view_id) {
            (true, Some(view)) => {
                let age = repo.anchors_built(view, &hash).map_err(internal)?;
                if age.is_none_or(|a| a > ANCHOR_REFRESH_SECS) {
                    ask_for_anchors(caller, &walk.spec, state);
                }
                repo.nearest_anchor(view, &hash, q.offset).map_err(internal)?
            }
            _ => None,
        };
        match found {
            Some((position, cursor)) => {
                let after = if cursor.is_null() {
                    None
                } else {
                    let key = cursor.get("key").cloned();
                    let id = cursor.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
                    Some(indexed_after(&crate::repository::RecordCursor { created_at: String::new(), id, key }, column)?)
                };
                iq.after = after;
                iq.offset = q.offset - position;
                ("anchor", repo.indexed_window(&iq, false).map_err(internal)?)
            }
            None => {
                iq.offset = q.offset;
                ("offset", repo.indexed_window(&iq, false).map_err(internal)?)
            }
        }
    };
    fill_lookups(caller, app_slug, &mut rows, state);
    Ok(WindowPage { records: redact_records(caller, app_slug, rows, state), strategy })
}

/// How many rows a view holds for this person. The exact count runs under the server's count timeout (two seconds). If
/// that runs out, the answer is `at least`, up to 250,000.
pub fn count_rows(caller: &AuthUser, app_slug: &str, q: WindowQuery, state: &SharedState) -> Result<RowCount, ServiceError> {
    let walk = walk_of(caller, app_slug, &q, state)?;
    let ms = state.count_timeout_ms.load(std::sync::atomic::Ordering::SeqCst);
    Ok(match repo_of(state)?.count_window(&walk.query, ms).map_err(internal)? {
        crate::repository_index::Counted::Exact(n) => RowCount::Exact(n),
        crate::repository_index::Counted::AtLeast(n) => RowCount::AtLeast(n),
    })
}
