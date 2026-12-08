export type ViewType =
  | "Grid"
  | "Kanban"
  | "Calendar"
  | "Gallery"
  | "Table"
  | "Form"
  | "Dashboard"
  | "Detail";

export type FilterOperator =
  | "equals"
  | "not_equals"
  | "contains"
  | "not_contains"
  | "greater_than"
  | "less_than"
  | "is_empty"
  | "is_not_empty"
  | "in"
  | "between"
  | "before"
  | "after";

export type FilterConjunction = "AND" | "OR";

export interface FilterClause {
  id: string;
  field_name: string;
  operator: FilterOperator;
  value: string;
}

export interface CompoundFilter {
  conjunction: FilterConjunction;
  clauses: FilterClause[];
  /** Nested groups, joined with the clauses by the same conjunction. Two levels below the root at most. */
  groups?: CompoundFilter[];
}

/** The fixed set of tones a color rule may use. */
export type ColorTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface ColorRule {
  id: string;
  label: string;
  when: CompoundFilter;
  tone: ColorTone;
  target: "row" | "field";
  field?: string;
}

export type SortDirection = "asc" | "desc";

export interface SortRule {
  id: string;
  field_name: string;
  direction: SortDirection;
}

export type RowDensity = "compact" | "medium" | "tall" | "extra_tall";
export type FieldType =
  | "Text"
  | "Number"
  | "Date"
  | "Select"
  | "Boolean"
  | "Relation"
  | "Checkbox"
  | "MultiSelect"
  | "Currency"
  | "Percent"
  | "Rating"
  | "Email"
  | "Phone"
  | "Url"
  | "Autonumber"
  | "CreatedTime"
  | "LastModifiedTime"
  | "Lookup"
  | "Count"
  | "Rollup"
  | "Formula"
  | "Collaborator"
  | "CreatedBy"
  | "LastModifiedBy"
  | "LongText"
  | "Duration"
  | "DateTime"
  | "Attachment"
  /** A button that starts a rule with a manual trigger. It stores nothing. */
  | "Button"
  /** A link by record id. The record holds the ids; the server keeps the mirror and the index. */
  | "Link"
  /** A governed organization unit id from a declared hierarchy. */
  | "Unit";

export type LinkCardinality = "single" | "multiple" | "one-to-one" | "one-to-many" | "many-to-many";

export interface LinkFilter {
  field: string;
  operator: "equals" | "not_equals" | "contains" | "greater_than" | "less_than";
  value: string;
}

export type SelectOptionColor =
  | "neutral"
  | "ok"
  | "warn"
  | "bad"
  | "info"
  | "accent1"
  | "accent2"
  | "accent3";

export interface SelectOption {
  id: string;
  label: string;
  color?: SelectOptionColor;
  order?: number;
}

export function normalizeSelectOption(opt: SelectOption | string, idx: number = 0): SelectOption {
  if (typeof opt === "string") {
    return { id: opt, label: opt, color: "neutral", order: idx };
  }
  return opt;
}

export interface FieldSpec {
  name: string;
  label: string;
  field_type: FieldType;
  required: boolean;
  ferpa_sensitive: boolean;
  linked_dataset_id?: string;
  linked_field?: string;
  target_table_id?: string;
  target_display_field?: string;
  display_label_override?: string;
  cardinality?: LinkCardinality;
  allow_multiple?: boolean;
  link_filter?: LinkFilter;
  /** A `Link` field: the table it points at, how many records it holds, and the field that shows it from the other side. */
  link_target_table?: string;
  /** Connections phase 5: the dataset app the target table belongs to. Without it, the table is this app's. */
  link_target_app?: string;
  link_cardinality?: "One" | "Many";
  link_related_field?: string;
  formula_expression?: string;
  rollup_function?: "sum" | "avg" | "min" | "max" | "count" | "count_distinct" | "concat";
  select_options?: (SelectOption | string)[];
  currency_symbol?: string;
  precision?: number;
  duration_format?: string;
  notify_on_assign?: boolean;
  default_value?: unknown;
  default?: unknown;
  hierarchy?: string;
  min?: number;
  max?: number;
  pattern?: string;
  categories?: string[];
  computed_via?: string;
  sensitivity?: string;
}

export interface AppView {
  id: string;
  table_id?: string;
  title: string;
  view_type: ViewType;
  fields?: FieldSpec[];
  filters?: CompoundFilter;
  sort_rules?: SortRule[];
  group_by_field?: string;
  row_density?: RowDensity;
  kanban_column_field?: string;
  calendar_date_field?: string;
  column_order?: string[];
  column_widths?: [string, number][];
  hidden_columns?: string[];
  frozen_through?: string;
  column_summary?: [string, string][];
  /** Up to three fields to group by, outermost first. The server computes the groups. */
  group_by?: string[];
  /** Up to ten rules that tone a row or a field. */
  color_rules?: ColorRule[];
}

export interface Collaborator {
  id?: string;
  eppn: string;
  name: string;
  role: "owner" | "admin" | "editor" | "viewer";
  department: string;
  scoped_affiliation?: string;
  added_at?: string;
}

export type GovernedComponentType =
  | "stat-metric"
  | "tabular-grid"
  | "kanban-stage"
  | "intake-form"
  | "calendar-view"
  | "rich-banner"
  | "action-toolbar";

export interface GovernedComponentSpec {
  id: string;
  type: GovernedComponentType;
  title: string;
  slot: "header" | "main" | "sidebar" | "footer";
  layout: {
    width: "full" | "half" | "third" | "two-thirds";
    order: number;
  };
  access_guard?: {
    required_affiliation?: "faculty" | "staff" | "student" | "admin";
    classification_max?: "public" | "internal" | "restricted";
  };
  config: Record<string, any>;
}

export interface AppPage {
  id: string;
  slug: string;
  title: string;
  icon: string;
  description?: string;
  components: GovernedComponentSpec[];
}

export interface TableRelationship {
  id: string;
  name: string;
  source_table_id: string;
  target_table_id: string;
  source_field: string;
  target_field: string;
  relationship_type: "ManyToOne" | "OneToMany" | "ManyToMany";
  display_field: string;
}

export interface AppTable {
  id: string;
  name: string;
  slug: string;
  description?: string;
  icon?: string;
  primary_field?: string;
  fields: FieldSpec[];
  records?: Record<string, any>[];
  relationships?: TableRelationship[];
  key?: { fields: string[]; case_fold?: boolean };
  unit_field?: string;
  unit_required?: boolean;
  default_unit_id?: string;
}

export interface AccessRowRule {
  id: string;
  table_id: string;
  ops: ("Read" | "Create" | "Update" | "Delete")[];
  visible_when: any;
  except_roles: string[];
  message?: string;
}

export interface AccessColumnRule {
  id: string;
  table_id: string;
  fields: string[];
  mode: "Hide" | "Mask";
  except_roles: string[];
  message?: string;
}

export interface AccessManifest {
  rows: AccessRowRule[];
  columns: AccessColumnRule[];
}

export interface AppManifest {
  slug: string;
  title: string;
  description: string;
  organization_code: string;
  department: string;
  herm_capability_id?: string;
  custom_domain?: string;
  custom_domain_verified: boolean;
  tables?: AppTable[];
  relationships?: TableRelationship[];
  views: AppView[];
  pages?: AppPage[];
  ceds_mappings: Record<string, string>;
  collaborators?: Collaborator[];
  status?: "Published" | "Collaborating" | "Draft";
  workspace_id?: string;
  access?: AccessManifest;
  version?: number;
}

export interface Workspace {
  id: string;
  name: string;
  code?: string;
  organization?: string;
  department: string;
  description: string;
  icon: string;
  lead: string;
  appCount: number;
  visibility: "restricted" | "departmental" | "institutional";
  data_classification?: string;
  collaborators: Collaborator[];
}

export interface Persona {
  eppn: string;
  name: string;
  affiliation: "faculty" | "student" | "staff" | "compliance" | "central_admin";
  department: string;
  roleTitle: string;
  isAdmin: boolean;
}

export interface RegisteredApp {
  slug: string;
  title: string;
  orgCode: string;
  department: string;
  customDomain: string;
  verified: boolean;
  hermCapability: string;
  cedsDomain: string;
  status: "Published" | "Collaborating" | "Draft";
  updatedAt: string;
  recordsCount: number;
  workspaceId: string;
  collaborators: Collaborator[];
  manifest: AppManifest;
}

export interface DatasetField {
  name: string;
  label: string;
  field_type: string;
  required: boolean;
  ferpa_sensitive: boolean;
  ceds_code?: string;
}

/** One field of a catalog entry. A restricted field has no name, type or flags: only its label, "a restricted field". */
export interface CatalogField {
  name?: string;
  label: string;
  description?: string;
  field_type?: string;
  required?: boolean;
  ferpa_sensitive?: boolean;
  ceds_code?: string | null;
  restricted?: boolean;
}

/** An entry of the data catalog (data layer phase 2d): metadata and a synthetic sample, never a stored value. */
export interface CatalogEntry {
  /** The id older routes use: the published id for a published dataset, the dataset id for an app table. */
  id: string;
  dataset_id?: string;
  kind?: "table" | "published";
  name: string;
  description: string;
  department: string;
  organization: string;
  sensitivity_level: string;
  herm_capability_id?: string | null;
  unit?: { id: string | null; name: string; code: string | null };
  /** The steward position. Null when none is set. */
  steward?: { position_key: string; position: string | null } | null;
  /** The fields a request for access must carry: some of reason, project, duration, agreement_reference. */
  request_fields?: string[];
  fields: CatalogField[];
  categories?: { id: string; name: string }[];
  used_by_apps?: number;
  /** Null when the group is under the threshold. */
  record_count: number | null;
  size?: { masked: boolean; approx?: number; label: string };
  freshness?: string | null;
  sample?: { synthetic: boolean; note: string; rows: Record<string, unknown>[] };
  published_at?: string;
  app_title?: string;
}

export interface CatalogFacet {
  name: string;
  count: number;
}

export interface CatalogResult {
  total: number;
  truncated: boolean;
  datasets: CatalogEntry[];
  facets: { units: CatalogFacet[]; functions: CatalogFacet[]; categories: CatalogFacet[] };
}

export interface PublishedDataset {
  id: string;
  name: string;
  description: string;
  department: string;
  organization: string;
  sensitivity_level: string;
  herm_capability_id?: string;
  fields: DatasetField[];
  record_count: number;
  published_at: string;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, any>;
}

export interface McpResource {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpPrompt {
  name: string;
  description: string;
  arguments?: { name: string; description: string; required: boolean }[];
}

export interface McpOverview {
  protocol: string;
  protocol_version: string;
  server_info: {
    name: string;
    version: string;
    description: string;
  };
  capabilities: {
    tools: { count: number; items: string[] };
    resources: { count: number; uris: string[] };
    prompts: { count: number; items: string[] };
  };
  live_metrics: {
    published_datasets: number;
    dataset_relationships: number;
    compliance_frameworks: string[];
  };
}

export interface WorkflowPredicate {
  field_name: string;
  operator: "Equals" | "NotEquals" | "GreaterThan" | "LessThan" | "Contains";
  expected_value: string;
}

export type WorkflowTriggerEvent =
  | { type: "RecordCreated" }
  | { type: "RecordUpdated" }
  | { type: "FieldChanged"; field_name: string }
  | { type: "StatusChanged"; to_status: string };

export type WorkflowActionItem =
  | { type: "NotifyCollaborator"; role: string; message_template: string }
  | { type: "UpdateRecordStatus"; new_status: string }
  | { type: "CreateLedgerAuditEntry"; summary: string; oscal_control: string }
  | { type: "WebhookDispatch"; webhook_id: string };

export type ProcessStepKind =
  | {
      Service: {
        action:
          | { NotifyCollaborator: { role: string; message_template: string } }
          | { UpdateRecordStatus: { new_status: string } }
          | { CreateLedgerAuditEntry: { summary: string; oscal_control: string } }
          | { WebhookDispatch: { webhook_id: string } };
      };
    }
  | {
      UserTask: {
        /** The old free-text role. Empty when `approver` says who decides. */
        role: string;
        prompt: string;
        approve: any[];
        reject: any[];
        approver?: ApproverSpec;
        /** Process v2 phase 4: one person decides, or a committee votes. Left out means one person. */
        decision?: "Single" | "AllOf" | { AtLeast: number };
        /** Process v2 phase 3: when the step is due, and what happens then. No action approves or rejects. */
        due?: { days: number };
        on_due?: ("Remind" | "EscalateUp" | { Fail: { reason: string } } | { Escalate: { approver: ApproverSpec } })[];
      };
    }
  | {
      /** Process v2 phase 2: the steps of the first arm whose conditions hold run, or else `otherwise`. */
      Branch: {
        branches: { when: WorkflowPredicate[]; steps: ProcessStepItem[] }[];
        otherwise: ProcessStepItem[];
      };
    };

/** Who decides a user task (approvers phase 3). */
export type ApproverSpec =
  | { Position: { key: string; from: "Submitter" | "Workspace"; walk_up: boolean } }
  | { Person: { eppn: string } }
  | { Role: { name: string } };

export interface ProcessStepItem {
  id: string;
  when: WorkflowPredicate[];
  kind: ProcessStepKind;
}

export interface WorkflowAutomationRule {
  id: string;
  app_slug: string;
  name: string;
  description: string;
  enabled: boolean;
  trigger: WorkflowTriggerEvent;
  predicates: WorkflowPredicate[];
  actions: WorkflowActionItem[];
  steps?: ProcessStepItem[];
}

export interface LedgerEntryItem {
  sequence: number;
  timestamp_iso: string;
  previous_hash: string;
  principal: string;
  organization_code: string;
  app_slug?: string;
  decision_type: string;
  oscal_control_id: string;
  /** The control's title in the NIST catalog, when the control is in one. */
  control_title?: string | null;
  rationale: string;
  payload?: Record<string, any>;
  payload_hash: string;
  entry_hash: string;
}



export interface OrganizationNode {
  id: string;
  parent_id: string | null;
  name: string;
  code: string;
  org_type: string;
  hierarchy_key?: string;
  synthetic?: boolean;
}

export interface OrgRole {
  id: string;
  person_id: string;
  eppn: string;
  organization_id: string;
  role_title: string;
  scoped_affiliation: string;
  is_primary: boolean;
  source: string;
}

export interface GuardRule {
  template: string;
  affiliations?: string[];
  unit_ids?: string[];
}

export interface WorkspaceGuardRecord {
  workspace_id: string;
  version: number;
  rules: GuardRule[] | null;
  compiled: string;
  sentences?: string[];
  reason: string;
  created_by: string;
  created_at: string;
}
