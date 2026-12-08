import { ApiError, getAuthToken, getBaseUrl, type AccessExplainGrant } from "./api";
import type { AppManifest, CatalogEntry, OrganizationNode } from "./types";

export interface OrgTreeNode extends OrganizationNode {
  hierarchy_key?: string;
  synthetic?: boolean;
}

export interface ConnectedAppRef {
  slug: string;
  title: string;
  role?: "source" | "linked";
  table_id?: string;
}

export type DiscoverabilityValue =
  | "everyone"
  | "hidden"
  | { units?: string[]; positions?: string[] };

export interface NavigatorDataset extends CatalogEntry {
  app_slug?: string;
  table_id?: string;
  discoverability?: DiscoverabilityValue;
  restricted_fields?: string[];
  connected_apps?: ConnectedAppRef[];
  sensitivity_floor?: string[];
}

export interface AppDatasetSummary {
  id: string;
  app_slug: string;
  app_title: string;
  table_id: string;
  name: string;
}

export interface AccessPolicyDecision {
  action?: string;
  allowed?: boolean;
  deciding?: { id?: string; description?: string } | string | null;
  reasons?: string[];
  error?: string | null;
}

export interface NavigatorAccessExplanation {
  person: string;
  object: string;
  role: string | null;
  platform_admin: boolean;
  reached: AccessExplainGrant[];
  missed: AccessExplainGrant[];
  sealed_by: string[];
  policy?: AccessPolicyDecision | null;
  guards?: unknown[];
  rules?: string[];
}

export interface AppSummaryManifest extends AppManifest {
  version?: number;
  kind?: "App" | "Dataset";
  sealed?: boolean;
}

export type NavigatorErrorKind = "forbidden" | "not_found" | "error";

export type NavigatorResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      status: number;
      kind: NavigatorErrorKind;
      message: string;
      error: ApiError;
    };

export interface AccessVerdictSummary {
  allowed: boolean;
  tone: "ok" | "warn" | "bad" | "info";
  headline: string;
  detail: string;
  roleLabel: string;
  pathLabel: string | null;
  narrowingNote: string | null;
}

async function navRequest<T>(path: string, signal?: AbortSignal): Promise<T> {
  const baseUrl = getBaseUrl();
  const token = getAuthToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, { headers, signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new ApiError(0, err instanceof Error ? err.message : "The server is not reachable.");
  }

  if (!response.ok) {
    let errorMessage = `HTTP ${response.status} ${response.statusText}`.trim();
    let details: unknown = null;
    try {
      const body = await response.json();
      details = body;
      if (
        body &&
        typeof body === "object" &&
        "error" in body &&
        typeof (body as { error?: unknown }).error === "string"
      ) {
        errorMessage = (body as { error: string }).error;
      }
    } catch (parseErr) {
      details = { parseError: parseErr instanceof Error ? parseErr.message : "Non-JSON response" };
    }
    throw new ApiError(response.status, errorMessage, details);
  }

  return (await response.json()) as T;
}

function toFailure<T>(err: unknown): NavigatorResult<T> {
  if (err instanceof ApiError) {
    const kind: NavigatorErrorKind =
      err.status === 403 ? "forbidden" : err.status === 404 ? "not_found" : "error";
    return {
      ok: false,
      status: err.status,
      kind,
      message: err.message,
      error: err,
    };
  }
  const message = err instanceof Error ? err.message : "Unexpected request failure.";
  return {
    ok: false,
    status: 0,
    kind: "error",
    message,
    error: new ApiError(0, message),
  };
}

function isOrgNode(value: unknown): value is OrgTreeNode {
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    typeof o.name === "string" &&
    typeof o.code === "string" &&
    typeof o.org_type === "string"
  );
}

/** Fetches the caller's reachable organizational hierarchy from `GET /api/v1/orgs`. */
export async function fetchOrgTree(signal?: AbortSignal): Promise<NavigatorResult<OrgTreeNode[]>> {
  try {
    const raw = await navRequest<unknown>("/orgs", signal);
    if (!Array.isArray(raw)) {
      return { ok: true, data: [] };
    }
    return { ok: true, data: raw.filter(isOrgNode) };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    return toFailure<OrgTreeNode[]>(err);
  }
}

/** Fetches the caller's live access explanation from `GET /api/v1/access/explain?object=...`. */
export async function fetchAccessExplain(
  object: string,
  signal?: AbortSignal,
): Promise<NavigatorResult<NavigatorAccessExplanation>> {
  try {
    const path = `/access/explain?object=${encodeURIComponent(object)}`;
    const data = await navRequest<NavigatorAccessExplanation>(path, signal);
    return { ok: true, data };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    return toFailure<NavigatorAccessExplanation>(err);
  }
}

/** Fetches an application manifest summary from `GET /api/v1/apps/{slug}`. */
export async function fetchAppSummary(
  slug: string,
  signal?: AbortSignal,
): Promise<NavigatorResult<AppSummaryManifest>> {
  try {
    const data = await navRequest<AppSummaryManifest>(`/apps/${encodeURIComponent(slug)}`, signal);
    return { ok: true, data };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    return toFailure<AppSummaryManifest>(err);
  }
}

/** Fetches readable app-backed datasets from `GET /api/v1/data/datasets`. */
export async function fetchAppDatasets(
  signal?: AbortSignal,
): Promise<NavigatorResult<AppDatasetSummary[]>> {
  try {
    const raw = await navRequest<{ datasets?: unknown } | unknown>("/data/datasets", signal);
    const list =
      raw && typeof raw === "object" && "datasets" in raw && Array.isArray((raw as { datasets?: unknown }).datasets)
        ? (raw as { datasets: unknown[] }).datasets
        : [];
    const valid = list.filter((item): item is AppDatasetSummary => {
      if (!item || typeof item !== "object") return false;
      const d = item as Record<string, unknown>;
      return (
        typeof d.id === "string" &&
        typeof d.app_slug === "string" &&
        d.app_slug.length > 0 &&
        typeof d.table_id === "string"
      );
    });
    return { ok: true, data: valid };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    return toFailure<AppDatasetSummary[]>(err);
  }
}

/** Collects an org node id and every descendant org node id underneath it (cycle-safe). */
export function collectDescendantOrgIds(orgs: OrgTreeNode[], rootId: string): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const org of orgs) {
    if (org.parent_id) {
      const bucket = childrenByParent.get(org.parent_id) ?? [];
      bucket.push(org.id);
      childrenByParent.set(org.parent_id, bucket);
    }
  }
  const visited = new Set<string>();
  const queue = [rootId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const children = childrenByParent.get(current);
    if (children) {
      for (const childId of children) {
        if (!visited.has(childId)) queue.push(childId);
      }
    }
  }
  return visited;
}

/** Returns whether a dataset directly belongs to a given org unit. */
export function datasetMatchesOrg(dataset: NavigatorDataset, org: OrgTreeNode): boolean {
  if (dataset.unit?.id && dataset.unit.id === org.id) return true;
  if (dataset.unit?.code && dataset.unit.code.toLowerCase() === org.code.toLowerCase()) return true;
  if (dataset.organization && dataset.organization.toLowerCase() === org.code.toLowerCase()) return true;
  if (dataset.unit?.name && dataset.unit.name.toLowerCase() === org.name.toLowerCase()) return true;
  if (dataset.organization && dataset.organization.toLowerCase() === org.name.toLowerCase()) return true;
  return false;
}

/** Returns whether a dataset belongs to the given org unit or any of its descendants. */
export function datasetInOrgSubtree(
  dataset: NavigatorDataset,
  orgId: string,
  orgs: OrgTreeNode[],
): boolean {
  const ids = collectDescendantOrgIds(orgs, orgId);
  const byId = new Map(orgs.map((o) => [o.id, o]));
  for (const id of ids) {
    const node = byId.get(id);
    if (node && datasetMatchesOrg(dataset, node)) return true;
  }
  return false;
}

/** Builds the ancestor chain from root Institution down to the dataset's unit. */
export function buildOrgPath(
  orgs: OrgTreeNode[],
  unit?: { id: string | null; name: string; code: string | null },
  organizationFallback?: string,
): OrgTreeNode[] {
  if (orgs.length === 0) return [];
  const byId = new Map(orgs.map((o) => [o.id, o]));
  let match: OrgTreeNode | undefined;
  if (unit?.id) match = byId.get(unit.id);
  if (!match && unit?.code) {
    const target = unit.code.toLowerCase();
    match = orgs.find((o) => o.code.toLowerCase() === target);
  }
  if (!match && unit?.name) {
    const target = unit.name.toLowerCase();
    match = orgs.find((o) => o.name.toLowerCase() === target);
  }
  if (!match && organizationFallback) {
    const target = organizationFallback.toLowerCase();
    match = orgs.find(
      (o) => o.code.toLowerCase() === target || o.name.toLowerCase() === target,
    );
  }
  if (!match) return [];

  const chain: OrgTreeNode[] = [];
  const seen = new Set<string>();
  let cursor: OrgTreeNode | undefined = match;
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    chain.unshift(cursor);
    cursor = cursor.parent_id ? byId.get(cursor.parent_id) : undefined;
  }
  return chain;
}

/** Returns true when a dataset carries protected or regulated sensitivity metadata. */
export function isDatasetProtected(dataset: NavigatorDataset): boolean {
  if (dataset.categories && dataset.categories.length > 0) return true;
  if (dataset.sensitivity_floor && dataset.sensitivity_floor.length > 0) return true;
  if (/ferpa|restricted|hipaa|confidential|protected/i.test(dataset.sensitivity_level)) return true;
  return dataset.fields.some((f) => Boolean(f.ferpa_sensitive || f.restricted));
}

/** Returns the `/access/explain` target identifier for a dataset, when backed by an app/table. */
export function accessTargetForDataset(dataset: NavigatorDataset): string | null {
  if (dataset.app_slug && dataset.table_id) {
    return `table:${dataset.app_slug}/${dataset.table_id}`;
  }
  if (dataset.app_slug) {
    return `app:${dataset.app_slug}`;
  }
  return null;
}

/** Collects deduplicated connected app cards for a dataset from catalog metadata and `/data/datasets`. */
export function resolveConnectedApps(
  dataset: NavigatorDataset,
  appDatasets: AppDatasetSummary[],
): ConnectedAppRef[] {
  const bySlug = new Map<string, ConnectedAppRef>();

  if (dataset.app_slug) {
    bySlug.set(dataset.app_slug, {
      slug: dataset.app_slug,
      title: dataset.app_title ?? dataset.app_slug,
      role: "source",
      table_id: dataset.table_id,
    });
  }

  if (Array.isArray(dataset.connected_apps)) {
    for (const app of dataset.connected_apps) {
      if (app.slug && !bySlug.has(app.slug)) {
        bySlug.set(app.slug, {
          slug: app.slug,
          title: app.title || app.slug,
          role: app.role ?? "linked",
          table_id: app.table_id,
        });
      }
    }
  }

  const targetIds = new Set([dataset.id, dataset.dataset_id].filter((x): x is string => Boolean(x)));
  for (const ad of appDatasets) {
    if (targetIds.has(ad.id) && !bySlug.has(ad.app_slug)) {
      bySlug.set(ad.app_slug, {
        slug: ad.app_slug,
        title: ad.app_title || ad.app_slug,
        role: "source",
        table_id: ad.table_id,
      });
    }
  }

  return Array.from(bySlug.values());
}

/** Formats discoverability policy into a short plain-language pill label. */
export function formatDiscoverability(policy?: DiscoverabilityValue): string {
  if (!policy) return "Catalog discoverable";
  if (policy === "everyone") return "Discoverable by everyone";
  if (policy === "hidden") return "Hidden from catalog";
  const parts: string[] = [];
  if (policy.units && policy.units.length > 0) {
    parts.push(`${policy.units.length} ${policy.units.length === 1 ? "unit" : "units"}`);
  }
  if (policy.positions && policy.positions.length > 0) {
    parts.push(`${policy.positions.length} ${policy.positions.length === 1 ? "position" : "positions"}`);
  }
  return parts.length > 0 ? `Scoped to ${parts.join(" & ")}` : "Scoped discovery";
}

function missAxisText(axis?: string): string {
  if (!axis) return "none of your grants reach this object";
  if (axis.startsWith("unit:")) return `your grants sit in a different unit of the ${axis.slice(5)} hierarchy`;
  if (axis === "domain") return "your grants cover a different data domain";
  if (axis === "sealed") return "a sealed boundary stops inherited grants";
  if (axis === "time") return "your grant is outside its active window";
  return `a grant missed on ${axis}`;
}

/** Converts `/api/v1/access/explain` JSON into a clear plain-language verdict. */
export function summarizeAccessVerdict(explain: NavigatorAccessExplanation): AccessVerdictSummary {
  const rulesCount = Array.isArray(explain.rules) ? explain.rules.length : 0;
  const narrowingNote =
    rulesCount > 0
      ? `${rulesCount} row ${rulesCount === 1 ? "rule narrows" : "rules narrow"} which records you see.`
      : null;

  const firstReached = Array.isArray(explain.reached) ? explain.reached[0] : undefined;
  const pathLabel =
    firstReached?.path_names && firstReached.path_names.length > 0
      ? firstReached.path_names.join(" › ")
      : firstReached?.anchor_name ?? null;

  if (explain.platform_admin) {
    return {
      allowed: true,
      tone: "ok",
      headline: "Access granted (Platform Admin)",
      detail: "You hold institution-wide administrative authority.",
      roleLabel: "platform_admin",
      pathLabel,
      narrowingNote,
    };
  }

  const policyAllowed = explain.policy?.allowed !== false;
  if (explain.role && policyAllowed) {
    const anchor = firstReached?.anchor_name ?? firstReached?.anchor;
    const detail = anchor
      ? `Reached through ${anchor} (${firstReached?.source ?? "grant"}).`
      : "An active grant covers this object.";
    return {
      allowed: true,
      tone: rulesCount > 0 ? "info" : "ok",
      headline: `Access granted (${explain.role})`,
      detail,
      roleLabel: explain.role,
      pathLabel,
      narrowingNote,
    };
  }

  if (explain.role && !policyAllowed) {
    const reasons = Array.isArray(explain.policy?.reasons) ? explain.policy.reasons.filter(Boolean) : [];
    return {
      allowed: false,
      tone: "warn",
      headline: "Blocked by policy",
      detail:
        reasons.length > 0
          ? reasons.join(" ")
          : "You hold a grant, but an institutional Cedar policy currently denies this action.",
      roleLabel: explain.role,
      pathLabel,
      narrowingNote,
    };
  }

  if (Array.isArray(explain.sealed_by) && explain.sealed_by.length > 0) {
    return {
      allowed: false,
      tone: "bad",
      headline: "Stopped by sealed boundary",
      detail: `Inherited access stops at ${explain.sealed_by.join(", ")}.`,
      roleLabel: "none",
      pathLabel: null,
      narrowingNote: null,
    };
  }

  const firstMissed = Array.isArray(explain.missed) ? explain.missed[0] : undefined;
  return {
    allowed: false,
    tone: "warn",
    headline: "No direct access",
    detail: firstMissed
      ? `No active grant reaches this target because ${missAxisText(firstMissed.axis)}.`
      : "No active grant reaches this target yet. Request time-limited access from the steward.",
    roleLabel: "none",
    pathLabel: null,
    narrowingNote: null,
  };
}
