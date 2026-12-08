import type { TokenScope } from "./tokenScope";
export interface AdminOverviewData {
  server: {
    version: string;
    applied_migrations: string[];
    database_worker_count: number;
  };
  people: {
    active: number;
    on_hold: number;
    inactive: number;
    platform_admins: number;
    active_tokens: Record<string, number>;
  };
  organization: {
    unit_count: number;
  };
  workspaces: {
    workspace_count: number;
    app_count: number;
  };
  processes: {
    waiting_instance_count: number;
    /** Admin console phase 6: waiting instances older than the `process.stale_days` setting. */
    stale?: number;
  };
  proposals?: {
    pending: number;
  };
  ledger: {
    entry_count: number;
    head_hash: string;
    /** Admin console phase 7: the newest entries, each with the title of its control. */
    recent?: { sequence: number; timestamp_iso: string; principal: string; decision_type: string; oscal_control_id: string; control_title: string | null; rationale: string }[];
  };
  jobs?: {
    queue_depth: number;
    oldest_queued_age_secs: number | null;
    failed_last_24h: number;
  };
  /** Lifecycle phase 3: true while any retention policy still has the placeholder basis. */
  retention?: { placeholder: boolean };
  /** Integrations phase 5: webhooks that are failing or off, and deliveries that ended dead in the last day. */
  outbound?: { webhooks_failing: number; webhooks_disabled: number; deliveries_dead_last_day: number };
  /** Sensitive content phase 4: open findings, the oldest, the last finished scan, tables no scan has covered, and matches inside authorized stores. */
  sensitive_content?: { open: number; oldest_open: string | null; last_scan: string | null; tables_never_scanned: number; expected: number };
  /** Workflows phase 11: the number of flows, those that cross workspaces, tripped flows, and the work items the last nightly reconcile repaired. */
  flows?: { total: number; cross_workspace: number; tripped: number; work_drift_repaired: number | null };
  /** Connections phase 6: data connections by health, and the age of the oldest successful sync of one that is on. */
  connections?: { healthy: number; failing: number; needs_review: number; disabled: number; oldest_success_age_secs: number | null };
  files?: {
    scanner: { configured: boolean; reachable: boolean; last_result: string | null };
    error: number;
    skipped: number;
    pending: number;
    infected: number;
  };
}

export interface ProposalCheck {
  name: string;
  outcome: "pass" | "warn" | "fail";
  messages: string[];
}

export interface ProposalRow {
  id: string;
  proposal_id: string;
  workspace_id: string;
  app_slug: string;
  base_version: number | null;
  /** SHA-256 of the manifest, page sources and rules. An approval sends it back. */
  digest: string;
  status: "Pending" | "Approved" | "Rejected" | "Superseded";
  summary: string;
  proposed_by: string;
  decided_by: string | null;
  created_at: string;
  decided_at: string | null;
  checks: ProposalCheck[];
  changes: string[];
  /** What the proposal needs now, and who can give it. Absent on proposals made before authority existed. */
  authority?: ProposalAuthority;
}

export interface ProposalAuthority {
  tier: "Low" | "Moderate" | "High";
  path: "direct" | "second_person" | "approver";
  path_sentence: string;
  resolved: { eppn: string; display_name: string }[];
  no_approver: boolean;
  /** The unit admins to ask when nobody holds the position. */
  contact: string[];
  reasons_detail: { sentence: string; remedy: string | null; control_id: string | null }[];
}

/** What a direct save came to: live at once, or waiting for a person to decide. */
export type SaveOutcome = { status: "live" } | { status: "pending"; proposalId: string };

export interface AdminJobRow {
  id: string;
  kind: string;
  /** The kind's plain name and one sentence. A kind the server does not know has its own name and no sentence. */
  title?: string;
  description?: string;
  owner: string;
  state: "queued" | "running" | "done" | "failed" | "cancelled";
  progress: number | null;
  attempts: number;
  created: string;
  age: number;
  last_log_line: string | null;
  error?: string | null;
}

export interface AdminJobsResponse {
  rows: AdminJobRow[];
  next_cursor: string | null;
}

export interface AdminJobDetail extends AdminJobRow {
  progress_done: number;
  progress_total: number | null;
  result?: any;
  error?: string | null;
  log: string[];
  cancel_requested: boolean;
  created_by: string;
  created_at: string;
  started_at?: string | null;
  finished_at?: string | null;
}

import { CatalogResult, Collaborator, LedgerEntryItem, OrganizationNode, OrgRole, PublishedDataset, Workspace } from "./types";
export type { OrganizationNode };

export interface PolicyRef {
  id: string;
  description: string;
  /** The address of the library rule bound to this policy, when there is one. */
  rule?: string;
}

export interface AdminWorkspaceRow {
  id: string;
  name: string;
  code: string;
  unit_name: string;
  classification: string;
  visibility: string;
  owners: string[];
  collaborator_count: number;
  app_count: number;
  record_count: number;
  created: string;
  organization_id?: string;
  description?: string;
}

export interface AdminAppRow {
  slug: string;
  title: string;
  workspace: string;
  version: string;
  table_count: number;
  page_count: number;
  custom_page_count: number;
  record_count_per_table: Record<string, number>;
  updated: string;
}

export interface AdminWorkspaceDetail {
  id: string;
  name: string;
  code: string;
  unit_name: string;
  classification: string;
  visibility: string;
  owners: string[];
  collaborator_count: number;
  app_count: number;
  record_count: number;
  created: string;
  organization_id?: string;
  description?: string;
  collaborators: {
    id: string;
    workspace_id: string;
    eppn: string;
    name: string;
    role: string;
    scoped_affiliation: string;
    department: string;
    added_at: string;
  }[];
  apps: AdminAppRow[];
}

export interface AdminPatchWorkspacePayload {
  organization_id?: string;
  data_classification?: string;
  visibility?: string;
  reason: string;
}

export interface AdminUserRow {
  id: string;
  user_name: string;
  display_name: string;
  email: string;
  affiliation: string;
  units: { id: string; name: string }[];
  active: boolean;
  hold: boolean;
  platform_admin: boolean;
  unit_admin_of: { id: string; name: string }[];
  active_agent_tokens: number;
  latest_token_use: string | null;
}

export interface AdminUserDetail {
  user: AdminUserRow;
  appointments: {
    organization_id: string;
    unit: string;
    scoped_affiliation: string;
    role_title: string;
    source: string;
  }[];
  workspace_memberships: { workspace_id: string; role: string }[];
  tokens: {
    id: string;
    kind: string;
    label: string;
    created_at: string;
    expires_at: string;
    last_used_at: string | null;
    revoked: boolean;
    scope?: TokenScope | null;
  }[];
  ledger: { timestamp?: string; decision_type: string; rationale: string }[];
}

export interface NewAdminUser {
  userName: string;
  name: string;
  email: string;
  affiliation: string;
  department: string;
  title: string;
  reason: string;
}

export interface PositionTypeRow {
  key: string;
  name: string;
  description: string;
  org_types: string[];
  max_holders: number;
  retired: boolean;
  holder_count: number;
}

export interface NewPositionType {
  key: string;
  name: string;
  description: string;
  org_types: string[];
  max_holders: number;
  reason: string;
}

export interface VacancyRow {
  unit: { id: string; name: string };
  org_type: string;
  position: { key: string; name: string };
}

export interface UnitPositionRow {
  key: string;
  name: string;
  description: string;
  max_holders: number;
  holders: { eppn: string; display_name: string; source: string }[];
}

/** One comment on a record. A removed comment has no body. */
/** One write to one record. `changes` maps a field to its old and new values, or to `{ changed: true }` when masked. */
export interface HistoryEntry {
  id: number;
  record_id: string;
  table_id: string;
  version: number;
  action: string;
  changes: Record<string, { old?: unknown; new?: unknown; changed?: boolean }>;
  actor: string;
  actor_name: string;
  actor_kind: string;
  token_label: string | null;
  at: string;
}

/** One release of sensitive fields that named this record. */
export interface DisclosureEntry {
  id: string;
  at: string;
  actor: string;
  actor_name?: string;
  kind: string;
  record_count: number;
  fields: string[];
  recipient?: string | null;
}

export interface CommentRow {
  id: string;
  record_id: string;
  parent_id: string | null;
  author: string;
  author_name: string;
  body: string | null;
  mentions: string[];
  deleted: boolean;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
}

export interface Mentionable {
  eppn: string;
  name: string;
}

/** A request for access, as the server fills it in on a refusal. */
export interface AccessRequestBody {
  object_kind: "app" | "workspace";
  object_id: string;
  role: string;
  clearance?: string | null;
  reason: string;
  days: number;
}

/** A request for access made from a catalog entry (data layer phase 2e). Only the fields the dataset's form lists are sent. */
export interface DatasetAccessRequestBody {
  object_kind: "dataset";
  /** The dataset id. */
  object_id: string;
  role?: string;
  reason?: string;
  project?: string;
  /** Whole days. */
  days?: number;
  agreement_reference?: string;
}

/** Where a catalog request goes: to the people who hold the steward position, or by the access rules when nobody does. */
export interface AccessRequestRouting {
  to: "steward" | "approver";
  position?: string;
  position_name?: string;
  holders?: string[];
  fallback?: boolean;
  sentence: string;
}

export interface AccessRequest {
  id: string;
  status: "Waiting for person" | "Pending" | "Approved" | "Rejected" | "Withdrawn" | "Expired";
  route: "auto" | "self" | "approver";
  days: number;
  object_kind?: string;
  object_id?: string;
  role?: string;
  reason?: string;
  requester?: string;
  task?: string | null;
  filed_by_client?: string | null;
  waiting_on?: string[];
  ends_at?: string | null;
  dataset_id?: string | null;
  answers?: Record<string, unknown>;
  routing?: AccessRequestRouting;
  /** The reason a person gave when they decided it. */
  decision_note?: string | null;
  /** What the request is for, in words. */
  object?: string;
}

export interface AccessRequestRule {
  id: string;
  organization: string;
  sentence: string;
  retired_at: string | null;
}

/** Policy and OSCAL (admin console phase 5). */
export interface PolicyVersionRow {
  id: string;
  version: number;
  status: "Draft" | "Active" | "Retired";
  note: string;
  created_by: string;
  created_at: string;
  activated_by: string | null;
  activated_at: string | null;
  /** Present on one version, absent from a list. */
  source?: string;
}
export interface PolicySummary {
  id: string;
  key: string;
  effect: "permit" | "forbid";
  oscal: string;
  source: string;
  description: string;
  text: string;
}
export interface PolicyProblem {
  message: string;
  line: number;
  column: number;
}
export interface PolicyCaseRow {
  id: string;
  name: string;
  principal: unknown;
  action: string;
  resource: unknown;
  expected: "Allow" | "Deny";
  created_by: string;
  created_at: string;
}
export interface PolicyCaseResult {
  name: string;
  expected: string;
  actual: string;
  pass: boolean;
  error: string;
}
export interface PolicyCaseRun {
  version: PolicyVersionRow;
  results: PolicyCaseResult[];
  passed: number;
  failed: number;
}
export interface PolicySimulation {
  version: number;
  decision: "Allow" | "Deny";
  reasons: string[];
  diagnostics: string[];
  deciding_policy: { id: string; description: string } | null;
}
export interface OscalRequirement {
  control_id: string;
  control_title: string | null;
  catalog: string | null;
  family_title: string | null;
  baselines: string[];
  statement: string;
  status: string;
  policy_ids: string[];
  evidence_count: number;
  latest_evidence: string | null;
  edited: boolean;
}

export interface OscalCatalogRow {
  control_id: string;
  control_title: string;
  catalog: string;
  family_id: string;
  family_title: string;
  baselines: string[];
  has_requirement: boolean;
  status: string | null;
}
export type OscalCounts = Record<"implemented" | "partial" | "planned" | "alternative" | "not-applicable" | "none", number>;
export interface OscalCoverage {
  catalog: string;
  baseline: string | null;
  total: number;
  with_evidence: number;
  counts: OscalCounts;
  families: { family_id: string; family_title: string; total: number; counts: OscalCounts }[];
}
export interface OscalGap {
  control_id: string;
  control_title: string;
  catalog: string;
  family_id: string;
  family_title: string;
}

export class ApiError extends Error {
  public status: number;
  public details?: any;
  /** One of the server's closed list of error codes. Absent from an older server. */
  public code?: string;
  /** The policy that decided, on a denial. */
  public policy?: PolicyRef;
  /** The bad inputs, on a bad request. */
  public fields?: Record<string, string>;
  /** What to do about it, when the server knows. */
  public remedy?: string;
  public reason?: string;
  /** On a refusal: what to send to ask for the access that was withheld. */
  public request?: AccessRequestBody;

  constructor(status: number, message: string, details?: any) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
    if (details && typeof details === "object") {
      if (typeof details.code === "string") this.code = details.code;
      if (details.policy && typeof details.policy.description === "string") this.policy = details.policy;
      if (details.fields && typeof details.fields === "object") this.fields = details.fields;
      if (typeof details.remedy === "string") this.remedy = details.remedy;
      if (typeof details.reason === "string") this.reason = details.reason;
      if (details.request && typeof details.request === "object") this.request = details.request;
    }
  }
}

let activeToken: string | null = null;

/**
 * Sets the token that requests carry. With `persist` false the token lives in memory only, so a
 * reload goes back to the stored one. A view-as token is set this way, because a reload would
 * otherwise keep the view and lose its banner.
 */
export const setAuthToken = (token: string | null, persist = true) => {
  activeToken = token;
  if (persist && typeof window !== "undefined") {
    if (token) {
      localStorage.setItem("scaffoldry_token", token);
    } else {
      localStorage.removeItem("scaffoldry_token");
    }
  }
};

/** A stored record. `version` changes by one on every save. */
export interface AppRecord {
  id: string;
  app_slug?: string;
  data: Record<string, any>;
  version: number;
  created_at?: string;
  created_by?: string | null;
}

/** An app the signed-in person can reach. `scope` says how: through a workspace role, on this app only, or as an administrator. */
export interface MyApp {
  slug: string;
  title: string;
  description: string;
  department: string;
  workspace_id: string;
  scope: "admin" | "workspace" | "app";
}

export const getAuthToken = (): string | null => {
  if (activeToken) return activeToken;
  if (typeof window !== "undefined") {
    return localStorage.getItem("scaffoldry_token");
  }
  return null;
};

export const getBaseUrl = (): string => {
  const envUrl = (import.meta as any).env?.VITE_API_BASE_URL;
  return envUrl || "/api/v1";
};

/** Sends a request with the session's token and throws an `ApiError` for any answer that is not a success. */
const fetchChecked = async (path: string, options: RequestInit = {}): Promise<Response> => {
  const baseUrl = getBaseUrl();
  const token = getAuthToken();

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const url = `${baseUrl}${path}`;
  let response: Response;
  try {
    response = await fetch(url, {
      ...options,
      headers,
    });
  } catch (e) {
    // The request never reached a server. Status 0 means "not reachable".
    throw new ApiError(0, e instanceof Error ? e.message : "The server is not reachable.");
  }

  if (!response.ok) {
    let errorMessage = `HTTP ${response.status} ${response.statusText}`;
    let details: any = null;
    try {
      const data = await response.json();
      details = data;
      if (data.error) {
        errorMessage = data.error;
      }
    } catch {
      // Body not JSON
    }
    throw new ApiError(response.status, errorMessage, details);
  }
  return response;
};

const requestFull = async <T>(path: string, options: RequestInit = {}): Promise<{ status: number; data: T }> => {
  const response = await fetchChecked(path, options);
  if (response.status === 204) {
    return { status: 204, data: null as T };
  }

  return { status: response.status, data: await response.json() };
};

/** A file the server sends as text, such as a CSV export. */
const requestText = async (path: string): Promise<string> => (await fetchChecked(path)).text();

/** The answer of `POST /flows/validate`. A problem's path is the step's place in the flow (see `flows/reducer.ts`). */
export interface FlowCheck {
  problems: { message: string; step?: string | null; path?: number[] | null }[];
  grants: string | null;
  parties: string[];
  checks: { name: string; outcome: string; messages: string[] }[];
  description: string[];
}

const queryOf = (q: Record<string, string | number | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p.set(k, String(v));
  const text = p.toString();
  return text ? `?${text}` : "";
};

const request = async <T>(path: string, options: RequestInit = {}): Promise<T> => (await requestFull<T>(path, options)).data;

/** Undoes a batch of record changes. The answer names the batch the undo wrote, which undoes the undo. */
export const undoBatch = (appSlug: string, batchId: string): Promise<{ batch_id: string; records: number }> =>
  request(`/apps/${encodeURIComponent(appSlug)}/history/${encodeURIComponent(batchId)}/undo`, {
    method: "POST",
    body: JSON.stringify({}),
  });

/** Optional write scope for record endpoints: server batch UUID header and non-default table path. */
export interface RecordWriteOptions {
  batchId?: string;
  tableId?: string;
}

const resolveRecordWriteOptions = (
  batchIdOrOptions?: string | RecordWriteOptions,
  tableIdArg?: string
): RecordWriteOptions => {
  if (typeof batchIdOrOptions === "object" && batchIdOrOptions !== null) {
    return batchIdOrOptions;
  }
  return { batchId: batchIdOrOptions, tableId: tableIdArg };
};

const recordCollectionPath = (slug: string, tableId?: string): string =>
  tableId
    ? `/apps/${encodeURIComponent(slug)}/tables/${encodeURIComponent(tableId)}/records`
    : `/apps/${encodeURIComponent(slug)}/records`;

const recordItemPath = (slug: string, id: string, tableId?: string): string =>
  `${recordCollectionPath(slug, tableId)}/${encodeURIComponent(id)}`;

/** Writes the old values of some fields of a record back, as one new version. */
export const restoreRecord = (appSlug: string, recordId: string, body: { to_version: number; fields?: string[]; version: number }) =>
  request<Record<string, unknown>>(`/apps/${appSlug}/records/${recordId}/restore`, { method: "POST", body: JSON.stringify(body) });

export interface TrashEntry {
  record_id: string;
  table_id: string;
  title: string;
  deleted_by: string;
  deleted_by_name: string;
  deleted_at: string;
  delete_batch: string;
  days_left: number;
}

/** What is in the trash of an app, newest first. */
export const listTrash = (appSlug: string, cursor?: string): Promise<{ entries: TrashEntry[]; next_cursor: string | null }> =>
  request(`/apps/${appSlug}/trash${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);

/** Brings back one record, or the whole batch when given a delete batch id. */
export const restoreTrash = (appSlug: string, what: string): Promise<{ restored: number; batch_id: string }> =>
  request(`/apps/${appSlug}/trash/${encodeURIComponent(what)}/restore`, { method: "POST", body: JSON.stringify({}) });

/** A file a record holds in an attachment field, as the record stores it. */
export interface StoredFile {
  ref_id: string;
  name: string;
  size: number;
  media_type: string;
}

/** A file as the record's file list reports it, with its scan state. */
export interface RecordFile extends StoredFile {
  field: string;
  scan_state: "pending" | "clean" | "infected" | "error" | "skipped" | string;
  /** Whether the text was read for sensitive content: `clean`, `found`, `unsupported`, or `skipped` for not yet. */
  content_scan_state?: "clean" | "found" | "unsupported" | "skipped" | string;
}

/** The files of a record. `fields` names the attachment fields the person may read, and no others. */
export interface RecordFiles {
  fields: string[];
  files: RecordFile[];
}

export interface UploadedFile extends StoredFile {
  scan_state: string;
}

export const listRecordFiles = (appSlug: string, recordId: string): Promise<RecordFiles> =>
  request(`/apps/${appSlug}/records/${encodeURIComponent(recordId)}/files`);

/** Downloads a file through the record and field checks. The bytes come back as a Blob. */
export const fetchRecordFile = async (appSlug: string, recordId: string, refId: string): Promise<Blob> => {
  const token = getAuthToken();
  let response: Response;
  try {
    response = await fetch(`${getBaseUrl()}/apps/${appSlug}/records/${encodeURIComponent(recordId)}/files/${encodeURIComponent(refId)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  } catch (e) {
    throw new ApiError(0, e instanceof Error ? e.message : "The server is not reachable.");
  }
  if (!response.ok) {
    let details: any = null;
    try {
      details = await response.json();
    } catch {
      // Not JSON.
    }
    throw new ApiError(response.status, details?.error ?? `HTTP ${response.status}`, details);
  }
  return response.blob();
};

export interface UploadOptions {
  onProgress?: (sent: number, total: number) => void;
  signal?: AbortSignal;
}

/** Uploads one file. It uses XMLHttpRequest because `fetch` reports no upload progress. */
export const uploadRecordFile = (appSlug: string, file: File, opts: UploadOptions = {}): Promise<UploadedFile> =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${getBaseUrl()}/apps/${appSlug}/files`);
    const token = getAuthToken();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    // A header holds Latin-1 only, so the name travels percent-encoded.
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) opts.onProgress?.(e.loaded, e.total);
    };
    xhr.onload = () => {
      let body: any = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // Not JSON.
      }
      if (xhr.status >= 200 && xhr.status < 300 && body) resolve(body as UploadedFile);
      else reject(new ApiError(xhr.status, body?.error ?? `HTTP ${xhr.status}`, body));
    };
    xhr.onerror = () => reject(new ApiError(0, "The server is not reachable."));
    xhr.onabort = () => reject(new DOMException("The upload was cancelled.", "AbortError"));
    opts.signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(file);
  });

/** What a legal hold covers. A query hold names field = value pairs a record must contain. */
export interface HoldScope {
  scope_kind: "workspace" | "app" | "table" | "query";
  workspace_id?: string | null;
  app_slug?: string | null;
  table_id?: string | null;
  filter?: Record<string, string> | null;
  include_future?: boolean;
}

/** One notice in the signed-in person's inbox (notifications phase 1). Names and links only. */
export interface InboxNotice {
  id: string;
  kind: string;
  app_slug: string | null;
  title: string;
  body: string;
  link: { path?: string; [key: string]: unknown } | null;
  created_at: string;
  read: boolean;
}

/** A policy as the console lists it (policy library phase 6). */
export interface AdminLibraryPolicy {
  id: string;
  key: string;
  title: string;
  summary: string;
  organization_id: string;
  unit_name?: string | null;
  owner: Record<string, any>;
  review_every_days: number;
  last_reviewed_at: string | null;
  last_reviewed_by: string | null;
  due: boolean;
  status: string;
  rule_counts?: Record<string, number>;
  open_questions?: number;
}

/** One list of the health screen: its whole count and up to 50 items, each with a link. */
export interface HealthList<T> {
  count: number;
  items: (T & { link: string })[];
}

export interface LibraryHealth {
  no_published_rule: HealthList<{ policy_id: string; policy_key: string; title: string }>;
  guidance_only: HealthList<{ rule_id: string; rule_key: string; policy_id: string; policy_key: string; why: string }>;
  sources: HealthList<{ source_id: string; title: string; policy_id: string; policy_key: string; problem: string | null }>;
  review: HealthList<{ policy_id: string; policy_key: string; title: string; past_review: boolean; oldest_open_question_days: number | null }>;
}

/** One side of a changed source. The text is untrusted: it is shown as text, never as markup. */
export interface SnapshotSide {
  snapshot_id: string;
  taken_at: string;
  text_origin: "fetched" | "supplied";
  untrusted_text: string;
}

export interface SourceComparison {
  old: SnapshotSide | null;
  new: SnapshotSide | null;
  /** The passages published rules cite in the old text. */
  cited: string[];
}

/** A secret as the server lists it: never its value. */
export interface SecretListing {
  name: string;
  created_by: string;
  created_at: string;
  rotated_at: string | null;
  /** How many things name this secret. */
  references: number;
}

/** One line of the outbound allowlist: a host or a network, and the ports it may use. */
export interface EgressEntry {
  host?: string;
  cidr?: string;
  ports: number[];
}

/** What the outbound check says of a host and port, in words. */
export interface EgressTestResult {
  host: string;
  port: number;
  allowed: boolean;
  address: string | null;
  explanation: string;
}

/** One run of a data connection: what it did, or why it stopped. */
export interface DataConnectionRun {
  id: string;
  state: "running" | "done" | "unchanged" | "failed";
  started_at: string;
  finished_at: string | null;
  added: number;
  changed: number;
  removed: number;
  unchanged: number;
  error: string | null;
}

/** A data connection, as the console lists it (connections phase 6). A secret is named by the server and never shown. */
export interface DataConnection {
  id: string;
  name: string;
  kind: string;
  dataset_app: string;
  dataset_table: string;
  state: "Healthy" | "Needs review" | "Failing" | "Disabled";
  enabled: boolean;
  review_note: string | null;
  /** The last run in words: `Added 12, changed 3, removed 1`, or its error. */
  last_result: string;
  last_success: string | null;
  next_run: string | null;
  last_run: DataConnectionRun | null;
}

/** A connection's column map, each column with up to three values the last run wrote. */
export interface DataConnectionMapping {
  columns: { source: string; field: string; type: string; key: boolean; sample: unknown[] }[];
  changes: string;
}

/** A webhook across apps, as the console lists it. Its secret is named by the app and never shown here. */
export interface WebhookRow {
  app: string;
  app_title: string;
  id: string;
  name: string;
  host: string;
  events: string[];
  state: "Active" | "Failing" | "Disabled";
  consecutive_failures: number;
  last_success: string | null;
}

/** One delivery in a webhook's call log: never a body. */
export interface WebhookDelivery {
  id: string;
  event: string | null;
  record: string | null;
  state: "queued" | "delivered" | "dead";
  attempts: number;
  last_status: number | null;
  last_error: string | null;
  created_at: string;
  delivered_at: string | null;
}

export interface LegalHold extends HoldScope {
  id: string;
  name: string;
  case_ref: string;
  reason: string;
  /** The scope in words. */
  scope: string;
  count: number;
  created_by: string;
  created_at: string;
  released_by: string | null;
  released_at: string | null;
  active: boolean;
}

export interface LinkOption {
  id: string;
  label: string;
  secondary: string | null;
}

/** The records a link may point at: ids and labels only, matched on the query. */
export const listLinkOptions = (
  appSlug: string,
  tableId: string,
  q: string,
  cursor?: string,
): Promise<{ options: LinkOption[]; next_cursor: string | null }> => {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (cursor) params.set("cursor", cursor);
  const query = params.toString();
  return request(`/apps/${appSlug}/tables/${encodeURIComponent(tableId)}/link-options${query ? `?${query}` : ""}`);
};

export interface AggregateQueryOptions {
  function: "count" | "sum" | "avg" | "min" | "max";
  field?: string;
  filter?: Record<string, unknown>;
  groupBy?: string;
}

export interface AggregateGroup {
  key: string;
  group: string;
  value: number;
  count?: number;
}

export interface AggregateResult {
  function: "count" | "sum" | "avg" | "min" | "max";
  field?: string;
  group_by?: string;
  value?: number;
  count?: number;
  groups?: AggregateGroup[];
  has_more?: boolean;
}

/** Totals and group counts computed in one statement over the record index. */
export const aggregateRecords = (
  appSlug: string,
  tableId: string,
  options: AggregateQueryOptions,
): Promise<AggregateResult> => {
  const params = new URLSearchParams();
  params.set("function", options.function);
  if (options.field) params.set("field", options.field);
  if (options.groupBy) params.set("group_by", options.groupBy);
  if (options.filter) params.set("filter", JSON.stringify(options.filter));
  const query = params.toString();
  return request(`/apps/${appSlug}/tables/${encodeURIComponent(tableId)}/aggregate${query ? `?${query}` : ""}`);
};

export interface CollaboratorOption {
  id: string;
  label: string;
  email?: string;
  active?: boolean;
}


export interface AppView {
  id: string;
  app_slug: string;
  table_id: string | null;
  name: string;
  kind: string;
  ownership: "personal" | "collaborative" | "locked";
  owner: string | null;
  config: Record<string, any>;
  version: number;
  created_by: string;
  created_at: string;
  updated_by: string;
  updated_at: string;
}

export interface ViewResponse {
  view: AppView;
  index_state: string;
}

export const listViews = (appSlug: string): Promise<{ views: AppView[] }> => {
  return request(`/apps/${appSlug}/views`);
};

export const createView = (
  appSlug: string,
  payload: {
    table_id?: string;
    name: string;
    kind?: string;
    ownership?: "personal" | "collaborative" | "locked";
    config?: Record<string, any>;
  }
): Promise<ViewResponse> => {
  return request(`/apps/${appSlug}/views`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
};

export const updateView = (
  appSlug: string,
  viewId: string,
  payload: {
    name: string;
    config: Record<string, any>;
    version: number;
  }
): Promise<ViewResponse> => {
  return request(`/apps/${appSlug}/views/${viewId}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
};

export const deleteView = (
  appSlug: string,
  viewId: string
): Promise<{ deleted: boolean; id: string }> => {
  return request(`/apps/${appSlug}/views/${viewId}`, {
    method: "DELETE",
  });
};

/** One level of a grouped view: the groups, with counts. */
export interface ViewGroups {
  level: number;
  field: string;
  items: { key: string; count: number }[];
  has_more: boolean;
}

export interface ViewFooter {
  function: string;
  value: number | null;
  unsupported?: boolean;
}

/** What running a view returns: the groups of the next level, or the rows of a group (or of the whole view). */
export interface ViewData {
  view_id: string;
  groups?: ViewGroups;
  records?: { id: string; data: Record<string, any> }[];
  next_cursor?: string | null;
  /** On the first page only. A hidden field has none. */
  footers?: Record<string, ViewFooter>;
  /** Present when a window was asked for: where it began (null for the last page) and how it was found. */
  window?: { offset: number | null; strategy: "offset" | "anchor" | "reverse" };
  /** Present when `count: "exact"` was asked for. `at_least` means the count ran out of time. */
  count?: { value: number; exact: true } | { at_least: number };
  /** Present for a calendar: the events shown, how many the range holds, and how many are not shown. */
  calendar?: { shown: number; total: number; more: number; at_least?: boolean };
  /** Present for a summary view: its groups and one value for each measure, 200 groups at most. */
  summary?: { columns: string[]; groups: { key: string[]; values: (number | null)[] }[]; has_more: boolean };
}

/**
 * Runs a view on the server. `groupPath` holds the key chosen at each level so far. The server filters, sorts,
 * groups and totals. The browser only draws.
 */
export const runView = (
  appSlug: string,
  viewId: string,
  opts: { groupPath?: string[]; cursor?: string; limit?: number; offset?: number; last?: boolean; count?: "exact"; from?: string; to?: string } = {}
): Promise<ViewData> => {
  const q = new URLSearchParams();
  if (opts.from) q.set("from", opts.from);
  if (opts.to) q.set("to", opts.to);
  if (opts.offset !== undefined) q.set("offset", String(opts.offset));
  if (opts.last) q.set("last", "true");
  if (opts.count) q.set("count", opts.count);
  if (opts.groupPath?.length) q.set("group_path", JSON.stringify(opts.groupPath));
  if (opts.cursor) q.set("cursor", opts.cursor);
  if (opts.limit) q.set("limit", String(opts.limit));
  const qs = q.toString();
  return request(`/apps/${appSlug}/views/${viewId}/data${qs ? `?${qs}` : ""}`);
};

/** A shared link, as the lists show it. The token is never in one: it is shown once, when the link is made. */
export interface ShareRow {
  id: string;
  app: string;
  view_id: string;
  scope: "institution" | "public";
  allow_download: boolean;
  expires_at: string;
  created_by: string;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  use_count: number;
  state: "Active" | "Revoked" | "Expired";
}

/** What a person may choose when they make a link: the scopes that are on, and whether a public one is possible here. */
export interface ShareOptions {
  scopes: string[];
  public: { allowed: boolean; reason: string | null };
  default_days: number;
  max_days: number;
}

export interface CreatedShare {
  share: ShareRow;
  /** Shown once. The server keeps only its hash. */
  token: string;
  link: string;
  /** What the creator should know before they hand the link on. */
  warnings: string[];
}

export interface SharedViewInfo {
  name: string;
  kind: string;
  app_title: string | null;
  scope: "institution" | "public";
  allow_download: boolean;
  expires_at: string;
}

/** One widget of a dashboard, run on the server. `select` is the selected row's value of the source field. */
export interface DashboardWidgetData {
  widget_id: string;
  kind: "view" | "chart" | "stat" | "text" | "page";
  /** What the server filtered by, when it was asked to. */
  selected: { field: string; value: string } | null;
  data: ViewData & { stat?: { fn: string | null; field: string | null; value: number } };
}

export const dashboardWidget = (appSlug: string, viewId: string, widgetId: string, opts: { select?: string; cursor?: string; limit?: number } = {}): Promise<DashboardWidgetData> => {
  const q = new URLSearchParams();
  if (opts.select !== undefined) q.set("select", opts.select);
  if (opts.cursor) q.set("cursor", opts.cursor);
  if (opts.limit) q.set("limit", String(opts.limit));
  const qs = q.toString();
  return request(`/apps/${encodeURIComponent(appSlug)}/views/${encodeURIComponent(viewId)}/widgets/${encodeURIComponent(widgetId)}${qs ? `?${qs}` : ""}`);
};

export const duplicateView = (
  appSlug: string,
  viewId: string
): Promise<ViewResponse> => {
  return request(`/apps/${appSlug}/views/${viewId}/duplicate`, {
    method: "POST",
    body: JSON.stringify({}),
  });
};

/** Search the directory for collaborators who can read the app. */
export const listCollaborators = (
  appSlug: string,
  q?: string,
): Promise<{ collaborators: CollaboratorOption[] }> => {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  const query = params.toString();
  return request(`/apps/${appSlug}/collaborators${query ? `?${query}` : ""}`);
};

/** The document for a custom page, as one string. It is shown in a sandboxed frame and is never a page of its own. */
export const getPage = (appSlug: string, pageId: string): Promise<{ html: string }> =>
  request(`/apps/${encodeURIComponent(appSlug)}/pages/${encodeURIComponent(pageId)}`);

/** One call a custom page makes. The server bounds it by the page's grants and by the caller's own rights. */
export const callPage = (appSlug: string, pageId: string, args: Record<string, unknown>): Promise<unknown> =>
  request(`/apps/${encodeURIComponent(appSlug)}/pages/${encodeURIComponent(pageId)}/call`, { method: "POST", body: JSON.stringify(args) });

/** What an outside app's sign-in request asks the person to agree to. */
export interface OAuthConsent {
  client: { client_id: string; name: string; operator: string; callback_origin: string; kind?: string };
  /** An AI tool's choices of what it may do, when the app is one. */
  choices?: { id: string; sentence: string }[];
  /** How long an AI tool's session lasts, in hours. */
  session_hours?: number;
  /** The toolsets an AI tool may be given, with the ticks the server worked out from the OAuth scope. `core` is always on. */
  toolsets?: { id: string; sentence: string; always_on: boolean; selected: boolean }[];
  /** The ceiling, in sentences. */
  sentences: string[];
  /** The person already agreed to exactly this. */
  remembered: boolean;
  user: { eppn: string; name: string };
}

/** An outside app the person has agreed to. */
export interface Connection {
  client_id: string;
  name: string;
  operator: string;
  status: string;
  sentences: string[];
  connected_at: string;
}


// ---- Access (access-model phase 11) ----------------------------------------------------------------------------------

export interface AccessHierarchy {
  key: string;
  name: string;
  kind: string;
  source: string;
  status: string;
  created_by: string;
  created_at: string;
  retired_at: string | null;
}

export interface LibraryRuleRow {
  id: string;
  policy_id: string;
  key: string;
  version: number;
  statement: string;
  applies_to: string;
  status: string;
  submitted_by: string;
  submitted_via: "agent" | "person";
}

export interface LibraryRuleReview {
  rule: LibraryRuleRow;
  policy: { id: string; key: string; title: string };
  citations: { snapshot_id: string; passage: string; locator: string; before: string; after: string; text_origin: "fetched" | "supplied" | null; source_title: string | null }[];
  questions: { id: string; question: string; answer: string | null; answered_by: string | null }[];
  previous: LibraryRuleRow | null;
  submitted_by: string;
  submitted_by_name: string;
  submitted_via: "agent" | "person";
}

export interface AuthorityTier {
  tier: "Low" | "Moderate" | "High";
  raised_by: { check: string; sentence: string }[];
  path: "direct" | "second_person" | "approver";
  approver: Record<string, unknown> | null;
  resolved: { eppn: string; display_name: string }[];
  source: { kind: "built_in" | "institution" | "unit"; organization_id?: string; name?: string };
}

export interface AuthorityView {
  organization_id: string;
  unit_name: string;
  tiers: AuthorityTier[];
  rows: { organization_id: string; unit_name: string; tier: string; path: string; approver: Record<string, unknown> | null; has_effect: boolean }[];
  signals: { organization_id: string; unit_name: string; check_name: string; tier: string }[];
}

export interface AuthorityChange {
  id: string;
  organization_id: string;
  unit_name?: string | null;
  change: Record<string, unknown>;
  reason: string;
  status: "Pending" | "Confirmed" | "Rejected" | "Withdrawn";
  proposed_by: string;
  decided_by: string | null;
}

export interface AuthorityImpact {
  proposals: number;
  window_days: number;
  before: { direct: number; second_person: number; approver: number };
  after: { direct: number; second_person: number; approver: number };
  load: { eppn: string; display_name: string; before: number; after: number }[];
  unassigned: { proposal_id: string; workspace_id: string; summary: string }[];
}

/** The last 90 days of real proposals under the matrix as it is now. Counts, approver names and times; never content. */
/** One owner of a workspace and why they have gone. `why` is `inactive`, `on hold`, `no appointment`, or null when they are here. */
export interface OwnershipOwner {
  eppn: string;
  why: string | null;
}

/** What has lost the person who looked after it. */
export interface AppTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  contents: string[];
  needs_classification: string;
}

export interface TemplateUse {
  proposal_id: string;
  app_slug: string;
  approved: boolean;
  checks: { name: string; outcome: string; messages: string[] }[];
}

export interface OwnershipOrphans {
  workspaces: { id: string; name: string; owners: OwnershipOwner[] }[];
  proposals: { id: string; name: string; proposed_by: string; why: string; workspace_id: string }[];
  clients: { id: string; name: string; proposed_by: string; why: string }[];
}

/** What a transfer would do. Nothing is written to get it. */
export interface OwnershipPreview {
  from: string;
  to: string;
  can_transfer: boolean;
  blockers: string[];
  workspaces: {
    id: string;
    name: string;
    to_role: string | null;
    gains: string[];
    loses: string[];
    open_proposals: { id: string; app_slug: string; summary: string }[];
    process_steps: { id: string; app_slug: string; prompt: string }[];
    tokens: { id: string; label: string }[];
  }[];
  clients_from_created: { client_id: string; name: string; status: string }[];
}

export interface AuthorityLoad {
  window_days: number;
  proposals: number;
  paths: { direct: number; second_person: number; approver: number };
  unassigned: number;
  /** `weeks[0]` is the last seven days. Quiet weeks are zeros. */
  approvers: { eppn: string; display_name: string; weeks: number[]; median: number; p95: number; largest: number }[];
  decision_time: { decided: number; median_seconds: number | null; p95_seconds: number | null };
}

/** An outside app as the Outside apps panel shows it. */
export interface AppClientRow {
  client_id: string;
  name: string;
  operator: string;
  kind: "public" | "confidential" | "agent";
  status: "Pending" | "Active" | "Rejected" | "Disabled";
  /** The ceiling as sentences. */
  sentences: string[];
  workspaces: { id: string; name: string }[];
  connected_users: number;
  last_call_at: string | null;
  service_identity: boolean;
}

/** Thirty days of one app's work, oldest first. Quiet days are zeros. */
export interface ClientUsage {
  client_id: string;
  days: { day: string; calls: number; records_read: number; records_written: number }[];
}

/** A trial copy of a proposed app: synthetic records only, owned by the person who made it. */
export interface ProposalTrial {
  trial_id: string;
  proposal_id: string;
  app_slug: string;
  workspace_id: string;
  records: number;
  created_at: string;
  last_opened_at: string;
  expires_at: string;
}

export interface LibraryRuleSummary {
  id: string;
  policy_id: string;
  rule_key: string;
  policy_key: string;
  policy_title: string;
  statement: string;
  applies_to: string;
  last_reviewed_at: string | null;
  enforcement: "Enforced" | "Guidance";
  enforced_by: { id: string; target_kind: string; name: string; state: "Enforced" | "Missing" }[];
  warning: string | null;
}

export interface LibraryPolicyPage {
  policy: { key: string; title: string; summary: string; last_reviewed_at: string | null; organization_id: string };
  rules: LibraryRuleSummary[];
  sources: { title: string; href: string | null; kind: string; state: string; last_checked_at: string | null }[];
}

export interface LibraryRulePage {
  rule: LibraryRuleSummary;
  policy: { key: string; title: string };
  citations: { passage: string; locator: string; before: string; after: string; source_title: string | null }[];
  history: { version: number; statement: string; status: string; decided_by: string | null; decided_at: string | null }[];
}

export interface AccessGrantRow {
  id: number;
  holder_kind: string;
  holder_id: string;
  role: string;
  hierarchy: string | null;
  anchor_kind: string;
  anchor_id: string | null;
  anchor_name?: string;
  depth: number | null;
  domain: string | null;
  clearance: string | null;
  valid_from: string;
  valid_until: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  source: string;
  reason: string;
  created_by: string;
  created_at: string;
}

export interface AccessChange {
  change_id: string;
  kind: "grant" | "hierarchy" | "revoke" | "request_rule";
  grant: Record<string, unknown> | null;
  hierarchy: { key: string; name: string; kind: string; source: string } | null;
  widens: boolean;
  reason: string;
  status: string;
  proposed_by: string;
  proposed_at: string;
  /** `agent` for a change an AI tool drafted. */
  proposed_via?: "person" | "agent";
  /** The person a draft was made for. */
  drafted_for?: string | null;
  /** The AI tool that drafted it, when it signed in as a client. */
  via_client?: string | null;
  task?: string | null;
  /** What the change does, in one sentence. Stored with a draft. */
  sentence?: string | null;
  /** A draft ends seven days after it is stored. */
  expires_at?: string | null;
  expired?: boolean;
}

export interface AccessGrantsPage {
  grants: AccessGrantRow[];
  changes: AccessChange[];
  next_cursor: string | null;
}

export interface AccessImpact {
  change_id: string;
  kind: string;
  gain: { person: string; container: string; to: string }[];
  lose: { person: string; container: string; from: string }[];
  per_role: Record<string, { gain: number; lose: number }>;
  people_considered: number;
  truncated: boolean;
}

export interface NewAccessGrant {
  holder_kind: string;
  holder_id: string;
  role: string;
  hierarchy?: string;
  anchor_kind: string;
  anchor_id?: string;
  depth?: number | null;
  domain?: string;
  clearance?: string;
  source: string;
  valid_until?: string;
  reason: string;
}

export interface AccessExplainGrant {
  grant_id: number | null;
  source: string;
  holder: string;
  role: string;
  anchor: string;
  anchor_name?: string;
  depth: number | null;
  domain: string | null;
  clearance?: string | null;
  path?: string[];
  path_names?: string[];
  axis?: string;
  sealed_by?: string;
}

export interface AccessExplanation {
  person: string;
  object: string;
  role: string | null;
  platform_admin: boolean;
  reached: AccessExplainGrant[];
  missed: AccessExplainGrant[];
  sealed_by: string[];
  policy: unknown;
  guards: unknown[];
  rules: unknown[];
}

export interface AccessReceiptRow {
  id: number;
  at: string;
  actor: string;
  acting_as: string | null;
  action: string;
  object_kind: string;
  object_id: string;
  outcome: string;
  grant_ids: number[];
  policy_ids: string[];
  narrowed_by: string[];
}

export const apiClient = {
  // Authentication & Sessions
  listTokens: async () => {
    // The server sends the list itself. A wrapped list is read the same way.
    const res = await request<any[] | { tokens: any[] }>("/auth/tokens");
    return { tokens: Array.isArray(res) ? res : res?.tokens ?? [] };
  },

  createToken: async (input: { label: string; days?: number; kind?: string; scope?: TokenScope }) => {
    return request<{ token: string; id: string; expires_at: string; label: string; kind: string; scope?: TokenScope }>("/auth/tokens", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  revokeToken: async (id: string) => {
    return request<{ message: string; revoked_id: string }>(`/auth/tokens/${id}`, {
      method: "DELETE",
    });
  },

  getSettings: async () => {
    // The server answers with a flat map of setting key to value.
    return request<Record<string, any>>("/settings");
  },

  updateSetting: async (key: string, value: any, reason?: string) => {
    return request<{ key: string; value: any }>(`/settings/${key}${reason?.trim() ? `?reason=${encodeURIComponent(reason.trim())}` : ""}`, {
      method: "PUT",
      body: JSON.stringify(value),
    });
  },

  getCurrentUser: async () => {
    return request<{
      user: any;
      is_impersonating: boolean;
      original_admin: any;
      is_platform_admin: boolean;
    }>("/auth/me");
  },

  adminListWorkspaces: async (params: Record<string, string | undefined> = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") q.set(k, v);
    }
    const qs = q.toString();
    return request<{ rows: AdminWorkspaceRow[]; next_cursor: string | null }>(
      `/admin/workspaces${qs ? `?${qs}` : ""}`
    );
  },

  adminGetWorkspace: async (id: string) => {
    return request<AdminWorkspaceDetail>(`/admin/workspaces/${encodeURIComponent(id)}`);
  },

  adminPatchWorkspace: async (id: string, payload: AdminPatchWorkspacePayload) => {
    return request<AdminWorkspaceDetail>(`/admin/workspaces/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  adminTransferWorkspaceOwnership: async (id: string, eppn: string, reason: string) => {
    return request<any>(`/admin/workspaces/${encodeURIComponent(id)}/transfer-ownership`, {
      method: "POST",
      body: JSON.stringify({ eppn, reason }),
    });
  },

  adminListApps: async (params: Record<string, string | undefined> = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") q.set(k, v);
    }
    const qs = q.toString();
    return request<{ rows: AdminAppRow[]; next_cursor: string | null }>(
      `/admin/apps${qs ? `?${qs}` : ""}`
    );
  },

  adminListUsers: async (params: Record<string, string | undefined> = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") q.set(k, v);
    }
    const qs = q.toString();
    return request<{ users: AdminUserRow[]; next_cursor: string | null }>(
      `/admin/users${qs ? `?${qs}` : ""}`
    );
  },

  adminGetUser: async (id: string) => {
    return request<AdminUserDetail>(`/admin/users/${encodeURIComponent(id)}`);
  },

  adminCreateUser: async (body: NewAdminUser) => {
    return request<{ user: AdminUserRow }>("/admin/users", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  adminHoldUser: async (id: string, hold: boolean, reason: string) => {
    return request<{ user: AdminUserRow }>(`/admin/users/${encodeURIComponent(id)}/hold`, {
      method: "POST",
      body: JSON.stringify({ hold, reason }),
    });
  },

  adminRevokeTokens: async (id: string, reason: string) => {
    return request<{ revoked: number }>(`/admin/users/${encodeURIComponent(id)}/revoke-tokens`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
  },

  adminListGroups: async () => {
    return request<{ groups: { id: string; name: string; member_count: number }[] }>("/admin/groups");
  },

  revokeAppointment: async (unit: string, eppn: string, affiliation: string, reason: string) => {
    return request<{ revoked: boolean }>(
      `/orgs/${encodeURIComponent(unit)}/appointments/${encodeURIComponent(eppn)}/${encodeURIComponent(affiliation)}`,
      { method: "DELETE", body: JSON.stringify({ reason }) }
    );
  },

  adminListPositions: async () => {
    return request<{ positions: PositionTypeRow[] }>("/admin/positions");
  },

  adminCreatePosition: async (body: NewPositionType) => {
    return request<{ position: PositionTypeRow }>("/admin/positions", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  adminPatchPosition: async (key: string, body: Record<string, unknown>) => {
    return request<{ position: PositionTypeRow }>(`/admin/positions/${encodeURIComponent(key)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  },


  accessHierarchies: async () => request<AccessHierarchy[]>("/admin/hierarchies"),

  accessCreateHierarchy: async (body: { key: string; name: string; kind: string; source: string; reason: string }) =>
    request<{ change_id: string; status: string; message: string }>("/admin/hierarchies", { method: "POST", body: JSON.stringify(body) }),

  accessRetireHierarchy: async (key: string, reason: string) =>
    request<{ key: string; status: string }>(`/admin/hierarchies/${encodeURIComponent(key)}/retire`, { method: "POST", body: JSON.stringify({ reason }) }),

  accessDecideChange: async (id: string, decision: "confirm" | "reject", reason: string) =>
    request<{ change_id: string; status: string; grant_id: number | null }>(`/admin/access/changes/${encodeURIComponent(id)}/decide`, {
      method: "POST",
      body: JSON.stringify({ decision, reason }),
    }),

  accessGrants: async (params: Record<string, string | undefined> = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, v);
    const qs = q.toString();
    return request<AccessGrantsPage>(`/admin/access/grants${qs ? `?${qs}` : ""}`);
  },

  accessPreviewGrant: async (body: NewAccessGrant) =>
    request<{ grant: NewAccessGrant; impact: AccessImpact }>("/admin/access/grants/preview", { method: "POST", body: JSON.stringify(body) }),

  accessProposeGrant: async (body: NewAccessGrant) =>
    request<{ change_id: string; status: string; widens: boolean; message: string }>("/admin/access/grants", { method: "POST", body: JSON.stringify(body) }),

  accessRevokeGrant: async (id: number, reason: string) =>
    request<{ id: number; status: string }>(`/admin/access/grants/${id}/revoke`, { method: "POST", body: JSON.stringify({ reason }) }),

  /** The units and domains the grant form offers. Units come from the ones the person can reach. */
  accessGrantAnchors: async () => {
    const [units, domains] = await Promise.all([
      request<{ id: string; name: string; hierarchy_key?: string }[]>("/orgs"),
      request<{ domains: { key: string; name: string }[] }>("/admin/access/domains").catch(() => ({ domains: [] })),
    ]);
    return {
      units: units.map((u) => ({ id: u.id, name: u.name, hierarchy: u.hierarchy_key ?? "academic" })),
      domains: domains.domains,
    };
  },

  accessChangeImpact: async (id: string) =>
    request<AccessImpact>(`/admin/access/changes/${encodeURIComponent(id)}/impact`, { method: "POST" }),

  accessSearchPeople: async (q: string, cursor?: string) => {
    const p = new URLSearchParams({ q });
    if (cursor) p.set("cursor", cursor);
    return request<{ people: { eppn: string; name: string }[]; next_cursor: string | null }>(`/admin/access/people?${p}`);
  },

  accessSearchObjects: async (q: string, cursor?: string) => {
    const p = new URLSearchParams({ q });
    if (cursor) p.set("cursor", cursor);
    return request<{ objects: { container: string; kind: string; title: string }[]; next_cursor: string | null }>(`/admin/access/objects?${p}`);
  },

  accessReviewPerson: async (eppn: string) =>
    request<{ person: string; holder_set: unknown; grants: unknown[]; by_hierarchy: Record<string, unknown> }>(`/admin/access/people/${encodeURIComponent(eppn)}`),

  accessReviewObject: async (container: string) => {
    const [kind, ...rest] = container.split(":");
    return request<Record<string, unknown>>(`/admin/access/objects/${encodeURIComponent(kind)}/${rest.join(":").split("/").map(encodeURIComponent).join("/")}`);
  },

  accessExplain: async (person: string, object: string) =>
    request<AccessExplanation>(`/access/explain?person=${encodeURIComponent(person)}&object=${encodeURIComponent(object)}`),

  library: async (params: { q?: string; policy?: string; unit?: string; enforcement?: string; cursor?: string } = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    const qs = q.toString();
    return request<{ rules: LibraryRuleSummary[]; next_cursor: string | null }>(`/library${qs ? `?${qs}` : ""}`);
  },

  libraryPolicy: async (key: string) => request<LibraryPolicyPage>(`/library/policies/${encodeURIComponent(key)}`),

  libraryRule: async (policyKey: string, ruleKey: string) => request<LibraryRulePage>(`/library/rules/${encodeURIComponent(policyKey)}/${encodeURIComponent(ruleKey)}`),

  authorityShow: async (unit: string) => request<AuthorityView>(`/admin/authority?organization_id=${encodeURIComponent(unit)}`),

  listClients: async () => request<AppClientRow[]>("/clients"),

  clientUsage: async (id: string) => request<ClientUsage>(`/clients/${encodeURIComponent(id)}/usage`),

  decideClient: async (id: string, decision: "approve" | "reject", rationale: string) =>
    request<AppClientRow>(`/clients/${encodeURIComponent(id)}/decide`, { method: "POST", body: JSON.stringify({ decision, rationale }) }),

  disableClient: async (id: string, reason: string) =>
    request<AppClientRow>(`/clients/${encodeURIComponent(id)}/disable`, { method: "POST", body: JSON.stringify({ reason }) }),

  authorityLoad: async () => request<AuthorityLoad>("/admin/authority/load"),

  templates: async () => request<{ templates: AppTemplate[] }>("/templates"),

  useTemplate: async (workspaceId: string, templateId: string, body: { slug?: string; approve?: boolean }) =>
    request<TemplateUse>(`/workspaces/${encodeURIComponent(workspaceId)}/templates/${encodeURIComponent(templateId)}/instantiate`, { method: "POST", body: JSON.stringify(body) }),

  ownershipOrphans: async () => request<OwnershipOrphans>("/admin/ownership/orphans"),

  ownershipPreview: async (body: { from: string; to: string; workspaces?: string[] }) =>
    request<OwnershipPreview>("/admin/ownership/transfer/preview", { method: "POST", body: JSON.stringify(body) }),

  ownershipTransfer: async (body: { from: string; to: string; reason: string; workspaces?: string[] }) =>
    request<{ status: string; from: string; to: string; workspaces: number; revoked_tokens: number }>("/admin/ownership/transfer", { method: "POST", body: JSON.stringify(body) }),

  authorityChanges: async (unit: string) => request<{ changes: AuthorityChange[] }>(`/admin/authority/changes?organization_id=${encodeURIComponent(unit)}`),

  authorityImpact: async (body: { organization_id: string; change: Record<string, unknown> }) =>
    request<AuthorityImpact>("/admin/authority/impact", { method: "POST", body: JSON.stringify(body) }),

  authorityPropose: async (body: { organization_id: string; change: Record<string, unknown>; reason: string }) =>
    request<{ change: AuthorityChange }>("/admin/authority/changes", { method: "POST", body: JSON.stringify(body) }),

  authorityDecide: async (id: string, decision: "confirm" | "reject", note: string) =>
    request<{ change: AuthorityChange }>(`/admin/authority/changes/${encodeURIComponent(id)}/decide`, { method: "POST", body: JSON.stringify({ decision, note }) }),

  libraryRuleReview: async (id: string) => request<LibraryRuleReview>(`/library/rules/${encodeURIComponent(id)}/review`),

  libraryDecide: async (id: string, body: { decision: "publish" | "reject"; note: string; statement?: string; applies_to?: string }) =>
    request<{ reworded: boolean; rule: LibraryRuleRow }>(`/library/rules/${encodeURIComponent(id)}/decide`, { method: "POST", body: JSON.stringify(body) }),

  accessReviews: async (cursor?: string) =>
    request<{ review_days: number; due: AccessGrantRow[]; conflicts: { person: string; pair: string }[]; next_cursor: string | null }>(
      `/admin/access/reviews${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`
    ),

  accessReviewGrant: async (id: number, decision: "keep" | "revoke", reason: string) =>
    request<{ id: number; status: string }>(`/admin/access/grants/${id}/review`, { method: "POST", body: JSON.stringify({ decision, reason }) }),

  accessReceipts: async (params: Record<string, string | undefined> = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, v);
    const qs = q.toString();
    return request<{ receipts: AccessReceiptRow[]; next_cursor: string | null }>(`/admin/access/receipts${qs ? `?${qs}` : ""}`);
  },

  accessVerifyReceipts: async () =>
    request<{ ok: boolean; batches_checked: number; failed_batch: number | null; reason: string | null }>("/admin/access/receipts/verify", { method: "POST" }),

  adminPositionVacancies: async () => {
    return request<{ vacancies: VacancyRow[] }>("/admin/positions/vacancies");
  },

  listUnitPositions: async (unit: string) => {
    return request<{ positions: UnitPositionRow[] }>(`/orgs/${encodeURIComponent(unit)}/positions`);
  },

  assignPositionHolder: async (unit: string, key: string, body: { eppn: string; replace: boolean; reason: string }) => {
    return request<unknown>(`/orgs/${encodeURIComponent(unit)}/positions/${encodeURIComponent(key)}/holders`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  vacatePositionHolder: async (unit: string, key: string, eppn: string, reason: string) => {
    return request<unknown>(
      `/orgs/${encodeURIComponent(unit)}/positions/${encodeURIComponent(key)}/holders/${encodeURIComponent(eppn)}`,
      { method: "DELETE", body: JSON.stringify({ reason }) }
    );
  },

  /** One record's history, newest first. Masked fields arrive as `{ changed: true }`. */
  getRecordHistory: async (appSlug: string, recordId: string): Promise<{ entries: HistoryEntry[]; next_cursor: string | null }> => {
    return request(`/apps/${encodeURIComponent(appSlug)}/records/${encodeURIComponent(recordId)}/history`);
  },

  /** The app's activity feed, newest first. */
  getAppHistory: async (appSlug: string): Promise<{ entries: HistoryEntry[]; next_cursor: string | null }> => {
    return request(`/apps/${encodeURIComponent(appSlug)}/history`);
  },

  /** The disclosure log of one record. Owners, admins and compliance only; anyone else gets 404. */
  getRecordDisclosures: async (appSlug: string, recordId: string): Promise<{ disclosures: DisclosureEntry[] }> => {
    return request(`/apps/${encodeURIComponent(appSlug)}/records/${encodeURIComponent(recordId)}/disclosures`);
  },

  listComments: async (appSlug: string, recordId: string) => {
    return request<{ comments: CommentRow[] }>(`/apps/${appSlug}/records/${recordId}/comments`);
  },

  postComment: async (appSlug: string, recordId: string, body: string, parentId?: string) => {
    return request<CommentRow>(`/apps/${appSlug}/records/${recordId}/comments`, {
      method: "POST",
      body: JSON.stringify({ body, ...(parentId ? { parent_id: parentId } : {}) }),
    });
  },

  editComment: async (appSlug: string, commentId: string, body: string) => {
    return request<CommentRow>(`/apps/${appSlug}/comments/${commentId}`, { method: "PATCH", body: JSON.stringify({ body }) });
  },

  removeComment: async (appSlug: string, commentId: string) => {
    return request<CommentRow>(`/apps/${appSlug}/comments/${commentId}`, { method: "DELETE" });
  },

  /** The people a mention can name: those who can read the app. */
  mentionable: async (appSlug: string) => {
    return request<{ people: Mentionable[] }>(`/apps/${appSlug}/mentionable`);
  },

  fileAccessRequest: async (body: AccessRequestBody | DatasetAccessRequestBody) => request<AccessRequest>("/access/requests", { method: "POST", body: JSON.stringify(body) }),
  myAccessRequests: async () => request<{ requests: AccessRequest[] }>("/me/access/requests"),
  accessRequestsToDecide: async () => request<{ requests: AccessRequest[] }>("/me/access/requests/to-decide"),
  confirmAccessRequest: async (id: string) => request<AccessRequest>(`/access/requests/${encodeURIComponent(id)}/confirm`, { method: "POST" }),
  decideAccessRequest: async (id: string, decision: "approve" | "reject", note: string) =>
    request<AccessRequest>(`/access/requests/${encodeURIComponent(id)}/decide`, { method: "POST", body: JSON.stringify({ decision, note }) }),
  withdrawAccessRequest: async (id: string) => request<AccessRequest>(`/access/requests/${encodeURIComponent(id)}/withdraw`, { method: "POST" }),
  accessRequestRules: async () => request<{ rules: AccessRequestRule[]; retired: AccessRequestRule[] }>("/admin/access/request-rules"),

  listProposals: async (workspaceId: string) => {
    return request<ProposalRow[]>(`/workspaces/${workspaceId}/proposals`);
  },

  getProposal: async (id: string) => {
    return request<ProposalRow>(`/proposals/${id}`);
  },

  decideProposal: async (id: string, decision: "approve" | "reject", rationale: string, digest: string) => {
    return request<ProposalRow>(`/proposals/${id}/decision`, {
      method: "POST",
      body: JSON.stringify({ decision, rationale, digest }),
    });
  },

  /** Workflows phase 7: what the server says about a flow the editor holds. It stores nothing. */
  validateFlow: async (flow: unknown) => {
    return request<FlowCheck>("/flows/validate", { method: "POST", body: JSON.stringify(flow) });
  },

  /** Workflows phase 9: runs a flow in dry mode and returns its trace. Nothing is written, sent or stored. */
  testRunFlow: async (flowId: string, body: { flow?: unknown; record_id?: string; values?: Record<string, unknown>; outcomes?: Record<string, string> }) => {
    return request<import("./flows/TestRun").TestRunResult>(`/flows/${encodeURIComponent(flowId)}/test-run`, { method: "POST", body: JSON.stringify(body) });
  },

  /** Workflows phase 10: a flow's runs, newest first, with its failure rate and breaker. */
  flowRuns: async (flowId: string, status?: string) => {
    const qs = status ? `?status=${encodeURIComponent(status)}` : "";
    return request<any>(`/flows/${encodeURIComponent(flowId)}/runs${qs}`);
  },

  /** One run's timeline. No field values. */
  flowRun: async (instanceId: string) => request<any>(`/flows/runs/${encodeURIComponent(instanceId)}`),

  /** Retries a failed run, with a reason. Owners and administrators only. */
  retryFlowRun: async (instanceId: string, reason: string) =>
    request<any>(`/flows/runs/${encodeURIComponent(instanceId)}/retry`, { method: "POST", body: JSON.stringify({ reason }) }),

  /** A flow's stored versions, and a comparison of two. */
  flowVersions: async (flowId: string) => request<any>(`/flows/${encodeURIComponent(flowId)}/versions`),
  compareFlowVersions: async (flowId: string, from: number, to: number) => request<any>(`/flows/${encodeURIComponent(flowId)}/versions/compare?from=${from}&to=${to}`),

  /** Saves a rule. A 202 means a person must approve it first, and nothing is live. */
  submitRule: async (appSlug: string, rule: unknown): Promise<SaveOutcome> => {
    const res = await requestFull<{ proposal_id?: string }>(`/apps/${appSlug}/automations`, {
      method: "POST",
      body: JSON.stringify(rule),
    });
    return res.status === 202 ? { status: "pending", proposalId: res.data.proposal_id ?? "" } : { status: "live" };
  },

  getAdminOverview: async () => {
    return request<AdminOverviewData>("/admin/overview");
  },

  getAdminJobs: async (params?: { state?: string; kind?: string; owner?: string; cursor?: string; limit?: number }) => {
    const sp = new URLSearchParams();
    if (params?.state) sp.set("state", params.state);
    if (params?.kind) sp.set("kind", params.kind);
    if (params?.owner) sp.set("owner", params.owner);
    if (params?.cursor) sp.set("cursor", params.cursor);
    if (params?.limit) sp.set("limit", String(params.limit));
    const qs = sp.toString() ? `?${sp.toString()}` : "";
    return request<AdminJobsResponse>(`/admin/jobs${qs}`);
  },

  /** The signed-in person's inbox (notifications phase 1). */
  notificationCount: async (): Promise<number> => {
    const res = await request<{ unread: number }>("/me/notifications/count");
    return typeof res?.unread === "number" ? res.unread : 0;
  },

  listNotifications: async (params: { unread?: boolean } = {}): Promise<InboxNotice[]> => {
    const res = await request<{ notifications: InboxNotice[] }>(`/me/notifications${params.unread ? "?unread=true" : ""}`);
    return Array.isArray(res?.notifications) ? res.notifications : [];
  },

  /** Where a mailed link `/n/{id}` leads. Following it marks the notice read. */
  /** Notifications phase 3: each kind in words, the caller's channel, the forced kinds and whether mail is sent. */
  getNotificationPrefs: async (): Promise<NotificationPrefs> => {
    const res = await request<NotificationPrefs>("/me/notification-prefs");
    return { kinds: Array.isArray(res?.kinds) ? res.kinds : [], mail_enabled: res?.mail_enabled === true };
  },

  setNotificationPref: async (kind: string, channel: string): Promise<{ kind: string; channel: string }> =>
    request<{ kind: string; channel: string }>("/me/notification-prefs", { method: "PUT", body: JSON.stringify({ kind, channel }) }),

  /** Process v2 phase 1: where time goes, by rule and step. It needs manage on the app. */
  getProcessAnalytics: async (appSlug: string, range: { from?: string; to?: string }): Promise<ProcessAnalytics> => {
    const q = new URLSearchParams();
    if (range.from) q.set("from", range.from);
    if (range.to) q.set("to", range.to);
    const qs = q.toString();
    return request<ProcessAnalytics>(`/apps/${encodeURIComponent(appSlug)}/process-analytics${qs ? `?${qs}` : ""}`);
  },

  /** Field types phase 5: the record's buttons, each with whether the person may press it now and, if not, why. */
  listRecordButtons: async (appSlug: string, recordId: string): Promise<RecordButton[]> => {
    const res = await request<{ buttons: RecordButton[] }>(`/apps/${encodeURIComponent(appSlug)}/records/${encodeURIComponent(recordId)}/buttons`);
    return Array.isArray(res?.buttons) ? res.buttons : [];
  },

  /** Presses a button: starts the rule it names for this record. */
  pressRecordButton: async (appSlug: string, recordId: string, field: string): Promise<{ instance_id: string | null; started: boolean }> =>
    request<{ instance_id: string | null; started: boolean }>(`/apps/${encodeURIComponent(appSlug)}/records/${encodeURIComponent(recordId)}/buttons/${encodeURIComponent(field)}`, { method: "POST" }),

  /** Approvers phase 5: who a step would go to today. It creates nothing. */
  previewApprovers: async (appSlug: string, body: { approver: unknown; created_by?: string }): Promise<ApproverPreview> =>
    request<ApproverPreview>(`/apps/${encodeURIComponent(appSlug)}/automations/preview-approvers`, { method: "POST", body: JSON.stringify(body) }),

  /** The position types the builder offers, by key and name. */
  approverOptions: async (appSlug: string): Promise<{ key: string; name: string }[]> => {
    const res = await request<{ positions: { key: string; name: string }[] }>(`/apps/${encodeURIComponent(appSlug)}/automations/approver-options`);
    return res?.positions ?? [];
  },

  /** The caller's delegations: made, received, and the positions they hold (approvers phase 4). */
  listMyDelegations: async (): Promise<MyDelegations> => {
    const res = await request<MyDelegations>("/me/delegations");
    return { made: res?.made ?? [], received: res?.received ?? [], positions: res?.positions ?? [] };
  },

  /** People who may be named as a delegate, by the start of a name or address. */
  searchDelegates: async (q: string): Promise<{ eppn: string; name: string }[]> => {
    const res = await request<{ people: { eppn: string; name: string }[] }>(`/me/delegations/people?q=${encodeURIComponent(q)}`);
    return res?.people ?? [];
  },

  createDelegation: async (body: { delegate: string; position_key?: string | null; starts_at: string; ends_at: string; reason: string }): Promise<DelegationRow> =>
    request<DelegationRow>("/me/delegations", { method: "POST", body: JSON.stringify(body) }),

  revokeDelegation: async (id: string): Promise<DelegationRow> => request<DelegationRow>(`/me/delegations/${encodeURIComponent(id)}`, { method: "DELETE" }),

  /** Platform Admin: every delegation, filtered. */
  listDelegations: async (filter: { delegator?: string; delegate?: string; state?: string } = {}): Promise<DelegationRow[]> => {
    const p = new URLSearchParams(Object.entries(filter).filter(([, v]) => v) as [string, string][]);
    const res = await request<{ delegations: DelegationRow[] }>(`/admin/delegations?${p}`);
    return res?.delegations ?? [];
  },

  /** Says this person still has the app open (real-time phase 3). The desk sends it every 15 seconds. */
  pingPresence: async (appSlug: string, stream: string): Promise<void> => {
    await request(`/apps/${encodeURIComponent(appSlug)}/presence`, { method: "POST", body: JSON.stringify({ stream }) });
  },

  openNotification: async (id: string): Promise<string> => {
    const res = await request<{ path: string }>(`/me/notifications/${encodeURIComponent(id)}/open`);
    return typeof res?.path === "string" && res.path.startsWith("/") && !res.path.startsWith("//") ? res.path : "/";
  },

  markNotificationsRead: async (body: { ids: string[] } | { all: true }): Promise<number> => {
    const res = await request<{ marked: number }>("/me/notifications/read", { method: "POST", body: JSON.stringify(body) });
    return res?.marked ?? 0;
  },

  /** The policy library's console views (policy library phase 6). */
  listAdminLibraryPolicies: async (): Promise<AdminLibraryPolicy[]> => {
    const res = await request<{ policies: AdminLibraryPolicy[] }>("/admin/library/policies");
    return Array.isArray(res?.policies) ? res.policies : [];
  },

  getAdminLibraryPolicy: async (id: string): Promise<any> => request<any>(`/admin/library/policies/${encodeURIComponent(id)}`),

  createLibraryPolicy: async (body: { key: string; title: string; organization_id: string; owner: Record<string, any>; reason: string; summary?: string }): Promise<AdminLibraryPolicy> => {
    const res = await request<{ policy: AdminLibraryPolicy }>("/admin/library/policies", { method: "POST", body: JSON.stringify(body) });
    return res.policy;
  },

  patchLibraryPolicy: async (id: string, body: { title?: string; summary?: string; review_every_days?: number; reason: string }): Promise<void> => {
    await request<unknown>(`/admin/library/policies/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });
  },

  libraryHealth: async (): Promise<LibraryHealth> => request<LibraryHealth>("/admin/library/health"),

  compareLibrarySource: async (sourceId: string): Promise<SourceComparison> => request<SourceComparison>(`/admin/library/sources/${encodeURIComponent(sourceId)}/compare`),

  /** The secrets store (integrations phase 1). A Platform Admin only. Names and dates: a value is never returned. */
  listSecrets: async (): Promise<SecretListing[]> => {
    const res = await request<{ secrets: SecretListing[] }>("/admin/secrets");
    return Array.isArray(res?.secrets) ? res.secrets : [];
  },

  /** Creates a secret or replaces its value. */
  putSecret: async (name: string, value: string, reason: string): Promise<void> => {
    await request<unknown>(`/admin/secrets/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify({ value, reason }) });
  },

  /** Deletes a secret nothing uses. One in use is refused with what uses it. */
  deleteSecret: async (name: string, reason: string): Promise<void> => {
    await request<unknown>(`/admin/secrets/${encodeURIComponent(name)}`, { method: "DELETE", body: JSON.stringify({ reason }) });
  },

  /** The outbound allowlist (integrations phase 5). A Platform Admin only. */
  getEgress: async (): Promise<EgressEntry[]> => {
    const res = await request<{ allow: EgressEntry[] }>("/admin/egress");
    return Array.isArray(res?.allow) ? res.allow : [];
  },

  /** Saves the whole list, with the reason for the change. */
  saveEgress: async (allow: EgressEntry[], reason: string): Promise<void> => {
    await request<unknown>("/admin/egress/allow", { method: "PUT", body: JSON.stringify({ allow, reason }) });
  },

  /** Asks the outbound check about a host. Nothing is sent. */
  testEgress: async (host: string, port: number): Promise<EgressTestResult> =>
    request<EgressTestResult>("/admin/egress/test", { method: "POST", body: JSON.stringify({ host, port }) }),

  /** Every data connection (connections phase 6). A Platform Admin only. */
  listDataConnections: async (): Promise<DataConnection[]> => {
    const res = await request<{ connections: DataConnection[] }>("/admin/connections");
    return Array.isArray(res?.connections) ? res.connections : [];
  },

  /** A connection's newest runs, newest first, up to 100. */
  dataConnectionRuns: async (id: string): Promise<DataConnectionRun[]> => {
    const res = await request<{ runs: DataConnectionRun[] }>(`/admin/connections/${encodeURIComponent(id)}/runs`);
    return Array.isArray(res?.runs) ? res.runs : [];
  },

  /** Runs a connection now. A fault is the run's own state, not an error. */
  runDataConnection: async (id: string, approveShrink?: { reason: string }): Promise<DataConnectionRun> => {
    const body = approveShrink ? { approve_shrink: true, reason: approveShrink.reason } : {};
    const res = await request<{ run: DataConnectionRun }>(`/admin/connections/${encodeURIComponent(id)}/run`, { method: "POST", body: JSON.stringify(body) });
    return res.run;
  },

  /** Turns a connection off or on, with a reason. */
  setDataConnectionEnabled: async (id: string, enabled: boolean, reason: string): Promise<void> => {
    await request<unknown>(`/admin/connections/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ enabled, reason }) });
  },

  /** The column map with a sample of what the last run wrote. */
  dataConnectionMapping: async (id: string): Promise<DataConnectionMapping> =>
    request<DataConnectionMapping>(`/admin/connections/${encodeURIComponent(id)}/mapping`),

  /** Every webhook of every app. */
  listWebhooks: async (): Promise<WebhookRow[]> => {
    const res = await request<{ webhooks: WebhookRow[] }>("/admin/webhooks");
    return Array.isArray(res?.webhooks) ? res.webhooks : [];
  },

  /** A webhook's newest deliveries. */
  webhookDeliveries: async (app: string, id: string): Promise<WebhookDelivery[]> => {
    const res = await request<{ deliveries: WebhookDelivery[] }>(`/admin/webhooks/${encodeURIComponent(app)}/${encodeURIComponent(id)}/deliveries`);
    return Array.isArray(res?.deliveries) ? res.deliveries : [];
  },

  /** Turns a webhook off or on, with a reason. */
  setWebhookEnabled: async (app: string, id: string, enabled: boolean, reason: string): Promise<void> => {
    await request<unknown>(`/admin/webhooks/${encodeURIComponent(app)}/${encodeURIComponent(id)}/${enabled ? "enable" : "disable"}`, { method: "POST", body: JSON.stringify({ reason }) });
  },

  /** Legal holds (lifecycle phase 4). A Platform Admin or `compliance` only. */
  listHolds: async (): Promise<LegalHold[]> => {
    const res = await request<{ holds: LegalHold[] }>("/admin/holds");
    return Array.isArray(res?.holds) ? res.holds : [];
  },

  previewHold: async (scope: HoldScope): Promise<{ job_id: string }> => {
    return request<{ job_id: string }>("/admin/holds/preview", { method: "POST", body: JSON.stringify(scope) });
  },

  placeHold: async (hold: HoldScope & { name: string; case_ref: string; reason: string }): Promise<LegalHold> => {
    return request<LegalHold>("/admin/holds", { method: "POST", body: JSON.stringify(hold) });
  },

  /** The drawer's hold marker. `null` for anyone the server tells nothing: it answers them 404. */
  getRecordHold: async (slug: string, id: string): Promise<{ held: boolean; marker: string | null; holds: string[] } | null> => {
    try {
      return await request<{ held: boolean; marker: string | null; holds: string[] }>(`/apps/${encodeURIComponent(slug)}/records/${encodeURIComponent(id)}/hold`);
    } catch {
      return null;
    }
  },

  releaseHold: async (id: string, reason: string): Promise<void> => {
    await request<unknown>(`/admin/holds/${encodeURIComponent(id)}/release`, { method: "POST", body: JSON.stringify({ reason }) });
  },

  getAdminJob: async (id: string) => {
    return request<AdminJobDetail>(`/admin/jobs/${id}`);
  },

  cancelAdminJob: async (id: string, reason: string) => {
    return request<AdminJobDetail>(`/admin/jobs/${id}/cancel`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
  },

  retryAdminJob: async (id: string, reason: string) => {
    return request<AdminJobDetail>(`/admin/jobs/${id}/retry`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
  },

  impersonateUser: async (target_eppn: string) => {
    const data = await request<{
      token: string;
      user: any;
      is_impersonating: boolean;
      original_admin: any;
    }>("/auth/impersonate", {
      method: "POST",
      body: JSON.stringify({ target_eppn }),
    });
    setAuthToken(data.token);
    return data;
  },

  stopImpersonation: async () => {
    const data = await request<{
      token: string;
      user: any;
      is_impersonating: boolean;
    }>("/auth/stop-impersonate", {
      method: "POST",
    });
    setAuthToken(data.token);
    return data;
  },

  /** The signed-in person's own jobs, newest first. */
  listMyJobs: async () => (await request<{ jobs?: import("./ui").BackgroundJob[] }>("/jobs?limit=50"))?.jobs ?? [],

  /** Opens a read-only view of an app as another person. The caller swaps tokens and shows the banner. */
  startViewAs: (appSlug: string, eppn: string) =>
    request<{
      token: string;
      expires_at: string;
      app_slug: string;
      target: { eppn: string; name: string };
      read_only: boolean;
    }>(`/apps/${appSlug}/view-as`, { method: "POST", body: JSON.stringify({ eppn }) }),

  /** Makes a trial copy of a pending proposal's app, filled with synthetic records. A refusal at the limit is a 429. */
  openTrial: (proposalId: string) => request<ProposalTrial>(`/proposals/${encodeURIComponent(proposalId)}/trial`, { method: "POST" }),

  /** The person's open trial copies and how many they may have. */
  myTrials: () => request<{ limit: number; trials: ProposalTrial[] }>("/me/trials"),

  /** Opening a trial again starts its days over. */
  reopenTrial: (trialId: string) => request<ProposalTrial>(`/me/trials/${encodeURIComponent(trialId)}/open`, { method: "POST" }),

  /** Opens a read-only preview of a pending proposal. The token reaches the proposed app only, for 30 minutes. */
  previewProposal: (id: string) =>
    request<{
      token: string;
      expires_at: string;
      app_slug: string;
      live_app_slug: string;
      proposal_id: string;
      digest: string;
      summary: string;
      read_only: boolean;
    }>(`/proposals/${id}/preview`, { method: "POST" }),

  /** What the consent screen shows for an outside app's sign-in request. A bad request is an error, never a redirect. */
  oauthConsent: (params: Record<string, string>) =>
    request<OAuthConsent>(`/oauth/authorize?${new URLSearchParams(params).toString()}`),

  /** The person's answer. The reply is the address to send them to. */
  oauthDecide: (params: Record<string, string>, decision: "allow" | "deny", access?: string, toolsets?: string[]) =>
    request<{ redirect_to: string }>("/oauth/authorize", {
      method: "POST",
      body: JSON.stringify({ ...params, decision, ...(access ? { access } : {}), ...(access && toolsets ? { toolsets } : {}) }),
    }),

  /** The outside apps the signed-in person has agreed to. */
  listConnections: async (): Promise<Connection[]> => {
    const res = await request<Connection[]>("/me/connections");
    return Array.isArray(res) ? res : [];
  },

  /** Disconnects an outside app. Its tokens for this person stop working. */
  disconnectClient: (clientId: string) => request<{ status: string }>(`/me/connections/${encodeURIComponent(clientId)}`, { method: "DELETE" }),

  /** Ends the view-as or preview session that the current token belongs to. */
  stopViewAs: () => request<{ status: string }>("/auth/stop-view-as", { method: "POST" }),

  logout: async () => {
    try {
      await request("/auth/logout", { method: "POST" });
    } finally {
      setAuthToken(null);
    }
  },

  // Organizations
  getOrgs: async (): Promise<OrganizationNode[]> => {
    return request<OrganizationNode[]>("/orgs");
  },

  listOrganizations: async (): Promise<OrganizationNode[]> => {
    return request<OrganizationNode[]>("/orgs");
  },

  createOrganization: async (payload: {
    name: string;
    code: string;
    org_type: string;
    parent_id?: string | null;
  }): Promise<OrganizationNode> => {
    return request<OrganizationNode>("/orgs", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  patchOrganization: async (
    id: string,
    payload: { name?: string; parent_id?: string | null }
  ): Promise<OrganizationNode> => {
    return request<OrganizationNode>(`/orgs/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  appointOrgAdmin: async (
    id: string,
    payload: { eppn: string; scoped_affiliation: string; reason?: string }
  ): Promise<OrgRole> => {
    return request<OrgRole>(`/orgs/${encodeURIComponent(id)}/appointments`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  listOrgMembers: async (id: string): Promise<any[]> => {
    return request<any[]>(`/orgs/${encodeURIComponent(id)}/members`);
  },

  // Workspaces
  listWorkspaces: async (): Promise<Workspace[]> => {
    return request<Workspace[]>("/workspaces");
  },

  // Records of an app. A save names the version it read, and the server answers 409 when it is stale.
  listRecords: async (slug: string): Promise<AppRecord[]> => {
    const res = await request<{ records: AppRecord[] }>(`/apps/${encodeURIComponent(slug)}/records`);
    return Array.isArray(res?.records) ? res.records : [];
  },

  getRecord: async (slug: string, id: string, tableId?: string): Promise<AppRecord> => {
    return request<AppRecord>(recordItemPath(slug, id, tableId));
  },

  createRecord: async (
    slug: string,
    data: Record<string, unknown>,
    batchIdOrOptions?: string | RecordWriteOptions,
    tableIdArg?: string
  ): Promise<AppRecord> => {
    const { batchId, tableId } = resolveRecordWriteOptions(batchIdOrOptions, tableIdArg);
    const headers = batchId ? { "x-scaffoldry-batch": batchId } : undefined;
    return request<AppRecord>(recordCollectionPath(slug, tableId), {
      method: "POST",
      headers,
      body: JSON.stringify({ data }),
    });
  },

  updateRecord: async (
    slug: string,
    id: string,
    version: number,
    data: Record<string, unknown>,
    batchIdOrOptions?: string | RecordWriteOptions,
    tableIdArg?: string
  ): Promise<AppRecord> => {
    const { batchId, tableId } = resolveRecordWriteOptions(batchIdOrOptions, tableIdArg);
    const headers = batchId ? { "x-scaffoldry-batch": batchId } : undefined;
    return request<AppRecord>(recordItemPath(slug, id, tableId), {
      method: "PATCH",
      headers,
      body: JSON.stringify({ version, data }),
    });
  },

  deleteRecord: async (slug: string, id: string, tableId?: string): Promise<void> => {
    await request<null>(recordItemPath(slug, id, tableId), { method: "DELETE" });
  },

  undoBatch: async (appSlug: string, batchId: string): Promise<{ batch_id: string; records: number }> => {
    return undoBatch(appSlug, batchId);
  },

  /** The apps the signed-in person can reach, and how. */
  listMyApps: async (): Promise<MyApp[]> => {
    const res = await request<{ apps: MyApp[] }>("/me/apps");
    // An answer that is not a list of apps is not an answer. The desk must not read it as "no apps".
    if (!res || !Array.isArray(res.apps)) throw new ApiError(0, "The server's app list was not in the expected form.");
    return res.apps;
  },

  /** The published datasets, with their fields and record counts. An app table in the catalog is not one: it cannot be linked to by id. */
  listDatasets: async (): Promise<PublishedDataset[]> => {
    const res = await request<{ datasets: (PublishedDataset & { kind?: string })[] }>("/datasets");
    if (!res || !Array.isArray(res.datasets)) throw new ApiError(0, "The server's dataset list was not in the expected form.");
    return res.datasets.filter((d) => d.kind !== "table");
  },

  /** The data catalog. With words, it returns the entries that match them: by name, description, function, unit, category or field name. */
  searchCatalog: async (query = ""): Promise<CatalogResult> => {
    const words = query.trim();
    const res = await request<CatalogResult>(words ? `/datasets?query=${encodeURIComponent(words)}` : "/datasets");
    if (!res || !Array.isArray(res.datasets)) throw new ApiError(0, "The server's dataset list was not in the expected form.");
    return res;
  },

  /** Creates an app in a workspace. 201 means it is live. 202 means it is a proposal waiting for approval. */
  createApp: async (workspaceId: string, manifest: Record<string, unknown>): Promise<{ status: number; data: any }> => {
    return requestFull<any>(`/workspaces/${encodeURIComponent(workspaceId)}/apps`, { method: "POST", body: JSON.stringify(manifest) });
  },

  /** One app's definition: its tables, fields, and views. */
  getApp: async (slug: string): Promise<any> => {
    return request<any>(`/apps/${encodeURIComponent(slug)}`);
  },

  /**
   * Saves an app's definition. The body is the whole manifest and names the version that was read.
   * 200 means the change is live and the body is the saved manifest with its new version.
   * 202 means it is a proposal waiting for approval.
   */
  updateApp: async (slug: string, manifest: Record<string, unknown>): Promise<{ status: number; data: any }> => {
    return requestFull<any>(`/apps/${encodeURIComponent(slug)}`, { method: "PUT", body: JSON.stringify(manifest) });
  },

  getWorkspace: async (id: string): Promise<{ workspace: Workspace; collaborators: Collaborator[] }> => {
    return request<{ workspace: Workspace; collaborators: Collaborator[] }>(`/workspaces/${encodeURIComponent(id)}`);
  },

  createWorkspace: async (payload: Partial<Workspace>): Promise<Workspace> => {
    return request<Workspace>("/workspaces", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  updateWorkspace: async (id: string, payload: Partial<Workspace>): Promise<Workspace> => {
    return request<Workspace>(`/workspaces/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },

  // Workspace Collaborators
  listWorkspaceCollaborators: async (workspaceId: string): Promise<Collaborator[]> => {
    return request<Collaborator[]>(`/workspaces/${encodeURIComponent(workspaceId)}/collaborators`);
  },

  addWorkspaceCollaborator: async (
    workspaceId: string,
    payload: {
      eppn: string;
      name: string;
      role: string;
      department?: string;
      scoped_affiliation?: string;
    }
  ): Promise<Collaborator> => {
    return request<Collaborator>(`/workspaces/${encodeURIComponent(workspaceId)}/collaborators`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  updateWorkspaceCollaboratorRole: async (
    workspaceId: string,
    eppn: string,
    role: string
  ): Promise<Collaborator> => {
    return request<Collaborator>(
      `/workspaces/${encodeURIComponent(workspaceId)}/collaborators/${encodeURIComponent(eppn)}`,
      {
        method: "PUT",
        body: JSON.stringify({ role }),
      }
    );
  },

  removeWorkspaceCollaborator: async (workspaceId: string, eppn: string): Promise<void> => {
    return request<void>(
      `/workspaces/${encodeURIComponent(workspaceId)}/collaborators/${encodeURIComponent(eppn)}`,
      {
        method: "DELETE",
      }
    );
  },

  // Decision Ledger & Governance
  // One page of the ledger, newest first. `before` is the `next_cursor` of the page before. `verify` also runs the full
  // chain check, which reads the whole chain, so `chain_valid` is null unless it is asked for.
  getGovernanceLedger: async (params?: {
    limit?: number;
    before?: number;
    verify?: boolean;
  }): Promise<{
    chain_valid: boolean | null;
    total_entries: number;
    head_hash: string;
    next_cursor: number | null;
    entries: LedgerEntryItem[];
  }> => {
    const query = new URLSearchParams();
    if (params?.limit !== undefined) query.set("limit", String(params.limit));
    if (params?.before !== undefined) query.set("before", String(params.before));
    if (params?.verify) query.set("verify", "true");
    const suffix = query.toString() ? `?${query.toString()}` : "";
    return request<{
      chain_valid: boolean | null;
      total_entries: number;
      head_hash: string;
      next_cursor: number | null;
      entries: LedgerEntryItem[];
    }>(`/governance/ledger${suffix}`);
  },

  recordGovernanceDecision: async (decision: {
    principal: string;
    organization_code: string;
    app_slug?: string;
    decision_type: string;
    oscal_control_id: string;
    rationale: string;
    payload?: any;
  }): Promise<{ entry: LedgerEntryItem; success: boolean }> => {
    return request<{ entry: LedgerEntryItem; success: boolean }>("/governance/ledger", {
      method: "POST",
      body: JSON.stringify(decision),
    });
  },

  getWorkspaceGuards: async (id: string) => {
    return request<{ current: any; history: any[] }>(`/workspaces/${id}/guards`);
  },

  putWorkspaceGuards: async (id: string, payload: { rules?: any[]; source?: string; reason: string }) => {
    return request<any>(`/workspaces/${id}/guards`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },

  impactWorkspaceGuards: async (id: string, payload: { rules?: any[]; source?: string }) => {
    return request<{ changes: any[] }>(`/workspaces/${id}/guards/impact`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  testWorkspaceGuards: async (id: string, payload: { user: string; action: string; is_ferpa_sensitive?: boolean; rules?: any[]; source?: string }) => {
    return request<{ current: { allowed: boolean; policy?: any }; proposed: { allowed: boolean; policy?: any } }>(`/workspaces/${id}/guards/test`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  previewFormula: async (payload: { expression: string; table_id: string; app_slug: string; record?: any }) => {
    return request<{
      valid: boolean;
      result: any;
      problems: Array<{ message: string; position: number }>;
      error?: string | null;
      error_pos?: number | null;
    }>("/formula/preview", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  previewAccess: async (
    slug: string,
    payload: {
      table_id: string;
      eppn?: string;
      person?: any;
      rules?: any[];
      column_rules?: any[];
    }
  ) => {
    return request<{
      can_see: number;
      can_add: number;
      can_change: number;
      can_remove: number;
      total_rows: number;
      hidden_columns: string[];
    }>(`/apps/${slug}/access/preview`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  listViews: async (appSlug: string) => listViews(appSlug),
  createView: async (appSlug: string, payload: Parameters<typeof createView>[1]) => createView(appSlug, payload),
  updateView: async (appSlug: string, viewId: string, payload: Parameters<typeof updateView>[2]) => updateView(appSlug, viewId, payload),
  dashboardWidget: async (appSlug: string, viewId: string, widgetId: string, opts: Parameters<typeof dashboardWidget>[3] = {}) => dashboardWidget(appSlug, viewId, widgetId, opts),

  /** Runs a view on the server: its rows, the groups of a board, or a calendar's events for a range (views phase 7). */
  runView: async (appSlug: string, viewId: string, opts: Parameters<typeof runView>[2] = {}) => runView(appSlug, viewId, opts),
  /** Submits a filled-in form view. The server runs the form's conditions, then the ordinary create rules. */
  submitForm: async (appSlug: string, viewId: string, data: Record<string, unknown>): Promise<{ record: AppRecord; success_message: string }> =>
    request(`/apps/${encodeURIComponent(appSlug)}/views/${encodeURIComponent(viewId)}/submit`, { method: "POST", body: JSON.stringify({ data }) }),
  /** A file of a record, as a Blob. */
  fetchRecordFile: async (appSlug: string, recordId: string, refId: string): Promise<Blob> => fetchRecordFile(appSlug, recordId, refId),

  /** The links of a view, and what the person may choose when they make one (views phase 6). */
  listShares: async (appSlug: string, viewId: string): Promise<{ shares: ShareRow[]; options: ShareOptions }> =>
    request(`/apps/${encodeURIComponent(appSlug)}/views/${encodeURIComponent(viewId)}/shares`),
  createShare: async (appSlug: string, viewId: string, body: { scope: string; expires_in_days: number; allow_download: boolean }): Promise<CreatedShare> =>
    request(`/apps/${encodeURIComponent(appSlug)}/views/${encodeURIComponent(viewId)}/shares`, { method: "POST", body: JSON.stringify(body) }),
  revokeShare: async (appSlug: string, viewId: string, shareId: string): Promise<void> => {
    await request<unknown>(`/apps/${encodeURIComponent(appSlug)}/views/${encodeURIComponent(viewId)}/shares/${encodeURIComponent(shareId)}`, { method: "DELETE" });
  },
  /** Every link of every app. A Platform Admin only. */
  adminShares: async (): Promise<(ShareRow & { app_title: string | null; view_name: string | null })[]> => {
    const res = await request<{ shares: (ShareRow & { app_title: string | null; view_name: string | null })[] }>("/admin/shares");
    return Array.isArray(res?.shares) ? res.shares : [];
  },
  /** Revokes every active link of one app, with a reason. Returns how many. */
  revokeAppShares: async (app: string, reason: string): Promise<number> => {
    const res = await request<{ revoked: number }>("/admin/shares/revoke", { method: "POST", body: JSON.stringify({ app, reason }) });
    return res.revoked;
  },
  /** Sensitive content (phase 2): the findings of the scans, and who decided what. */
  contentFindings: async (query: Record<string, string> = {}): Promise<{ findings: ContentFinding[]; total: number; next_cursor: string | null }> => {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== ""));
    const qs = q.toString();
    return request(`/admin/content-findings${qs ? `?${qs}` : ""}`);
  },
  decideFinding: async (id: string, decision: "confirm" | "dismiss", reason: string): Promise<void> => {
    await request<unknown>(`/admin/content-findings/${encodeURIComponent(id)}/decide`, { method: "POST", body: JSON.stringify({ decision, reason }) });
  },
  /** Queues a scan of one table, or of every table. */
  scanContent: async (target: { app_slug: string; table_id: string } | { all: true }): Promise<void> => {
    await request<unknown>("/admin/content-scans", { method: "POST", body: JSON.stringify(target) });
  },
  authorizedStores: async (): Promise<AuthorizedStore[]> => (await request<{ stores: AuthorizedStore[] }>("/admin/authorized-stores")).stores,
  putAuthorizedStore: async (store: AuthorizedStoreBody, reason: string): Promise<void> => {
    await request<unknown>("/admin/authorized-stores", { method: "PUT", body: JSON.stringify({ ...store, reason }) });
  },
  removeAuthorizedStore: async (store: AuthorizedStoreBody, reason: string): Promise<void> => {
    await request<unknown>("/admin/authorized-stores", { method: "DELETE", body: JSON.stringify({ ...store, reason }) });
  },
  detectorStats: async (): Promise<DetectorStat[]> => (await request<{ detectors: DetectorStat[] }>("/admin/detector-stats")).detectors,
  sensitivitySettings: async (): Promise<SensitivitySettings> => request<SensitivitySettings>("/admin/sensitivity-settings"),
  enableSensitivityPreset: async (id: string): Promise<void> => {
    await request<unknown>(`/settings/sensitivity/presets/${encodeURIComponent(id)}`, { method: "POST" });
  },
  /** Data governance (admin console phase 4). Every field of every app, with its sensitivity and where it is used. */
  adminFields: async (query: Record<string, string> = {}): Promise<AdminFieldsPage> => {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== ""));
    const qs = q.toString();
    return request<AdminFieldsPage>(`/admin/fields${qs ? `?${qs}` : ""}`);
  },
  /** Sets or removes labels. `ferpa_sensitive: null` removes one. The whole request is refused if one field is unknown. */
  putLabels: async (changes: AdminLabelChange[], reason: string): Promise<{ changed: number }> =>
    request<{ changed: number }>("/admin/labels", { method: "PUT", body: JSON.stringify({ changes, reason }) }),
  /** Policy and OSCAL (admin console phase 5). */
  adminPolicyActive: async (): Promise<{ version: PolicyVersionRow; source: string; policies: PolicySummary[] }> => request("/admin/policy/active"),
  adminPolicyVersions: async (): Promise<PolicyVersionRow[]> => (await request<{ rows: PolicyVersionRow[] }>("/admin/policy/versions?limit=200")).rows,
  adminPolicyVersion: async (id: string): Promise<PolicyVersionRow> => request(`/admin/policy/versions/${encodeURIComponent(id)}`),
  /** Checks a source and stores nothing. */
  validatePolicy: async (source: string): Promise<{ ok: boolean; problems: PolicyProblem[] }> => request("/admin/policy/validate", { method: "POST", body: JSON.stringify({ source }) }),
  /** Stores a draft. A source with problems is refused with `fields`, one line and column each. */
  createPolicyDraft: async (source: string, note: string): Promise<PolicyVersionRow> => request("/admin/policy/versions", { method: "POST", body: JSON.stringify({ source, note }) }),
  clonePolicyVersion: async (id: string): Promise<PolicyVersionRow> => request(`/admin/policy/versions/${encodeURIComponent(id)}/clone`, { method: "POST", body: "{}" }),
  runPolicyCases: async (id: string): Promise<PolicyCaseRun> => request(`/admin/policy/versions/${encodeURIComponent(id)}/run-cases`, { method: "POST" }),
  activatePolicyVersion: async (id: string, reason: string): Promise<void> => {
    await request<unknown>(`/admin/policy/versions/${encodeURIComponent(id)}/activate`, { method: "POST", body: JSON.stringify({ reason }) });
  },
  adminPolicyCases: async (): Promise<PolicyCaseRow[]> => (await request<{ rows: PolicyCaseRow[] }>("/admin/policy/cases?limit=200")).rows,
  addPolicyCase: async (c: { name: string; principal: unknown; action: string; resource: unknown; expected: string }, reason: string): Promise<PolicyCaseRow> =>
    request("/admin/policy/cases", { method: "POST", body: JSON.stringify({ ...c, reason }) }),
  removePolicyCase: async (id: string, reason: string): Promise<void> => {
    await request<unknown>(`/admin/policy/cases/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify({ reason }) });
  },
  simulatePolicy: async (b: { version_id?: string; principal: unknown; action: string; resource: unknown }): Promise<PolicySimulation> =>
    request("/admin/policy/simulate", { method: "POST", body: JSON.stringify(b) }),
  adminOscalRequirements: async (): Promise<OscalRequirement[]> => (await request<{ rows: OscalRequirement[] }>("/admin/oscal/requirements")).rows,
  putOscalRequirement: async (controlId: string, b: { statement: string; status: string }, reason: string): Promise<OscalRequirement> =>
    request(`/admin/oscal/requirements/${encodeURIComponent(controlId)}`, { method: "PUT", body: JSON.stringify({ ...b, reason }) }),
  /** The server's OSCAL component definition. */
  searchOscalCatalog: async (q: { q?: string; family?: string; catalog?: string; baseline?: string; cursor?: string; limit?: number }): Promise<{ rows: OscalCatalogRow[]; total: number; next_cursor: string | null }> =>
    request(`/admin/oscal/catalog${queryOf(q)}`),
  oscalCoverage: async (catalog: string, baseline: string): Promise<OscalCoverage> => request(`/admin/oscal/coverage${queryOf({ catalog, baseline })}`),
  oscalCoverageGaps: async (catalog: string, baseline: string, cursor?: string): Promise<{ rows: OscalGap[]; total: number; next_cursor: string | null }> =>
    request(`/admin/oscal/coverage/gaps${queryOf({ catalog, baseline, cursor })}`),
  getOscalComponentDefinition: async (): Promise<unknown> => request("/admin/oscal/component-definition"),
  adminDatasets: async (): Promise<{ datasets: AdminDataset[]; levels: string[] }> => request<{ datasets: AdminDataset[]; levels: string[] }>("/admin/datasets"),
  classifyDataset: async (id: string, sensitivity_level: string, reason: string): Promise<void> => {
    await request<unknown>(`/admin/datasets/${encodeURIComponent(id)}/classification`, { method: "PUT", body: JSON.stringify({ sensitivity_level, reason }) });
  },
  /** The Flows panel (workflows phase 11). `crosses_workspaces` and `reads_sensitive` are the two filters. A Platform Admin only. */
  adminFlows: async (filters: { crosses_workspaces?: boolean; reads_sensitive?: boolean } = {}): Promise<AdminFlows> => {
    const q = new URLSearchParams();
    if (filters.crosses_workspaces) q.set("crosses_workspaces", "true");
    if (filters.reads_sensitive) q.set("reads_sensitive", "true");
    const qs = q.toString();
    return request<AdminFlows>(`/admin/flows${qs ? `?${qs}` : ""}`);
  },
  /** Turns a flow off or on again. The reason is kept in the ledger. */
  setFlowDisabled: async (ruleId: string, disabled: boolean, reason: string): Promise<void> => {
    await request<unknown>(`/admin/flows/${encodeURIComponent(ruleId)}/${disabled ? "disable" : "enable"}`, { method: "POST", body: JSON.stringify({ reason }) });
  },
  /** Business processes (admin console phase 6): the definitions, one page at a time. */
  adminProcesses: async (params: Record<string, string | undefined> = {}): Promise<{ rows: AdminProcessRow[]; next_cursor: string | null }> =>
    request<{ rows: AdminProcessRow[]; next_cursor: string | null }>(`/admin/processes${queryOf(params)}`),
  adminProcess: async (ruleId: string): Promise<AdminProcessDetail> => request<AdminProcessDetail>(`/admin/processes/${encodeURIComponent(ruleId)}`),
  adminProcessVersion: async (ruleId: string, version: number): Promise<AdminProcessVersion> =>
    request<AdminProcessVersion>(`/admin/processes/${encodeURIComponent(ruleId)}/versions/${version}`),
  /** Turns a process off or on. The reason is kept in the ledger. */
  setProcessEnabled: async (ruleId: string, enabled: boolean, reason: string): Promise<{ rule_id: string; enabled: boolean; version: number }> =>
    request<{ rule_id: string; enabled: boolean; version: number }>(`/admin/processes/${encodeURIComponent(ruleId)}`, { method: "PATCH", body: JSON.stringify({ enabled, reason }) }),
  simulateProcess: async (ruleId: string, body: { record: Record<string, unknown>; principal: string }): Promise<{ result: ProcessSimulation }> =>
    request<{ result: ProcessSimulation }>(`/admin/processes/${encodeURIComponent(ruleId)}/simulate`, { method: "POST", body: JSON.stringify(body) }),
  adminProcessInstances: async (params: Record<string, string | undefined> = {}): Promise<{ rows: AdminProcessInstance[]; next_cursor: string | null }> =>
    request<{ rows: AdminProcessInstance[]; next_cursor: string | null }>(`/admin/process-instances${queryOf(params)}`),
  adminProcessInstanceApprovers: async (id: string): Promise<AdminInstanceApprovers> =>
    request<AdminInstanceApprovers>(`/admin/process-instances/${encodeURIComponent(id)}/approvers`),
  /** `eppn` null returns the step to its role. */
  reassignProcessInstance: async (id: string, eppn: string | null, reason: string): Promise<void> => {
    await request<unknown>(`/admin/process-instances/${encodeURIComponent(id)}/reassign`, { method: "POST", body: JSON.stringify({ eppn, reason }) });
  },
  cancelProcessInstance: async (id: string, reason: string): Promise<void> => {
    await request<unknown>(`/admin/process-instances/${encodeURIComponent(id)}/cancel`, { method: "POST", body: JSON.stringify({ reason }) });
  },
  /** Audit (admin console phase 7): the ledger a page at a time, newest first, each row with its stored payload. */
  adminLedger: async (params: Record<string, string | undefined> = {}): Promise<{ rows: AdminLedgerRow[]; next_cursor: string | null }> =>
    request<{ rows: AdminLedgerRow[]; next_cursor: string | null }>(`/admin/ledger${queryOf(params)}`),
  /** Walks the whole chain. It is a full scan. */
  verifyAdminLedger: async (): Promise<LedgerVerification> => request<LedgerVerification>("/admin/ledger/verify", { method: "POST" }),
  /** The filtered entries as the server's own file: JSON starts with the head hash and a chain check, CSV has a header row. */
  exportAdminLedger: async (format: "json" | "csv", params: Record<string, string | undefined> = {}): Promise<string> =>
    requestText(`/admin/ledger/export${queryOf({ ...params, format })}`),
  /** Security: tokens and impersonation sessions. The row never holds the hash. */
  adminTokens: async (params: Record<string, string | undefined> = {}): Promise<{ rows: AdminTokenRow[]; next_cursor: string | null }> =>
    request<{ rows: AdminTokenRow[]; next_cursor: string | null }>(`/admin/tokens${queryOf(params)}`),
  revokeAdminToken: async (id: string, reason: string): Promise<void> => {
    await request<unknown>(`/admin/tokens/${encodeURIComponent(id)}`, { method: "DELETE", body: JSON.stringify({ reason }) });
  },
  /** Mints a SCIM token with the one route that makes tokens. The token is in the answer once and is never shown again. */
  mintScimToken: async (label: string, days?: number): Promise<{ id: string; token: string; label: string; expires_at: string }> =>
    request("/auth/tokens", { method: "POST", body: JSON.stringify({ kind: "scim", label, days }) }),
  /** Agent access: every tool and every custom page, with whether an administrator turned it off. */
  adminTools: async (): Promise<{ tools: AdminToolRow[] }> => request<{ tools: AdminToolRow[] }>("/admin/tools"),
  adminPages: async (): Promise<{ pages: AdminPageRow[] }> => request<{ pages: AdminPageRow[] }>("/admin/pages"),
  /** The Guests panel: forms open to guests, the guests, and signs of abuse. A Platform Admin only. */
  adminGuests: async (): Promise<AdminGuests> => request<AdminGuests>("/admin/guests"),
  closeGuestForm: async (formId: string, reason: string): Promise<void> => {
    await request<unknown>(`/admin/guests/forms/${encodeURIComponent(formId)}/close`, { method: "POST", body: JSON.stringify({ reason }) });
  },
  openGuestForm: async (formId: string, reason: string): Promise<void> => {
    await request<unknown>(`/admin/guests/forms/${encodeURIComponent(formId)}/open`, { method: "POST", body: JSON.stringify({ reason }) });
  },
  /** `disable`, `enable` or `erase`. An erase keeps the guest's records and removes the address and pending mail. */
  actOnGuest: async (id: string, action: "disable" | "enable" | "erase", reason: string): Promise<void> => {
    await request<unknown>(`/admin/guests/${encodeURIComponent(id)}/${action}`, { method: "POST", body: JSON.stringify({ reason }) });
  },
  /** A shared link opened. The token is the only credential, and an institution link also needs a session. */
  sharedView: async (token: string): Promise<SharedViewInfo> => request(`/shared/${encodeURIComponent(token)}`),
  sharedData: async (token: string, opts: { cursor?: string; limit?: number } = {}): Promise<ViewData> => {
    const q = new URLSearchParams();
    if (opts.cursor) q.set("cursor", opts.cursor);
    if (opts.limit) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return request(`/shared/${encodeURIComponent(token)}/data${qs ? `?${qs}` : ""}`);
  },
  /** A link's download, as CSV text. It is a call and not a plain link, because an institution link needs the person's token. */
  sharedDownload: async (token: string): Promise<string> => {
    const auth = getAuthToken();
    let res: Response;
    try {
      res = await fetch(`${getBaseUrl()}/shared/${encodeURIComponent(token)}/download`, { headers: auth ? { Authorization: `Bearer ${auth}` } : {} });
    } catch (e) {
      throw new ApiError(0, e instanceof Error ? e.message : "The server is not reachable.");
    }
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new ApiError(res.status, body?.error ?? `HTTP ${res.status}`);
    }
    return res.text();
  },
  deleteView: async (appSlug: string, viewId: string) => deleteView(appSlug, viewId),
  duplicateView: async (appSlug: string, viewId: string) => duplicateView(appSlug, viewId),
};

export const computeSha256 = async (message: string): Promise<string> => {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    try {
      const msgBuffer = new TextEncoder().encode(message);
      const hashBuffer = await crypto.subtle.digest("SHA-256", msgBuffer);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
    } catch {
      // Fallback
    }
  }
  return "0000000000000000000000000000000000000000000000000000000000000000";
};

/** A delegation: someone decides for a position holder for a window (approvers phase 4). */
export interface DelegationRow {
  id: string;
  delegator: string;
  delegator_name?: string;
  delegate: string;
  delegate_name?: string;
  position_key: string | null;
  starts_at: string;
  ends_at: string;
  reason: string;
  created_at: string;
  revoked_at: string | null;
  state: "active" | "scheduled" | "ended" | "revoked";
}

export interface MyDelegations {
  made: DelegationRow[];
  received: DelegationRow[];
  positions: string[];
}

/** Who a step would go to today (approvers phase 5). `via` is `Holder`, `Named`, `Role` or `{ DelegateOf: holder }`. */
/** Process v2 phase 1: one step of one rule, from the process event log. Times are in seconds. */
export interface ProcessStepAnalytics {
  step_id: string;
  name: string;
  entered: number;
  median_seconds: number | null;
  p90_seconds: number | null;
  waiting: number;
  waiting_by_age: Record<string, number>;
}

export interface ProcessRuleAnalytics {
  rule_id: string;
  name: string;
  finished: number;
  outcomes: Record<string, number>;
  steps: ProcessStepAnalytics[];
}

export interface ProcessAnalytics {
  rules: ProcessRuleAnalytics[];
  slowest: string | null;
}

/** A button field of a record, as the person sees it now. */
export interface RecordButton {
  field: string;
  label: string;
  enabled: boolean;
  reason: string | null;
}

export interface ApproverPreview {
  approvers: { eppn: string; display_name: string; via: string | { DelegateOf: string } }[];
  unit_id: string | null;
  unit_name: string | null;
  start_unit_name: string | null;
  problem: "position_vacant" | "only_submitter" | "person_unavailable" | "role_empty" | null;
}

/** One kind of notice in the settings pane (notifications phase 3). */
export interface NotificationPrefRow {
  kind: string;
  label: string;
  channel: string;
  default: string;
  chosen: boolean;
  forced: boolean;
  forced_reason: string | null;
}

export interface NotificationPrefs {
  kinds: NotificationPrefRow[];
  mail_enabled: boolean;
}

// --- Guests phase 3: the guest's own page. A guest holds a session of its own, kept for the tab, and no member's token. ---

export interface GuestField {
  name: string;
  label: string;
  type: unknown;
  required: boolean;
  read_only: boolean;
  options: { id: string; label: string }[];
}

export interface GuestRecord {
  id: string;
  version: number;
  data: Record<string, unknown>;
  standing: string;
  editable: boolean;
}

export interface GuestOverview {
  form: { name: string; fields: GuestField[]; success_message?: string | null };
  records: GuestRecord[];
  can_add: boolean;
  remaining_today: number;
}

export interface GuestSession {
  token: string;
  app: string;
  form: string;
}

const GUEST_KEY = "scaffoldry_guest";

export const guestSession = {
  read(): GuestSession | null {
    try {
      const raw = sessionStorage.getItem(GUEST_KEY);
      return raw ? (JSON.parse(raw) as GuestSession) : null;
    } catch {
      return null;
    }
  },
  write(s: GuestSession) {
    try {
      sessionStorage.setItem(GUEST_KEY, JSON.stringify(s));
    } catch {
      /* A browser that refuses storage keeps the session for the page only. */
    }
  },
  clear() {
    try {
      sessionStorage.removeItem(GUEST_KEY);
    } catch {
      /* Nothing was kept. */
    }
  },
};

const guestFetch = async <T>(path: string, method: string, token: string | null, body?: unknown): Promise<T> => {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  let response: Response;
  try {
    response = await fetch(`${getBaseUrl()}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    throw new ApiError(0, e instanceof Error ? e.message : "The server is not reachable.");
  }
  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) throw new ApiError(response.status, (data && data.error) || `The request failed (${response.status}).`);
  return data as T;
};

export const guestApi = {
  start: (app: string, form: string, email: string, website: string): Promise<{ message: string }> =>
    guestFetch(`/guest/${encodeURIComponent(app)}/${encodeURIComponent(form)}/start`, "POST", null, { email, website }),
  verify: (token: string): Promise<{ token: string; app: string; form: string }> => guestFetch("/guest/verify", "POST", null, { token }),
  stop: (token: string): Promise<{ message: string }> => guestFetch("/guest/stop", "POST", null, { token }),
  overview: (s: GuestSession): Promise<GuestOverview> => guestFetch(`/guest/${encodeURIComponent(s.app)}/${encodeURIComponent(s.form)}`, "GET", s.token),
  create: (s: GuestSession, data: Record<string, unknown>): Promise<{ record: GuestRecord; success_message?: string }> =>
    guestFetch(`/guest/${encodeURIComponent(s.app)}/${encodeURIComponent(s.form)}/records`, "POST", s.token, { data }),
  update: (s: GuestSession, id: string, version: number, data: Record<string, unknown>): Promise<{ record: GuestRecord }> =>
    guestFetch(`/guest/${encodeURIComponent(s.app)}/${encodeURIComponent(s.form)}/records/${encodeURIComponent(id)}`, "PUT", s.token, { version, data }),
};

export interface AdminGuestForm {
  app: string;
  form_id: string;
  name: string;
  submissions: number;
  last_submission: string | null;
  link_requests_today: number;
  rate_limit_hits: number;
  closed: boolean;
}

export interface AdminGuest {
  id: string;
  address: string;
  state: "Active" | "Disabled" | "Erased";
  last_seen: string | null;
  submissions: number;
  forms_used: number;
}

/** One flow in the Flows panel. */
export interface AdminFlow {
  rule_id: string;
  name: string;
  app_slug: string;
  version: number;
  home_workspace: string;
  home_workspace_name: string;
  crosses_workspaces: boolean;
  reads_sensitive: boolean;
  parties: { workspace_id: string; name: string; approved_by: string | null; approved_at: string | null }[];
  grants: string;
  last_run: { at: string; status: string | null } | null;
  runs_last_7_days: number;
  failures_last_7_days: number;
  state: "Active" | "Disabled" | "Tripped";
}

export interface AdminProcessRow {
  rule_id: string;
  name: string;
  app_slug: string;
  workspace_id: string | null;
  workspace_name: string;
  version: number;
  enabled: boolean;
  trigger: string;
  step_count: number;
  user_task_roles: string[];
  waiting_count: number;
  last_changed_by: string | null;
  last_changed_at: string | null;
}

export interface AdminProcessVersionRow {
  version: number;
  changed_by: string;
  changed_at: string;
  summary: string;
  proposal_id: string | null;
  sha256: string;
}

export interface AdminProcessDetail {
  rule: Record<string, unknown> & { id: string; name: string; app_slug: string; enabled: boolean; version: number };
  sentences: string[];
  workspace_id: string | null;
  workspace_name: string;
  versions: AdminProcessVersionRow[];
  instance_counts: Record<string, number>;
}

export interface AdminProcessVersion {
  version: number;
  changed_by: string;
  changed_at: string;
  summary: string;
  sha256: string;
  rule: Record<string, unknown>;
  sentences: string[];
}

export interface ProcessSimulation {
  rule_id: string;
  rule_name: string;
  trigger_matched: boolean;
  conditions_met: boolean;
  cedar_authorized: boolean;
  actions_executed: string[];
  waiting_instance: { waiting_step_id: string | null; role: string | null; prompt: string | null } | null;
}

export interface AdminProcessInstance {
  id: string;
  app_slug: string;
  rule_id: string;
  rule_name: string;
  rule_version: number;
  record_id: string;
  status: "Waiting" | "Completed" | "Rejected" | "Failed";
  waiting_step_id: string | null;
  deciders: string[];
  no_approver: string | null;
  no_approver_reason: string | null;
  assigned_to: string | null;
  started_at: string;
  age_days: number;
  stale: boolean;
}

/** A ledger entry with the payload it was stored with, as `GET /admin/ledger` returns it. */
export interface AdminLedgerRow {
  sequence: number;
  timestamp_iso: string;
  previous_hash: string;
  principal: string;
  organization_code: string;
  app_slug: string | null;
  decision_type: string;
  oscal_control_id: string;
  control_title: string | null;
  rationale: string;
  payload: Record<string, unknown>;
  payload_hash: string;
  entry_hash: string;
}

export interface LedgerVerification {
  valid: boolean;
  entries: number;
  head_hash: string;
  first_bad_sequence: number | null;
  detail: string | null;
}

export interface AdminTokenRow {
  id: string;
  kind: string;
  owner: string;
  label: string;
  state: "active" | "expired" | "revoked";
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  original_admin: string | null;
}

export interface AdminToolRow {
  name: string;
  description: string;
  read_only: boolean;
  scope: string;
  disabled: boolean;
}

export interface AdminPageRow {
  app_slug: string;
  app_title: string;
  page_id: string;
  title: string;
  grants: string;
  approved_by: string | null;
  disabled: boolean;
}

export interface AdminInstanceApprovers {
  instance_id: string;
  assigned_to?: string | null;
  approvers: { eppn: string; display_name: string; via: string }[];
  unit_id: string | null;
  unit_name: string | null;
  problem: string | null;
  problem_reason: string | null;
}

export interface AdminFlows {
  flows: AdminFlow[];
}

export interface AdminGuests {
  forms: AdminGuestForm[];
  guests: AdminGuest[];
  abuse: { bounces: { address: string; bounces: number }[]; networks: { network: string; hits: number }[] };
}

export interface AdminFieldRow {
  app: string;
  app_title: string;
  table: string;
  field: string;
  label: string;
  type: string;
  manifest_flag: boolean;
  overlay_flag: boolean;
  overlay_note: string | null;
  effective: boolean;
  ceds_code: string | null;
  suggested: boolean;
  used_in: number;
  used_in_parts: { views: number; formulas: number; pages: number; rules: number };
}

export interface AdminFieldsPage {
  fields: AdminFieldRow[];
  total: number;
  next_cursor: string | null;
}

export interface AdminLabelChange {
  app_slug: string;
  table_id: string;
  field: string;
  ferpa_sensitive: boolean | null;
}

export interface AdminDataset {
  id: string;
  name: string;
  department: string;
  sensitivity_level: string;
  record_count: number;
}

export interface ContentFinding {
  id: string;
  app_slug: string;
  table_id: string;
  field: string;
  detector_id: string;
  category: string;
  source: string;
  match_count: number;
  record_count: number;
  sample_record_ids: string[];
  status: "open" | "confirmed" | "dismissed";
  decided_by: string | null;
  decided_at: string | null;
  reason: string | null;
  first_seen: string;
  last_seen: string;
}

export interface AuthorizedStoreBody {
  category: string;
  scope: "workspace" | "app" | "table" | "field";
  workspace_id?: string;
  app_slug?: string;
  table_id?: string;
  field?: string;
}

export interface AuthorizedStore extends Required<AuthorizedStoreBody> {
  reason: string;
  set_by: string;
  set_at: string;
}

export interface DetectorStat {
  detector_id: string;
  findings: number;
  confirmed: number;
  dismissed: number;
  dismissed_share: number;
}

export interface SensitivityDetector {
  id: string;
  kind: string;
  action: "flag" | "warn" | "block";
  enabled: boolean;
  [more: string]: unknown;
}

export interface SensitivitySettings {
  categories: { id: string; name: string; source: string; protected: boolean; detectors: string[] }[];
  detectors: SensitivityDetector[];
  presets: { id: string; name: string; switched_on: boolean }[];
}
