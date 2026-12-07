import { ApiError, getAuthToken, getBaseUrl } from "./api";

export interface AppDatasetSummary {
  id: string;
  app_slug: string;
  app_title: string;
  table_id: string;
  name: string;
}

export type RowShareStatus =
  | "Requested"
  | "Approved"
  | "Declined"
  | "Withdrawn"
  | "Ended"
  | "Lapsed";

export type RowShareFilterStatus = "Live" | RowShareStatus;

export type RowShareUnusualFlag =
  | "write_access"
  | "restricted_category"
  | "longer_than_setting"
  | "many_rows"
  | "covers_every_field"
  | "protected_field"
  | "short_justification";

export interface RowShareAssessment {
  version: 1;
  source: "server_precheck";
  reason: {
    fits: "not_assessed" | "yes" | "partly" | "no";
    characters: number;
    short: boolean;
  };
  exposure: {
    rows: number;
    rows_inside_default: number;
    rows_beyond_default: number;
    rows_restricted: number;
    fields: string[];
    access: "read" | "write";
    categories: string[];
    protected_fields: string[];
  };
  duration: {
    days: number;
    max_days: number;
    too_long: boolean;
  };
  unusual: RowShareUnusualFlag[];
  narrative: { by: string; text: string } | null;
  advisory: string;
}

export interface RowShare {
  id: string;
  dataset_id: string;
  status: RowShareStatus;
  kind: "beyond" | "restricted";
  grantee: string;
  access: "read" | "write";
  fields: string[];
  records: string[];
  categories: string[];
  justification: string;
  requested_by: string;
  requested_at: string;
  expires_at: string;
  assessment: RowShareAssessment;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  ended_at: string | null;
  next?: string;
}

export interface RowShareDefaultNotice {
  stored: false;
  kind: "default";
  why: string;
}

export type RowShareRequestResponse = RowShare | RowShareDefaultNotice;

export interface RowShareRequestBody {
  records: string[];
  fields: string[];
  access: "read" | "write";
  grantee: string;
  justification?: string;
  expires_at?: string;
}

export interface PendingAudienceItem {
  record_id: string;
  field: string;
  unit: string;
}

export interface PendingAudienceResponse {
  dataset_id: string;
  pending: PendingAudienceItem[];
}

export interface AcceptAudienceResponse {
  dataset_id: string;
  record_id: string;
  unit: string;
  accepted_fields: number;
}

export interface ConditionSourceRecord {
  owner?: string;
  source?: "manual" | "sync";
  set_by?: string;
  set_at?: string;
}

export interface PersonConditionsResponse {
  person: string;
  conditions: Record<string, string>;
  sources: Record<string, ConditionSourceRecord>;
}

export interface SetConditionBody {
  until: string | null;
  owner?: string;
  source?: "manual" | "sync";
  reason: string;
}

export type SystemUserOwnerKind = "user" | "group" | "position";

export interface SystemUserOwnerInput {
  kind: SystemUserOwnerKind;
  id: string;
}

export interface SystemUserOwner {
  kind: SystemUserOwnerKind;
  id: string;
  people: string[];
}

export type SystemUserGrantAction = "read" | "write" | "create";
export type SystemUserGrantStatus = "Active" | "Lapsed" | "Revoked";

export interface SystemUserGrant {
  id: string;
  flow_id: string;
  dataset: string;
  app_slug: string;
  table_id: string;
  action: SystemUserGrantAction;
  fields: string[];
  reason: string;
  approved_by: string;
  approved_at: string;
  review_by: string;
  status: SystemUserGrantStatus;
  sentence: string;
  revoked_by: string | null;
  revoke_reason: string | null;
}

export interface SystemUserView {
  flow_id: string;
  identity: string;
  app_slug: string;
  name: string;
  notes: string;
  owner: SystemUserOwner;
  created_by: string;
  created_at: string;
  grants: SystemUserGrant[];
}

export interface RegisterSystemUserBody {
  flow_id: string;
  owner: SystemUserOwnerInput;
  name?: string;
  notes?: string;
}

export interface UpdateSystemUserBody {
  owner?: SystemUserOwnerInput;
  name?: string;
  notes?: string;
}

export interface ApproveSystemGrantBody {
  dataset: string;
  action: SystemUserGrantAction;
  fields?: string[];
  reason: string;
  review_by: string;
}

async function requestJson<T>(path: string, options: RequestInit = {}): Promise<T> {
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
      if (data && typeof data.error === "string") {
        errorMessage = data.error;
      }
    } catch (parseError) {
      details = { parseError: parseError instanceof Error ? parseError.message : "Non-JSON error body" };
    }
    throw new ApiError(response.status, errorMessage, details);
  }

  if (response.status === 204) {
    return null as T;
  }
  return (await response.json()) as T;
}

export function apiErrorMessage(error: unknown): string | undefined {
  if (error instanceof ApiError && error.message && !error.message.startsWith("HTTP ")) {
    return error.message;
  }
  return undefined;
}

export function dateInputToRfc3339(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return trimmed.includes("T") ? trimmed : `${trimmed}T23:59:59Z`;
}

export function isRowShareDefaultNotice(res: RowShareRequestResponse): res is RowShareDefaultNotice {
  return "stored" in res && res.stored === false;
}

export function listAppDatasets(): Promise<{ total: number; datasets: AppDatasetSummary[] }> {
  return requestJson<{ total: number; datasets: AppDatasetSummary[] }>("/data/datasets");
}

export function requestRowShare(datasetId: string, body: RowShareRequestBody): Promise<RowShareRequestResponse> {
  return requestJson<RowShareRequestResponse>(`/data/datasets/${encodeURIComponent(datasetId)}/row-shares`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function listRowShares(
  datasetId: string,
  params?: { status?: RowShareFilterStatus; record?: string },
): Promise<{ shares: RowShare[] }> {
  const query = new URLSearchParams();
  if (params?.status) query.set("status", params.status);
  if (params?.record) query.set("record", params.record);
  const qs = query.toString();
  return requestJson<{ shares: RowShare[] }>(
    `/data/datasets/${encodeURIComponent(datasetId)}/row-shares${qs ? `?${qs}` : ""}`,
  );
}

export function getRowShare(shareId: string): Promise<RowShare> {
  return requestJson<RowShare>(`/data/row-shares/${encodeURIComponent(shareId)}`);
}

export function decideRowShare(
  shareId: string,
  decision: "approve" | "decline",
  reason: string,
): Promise<RowShare> {
  return requestJson<RowShare>(`/data/row-shares/${encodeURIComponent(shareId)}/decide`, {
    method: "POST",
    body: JSON.stringify({ decision, reason }),
  });
}

export function withdrawRowShare(shareId: string, reason: string): Promise<RowShare> {
  return requestJson<RowShare>(`/data/row-shares/${encodeURIComponent(shareId)}/withdraw`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });
}

export function listPendingAudience(datasetId: string): Promise<PendingAudienceResponse> {
  return requestJson<PendingAudienceResponse>(`/data/datasets/${encodeURIComponent(datasetId)}/audience/pending`);
}

export function acceptAudience(
  datasetId: string,
  recordId: string,
  unit: string,
  reason: string,
): Promise<AcceptAudienceResponse> {
  return requestJson<AcceptAudienceResponse>(
    `/data/datasets/${encodeURIComponent(datasetId)}/records/${encodeURIComponent(recordId)}/audience/accept`,
    {
      method: "POST",
      body: JSON.stringify({ unit, reason }),
    },
  );
}

export function getPersonConditions(eppn: string): Promise<PersonConditionsResponse> {
  return requestJson<PersonConditionsResponse>(`/admin/people/${encodeURIComponent(eppn)}/conditions`);
}

export function setPersonCondition(
  eppn: string,
  conditionId: string,
  body: SetConditionBody,
): Promise<PersonConditionsResponse> {
  return requestJson<PersonConditionsResponse>(
    `/admin/people/${encodeURIComponent(eppn)}/conditions/${encodeURIComponent(conditionId)}`,
    {
      method: "PUT",
      body: JSON.stringify(body),
    },
  );
}

export function registerSystemUser(body: RegisterSystemUserBody): Promise<SystemUserView> {
  return requestJson<SystemUserView>("/data/system-users", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function getSystemUser(flowId: string): Promise<SystemUserView> {
  return requestJson<SystemUserView>(`/data/system-users/${encodeURIComponent(flowId)}`);
}

export function updateSystemUser(flowId: string, body: UpdateSystemUserBody): Promise<SystemUserView> {
  return requestJson<SystemUserView>(`/data/system-users/${encodeURIComponent(flowId)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export function approveSystemGrant(flowId: string, body: ApproveSystemGrantBody): Promise<SystemUserGrant> {
  return requestJson<SystemUserGrant>(`/data/system-users/${encodeURIComponent(flowId)}/grants`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function revokeSystemGrant(flowId: string, grantId: string, reason: string): Promise<SystemUserGrant> {
  return requestJson<SystemUserGrant>(
    `/data/system-users/${encodeURIComponent(flowId)}/grants/${encodeURIComponent(grantId)}/revoke`,
    {
      method: "POST",
      body: JSON.stringify({ reason }),
    },
  );
}
