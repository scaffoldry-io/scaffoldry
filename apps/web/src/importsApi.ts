import { ApiError, getAuthToken, getBaseUrl } from "./api";

export interface ImportUploadResponse {
  import_id: string;
  id: string;
  job_id: string;
  status: string;
}

export interface ImportJobStartedResponse {
  job_id: string;
  status: string;
}

export type ImportJobState = "queued" | "running" | "done" | "failed" | "cancelled";

export interface ImportJobStatus<T = unknown> {
  id: string;
  kind: string;
  title?: string;
  description?: string;
  state: ImportJobState;
  progress_done: number;
  progress_total: number | null;
  result: T | null;
  error: string | null;
  code?: string;
  log?: string[];
  attempts?: number;
  cancel_requested?: boolean;
  created_by?: string;
  created_at?: string;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface ImportAnalyzeResult {
  delimiter: string;
  encoding: string;
  columns: string[];
  sample: Record<string, string>[] | { rows: Record<string, string>[]; sheets: string[] };
  inferred_types: Record<string, string>;
}

export type SelectUnknownStrategy = "reject" | "blank" | "propose_option";

export interface ImportMappingPayload {
  target_table: string;
  column_mappings: Record<string, string>;
  upsert_key?: string;
  select_strategies?: Record<string, SelectUnknownStrategy>;
  sheet?: string;
  preset?: "other_tool";
  preset_off?: string[];
}

export interface ImportDryRunError {
  row: number;
  column: string;
  message: string;
}

export interface ImportUnitDefault {
  field: string;
  unit_id: string | null;
  unit_name: string | null;
  blank_rows: number;
  message: string;
}

export interface ImportPresetDecision {
  id: string;
  kind: string;
  column: string;
  field: string;
  sentence: string;
  enabled: boolean;
}

export interface ImportAttachmentReportItem {
  row: number;
  column: string;
  name: string;
  url: string;
}

export interface ImportSensitiveContentFinding {
  column: string;
  field: string;
  detector: string;
  category: string;
  rows: number;
  action: string;
}

export interface ImportDryRunResult {
  valid_count: number;
  invalid_count: number;
  create_count: number;
  update_count: number;
  errors: ImportDryRunError[];
  proposed_options?: Record<string, string[]>;
  unit_default?: ImportUnitDefault;
  sensitive_content?: ImportSensitiveContentFinding[];
  decisions?: ImportPresetDecision[];
  preview?: Record<string, unknown>[];
  attachment_report?: ImportAttachmentReportItem[];
}

export interface ImportRunResult {
  created_count: number;
  updated_count: number;
  rejected_count: number;
  rejected_file_ref_id: string | null;
}

export interface AppImportRecord {
  id: string;
  app_slug: string;
  file_ref_id: string;
  target_table_id: string | null;
  status: string;
  delimiter: string;
  encoding: string;
  columns: string[];
  sample: Record<string, string>[] | { rows: Record<string, string>[]; sheets: string[] };
  inferred_types: Record<string, string>;
  mapping: ImportMappingPayload | null;
  dry_run_result: ImportDryRunResult | null;
  dry_run_at: string | null;
  run_result: ImportRunResult | null;
  checkpoint: Record<string, unknown> | null;
  rejected_file_ref_id: string | null;
  created_by: string;
  created_at: string;
  expires_at: string;
}

export interface PollJobOptions<T> {
  pollIntervalMs?: number;
  onProgress?: (job: ImportJobStatus<T>) => void;
  signal?: AbortSignal;
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = getAuthToken();
  const headers: Record<string, string> = { ...extra };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  return headers;
}

async function parseErrorResponse(response: Response): Promise<ApiError> {
  let message = `HTTP ${response.status} ${response.statusText}`.trim();
  let details: unknown = null;
  try {
    const data = await response.json();
    details = data;
    if (data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string") {
      message = (data as { error: string }).error;
    }
  } catch (parseErr) {
    details = { parse_error: parseErr instanceof Error ? parseErr.message : String(parseErr) };
  }
  return new ApiError(response.status, message, details);
}

async function sendRequest(path: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(`${getBaseUrl()}${path}`, init);
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new ApiError(0, err instanceof Error ? err.message : "The server is not reachable.");
  }
  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
  return response;
}

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await sendRequest(path, {
    ...init,
    headers: authHeaders({
      "Content-Type": "application/json",
      ...((init.headers as Record<string, string>) || {}),
    }),
  });
  return (await response.json()) as T;
}

/** Uploads a CSV, TSV, JSONL, or XLSX file to start an import and enqueue analysis. */
export async function uploadImportFile(
  appSlug: string,
  content: File | Blob | string,
  fileName: string,
  signal?: AbortSignal
): Promise<ImportUploadResponse> {
  const response = await sendRequest(`/apps/${encodeURIComponent(appSlug)}/imports`, {
    method: "POST",
    headers: authHeaders({
      "X-File-Name": encodeURIComponent(fileName),
    }),
    body: content,
    signal,
  });
  return (await response.json()) as ImportUploadResponse;
}

/** Loads the current server record for an import, including analysis, dry-run, and run results. */
export function getImportRecord(
  appSlug: string,
  importId: string,
  signal?: AbortSignal
): Promise<AppImportRecord> {
  return requestJson<AppImportRecord>(
    `/apps/${encodeURIComponent(appSlug)}/imports/${encodeURIComponent(importId)}`,
    { method: "GET", signal }
  );
}

/** Stores a column mapping on the server for an uploaded import. */
export function saveImportMapping(
  appSlug: string,
  importId: string,
  mapping: ImportMappingPayload,
  signal?: AbortSignal
): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(
    `/apps/${encodeURIComponent(appSlug)}/imports/${encodeURIComponent(importId)}/mapping`,
    { method: "POST", body: JSON.stringify(mapping), signal }
  );
}

/** Enqueues the server dry-run validation job for an import. */
export function startImportDryRun(
  appSlug: string,
  importId: string,
  mapping: ImportMappingPayload,
  signal?: AbortSignal
): Promise<ImportJobStartedResponse> {
  return requestJson<ImportJobStartedResponse>(
    `/apps/${encodeURIComponent(appSlug)}/imports/${encodeURIComponent(importId)}/dry-run`,
    { method: "POST", body: JSON.stringify(mapping), signal }
  );
}

/** Enqueues the server import execution job. */
export function startImportRun(
  appSlug: string,
  importId: string,
  acceptErrors: boolean,
  mapping: ImportMappingPayload,
  signal?: AbortSignal
): Promise<ImportJobStartedResponse> {
  const query = `?accept_errors=${acceptErrors ? "true" : "false"}`;
  return requestJson<ImportJobStartedResponse>(
    `/apps/${encodeURIComponent(appSlug)}/imports/${encodeURIComponent(importId)}/run${query}`,
    { method: "POST", body: JSON.stringify(mapping), signal }
  );
}

/** Downloads the server-generated rejected rows CSV for a completed import. */
export async function downloadRejectedRows(
  appSlug: string,
  importId: string,
  signal?: AbortSignal
): Promise<Blob> {
  const response = await sendRequest(
    `/apps/${encodeURIComponent(appSlug)}/imports/${encodeURIComponent(importId)}/rejected`,
    {
      method: "GET",
      headers: authHeaders(),
      signal,
    }
  );
  return response.blob();
}

/** Reads the current status and progress of a background job. */
export function getImportJob<T = unknown>(
  jobId: string,
  signal?: AbortSignal
): Promise<ImportJobStatus<T>> {
  return requestJson<ImportJobStatus<T>>(`/jobs/${encodeURIComponent(jobId)}`, {
    method: "GET",
    signal,
  });
}

/** Requests cancellation of an active background job. */
export function cancelImportJob(
  jobId: string,
  signal?: AbortSignal
): Promise<ImportJobStatus> {
  return requestJson<ImportJobStatus>(`/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
    body: JSON.stringify({}),
    signal,
  });
}

function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Polling cancelled.", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Polling cancelled.", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Polls a job until it reaches done, failed, or cancelled. */
export async function pollImportJob<T = unknown>(
  jobId: string,
  opts: PollJobOptions<T> = {}
): Promise<ImportJobStatus<T>> {
  const interval = opts.pollIntervalMs ?? 200;
  for (;;) {
    if (opts.signal?.aborted) {
      throw new DOMException("Polling cancelled.", "AbortError");
    }
    const job = await getImportJob<T>(jobId, opts.signal);
    opts.onProgress?.(job);
    if (job.state === "done" || job.state === "failed" || job.state === "cancelled") {
      return job;
    }
    await waitMs(interval, opts.signal);
  }
}

/** Extracts preview rows and optional spreadsheet sheet names from the server's sample payload. */
export function unwrapAnalyzeSample(
  sample: ImportAnalyzeResult["sample"] | null | undefined
): { rows: Record<string, string>[]; sheets: string[] } {
  if (!sample) return { rows: [], sheets: [] };
  if (Array.isArray(sample)) {
    return { rows: sample, sheets: [] };
  }
  return {
    rows: Array.isArray(sample.rows) ? sample.rows : [],
    sheets: Array.isArray(sample.sheets) ? sample.sheets : [],
  };
}
