import { ApiError, getAuthToken, getBaseUrl, type AppRecord } from "./api";
import type { OrganizationNode } from "./types";

async function dgRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const baseUrl = getBaseUrl();
  const token = getAuthToken();

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers,
    });
  } catch (e) {
    throw new ApiError(0, e instanceof Error ? e.message : "The server is not reachable.");
  }

  if (!response.ok) {
    let errorMessage = `HTTP ${response.status} ${response.statusText}`;
    let details: unknown = null;
    try {
      const data = await response.json();
      details = data;
      if (data && typeof data === "object" && "error" in data && typeof (data as { error?: unknown }).error === "string") {
        errorMessage = (data as { error: string }).error;
      }
    } catch {
      // Non-JSON error body keeps HTTP status text.
      details = null;
    }
    throw new ApiError(response.status, errorMessage, details);
  }

  if (response.status === 204) {
    return null as T;
  }

  return (await response.json()) as T;
}

/** Returns the server's specific error sentence for 4xx/5xx responses so 403/409 domain messages are not replaced by generic text. */
export function errorMessageOf(err: unknown): string | undefined {
  if (err instanceof ApiError && err.status >= 400 && err.status !== 401 && err.message && !err.message.startsWith("HTTP ")) {
    return err.message;
  }
  return undefined;
}

/** Normalizes a date or datetime-local input to a UTC RFC 3339 timestamp string. */
export function toUtcRfc3339(raw: string, endOfDay = false): string {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T${endOfDay ? "23:59:59" : "09:00:00"}Z`;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    return `${trimmed}:00Z`;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    return `${trimmed}Z`;
  }
  return trimmed;
}

export const REQUEST_FIELD_OPTIONS = ["reason", "project", "duration", "agreement_reference"] as const;
export type RequestFieldName = (typeof REQUEST_FIELD_OPTIONS)[number];

export type DiscoverabilityPolicy =
  | "everyone"
  | "hidden"
  | { units?: string[]; positions?: string[] };

export interface CatalogPolicyField {
  name?: string;
  label: string;
  description?: string;
  field_type?: string;
  required?: boolean;
  ferpa_sensitive?: boolean;
  ceds_code?: string | null;
  restricted?: boolean;
}

export interface CatalogPolicyDataset {
  id: string;
  dataset_id?: string;
  kind?: "table" | "published";
  name: string;
  description: string;
  department: string;
  organization: string;
  sensitivity_level: string;
  app_slug?: string;
  app_title?: string;
  table_id?: string;
  unit?: { id: string | null; name: string; code: string | null };
  steward?: { position_key: string; position: string | null } | null;
  request_fields?: string[];
  discoverability?: DiscoverabilityPolicy;
  restricted_fields?: string[];
  fields: CatalogPolicyField[];
  categories?: { id: string; name: string }[];
  record_count: number | null;
  size?: { masked: boolean; approx?: number; label: string };
  freshness?: string | null;
}

export interface CatalogPolicySearchResult {
  total: number;
  truncated: boolean;
  datasets: CatalogPolicyDataset[];
}

export interface DatasetPolicyUpdate {
  discoverability?: DiscoverabilityPolicy;
  restricted_fields?: string[];
  steward_position?: string | null;
  request_fields?: string[];
  reason: string;
}

export interface DatasetPolicyResponse {
  id: string;
  dataset_id: string;
  discoverability: DiscoverabilityPolicy;
  restricted_fields: string[];
  steward_position: string | null;
  request_fields: string[];
}

export interface DatasetFloorResponse {
  id: string;
  dataset_id: string;
  floor: string[];
  was: string[];
}

export type CategoryReach = "unit" | "unit_and_below" | "anywhere";

export interface CategoryRequirement {
  position: string;
  reach: CategoryReach;
}

export interface SensitivityCondition {
  id: string;
  name: string;
  owner: string;
}

export interface SensitivityCategoryConfig {
  id: string;
  name: string;
  source?: string;
  protected: boolean;
  detectors: string[];
  default_mask?: unknown;
  requires?: CategoryRequirement[];
  conditions?: string[];
}

export interface SensitivitySettingsPayload {
  categories: SensitivityCategoryConfig[];
  detectors: unknown[];
  presets: { id: string; name: string; switched_on: boolean }[];
}

export interface PositionOption {
  key: string;
  name: string;
  retired?: boolean;
}

export type LabelChangeStatus = "Pending" | "Approved" | "Scheduled" | "Applied" | "Declined" | "Withdrawn";
export type OpenWorkChoice = "now" | "new_work_only" | "date";

export interface LabelChangeApproval {
  by: string;
  at: string;
  note: string | null;
}

export interface LabelChangeSummary {
  id: string;
  dataset_id: string;
  kind: "floor" | "tags";
  spec: {
    floor?: string[];
    add?: string[];
    remove?: string[];
    records?: string[];
  };
  reason: string;
  source: string;
  finding_id: string | null;
  proposed_by: string;
  proposed_at: string;
  status: LabelChangeStatus;
  removes_protection: boolean;
  approvals_needed: number;
  approved_by: LabelChangeApproval[];
  open_work: OpenWorkChoice | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  effective_at: string | null;
  plan_approved_at: string | null;
}

export interface LabelChangeReachBucket {
  position: string | null;
  unit: string | null;
  people: number;
}

export interface LabelChangeReach {
  people: number;
  by_position: LabelChangeReachBucket[];
}

export interface LabelChangeLockedWorkItem {
  kind: string;
  instance: string;
  step?: string;
  rule?: string;
  note?: string;
}

export interface LabelChangeLockedPerson {
  person: string;
  work: LabelChangeLockedWorkItem[];
}

export interface LabelChangeOption {
  id: OpenWorkChoice;
  available: boolean;
  min_days?: number;
  text: string;
}

export interface LabelChangeEvaluation {
  order: string[];
  locked_out: {
    count: number;
    people: LabelChangeLockedPerson[];
  };
  what_changes: {
    kind: "floor" | "tags";
    rows: number;
    add: string[];
    remove: string[];
    examples: string[];
    fields: string;
    values: string;
    floor_from?: string[];
    floor_to?: string[];
  };
  why: {
    source: string;
    finding: { id: string; field: string; category: string; match_count: number; record_count: number } | null;
    reason: string;
    sentence: string;
  };
  access: {
    people_counted: number;
    gain: LabelChangeReach;
    lose: LabelChangeReach;
    basis: string;
  };
  depends_on: {
    apps: { slug: string; title: string }[];
    processes: { id: string; rule_id: string }[];
    tasks: { instance: string; step: string; person: string }[];
    automations: { id: string; name: string }[];
    shares: { id: string; view_id: string; scope: string }[];
    exports: { job_id: string }[];
    not_yet_listed?: string;
  };
  options: LabelChangeOption[];
  undo: {
    text: string;
    approvals_needed: number;
    who: string;
  };
  decision: {
    removes_protection: boolean;
    approvals_needed: number;
    approved_by: string[];
    open_work_choice_required: boolean;
  };
}

export interface LabelChangePlanAudience {
  id: string;
  name: string;
  count: number;
  told: string;
}

export interface LabelChangePlan {
  effective_at: string;
  notice_days: number;
  notice_days_min: number;
  change: { kind: "floor" | "tags"; adds: string[]; removes: string[] };
  audiences: LabelChangePlanAudience[];
  timeline: { action: string; days_before: number }[];
  channels: string[];
}

export interface LabelChangeException {
  id: string;
  change_id: string;
  person: string;
  justification: string;
  expires_at: string;
  status: "Requested" | "Approved" | "Declined" | "Withdrawn";
  requested_at: string;
  decided_by: string | null;
  decision_note: string | null;
  grant_id: number | null;
}

export interface LabelChangeScheduleBlock {
  effective_at: string | null;
  plan: LabelChangePlan;
  plan_approved_by: string | null;
  plan_approved_at: string | null;
  notices: { audience: number; sent: number; delivered: number };
  people: { person: string; audiences: string[]; notice_recorded: boolean; delivered: boolean }[];
  exceptions: LabelChangeException[];
}

export interface LabelChangeDetail {
  change: LabelChangeSummary;
  evaluation: LabelChangeEvaluation;
  schedule?: LabelChangeScheduleBlock;
}

export type ProposeLabelChangeBody =
  | { kind: "floor"; floor: string[]; reason: string }
  | { kind: "tags"; add?: string[]; remove?: string[]; records: string[]; reason: string };

export interface DecideLabelChangeBody {
  decision: "approve" | "decline" | "change";
  reason: string;
  open_work?: OpenWorkChoice;
  effective_at?: string;
  floor?: string[];
  add?: string[];
  remove?: string[];
  records?: string[];
}

export interface UpcomingLabelChange {
  id: string;
  effective_at: string;
  days_left: number;
  adds: string[];
  removes: string[];
  what: string;
  you_lose_access: boolean;
  exception: { id: string; status: string; expires_at: string } | null;
  ask_for_an_exception?: string;
}

export interface TableRecordsResponse {
  app_slug?: string;
  table_id?: string;
  records: AppRecord[];
  next_cursor?: string | null;
  total?: number;
  upcoming_changes?: UpcomingLabelChange[];
}

export const dataGovernanceApi = {
  listCatalogDatasets: async (query?: string): Promise<CatalogPolicySearchResult> => {
    const trimmed = query?.trim();
    const path = trimmed ? `/datasets?query=${encodeURIComponent(trimmed)}` : "/datasets";
    return dgRequest<CatalogPolicySearchResult>(path);
  },

  getCatalogDataset: async (id: string): Promise<CatalogPolicyDataset> =>
    dgRequest<CatalogPolicyDataset>(`/datasets/${encodeURIComponent(id)}`),

  updateDatasetPolicy: async (id: string, body: DatasetPolicyUpdate): Promise<DatasetPolicyResponse> =>
    dgRequest<DatasetPolicyResponse>(`/admin/datasets/${encodeURIComponent(id)}/discoverability`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  setDatasetLabelFloor: async (id: string, floor: string[], reason: string): Promise<DatasetFloorResponse> =>
    dgRequest<DatasetFloorResponse>(`/admin/datasets/${encodeURIComponent(id)}/label-floor`, {
      method: "PUT",
      body: JSON.stringify({ floor, reason }),
    }),

  listSensitivitySettings: async (): Promise<SensitivitySettingsPayload> =>
    dgRequest<SensitivitySettingsPayload>("/admin/sensitivity-settings"),

  getPlatformSettings: async (): Promise<Record<string, unknown>> =>
    dgRequest<Record<string, unknown>>("/settings"),

  saveSensitivityCategories: async (
    categories: SensitivityCategoryConfig[],
    reason?: string
  ): Promise<{ key: string; value: SensitivityCategoryConfig[] }> => {
    const qs = reason?.trim() ? `?reason=${encodeURIComponent(reason.trim())}` : "";
    return dgRequest<{ key: string; value: SensitivityCategoryConfig[] }>(`/settings/sensitivity.categories${qs}`, {
      method: "PUT",
      body: JSON.stringify(categories),
    });
  },

  saveSensitivityConditions: async (
    conditions: SensitivityCondition[],
    reason?: string
  ): Promise<{ key: string; value: SensitivityCondition[] }> => {
    const qs = reason?.trim() ? `?reason=${encodeURIComponent(reason.trim())}` : "";
    return dgRequest<{ key: string; value: SensitivityCondition[] }>(`/settings/sensitivity.conditions${qs}`, {
      method: "PUT",
      body: JSON.stringify(conditions),
    });
  },

  listOrganizations: async (): Promise<OrganizationNode[]> =>
    dgRequest<OrganizationNode[]>("/orgs"),

  listPositions: async (): Promise<PositionOption[]> => {
    const res = await dgRequest<{ positions: PositionOption[] }>("/admin/positions");
    return Array.isArray(res?.positions) ? res.positions : [];
  },

  proposeLabelChange: async (datasetId: string, body: ProposeLabelChangeBody): Promise<LabelChangeSummary> =>
    dgRequest<LabelChangeSummary>(`/data/datasets/${encodeURIComponent(datasetId)}/label-changes`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  listLabelChanges: async (params?: { status?: string; dataset?: string }): Promise<LabelChangeSummary[]> => {
    const q = new URLSearchParams();
    if (params?.status) q.set("status", params.status);
    if (params?.dataset) q.set("dataset", params.dataset);
    const qs = q.toString();
    const res = await dgRequest<{ changes: LabelChangeSummary[] }>(`/data/label-changes${qs ? `?${qs}` : ""}`);
    return Array.isArray(res?.changes) ? res.changes : [];
  },

  getLabelChange: async (id: string): Promise<LabelChangeDetail> =>
    dgRequest<LabelChangeDetail>(`/data/label-changes/${encodeURIComponent(id)}`),

  decideLabelChange: async (id: string, body: DecideLabelChangeBody): Promise<Record<string, unknown>> =>
    dgRequest<Record<string, unknown>>(`/data/label-changes/${encodeURIComponent(id)}/decide`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  applyLabelChange: async (id: string): Promise<Record<string, unknown>> =>
    dgRequest<Record<string, unknown>>(`/data/label-changes/${encodeURIComponent(id)}/apply`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  approveLabelChangePlan: async (id: string, reason: string): Promise<Record<string, unknown>> =>
    dgRequest<Record<string, unknown>>(`/data/label-changes/${encodeURIComponent(id)}/plan/approve`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),

  withdrawLabelChange: async (id: string, reason: string): Promise<Record<string, unknown>> =>
    dgRequest<Record<string, unknown>>(`/data/label-changes/${encodeURIComponent(id)}/withdraw`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),

  listLabelChangeExceptions: async (id: string): Promise<LabelChangeException[]> => {
    const res = await dgRequest<{ exceptions: LabelChangeException[] }>(
      `/data/label-changes/${encodeURIComponent(id)}/exceptions`
    );
    return Array.isArray(res?.exceptions) ? res.exceptions : [];
  },

  requestLabelChangeException: async (
    id: string,
    body: { justification: string; expires_at: string }
  ): Promise<LabelChangeException> =>
    dgRequest<LabelChangeException>(`/data/label-changes/${encodeURIComponent(id)}/exceptions`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  decideLabelChangeException: async (
    id: string,
    exceptionId: string,
    body: { decision: "approve" | "decline"; reason: string }
  ): Promise<LabelChangeException> =>
    dgRequest<LabelChangeException>(
      `/data/label-changes/${encodeURIComponent(id)}/exceptions/${encodeURIComponent(exceptionId)}/decide`,
      {
        method: "POST",
        body: JSON.stringify(body),
      }
    ),

  listTableRecords: async (appSlug: string, tableId: string): Promise<TableRecordsResponse> =>
    dgRequest<TableRecordsResponse>(
      `/apps/${encodeURIComponent(appSlug)}/tables/${encodeURIComponent(tableId)}/records`
    ),

  saveRecordTags: async (appSlug: string, recordId: string, tags: string[]): Promise<string[]> => {
    const current = await dgRequest<AppRecord>(
      `/apps/${encodeURIComponent(appSlug)}/records/${encodeURIComponent(recordId)}`
    );
    const nextData = { ...(current.data ?? {}), _tags: tags };
    const updated = await dgRequest<AppRecord>(
      `/apps/${encodeURIComponent(appSlug)}/records/${encodeURIComponent(recordId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ version: current.version, data: nextData }),
      }
    );
    return Array.isArray(updated?.data?._tags)
      ? updated.data._tags.filter((t: unknown): t is string => typeof t === "string")
      : [];
  },
};
