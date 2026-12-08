import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiClient, ApiError, type AdminDataset, type AdminFieldRow } from "../api";
import {
  dataGovernanceApi,
  errorMessageOf,
  type CatalogPolicyDataset,
  type CategoryReach,
  type DiscoverabilityPolicy,
  type PositionOption,
  type SensitivityCategoryConfig,
  type SensitivityCondition,
} from "../dataGovernanceApi";
import { ConfirmAction, EmptyState, ErrorState, FormField, PageHeader, Skeleton, StatusBadge, Tabs } from "../ui";
import { DatasetPolicyDrawer } from "./DatasetPolicyDrawer";
import { LabelChangesPanel } from "./LabelChangesPanel";

const buttonClass = "px-3 py-1.5 text-sm font-medium rounded border border-gray-300 dark:border-gray-700 disabled:opacity-50";
const primaryButtonClass = "px-3.5 py-1.5 text-sm font-medium rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50";
const inputClass = "rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2 py-1.5 text-sm";
const key = (r: AdminFieldRow) => `${r.app}/${r.table}/${r.field}`;

const SHOW = [
  { id: "", label: "All fields" },
  { id: "sensitive=true", label: "Sensitive" },
  { id: "sensitive=false", label: "Not sensitive" },
  { id: "suggested=true", label: "Suggested" },
];

const REACH_LABELS: Record<CategoryReach, string> = {
  unit: "This unit only",
  unit_and_below: "This unit and sub-units",
  anywhere: "Anywhere",
};

function discoverabilitySummary(policy: DiscoverabilityPolicy | undefined): string {
  if (!policy || policy === "everyone") return "Everyone";
  if (policy === "hidden") return "Hidden";
  const parts: string[] = [];
  if (policy.units && policy.units.length > 0) {
    parts.push(`${policy.units.length} ${policy.units.length === 1 ? "unit" : "units"}`);
  }
  if (policy.positions && policy.positions.length > 0) {
    parts.push(`${policy.positions.length} ${policy.positions.length === 1 ? "position" : "positions"}`);
  }
  return parts.length > 0 ? parts.join(", ") : "Everyone";
}

function FieldsTab() {
  const [rows, setRows] = useState<AdminFieldRow[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [show, setShow] = useState("");
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [act, setAct] = useState<"mark" | "remove" | null>(null);

  const load = useCallback(
    async (cursor?: string) => {
      setError(null);
      try {
        const q: Record<string, string> = { search };
        if (show) {
          const [k, v] = show.split("=");
          q[k] = v;
        }
        if (cursor) q.cursor = cursor;
        const page = await apiClient.adminFields(q);
        setRows((old) => (cursor && old ? [...old, ...page.fields] : page.fields));
        setNext(page.next_cursor);
      } catch (e) {
        setError(e);
        setRows([]);
      }
    },
    [show, search]
  );

  useEffect(() => {
    setPicked(new Set());
    void load();
  }, [load]);

  if (error !== null) return <ErrorState error={error} />;
  if (rows === null) return <Skeleton rows={4} />;

  const chosen = rows.filter((r) => picked.has(key(r)));
  const removable = chosen.filter((r) => r.overlay_flag);
  const toggle = (r: AdminFieldRow) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(key(r))) n.delete(key(r));
      else n.add(key(r));
      return n;
    });

  const send = (label: boolean | null) => async (reason: string) => {
    const targets = label === null ? removable : chosen;
    await apiClient.putLabels(
      targets.map((r) => ({ app_slug: r.app, table_id: r.table, field: r.field, ferpa_sensitive: label })),
      reason
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="dg-show" className="block text-xs text-gray-500">Show</label>
          <select id="dg-show" value={show} onChange={(e) => setShow(e.target.value)} className="rounded border px-2 py-1.5 text-sm">
            {SHOW.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="dg-search" className="block text-xs text-gray-500">Search</label>
          <input id="dg-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} className="rounded border px-2 py-1.5 text-sm" />
        </div>
        <button type="button" className={buttonClass} disabled={chosen.length === 0} onClick={() => setAct("mark")}>
          Mark sensitive
        </button>
        <button type="button" className={buttonClass} disabled={removable.length === 0} onClick={() => setAct("remove")}>
          Remove label
        </button>
      </div>

      {act && (
        <div className="rounded border p-3">
          <ConfirmAction
            verb={act === "mark" ? "Mark sensitive" : "Remove label from"}
            target={`${act === "mark" ? chosen.length : removable.length} fields`}
            consequence={
              act === "mark"
                ? "These fields are protected now, with no proposal. Records that hold them are flagged, and a viewer no longer sees them."
                : "The label comes off. A field the manifest or a category protects stays protected. Records are flagged again."
            }
            onConfirm={send(act === "mark" ? true : null)}
            onSuccess={() => {
              setAct(null);
              setPicked(new Set());
              void load();
            }}
          />
        </div>
      )}

      {rows.length === 0 ? (
        <EmptyState title="No fields match" description="Change the filter or the search." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label="Fields">
            <thead>
              <tr className="text-left text-xs text-gray-500">
                <th className="pr-2 py-1"><span className="sr-only">Select</span></th>
                <th className="pr-3">App</th>
                <th className="pr-3">Table</th>
                <th className="pr-3">Field</th>
                <th className="pr-3">Type</th>
                <th className="pr-3">Sensitive</th>
                <th className="pr-3">CEDS</th>
                <th>Used in</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <FieldRow key={key(r)} r={r} picked={picked.has(key(r))} onPick={() => toggle(r)} expanded={open === key(r)} onExpand={() => setOpen(open === key(r) ? null : key(r))} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {next && (
        <button type="button" className={buttonClass} onClick={() => void load(next)}>
          Load more
        </button>
      )}
    </div>
  );
}

function FieldRow({ r, picked, onPick, expanded, onExpand }: { r: AdminFieldRow; picked: boolean; onPick: () => void; expanded: boolean; onExpand: () => void }) {
  const throughLabel = r.effective && !r.manifest_flag;
  return (
    <>
      <tr className="border-t border-gray-200 dark:border-gray-800">
        <td className="pr-2 py-1">
          <input type="checkbox" checked={picked} onChange={onPick} aria-label={`Select ${r.app_title} ${r.table} ${r.field}`} />
        </td>
        <td className="pr-3">{r.app_title}</td>
        <td className="pr-3">{r.table}</td>
        <td className="pr-3">{r.label}{r.label !== r.field ? ` (${r.field})` : ""}</td>
        <td className="pr-3 text-xs">{r.type}</td>
        <td className="pr-3">
          {r.effective ? "Yes" : "No"}
          {throughLabel && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">Sensitive only through a label</span>}
          {r.suggested && <span className="ml-2 rounded bg-sky-100 px-1.5 py-0.5 text-xs text-sky-900">Suggested by the standard</span>}
        </td>
        <td className="pr-3 text-xs">{r.ceds_code ?? "—"}</td>
        <td>
          <button type="button" className="text-sm underline" aria-expanded={expanded} aria-label={`Where ${r.field} is used`} onClick={onExpand}>
            {r.used_in}
          </button>
        </td>
      </tr>
      {expanded && (
        <tr>
          <td />
          <td colSpan={7} className="pb-2 text-xs text-gray-700">
            {`Views: ${r.used_in_parts.views}. Formulas: ${r.used_in_parts.formulas}. Custom pages: ${r.used_in_parts.pages}. Rules: ${r.used_in_parts.rules}.`}
            {r.overlay_note ? ` Label note: ${r.overlay_note}` : ""}
          </td>
        </tr>
      )}
    </>
  );
}

function DatasetsTab() {
  const [data, setData] = useState<{ datasets: AdminDataset[]; levels: string[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [level, setLevel] = useState<Record<string, string>>({});
  const [reason, setReason] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [policyDatasetId, setPolicyDatasetId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const d = await apiClient.adminDatasets();
      setData(d);
      setLevel({});
      setReason({});
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error !== null) return <ErrorState error={error} />;
  if (data === null) return <Skeleton rows={3} />;
  if (data.datasets.length === 0) return <EmptyState title="No published datasets" description="A dataset appears here once it is published." />;

  const save = async (d: AdminDataset) => {
    setProblem(null);
    try {
      await apiClient.classifyDataset(d.id, level[d.id] ?? d.sensitivity_level, reason[d.id] ?? "");
      await load();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "That could not be saved.");
    }
  };

  return (
    <div className="space-y-2">
      {problem && <p role="alert" className="text-sm text-red-700">{problem}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm" aria-label="Datasets">
          <thead>
            <tr className="text-left text-xs text-gray-500">
              <th className="pr-3 py-1">Dataset</th>
              <th className="pr-3">Department</th>
              <th className="pr-3">Records</th>
              <th className="pr-3">Classification</th>
              <th className="pr-3">Reason</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.datasets.map((d) => {
              const chosen = level[d.id] ?? d.sensitivity_level;
              return (
                <tr key={d.id} className="border-t border-gray-200 dark:border-gray-800">
                  <td className="pr-3 py-1">{d.name}</td>
                  <td className="pr-3">{d.department}</td>
                  <td className="pr-3">{d.record_count}</td>
                  <td className="pr-3">
                    <select aria-label={`Classification of ${d.name}`} value={chosen} onChange={(e) => setLevel((l) => ({ ...l, [d.id]: e.target.value }))} className="rounded border px-2 py-1 text-sm">
                      {data.levels.map((l) => (
                        <option key={l} value={l}>{l}</option>
                      ))}
                    </select>
                  </td>
                  <td className="pr-3">
                    <input aria-label={`Reason for ${d.name}`} value={reason[d.id] ?? ""} onChange={(e) => setReason((r) => ({ ...r, [d.id]: e.target.value }))} className="w-56 rounded border px-2 py-1 text-sm" />
                  </td>
                  <td className="flex items-center gap-2 py-1">
                    <button type="button" className={buttonClass} aria-label={`Save ${d.name}`} disabled={chosen === d.sensitivity_level || !(reason[d.id] ?? "").trim()} onClick={() => void save(d)}>
                      Save
                    </button>
                    <button type="button" className={buttonClass} aria-label={`Policy for ${d.name}`} onClick={() => setPolicyDatasetId(d.id)}>
                      Policy
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <DatasetPolicyDrawer datasetId={policyDatasetId} onClose={() => setPolicyDatasetId(null)} onSaved={() => void load()} />
    </div>
  );
}

function CatalogPolicyTab() {
  const [datasets, setDatasets] = useState<CatalogPolicyDataset[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await dataGovernanceApi.listCatalogDatasets(search);
      setDatasets(res.datasets ?? []);
    } catch (e) {
      setError(e);
      setDatasets([]);
    }
  }, [search]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error !== null) return <ErrorState error={error} message={errorMessageOf(error)} onRetry={() => void load()} />;
  if (datasets === null) return <Skeleton rows={4} />;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="dg-catalog-search" className="block text-xs text-gray-500">
            Search catalog datasets
          </label>
          <input
            id="dg-catalog-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={inputClass}
          />
        </div>
      </div>

      {datasets.length === 0 ? (
        <EmptyState title="No datasets found" description="No catalog datasets match your search." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label="Catalog policy">
            <thead>
              <tr className="text-left text-xs text-gray-500">
                <th className="pr-3 py-1">Dataset</th>
                <th className="pr-3">Kind</th>
                <th className="pr-3">Department</th>
                <th className="pr-3">Discoverability</th>
                <th className="pr-3">Steward</th>
                <th className="pr-3">Restricted fields</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {datasets.map((d) => {
                const targetId = d.dataset_id ?? d.id;
                return (
                  <tr key={targetId} className="border-t border-gray-200 dark:border-gray-800">
                    <td className="pr-3 py-2 font-medium">{d.name}</td>
                    <td className="pr-3">
                      <StatusBadge tone="info" text={d.kind === "published" ? "Published" : "App table"} />
                    </td>
                    <td className="pr-3">{d.department}</td>
                    <td className="pr-3">{discoverabilitySummary(d.discoverability)}</td>
                    <td className="pr-3 text-xs">{d.steward?.position || d.steward?.position_key || "None"}</td>
                    <td className="pr-3 text-xs">{d.restricted_fields?.length ?? 0}</td>
                    <td>
                      <button
                        type="button"
                        className={buttonClass}
                        aria-label={`Edit policy for ${d.name}`}
                        onClick={() => setSelectedId(targetId)}
                      >
                        Policy &amp; floor
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <DatasetPolicyDrawer
        datasetId={selectedId}
        onClose={() => setSelectedId(null)}
        onSaved={() => void load()}
      />
    </div>
  );
}

function CategoriesConditionsTab() {
  const [categories, setCategories] = useState<SensitivityCategoryConfig[] | null>(null);
  const [conditions, setConditions] = useState<SensitivityCondition[]>([]);
  const [positions, setPositions] = useState<PositionOption[]>([]);
  const [readOnly, setReadOnly] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  // New condition inputs
  const [newCondId, setNewCondId] = useState("");
  const [newCondName, setNewCondName] = useState("");
  const [newCondOwner, setNewCondOwner] = useState("");
  const [condReason, setCondReason] = useState("");
  const [condBusy, setCondBusy] = useState(false);
  const [condError, setCondError] = useState<unknown>(null);
  const [condStatus, setCondStatus] = useState<string | null>(null);

  // Per-category draft requirement inputs
  const [draftPos, setDraftPos] = useState<Record<string, string>>({});
  const [draftReach, setDraftReach] = useState<Record<string, CategoryReach>>({});
  const [catReason, setCatReason] = useState("");
  const [catBusy, setCatBusy] = useState(false);
  const [catError, setCatError] = useState<unknown>(null);
  const [catStatus, setCatStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    setReadOnly(false);
    try {
      const posRes = await dataGovernanceApi.listPositions().catch(() => [] as PositionOption[]);
      setPositions(posRes.filter((p) => !p.retired));

      try {
        const settings = await dataGovernanceApi.getPlatformSettings();
        const storedCats = Array.isArray(settings["sensitivity.categories"])
          ? (settings["sensitivity.categories"] as SensitivityCategoryConfig[])
          : null;
        const storedConds = Array.isArray(settings["sensitivity.conditions"])
          ? (settings["sensitivity.conditions"] as SensitivityCondition[])
          : [];
        setConditions(storedConds);
        if (storedCats) {
          setCategories(storedCats);
        } else {
          const fallback = await dataGovernanceApi.listSensitivitySettings();
          setCategories(fallback.categories ?? []);
        }
      } catch (e) {
        if (e instanceof ApiError && e.status === 403) {
          setReadOnly(true);
          const fallback = await dataGovernanceApi.listSensitivitySettings();
          setCategories(fallback.categories ?? []);
          setConditions([]);
        } else {
          throw e;
        }
      }
    } catch (e) {
      setLoadError(e);
      setCategories([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loadError !== null) return <ErrorState error={loadError} message={errorMessageOf(loadError)} onRetry={() => void load()} />;
  if (categories === null) return <Skeleton rows={4} />;

  const addCondition = () => {
    const id = newCondId.trim();
    const name = newCondName.trim();
    const owner = newCondOwner.trim();
    if (!id || !name || !owner) return;
    if (conditions.some((c) => c.id === id)) return;
    setConditions((prev) => [...prev, { id, name, owner }]);
    setNewCondId("");
    setNewCondName("");
    setNewCondOwner("");
  };

  const removeCondition = (id: string) => {
    setConditions((prev) => prev.filter((c) => c.id !== id));
  };

  const handleSaveConditions = async (e: FormEvent) => {
    e.preventDefault();
    if (condBusy || !condReason.trim()) return;
    setCondBusy(true);
    setCondError(null);
    setCondStatus(null);
    try {
      await dataGovernanceApi.saveSensitivityConditions(conditions, condReason.trim());
      setCondReason("");
      setCondStatus("Conditions saved.");
    } catch (err) {
      setCondError(err);
    } finally {
      setCondBusy(false);
    }
  };

  const addRequirement = (catId: string) => {
    const position = (draftPos[catId] ?? "").trim();
    const reach: CategoryReach = draftReach[catId] ?? "unit_and_below";
    if (!position) return;
    setCategories((prev) =>
      (prev ?? []).map((cat) => {
        if (cat.id !== catId) return cat;
        const current = cat.requires ?? [];
        if (current.some((r) => r.position === position && r.reach === reach)) return cat;
        return { ...cat, requires: [...current, { position, reach }] };
      })
    );
    setDraftPos((prev) => ({ ...prev, [catId]: "" }));
  };

  const removeRequirement = (catId: string, index: number) => {
    setCategories((prev) =>
      (prev ?? []).map((cat) => {
        if (cat.id !== catId) return cat;
        const next = (cat.requires ?? []).filter((_, i) => i !== index);
        return { ...cat, requires: next };
      })
    );
  };

  const toggleCategoryCondition = (catId: string, condId: string) => {
    setCategories((prev) =>
      (prev ?? []).map((cat) => {
        if (cat.id !== catId) return cat;
        const current = cat.conditions ?? [];
        const next = current.includes(condId) ? current.filter((x) => x !== condId) : [...current, condId];
        return { ...cat, conditions: next };
      })
    );
  };

  const handleSaveCategories = async (e: FormEvent) => {
    e.preventDefault();
    if (catBusy || !catReason.trim()) return;
    setCatBusy(true);
    setCatError(null);
    setCatStatus(null);
    try {
      const payload = categories.map((cat) => {
        const clean: SensitivityCategoryConfig = {
          id: cat.id,
          name: cat.name,
          protected: cat.protected,
          detectors: cat.detectors ?? [],
        };
        if (cat.source !== undefined) clean.source = cat.source;
        if (cat.default_mask !== undefined) clean.default_mask = cat.default_mask;
        if (cat.requires && cat.requires.length > 0) clean.requires = cat.requires;
        if (cat.conditions && cat.conditions.length > 0) clean.conditions = cat.conditions;
        return clean;
      });
      await dataGovernanceApi.saveSensitivityCategories(payload, catReason.trim());
      setCatReason("");
      setCatStatus("Category requirements and conditions saved.");
    } catch (err) {
      setCatError(err);
    } finally {
      setCatBusy(false);
    }
  };

  return (
    <div className="space-y-6 text-sm">
      {readOnly && (
        <p role="status" className="text-xs text-gray-600 dark:text-gray-400">
          Only a Platform Admin can change category requirements and conditions.
        </p>
      )}

      {/* Conditions list */}
      <section aria-labelledby="dg-conditions-heading" className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-4">
        <h3 id="dg-conditions-heading" className="text-base font-semibold">
          Reader conditions
        </h3>
        <p className="text-xs text-gray-600 dark:text-gray-400">
          Conditions are dated clearances on a person record, such as FERPA training. A category can require one or more conditions from this list.
        </p>

        {conditions.length === 0 ? (
          <p className="text-xs text-gray-500">No conditions configured yet.</p>
        ) : (
          <ul className="space-y-1.5">
            {conditions.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-gray-200 dark:border-gray-700 px-3 py-1.5">
                <span>
                  <span className="font-medium">{c.name}</span>{" "}
                  <span className="font-mono text-xs text-gray-500">({c.id}, owner: {c.owner})</span>
                </span>
                {!readOnly && (
                  <button
                    type="button"
                    className={buttonClass}
                    aria-label={`Remove condition ${c.id}`}
                    onClick={() => removeCondition(c.id)}
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        {!readOnly && (
          <form onSubmit={handleSaveConditions} className="space-y-3 border-t border-gray-200 dark:border-gray-800 pt-3">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
              <div>
                <label htmlFor="dg-cond-id" className="block text-xs text-gray-500">
                  Condition ID
                </label>
                <input
                  id="dg-cond-id"
                  value={newCondId}
                  onChange={(e) => setNewCondId(e.target.value)}
                  placeholder="ferpa_training"
                  className={`${inputClass} w-full`}
                />
              </div>
              <div>
                <label htmlFor="dg-cond-name" className="block text-xs text-gray-500">
                  Condition name
                </label>
                <input
                  id="dg-cond-name"
                  value={newCondName}
                  onChange={(e) => setNewCondName(e.target.value)}
                  placeholder="FERPA Training"
                  className={`${inputClass} w-full`}
                />
              </div>
              <div>
                <label htmlFor="dg-cond-owner" className="block text-xs text-gray-500">
                  Condition owner
                </label>
                {positions.length > 0 ? (
                  <select
                    id="dg-cond-owner"
                    value={newCondOwner}
                    onChange={(e) => setNewCondOwner(e.target.value)}
                    className={`${inputClass} w-full`}
                  >
                    <option value="">Choose position</option>
                    {positions.map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.name} ({p.key})
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="dg-cond-owner"
                    value={newCondOwner}
                    onChange={(e) => setNewCondOwner(e.target.value)}
                    placeholder="registrar"
                    className={`${inputClass} w-full`}
                  />
                )}
              </div>
              <button
                type="button"
                className={buttonClass}
                disabled={!newCondId.trim() || !newCondName.trim() || !newCondOwner.trim()}
                onClick={addCondition}
              >
                Add condition
              </button>
            </div>

            <FormField id="dg-cond-reason" label="Reason for conditions change" required>
              {(props) => (
                <input
                  {...props}
                  type="text"
                  maxLength={500}
                  value={condReason}
                  onChange={(e) => setCondReason(e.target.value)}
                  className={`${inputClass} w-full`}
                />
              )}
            </FormField>

            {condError !== null && <ErrorState error={condError} message={errorMessageOf(condError)} />}
            {condStatus && (
              <p role="status" className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
                {condStatus}
              </p>
            )}

            <button type="submit" className={primaryButtonClass} disabled={condBusy || !condReason.trim()}>
              {condBusy ? "Saving..." : "Save conditions"}
            </button>
          </form>
        )}
      </section>

      {/* Per-category requires & conditions */}
      <form onSubmit={handleSaveCategories} className="space-y-4">
        <h3 className="text-base font-semibold">Category access requirements</h3>
        <p className="text-xs text-gray-600 dark:text-gray-400">
          For each sensitivity category, specify which positions and unit reach can read rows carrying that label, and which conditions a reader must hold.
        </p>

        {categories.length === 0 ? (
          <EmptyState title="No sensitivity categories" description="Switch on a preset or define categories in sensitivity settings." />
        ) : (
          <div className="space-y-4">
            {categories.map((cat) => (
              <div
                key={cat.id}
                data-testid={`category-card-${cat.id}`}
                className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold">{cat.name}</span>{" "}
                    <span className="font-mono text-xs text-gray-500">({cat.id})</span>
                  </div>
                  <StatusBadge tone={cat.protected ? "warn" : "neutral"} text={cat.protected ? "Protected" : "Unprotected"} />
                </div>

                {/* Requirements */}
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-gray-600 dark:text-gray-400 uppercase">
                    Position requirements
                  </h4>
                  {(cat.requires ?? []).length === 0 ? (
                    <p className="text-xs text-gray-500">No position requirement.</p>
                  ) : (
                    <ul className="space-y-1">
                      {(cat.requires ?? []).map((req, idx) => (
                        <li key={`${req.position}-${req.reach}-${idx}`} className="flex items-center justify-between gap-2 text-xs rounded bg-gray-50 dark:bg-gray-800/60 px-2.5 py-1.5">
                          <span>
                            {`${req.position} (${REACH_LABELS[req.reach]})`}
                          </span>
                          {!readOnly && (
                            <button
                              type="button"
                              className={buttonClass}
                              aria-label={`Remove requirement ${req.position} ${req.reach} from ${cat.name}`}
                              onClick={() => removeRequirement(cat.id, idx)}
                            >
                              Remove
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}

                  {!readOnly && (
                    <div className="flex flex-wrap items-end gap-2 pt-1">
                      <div>
                        <label htmlFor={`dg-req-pos-${cat.id}`} className="block text-xs text-gray-500">
                          Position for {cat.name}
                        </label>
                        {positions.length > 0 ? (
                          <select
                            id={`dg-req-pos-${cat.id}`}
                            value={draftPos[cat.id] ?? ""}
                            onChange={(e) => setDraftPos((prev) => ({ ...prev, [cat.id]: e.target.value }))}
                            className={inputClass}
                          >
                            <option value="">Choose position</option>
                            {positions.map((p) => (
                              <option key={p.key} value={p.key}>
                                {p.name} ({p.key})
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            id={`dg-req-pos-${cat.id}`}
                            value={draftPos[cat.id] ?? ""}
                            onChange={(e) => setDraftPos((prev) => ({ ...prev, [cat.id]: e.target.value }))}
                            placeholder="registrar"
                            className={inputClass}
                          />
                        )}
                      </div>
                      <div>
                        <label htmlFor={`dg-req-reach-${cat.id}`} className="block text-xs text-gray-500">
                          Reach for {cat.name}
                        </label>
                        <select
                          id={`dg-req-reach-${cat.id}`}
                          value={draftReach[cat.id] ?? "unit_and_below"}
                          onChange={(e) => setDraftReach((prev) => ({ ...prev, [cat.id]: e.target.value as CategoryReach }))}
                          className={inputClass}
                        >
                          <option value="unit">This unit only</option>
                          <option value="unit_and_below">This unit and sub-units</option>
                          <option value="anywhere">Anywhere</option>
                        </select>
                      </div>
                      <button
                        type="button"
                        className={buttonClass}
                        disabled={!(draftPos[cat.id] ?? "").trim()}
                        onClick={() => addRequirement(cat.id)}
                      >
                        Add requirement
                      </button>
                    </div>
                  )}
                </div>

                {/* Conditions checkboxes */}
                <fieldset className="space-y-1 pt-2 border-t border-gray-100 dark:border-gray-800">
                  <legend className="text-xs font-semibold text-gray-600 dark:text-gray-400 uppercase">
                    Required conditions
                  </legend>
                  {conditions.length === 0 ? (
                    <p className="text-xs text-gray-500">
                      {(cat.conditions ?? []).length > 0
                        ? `Current conditions: ${(cat.conditions ?? []).join(", ")}`
                        : "Add conditions above to attach them to categories."}
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-3 pt-1">
                      {conditions.map((cond) => (
                        <label key={cond.id} className="flex items-center gap-1.5 text-xs">
                          <input
                            type="checkbox"
                            disabled={readOnly}
                            checked={(cat.conditions ?? []).includes(cond.id)}
                            onChange={() => toggleCategoryCondition(cat.id, cond.id)}
                          />
                          <span>
                            {cond.name} ({cond.id})
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </fieldset>
              </div>
            ))}
          </div>
        )}

        {!readOnly && categories.length > 0 && (
          <div className="space-y-3 pt-2">
            <FormField id="dg-cat-reason" label="Reason for category rules change" required>
              {(props) => (
                <input
                  {...props}
                  type="text"
                  maxLength={500}
                  value={catReason}
                  onChange={(e) => setCatReason(e.target.value)}
                  className={`${inputClass} w-full`}
                />
              )}
            </FormField>

            {catError !== null && <ErrorState error={catError} message={errorMessageOf(catError)} />}
            {catStatus && (
              <p role="status" className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
                {catStatus}
              </p>
            )}

            <button type="submit" className={primaryButtonClass} disabled={catBusy || !catReason.trim()}>
              {catBusy ? "Saving..." : "Save category rules"}
            </button>
          </div>
        )}
      </form>
    </div>
  );
}

type GovernanceTab = "fields" | "datasets" | "catalog" | "label-changes" | "categories";

// The Data governance section of the console (admin console phase 4 and pilot readiness phase 4).
export function DataGovernance() {
  const [tab, setTab] = useState<GovernanceTab>("fields");
  return (
    <div className="space-y-4">
      <PageHeader
        title="Data governance"
        description="Manage field sensitivity labels, published dataset classifications, catalog discoverability policy, label floors, steward label changes, and category access rules."
      />
      <Tabs
        ariaLabel="Data governance"
        selectedId={tab}
        onSelect={(id) => setTab(id as GovernanceTab)}
        tabs={[
          { id: "fields", label: "Fields" },
          { id: "datasets", label: "Datasets" },
          { id: "catalog", label: "Catalog policy" },
          { id: "label-changes", label: "Label changes" },
          { id: "categories", label: "Categories & conditions" },
        ]}
      />
      {tab === "fields" && <FieldsTab />}
      {tab === "datasets" && <DatasetsTab />}
      {tab === "catalog" && <CatalogPolicyTab />}
      {tab === "label-changes" && <LabelChangesPanel />}
      {tab === "categories" && <CategoriesConditionsTab />}
    </div>
  );
}
