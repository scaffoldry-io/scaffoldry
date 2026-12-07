import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  dataGovernanceApi,
  errorMessageOf,
  REQUEST_FIELD_OPTIONS,
  type CatalogPolicyDataset,
  type DiscoverabilityPolicy,
  type PositionOption,
  type SensitivityCategoryConfig,
} from "../dataGovernanceApi";
import type { OrganizationNode } from "../types";
import { Drawer, ErrorState, FormField, Skeleton, StatusBadge } from "../ui";

export interface DatasetPolicyDrawerProps {
  datasetId: string | null;
  onClose: () => void;
  onSaved?: () => void;
}

type DiscoverMode = "everyone" | "hidden" | "units" | "positions" | "units_and_positions";

const REQUEST_FIELD_LABELS: Record<(typeof REQUEST_FIELD_OPTIONS)[number], string> = {
  reason: "Reason",
  project: "Project",
  duration: "Duration",
  agreement_reference: "Agreement reference",
};

const inputClass =
  "w-full text-sm rounded border border-gray-300 dark:border-gray-700 p-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100";
const primaryButtonClass =
  "px-4 py-2 text-sm font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed";

function parseDiscoverability(policy: DiscoverabilityPolicy | undefined): {
  mode: DiscoverMode;
  units: string[];
  positions: string[];
} {
  if (policy === "hidden") return { mode: "hidden", units: [], positions: [] };
  if (policy && typeof policy === "object") {
    const units = Array.isArray(policy.units) ? policy.units : [];
    const positions = Array.isArray(policy.positions) ? policy.positions : [];
    if (units.length > 0 && positions.length > 0) return { mode: "units_and_positions", units, positions };
    if (units.length > 0) return { mode: "units", units, positions: [] };
    if (positions.length > 0) return { mode: "positions", units: [], positions };
  }
  return { mode: "everyone", units: [], positions: [] };
}

function toggleItem(list: string[], item: string): string[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

export function DatasetPolicyDrawer({ datasetId, onClose, onSaved }: DatasetPolicyDrawerProps) {
  const [dataset, setDataset] = useState<CatalogPolicyDataset | null>(null);
  const [orgs, setOrgs] = useState<OrganizationNode[]>([]);
  const [positions, setPositions] = useState<PositionOption[]>([]);
  const [categories, setCategories] = useState<SensitivityCategoryConfig[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [refWarning, setRefWarning] = useState<string | null>(null);

  // Catalog policy form state
  const [mode, setMode] = useState<DiscoverMode>("everyone");
  const [selectedUnits, setSelectedUnits] = useState<string[]>([]);
  const [selectedPositions, setSelectedPositions] = useState<string[]>([]);
  const [stewardPosition, setStewardPosition] = useState<string>("");
  const [restrictedFields, setRestrictedFields] = useState<string[]>([]);
  const [requestFields, setRequestFields] = useState<string[]>([]);
  const [policyReason, setPolicyReason] = useState("");
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policyError, setPolicyError] = useState<unknown>(null);
  const [policyStatus, setPolicyStatus] = useState<string | null>(null);

  // Label floor form state
  const [selectedFloor, setSelectedFloor] = useState<string[]>([]);
  const [knownFloor, setKnownFloor] = useState<string[] | null>(null);
  const [floorReason, setFloorReason] = useState("");
  const [savingFloor, setSavingFloor] = useState(false);
  const [floorError, setFloorError] = useState<unknown>(null);
  const [floorStatus, setFloorStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!datasetId) return;
    setLoading(true);
    setLoadError(null);
    setRefWarning(null);
    setPolicyError(null);
    setPolicyStatus(null);
    setFloorError(null);
    setFloorStatus(null);
    setKnownFloor(null);
    try {
      const ds = await dataGovernanceApi.getCatalogDataset(datasetId);
      setDataset(ds);
      const parsed = parseDiscoverability(ds.discoverability);
      setMode(parsed.mode);
      setSelectedUnits(parsed.units);
      setSelectedPositions(parsed.positions);
      setStewardPosition(ds.steward?.position_key ?? "");
      setRestrictedFields([...(ds.restricted_fields ?? [])].sort());
      setRequestFields([...(ds.request_fields ?? [])]);
      setPolicyReason("");
      setSelectedFloor([]);
      setFloorReason("");

      const warnings: string[] = [];
      const [orgRes, posRes, sensRes] = await Promise.allSettled([
        dataGovernanceApi.listOrganizations(),
        dataGovernanceApi.listPositions(),
        dataGovernanceApi.listSensitivitySettings(),
      ]);
      if (orgRes.status === "fulfilled") {
        setOrgs(orgRes.value);
      } else {
        setOrgs([]);
        warnings.push("Units list could not be loaded.");
      }
      if (posRes.status === "fulfilled") {
        setPositions(posRes.value.filter((p) => !p.retired));
      } else {
        setPositions([]);
        warnings.push("Positions list could not be loaded.");
      }
      if (sensRes.status === "fulfilled") {
        setCategories(sensRes.value.categories ?? []);
      } else {
        setCategories([]);
        warnings.push("Sensitivity categories could not be loaded.");
      }
      if (warnings.length > 0) {
        setRefWarning(warnings.join(" "));
      }
    } catch (e) {
      setLoadError(e);
      setDataset(null);
    } finally {
      setLoading(false);
    }
  }, [datasetId]);

  useEffect(() => {
    if (datasetId) {
      void load();
    } else {
      setDataset(null);
    }
  }, [datasetId, load]);

  const selectableFields = useMemo(() => {
    if (!dataset) return [];
    const byName = new Map<string, string>();
    for (const f of dataset.fields ?? []) {
      if (f.name) {
        byName.set(f.name, f.label || f.name);
      }
    }
    for (const name of dataset.restricted_fields ?? []) {
      if (!byName.has(name)) {
        byName.set(name, name);
      }
    }
    return [...byName.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, label]) => ({ name, label }));
  }, [dataset]);

  const discoverabilityValid =
    mode === "everyone" ||
    mode === "hidden" ||
    (mode === "units" && selectedUnits.length > 0) ||
    (mode === "positions" && selectedPositions.length > 0) ||
    (mode === "units_and_positions" && (selectedUnits.length > 0 || selectedPositions.length > 0));

  const buildDiscoverability = (): DiscoverabilityPolicy => {
    if (mode === "everyone") return "everyone";
    if (mode === "hidden") return "hidden";
    if (mode === "units") return { units: selectedUnits };
    if (mode === "positions") return { positions: selectedPositions };
    const reach: { units?: string[]; positions?: string[] } = {};
    if (selectedUnits.length > 0) reach.units = selectedUnits;
    if (selectedPositions.length > 0) reach.positions = selectedPositions;
    return reach;
  };

  const handleSavePolicy = async (e: FormEvent) => {
    e.preventDefault();
    if (!dataset || !policyReason.trim() || !discoverabilityValid || savingPolicy) return;
    setSavingPolicy(true);
    setPolicyError(null);
    setPolicyStatus(null);
    try {
      const targetId = dataset.dataset_id ?? dataset.id;
      const orderedRequestFields = REQUEST_FIELD_OPTIONS.filter((f) => requestFields.includes(f));
      const sortedRestricted = [...restrictedFields].sort();
      const res = await dataGovernanceApi.updateDatasetPolicy(targetId, {
        discoverability: buildDiscoverability(),
        restricted_fields: sortedRestricted,
        steward_position: stewardPosition ? stewardPosition : null,
        request_fields: orderedRequestFields,
        reason: policyReason.trim(),
      });
      setRestrictedFields([...res.restricted_fields].sort());
      setRequestFields([...res.request_fields]);
      setStewardPosition(res.steward_position ?? "");
      setPolicyReason("");
      setPolicyStatus("Catalog policy saved and recorded in the audit ledger.");
      onSaved?.();
    } catch (err) {
      setPolicyError(err);
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleRaiseFloor = async (e: FormEvent) => {
    e.preventDefault();
    if (!dataset || !floorReason.trim() || savingFloor) return;
    setSavingFloor(true);
    setFloorError(null);
    setFloorStatus(null);
    try {
      const targetId = dataset.dataset_id ?? dataset.id;
      const sortedFloor = [...selectedFloor].sort();
      const res = await dataGovernanceApi.setDatasetLabelFloor(targetId, sortedFloor, floorReason.trim());
      setSelectedFloor([...res.floor].sort());
      setKnownFloor(res.floor);
      setFloorReason("");
      setFloorStatus("Label floor updated and recorded in the audit ledger.");
      onSaved?.();
    } catch (err) {
      setFloorError(err);
    } finally {
      setSavingFloor(false);
    }
  };

  return (
    <Drawer
      open={datasetId !== null}
      onClose={onClose}
      title={dataset ? `Policy for ${dataset.name}` : "Dataset policy"}
      testId="dataset-policy-drawer"
    >
      {loading && <Skeleton rows={5} />}
      {!loading && loadError !== null && <ErrorState error={loadError} message={errorMessageOf(loadError)} onRetry={() => void load()} />}
      {!loading && dataset && (
        <div className="space-y-6 text-sm">
          <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
            <StatusBadge tone="info" text={dataset.kind === "published" ? "Published dataset" : "App table"} />
            <span>{dataset.department}</span>
            <span>{dataset.sensitivity_level}</span>
          </div>

          {refWarning && (
            <p role="status" className="text-xs text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded p-2">
              {refWarning}
            </p>
          )}

          {/* Section 1: Catalog Policy */}
          <form onSubmit={handleSavePolicy} className="space-y-4 border-b border-gray-200 dark:border-gray-800 pb-6">
            <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">Catalog policy</h3>

            <FormField
              id="dp-discoverability"
              label="Discoverability"
              hint="Choose who can find this dataset in the catalog."
            >
              {(props) => (
                <select
                  {...props}
                  value={mode}
                  onChange={(e) => setMode(e.target.value as DiscoverMode)}
                  className={inputClass}
                >
                  <option value="everyone">Everyone</option>
                  <option value="hidden">Hidden from catalog</option>
                  <option value="units">Specific units</option>
                  <option value="positions">Specific positions</option>
                  {mode === "units_and_positions" && (
                    <option value="units_and_positions">Specific units and positions</option>
                  )}
                </select>
              )}
            </FormField>

            {(mode === "units" || mode === "units_and_positions") && (
              <fieldset className="space-y-2 rounded border border-gray-200 dark:border-gray-700 p-3">
                <legend className="text-xs font-medium text-gray-700 dark:text-gray-300 px-1">
                  Allowed units (and sub-units)
                </legend>
                {orgs.length === 0 ? (
                  <p className="text-xs text-gray-500">No units available.</p>
                ) : (
                  <div className="space-y-1 max-h-40 overflow-y-auto">
                    {orgs.map((org) => (
                      <label key={org.id} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={selectedUnits.includes(org.id)}
                          onChange={() => setSelectedUnits((prev) => toggleItem(prev, org.id))}
                        />
                        <span>{org.name}</span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            )}

            {(mode === "positions" || mode === "units_and_positions") && (
              <fieldset className="space-y-2 rounded border border-gray-200 dark:border-gray-700 p-3">
                <legend className="text-xs font-medium text-gray-700 dark:text-gray-300 px-1">
                  Allowed positions
                </legend>
                {positions.length === 0 ? (
                  <p className="text-xs text-gray-500">No active positions available.</p>
                ) : (
                  <div className="space-y-1 max-h-40 overflow-y-auto">
                    {positions.map((pos) => (
                      <label key={pos.key} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={selectedPositions.includes(pos.key)}
                          onChange={() => setSelectedPositions((prev) => toggleItem(prev, pos.key))}
                        />
                        <span>{pos.name}</span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            )}

            <FormField
              id="dp-steward"
              label="Steward position"
              hint="Holders of this position decide label changes and access requests for this dataset."
            >
              {(props) => (
                <select
                  {...props}
                  value={stewardPosition}
                  onChange={(e) => setStewardPosition(e.target.value)}
                  className={inputClass}
                >
                  <option value="">None (clear steward)</option>
                  {positions.map((pos) => (
                    <option key={pos.key} value={pos.key}>
                      {pos.name} ({pos.key})
                    </option>
                  ))}
                  {stewardPosition && !positions.some((p) => p.key === stewardPosition) && (
                    <option value={stewardPosition}>{stewardPosition}</option>
                  )}
                </select>
              )}
            </FormField>

            <fieldset className="space-y-2 rounded border border-gray-200 dark:border-gray-700 p-3">
              <legend className="text-xs font-medium text-gray-700 dark:text-gray-300 px-1">
                Restricted fields
              </legend>
              <p className="text-xs text-gray-500">
                Checked fields appear in the catalog only as a restricted field without name or sample.
              </p>
              {selectableFields.length === 0 ? (
                <p className="text-xs text-gray-500">This dataset has no listed fields.</p>
              ) : (
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {selectableFields.map((field) => (
                    <label key={field.name} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        aria-label={`Restrict field ${field.name}`}
                        checked={restrictedFields.includes(field.name)}
                        onChange={() => setRestrictedFields((prev) => toggleItem(prev, field.name))}
                      />
                      <span>
                        {field.label}
                        {field.label !== field.name ? ` (${field.name})` : ""}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </fieldset>

            <fieldset className="space-y-2 rounded border border-gray-200 dark:border-gray-700 p-3">
              <legend className="text-xs font-medium text-gray-700 dark:text-gray-300 px-1">
                Access request fields
              </legend>
              <p className="text-xs text-gray-500">
                Choose the fields a requester must fill in when asking for access.
              </p>
              <div className="grid grid-cols-2 gap-2">
                {REQUEST_FIELD_OPTIONS.map((key) => (
                  <label key={key} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      aria-label={`Request field ${key}`}
                      checked={requestFields.includes(key)}
                      onChange={() => setRequestFields((prev) => toggleItem(prev, key))}
                    />
                    <span>{REQUEST_FIELD_LABELS[key]}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <FormField id="dp-policy-reason" label="Reason for policy change" required>
              {(props) => (
                <textarea
                  {...props}
                  rows={2}
                  maxLength={500}
                  value={policyReason}
                  onChange={(e) => setPolicyReason(e.target.value)}
                  className={inputClass}
                  placeholder="Explain why this policy is changing."
                />
              )}
            </FormField>

            {policyError !== null && <ErrorState error={policyError} message={errorMessageOf(policyError)} />}
            {policyStatus && (
              <p role="status" className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
                {policyStatus}
              </p>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingPolicy || !policyReason.trim() || !discoverabilityValid}
                className={primaryButtonClass}
              >
                {savingPolicy ? "Saving..." : "Save catalog policy"}
              </button>
            </div>
          </form>

          {/* Section 2: Dataset Label Floor */}
          <form onSubmit={handleRaiseFloor} className="space-y-4">
            <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">Label floor</h3>
            {dataset.kind === "published" ? (
              <p className="text-xs text-gray-600 dark:text-gray-400">
                Published datasets hold no live rows and do not have a label floor.
              </p>
            ) : (
              <>
                <p className="text-xs text-gray-600 dark:text-gray-400">
                  Every row of this dataset carries the categories on its floor. Raising the floor applies immediately. To lower a floor, propose a floor label change so a steward can review its impact.
                </p>

                {knownFloor !== null && (
                  <p className="text-xs text-gray-700 dark:text-gray-300">
                    Current floor: {knownFloor.length > 0 ? knownFloor.join(", ") : "none"}
                  </p>
                )}

                <fieldset className="space-y-2 rounded border border-gray-200 dark:border-gray-700 p-3">
                  <legend className="text-xs font-medium text-gray-700 dark:text-gray-300 px-1">
                    Floor categories
                  </legend>
                  {categories.length === 0 ? (
                    <p className="text-xs text-gray-500">No sensitivity categories are configured.</p>
                  ) : (
                    <div className="space-y-1">
                      {categories.map((cat) => (
                        <label key={cat.id} className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={selectedFloor.includes(cat.id)}
                            onChange={() => setSelectedFloor((prev) => toggleItem(prev, cat.id))}
                          />
                          <span>
                            {cat.name} ({cat.id})
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </fieldset>

                <FormField id="dp-floor-reason" label="Reason for label floor" required>
                  {(props) => (
                    <textarea
                      {...props}
                      rows={2}
                      maxLength={500}
                      value={floorReason}
                      onChange={(e) => setFloorReason(e.target.value)}
                      className={inputClass}
                      placeholder="Explain why every row needs these categories."
                    />
                  )}
                </FormField>

                {floorError !== null && <ErrorState error={floorError} message={errorMessageOf(floorError)} />}
                {floorStatus && (
                  <p role="status" className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    {floorStatus}
                  </p>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingFloor || !floorReason.trim()}
                    className={primaryButtonClass}
                  >
                    {savingFloor ? "Updating..." : "Raise label floor"}
                  </button>
                </div>
              </>
            )}
          </form>
        </div>
      )}
    </Drawer>
  );
}
