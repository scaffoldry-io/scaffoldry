import React, { useEffect, useMemo, useRef, useState } from "react";
import { apiClient } from "./api";
import { Banner, EmptyState, StatusBadge } from "./ui";
import { CatalogEntry, PublishedDataset } from "./types";
import { RequestAccessDrawer } from "./RequestAccessDrawer";
import { HierarchyTree } from "./HierarchyTree";
import { DataConnectionMap } from "./DataConnectionMap";
import { AppFlyoutSheet } from "./AppFlyoutSheet";
import {
  buildOrgPath,
  datasetInOrgSubtree,
  fetchAppDatasets,
  fetchOrgTree,
  resolveConnectedApps,
  type AppDatasetSummary,
  type NavigatorDataset,
  type OrgTreeNode,
} from "./navigatorApi";

/** A catalog entry as the "use in an application" step reads it. A restricted field has no name, so it is left out. */
function asPublished(d: CatalogEntry): PublishedDataset {
  return {
    id: d.id,
    name: d.name,
    description: d.description,
    department: d.department,
    organization: d.organization,
    sensitivity_level: d.sensitivity_level,
    herm_capability_id: d.herm_capability_id ?? undefined,
    record_count: d.record_count ?? 0,
    published_at: d.published_at ?? "",
    fields: d.fields
      .filter((f) => !f.restricted && f.name)
      .map((f) => ({
        name: f.name ?? "",
        label: f.label,
        field_type: f.field_type ?? "Text",
        required: !!f.required,
        ferpa_sensitive: !!f.ferpa_sensitive,
        ceds_code: f.ceds_code ?? undefined,
      })),
  };
}

/** How many rows, in words. A small group has no number. */
function rowsText(d: CatalogEntry): string {
  if (d.record_count !== null) return `${d.record_count.toLocaleString()} ${d.record_count === 1 ? "row" : "rows"}`;
  return d.size?.label ?? "size not shown";
}

export interface DatasetExplorerProps {
  onUseInApp?: (dataset: PublishedDataset) => void;
  onUseInNewApp?: (dataset: PublishedDataset) => void;
  onSelectDataset?: (dataset: CatalogEntry) => void;
  onOpenWorkspace?: (appSlug: string) => void;
}

export const DatasetExplorer: React.FC<DatasetExplorerProps> = ({
  onUseInApp,
  onUseInNewApp,
  onSelectDataset,
  onOpenWorkspace,
}) => {
  const handleUseInApp = onUseInApp ?? onUseInNewApp;

  const [datasets, setDatasets] = useState<NavigatorDataset[]>([]);
  const [total, setTotal] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [load, setLoad] = useState<{ state: "loading" | "ready" | "error"; message?: string }>({ state: "loading" });
  const [searching, setSearching] = useState(false);
  const [reloads, setReloads] = useState(0);
  const [selectedDatasetId, setSelectedDatasetId] = useState<string>("");
  // What is typed, and the words the server was last asked about. The server is asked a moment after typing stops.
  const [searchQuery, setSearchQuery] = useState("");
  const [asked, setAsked] = useState("");
  const [filterDept, setFilterDept] = useState("all");
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"connections" | "records" | "schema" | "sample">("records");
  const [requesting, setRequesting] = useState(false);

  // Visual Data Navigator hierarchy, connected app metadata, and flyout sheet state
  const [hasNavigatorContext, setHasNavigatorContext] = useState(false);
  const [hierarchyOpen, setHierarchyOpen] = useState(true);
  const [hierarchyRequested, setHierarchyRequested] = useState(false);
  const [orgs, setOrgs] = useState<OrgTreeNode[]>([]);
  const [orgsLoading, setOrgsLoading] = useState(false);
  const [orgsError, setOrgsError] = useState<string | null>(null);
  const [orgsRetry, setOrgsRetry] = useState(0);
  const [appDatasets, setAppDatasets] = useState<AppDatasetSummary[]>([]);
  const [flyoutApp, setFlyoutApp] = useState<{ slug: string; title?: string } | null>(null);

  const loaded = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setAsked(searchQuery.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    let live = true;
    if (loaded.current) setSearching(true);
    else setLoad({ state: "loading" });
    apiClient
      .searchCatalog(asked)
      .then((result) => {
        if (!live) return;
        loaded.current = true;
        const incoming = (result.datasets ?? []) as NavigatorDataset[];
        setDatasets(incoming);
        setTotal(result.total ?? incoming.length);
        setTruncated(!!result.truncated);
        const supportsHierarchy =
          result.facets !== undefined ||
          incoming.some((d) => d.unit !== undefined || Boolean(d.app_slug));
        if (supportsHierarchy) {
          setHasNavigatorContext(true);
        }
        setSearching(false);
        setLoad({ state: "ready" });
      })
      .catch((e) => {
        if (!live) return;
        setSearching(false);
        setLoad({ state: "error", message: e instanceof Error ? e.message : "The datasets did not load." });
      });
    return () => {
      live = false;
    };
  }, [asked, reloads]);

  // Load live organizational tree and app-dataset index when the catalog carries hierarchy metadata or user opens hierarchy
  useEffect(() => {
    if (load.state !== "ready") return;
    if (!hasNavigatorContext && !hierarchyRequested) return;

    const controller = new AbortController();
    let live = true;
    setOrgsLoading(true);
    setOrgsError(null);

    Promise.all([fetchOrgTree(controller.signal), fetchAppDatasets(controller.signal)])
      .then(([orgRes, appDsRes]) => {
        if (!live) return;
        if (orgRes.ok) {
          setOrgs(orgRes.data);
          setOrgsError(null);
        } else {
          setOrgsError(orgRes.message);
        }
        if (appDsRes.ok) {
          setAppDatasets(appDsRes.data);
        }
        setOrgsLoading(false);
      })
      .catch((err) => {
        if (!live) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setOrgsLoading(false);
        setOrgsError(err instanceof Error ? err.message : "Could not load organizational hierarchy.");
      });

    return () => {
      live = false;
      controller.abort();
    };
  }, [load.state, hasNavigatorContext, hierarchyRequested, orgsRetry]);

  const filteredDatasets = useMemo(() => {
    return datasets.filter((ds) => {
      if (filterDept !== "all" && !ds.department.toLowerCase().includes(filterDept.toLowerCase())) {
        return false;
      }
      if (selectedOrgId && orgs.length > 0 && !datasetInOrgSubtree(ds, selectedOrgId, orgs)) {
        return false;
      }
      if (selectedCategory && !(ds.categories ?? []).some((c) => c.id === selectedCategory)) {
        return false;
      }
      return true;
    });
  }, [datasets, filterDept, selectedOrgId, selectedCategory, orgs]);

  const selectedDataset: NavigatorDataset | undefined = useMemo(() => {
    const pool = filteredDatasets.length > 0 ? filteredDatasets : datasets;
    return pool.find((d) => d.id === selectedDatasetId) || pool[0];
  }, [filteredDatasets, datasets, selectedDatasetId]);

  const selectedOrgNode = useMemo(
    () => (selectedOrgId ? orgs.find((o) => o.id === selectedOrgId) ?? null : null),
    [selectedOrgId, orgs],
  );

  const selectedOrgTrail = useMemo(
    () => (selectedOrgNode ? buildOrgPath(orgs, { id: selectedOrgNode.id, name: selectedOrgNode.name, code: selectedOrgNode.code }) : []),
    [selectedOrgNode, orgs],
  );

  const connectedApps = useMemo(
    () => (selectedDataset ? resolveConnectedApps(selectedDataset, appDatasets) : []),
    [selectedDataset, appDatasets],
  );

  const hasAnyCategories = useMemo(
    () => datasets.some((d) => (d.categories?.length ?? 0) > 0),
    [datasets],
  );

  const showHierarchySidebar =
    hierarchyOpen && (orgs.length > 0 || Boolean(orgsError) || hasAnyCategories || hierarchyRequested);

  const handleChooseDataset = (ds: NavigatorDataset) => {
    setSelectedDatasetId(ds.id);
    onSelectDataset?.(ds);
  };

  const handleDrillToDatasetId = (targetId: string) => {
    const match = datasets.find((d) => d.id === targetId || d.dataset_id === targetId);
    if (match) {
      // Clear filters if the target dataset would otherwise be hidden
      if (selectedOrgId && orgs.length > 0 && !datasetInOrgSubtree(match, selectedOrgId, orgs)) {
        setSelectedOrgId(null);
      }
      if (filterDept !== "all" && !match.department.toLowerCase().includes(filterDept.toLowerCase())) {
        setFilterDept("all");
      }
      if (selectedCategory && !(match.categories ?? []).some((c) => c.id === selectedCategory)) {
        setSelectedCategory(null);
      }
      setSelectedDatasetId(match.id);
      onSelectDataset?.(match);
    } else {
      setSelectedDatasetId(targetId);
    }
    setFlyoutApp(null);
  };

  const handleResetToRoot = () => {
    setSelectedOrgId(null);
    setSelectedCategory(null);
    setFilterDept("all");
  };

  if (load.state === "loading") {
    return (
      <div className="flex-1 p-6 text-sm text-[var(--md-sys-color-on-surface-variant)] bg-[var(--md-sys-color-surface)]">
        Loading datasets…
      </div>
    );
  }
  if (load.state === "error") {
    return (
      <div className="flex-1 p-6 text-sm bg-[var(--md-sys-color-surface)]" role="alert">
        <div className="max-w-lg rounded-2xl bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)] p-5 space-y-3">
          <p className="font-medium">The datasets did not load. {load.message}</p>
          <button
            onClick={() => setReloads((n) => n + 1)}
            className="m3-btn-filled !py-1.5 !px-4 !text-xs cursor-pointer"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }
  if (!selectedDataset && asked === "") {
    return (
      <div className="flex-1 p-6 text-sm text-[var(--md-sys-color-on-surface-variant)] bg-[var(--md-sys-color-surface)]">
        No datasets are published yet.
      </div>
    );
  }

  const departments = [...new Set(datasets.map((d) => d.department))].sort();
  const chip =
    "px-3 py-1.5 rounded-full bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface)] flex items-center gap-1.5 border border-[var(--md-sys-color-outline-variant)]/40 text-xs";
  const tabClass = (on: boolean) =>
    `px-4 py-1.5 rounded-full text-xs font-medium cursor-pointer transition-colors ${
      on
        ? "m3-pill-active"
        : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70"
    }`;
  const canUse = !!handleUseInApp && !!selectedDataset && selectedDataset.kind !== "table";

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[var(--md-sys-color-surface)] text-[var(--md-sys-color-on-surface)]">
      {/* Top Banner, Breadcrumb Drill-In Trail, and Search-First Header */}
      <div className="bg-[var(--md-sys-color-surface-container-lowest)] border-b border-[var(--md-sys-color-outline-variant)]/50 px-6 py-4">
        {/* Interactive Breadcrumb Drill-In Trail */}
        <nav
          aria-label="Data Navigator breadcrumb"
          className="mb-3 flex flex-wrap items-center gap-1.5 text-xs text-[var(--md-sys-color-on-surface-variant)]"
        >
          <button
            type="button"
            onClick={handleResetToRoot}
            className="px-2.5 py-0.5 rounded-full bg-[var(--md-sys-color-surface-container-low)] hover:bg-[var(--md-sys-color-primary-container)] hover:text-[var(--md-sys-color-on-primary-container)] font-semibold text-[var(--md-sys-color-on-surface)] transition-colors cursor-pointer"
          >
            Data Navigator
          </button>

          {selectedOrgTrail.length > 0 ? (
            selectedOrgTrail.map((unit) => (
              <React.Fragment key={unit.id}>
                <span aria-hidden="true" className="text-[var(--md-sys-color-outline)]">
                  ›
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedOrgId(unit.id)}
                  className={`px-2.5 py-0.5 rounded-full transition-colors cursor-pointer ${
                    selectedOrgId === unit.id
                      ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                      : "hover:bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface)]"
                  }`}
                >
                  {unit.name}
                </button>
              </React.Fragment>
            ))
          ) : (
            <>
              <span aria-hidden="true" className="text-[var(--md-sys-color-outline)]">
                ›
              </span>
              <span className="px-2 py-0.5 text-[var(--md-sys-color-on-surface-variant)]">
                All units
              </span>
            </>
          )}

          {selectedDataset && filteredDatasets.length > 0 && (
            <>
              <span aria-hidden="true" className="text-[var(--md-sys-color-outline)]">
                ›
              </span>
              <span
                aria-current="page"
                className="px-2.5 py-0.5 rounded-full bg-[var(--md-sys-color-primary-container)]/60 text-[var(--md-sys-color-on-primary-container)] font-semibold"
              >
                {selectedDataset.name}
              </span>
            </>
          )}
        </nav>

        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="text-xl" aria-hidden="true">
                🗄️
              </span>
              <h1 className="text-xl font-semibold text-[var(--md-sys-color-on-surface)] tracking-tight">
                Institutional Data Catalog
              </h1>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]">
                Data Layer
              </span>
            </div>
            <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] mt-1.5 max-w-2xl leading-relaxed">
              Find what data exists, see its fields, owner and a made-up sample, and never a real value. You see the datasets you may discover.
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <button
              type="button"
              aria-expanded={showHierarchySidebar}
              onClick={() => {
                if (!showHierarchySidebar) {
                  setHierarchyRequested(true);
                  setHierarchyOpen(true);
                } else {
                  setHierarchyOpen(false);
                }
              }}
              className="m3-btn-outlined !py-1.5 !px-3.5 !text-xs cursor-pointer"
            >
              <span>{showHierarchySidebar ? "Hide hierarchy" : "Show hierarchy"}</span>
            </button>
            {canUse && selectedDataset && (
              <button
                onClick={() => handleUseInApp?.(asPublished(selectedDataset))}
                className="m3-btn-tonal !py-1.5 !px-4 !text-xs cursor-pointer"
              >
                <span>➕</span>
                <span>Use in New Application</span>
              </button>
            )}
          </div>
        </div>

        {/* Prominent M3 Pill Search Bar & Facet Filter Controls */}
        <div className="mt-4 flex flex-wrap items-center gap-3 pt-4 border-t border-[var(--md-sys-color-outline-variant)]/40">
          <div className="relative flex-1 min-w-[260px] max-w-xl">
            <span className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-[var(--md-sys-color-on-surface-variant)] text-xs">
              🔍
            </span>
            <input
              type="search"
              aria-label="Search the catalog"
              placeholder="Search by words, function, unit, category or field name..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 text-xs bg-[var(--md-sys-color-surface-container-high)] border border-transparent rounded-full text-[var(--md-sys-color-on-surface)] placeholder-[var(--md-sys-color-on-surface-variant)] focus:outline-none focus:border-[var(--md-sys-color-primary)] focus:bg-[var(--md-sys-color-surface-container-lowest)] transition-colors"
            />
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="text-[var(--md-sys-color-on-surface-variant)] font-medium">Department:</span>
            <select
              aria-label="Department"
              value={filterDept}
              onChange={(e) => setFilterDept(e.target.value)}
              className="px-3.5 py-2 bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/60 rounded-full text-[var(--md-sys-color-on-surface)] text-xs focus:outline-none focus:border-[var(--md-sys-color-primary)] cursor-pointer"
            >
              <option value="all">All Departments</option>
              {departments.map((dept) => (
                <option key={dept} value={dept}>
                  {dept}
                </option>
              ))}
            </select>
          </div>
          <span role="status" aria-live="polite" className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
            {searching ? "Searching…" : asked ? `${total} ${total === 1 ? "dataset matches" : "datasets match"}` : ""}
          </span>
        </div>

        {/* Tonal Department Facet Chips */}
        {departments.length > 1 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5" aria-label="Department filter chips">
            <button
              type="button"
              onClick={() => setFilterDept("all")}
              className={`px-3 py-1 rounded-full text-[11px] font-medium cursor-pointer transition-colors ${
                filterDept === "all"
                  ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                  : "bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]"
              }`}
            >
              All
            </button>
            {departments.map((dept) => (
              <button
                key={dept}
                type="button"
                onClick={() => setFilterDept(filterDept === dept ? "all" : dept)}
                className={`px-3 py-1 rounded-full text-[11px] font-medium cursor-pointer transition-colors ${
                  filterDept === dept
                    ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                    : "bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]"
                }`}
              >
                {dept}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Main Content Area: Hierarchy Tree + Dataset Directory + Visual Detail Pane */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        {/* Toggleable Organizational Hierarchy & Taxonomy Sidebar */}
        {showHierarchySidebar && (
          <div className="w-full md:w-64 lg:w-72 border-b md:border-b-0 md:border-r border-[var(--md-sys-color-outline-variant)]/40 shrink-0 min-h-0 overflow-y-auto">
            <HierarchyTree
              orgs={orgs}
              datasets={datasets}
              selectedOrgId={selectedOrgId}
              onSelectOrg={setSelectedOrgId}
              selectedCategory={selectedCategory}
              onSelectCategory={setSelectedCategory}
              selectedDepartment={filterDept}
              onSelectDepartment={setFilterDept}
              loading={orgsLoading}
              errorMessage={orgsError}
              onRetry={() => setOrgsRetry((n) => n + 1)}
            />
          </div>
        )}

        {/* Sidebar Dataset Directory */}
        <div className="w-full md:w-72 lg:w-80 border-b md:border-b-0 md:border-r border-[var(--md-sys-color-outline-variant)]/40 bg-[var(--md-sys-color-surface-container-low)] flex flex-col min-h-0 overflow-y-auto shrink-0">
          <div className="px-4 py-3 border-b border-[var(--md-sys-color-outline-variant)]/40 text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)] flex items-center justify-between">
            <span>Catalog ({filteredDatasets.length})</span>
            <span className="text-[var(--md-sys-color-primary)] font-medium lowercase">
              {truncated ? `first ${datasets.length} of ${total}` : "authoritative"}
            </span>
          </div>

          {filteredDatasets.length === 0 && (
            <div className="p-4">
              <EmptyState
                title="No dataset matches"
                description="Try other words, or a function, a unit, a category or a field name. You see only the datasets you may discover."
              />
            </div>
          )}

          <div className="p-3 space-y-2.5">
            {filteredDatasets.map((ds) => {
              const isSelected = !!selectedDataset && ds.id === selectedDataset.id;

              return (
                <button
                  key={ds.id}
                  type="button"
                  onClick={() => handleChooseDataset(ds)}
                  className={`w-full text-left p-4 rounded-2xl transition-all flex flex-col gap-2 cursor-pointer border ${
                    isSelected
                      ? "bg-[var(--md-sys-color-primary-container)]/50 border-[var(--md-sys-color-primary)]/40 shadow-[var(--md-sys-elevation-1)]"
                      : "bg-[var(--md-sys-color-surface-container-lowest)] border-[var(--md-sys-color-outline-variant)]/40 hover:border-[var(--md-sys-color-outline-variant)] hover:shadow-[var(--md-sys-elevation-1)]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <h3
                      className={`text-xs font-semibold leading-snug ${
                        isSelected
                          ? "text-[var(--md-sys-color-on-primary-container)]"
                          : "text-[var(--md-sys-color-on-surface)]"
                      }`}
                    >
                      {ds.name}
                    </h3>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full font-medium shrink-0 ${
                        ds.sensitivity_level.includes("FERPA")
                          ? "bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)]"
                          : ds.sensitivity_level === "Public"
                          ? "bg-[var(--md-sys-color-ok-container)] text-[var(--md-sys-color-on-ok-container)]"
                          : "bg-[var(--md-sys-color-warn-container)] text-[var(--md-sys-color-on-warn-container)]"
                      }`}
                    >
                      {ds.sensitivity_level}
                    </span>
                  </div>

                  <p className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] line-clamp-2 leading-relaxed">
                    {ds.description}
                  </p>

                  <div className="flex items-center gap-3 text-[11px] text-[var(--md-sys-color-on-surface-variant)] pt-0.5">
                    <span>🏛️ {ds.department}</span>
                    <span>📊 {rowsText(ds)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Dataset Detail Pane */}
        <div className="flex-1 flex flex-col min-h-0 bg-[var(--md-sys-color-surface)] overflow-y-auto">
          {!selectedDataset || filteredDatasets.length === 0 ? (
            <div className="p-6">
              <EmptyState title="Nothing to show" description="No dataset matches these words." />
            </div>
          ) : (
            <div className="p-6 space-y-5">
              {/* Visual Hero: Interactive SVG Data Connection Map & Live Permissions */}
              <DataConnectionMap
                dataset={selectedDataset}
                orgs={orgs}
                connectedApps={connectedApps}
                onOpenAppFlyout={(slug, title) => setFlyoutApp({ slug, title })}
                onRequestAccess={() => setRequesting(true)}
                onInspectSchema={() => setActiveTab("schema")}
                onSelectOrg={(orgId) => {
                  setSelectedOrgId(orgId);
                  if (orgId) setHierarchyOpen(true);
                }}
              />

              {/* Governance Metadata Bar & M3 Pill Tabs */}
              <div className="p-5 rounded-2xl bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/50 shadow-[var(--md-sys-elevation-1)]">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className={chip}>
                      <span className="text-[var(--md-sys-color-on-surface-variant)]">Authority:</span>
                      <span className="font-medium">{selectedDataset.department}</span>
                    </div>

                    {selectedDataset.unit && (
                      <div className={chip} data-testid="catalog-unit">
                        <span className="text-[var(--md-sys-color-on-surface-variant)]">Unit:</span>
                        <span className="font-medium">{selectedDataset.unit.name}</span>
                      </div>
                    )}

                    {selectedDataset.steward !== undefined && (
                      <div className={chip} data-testid="catalog-steward">
                        <span className="text-[var(--md-sys-color-on-surface-variant)]">Steward:</span>
                        <span className="font-medium">
                          {selectedDataset.steward
                            ? selectedDataset.steward.position ?? selectedDataset.steward.position_key
                            : "No steward position set"}
                        </span>
                      </div>
                    )}

                    <div className={chip}>
                      <span className="text-[var(--md-sys-color-on-surface-variant)]">Size:</span>
                      <span className="font-semibold text-[var(--md-sys-color-on-surface)] font-mono">
                        {selectedDataset.size?.label ?? rowsText(selectedDataset)}
                      </span>
                    </div>

                    {selectedDataset.freshness && (
                      <div className={chip}>
                        <span className="text-[var(--md-sys-color-on-surface-variant)]">Latest data:</span>
                        <span className="font-medium">{selectedDataset.freshness}</span>
                      </div>
                    )}

                    {selectedDataset.used_by_apps !== undefined && (
                      <div className={chip}>
                        <span className="text-[var(--md-sys-color-on-surface-variant)]">Used by:</span>
                        <span className="font-medium">
                          {selectedDataset.used_by_apps} {selectedDataset.used_by_apps === 1 ? "app" : "apps"}
                        </span>
                      </div>
                    )}

                    {selectedDataset.herm_capability_id && (
                      <div className="px-3 py-1.5 rounded-full bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)] flex items-center gap-1 font-mono text-[11px] font-medium">
                        <span>HERM:</span>
                        <span>{selectedDataset.herm_capability_id}</span>
                      </div>
                    )}

                    <div className={chip}>
                      <span className="text-[var(--md-sys-color-on-surface-variant)]">Security Gate:</span>
                      <span className="font-medium text-[var(--md-sys-color-ok)]">Cedar ABAC Enforced</span>
                    </div>
                  </div>

                  {canUse && (
                    <button
                      type="button"
                      onClick={() => handleUseInApp?.(asPublished(selectedDataset))}
                      className="m3-btn-tonal !py-2 !px-4 !text-xs shrink-0 cursor-pointer"
                    >
                      <span>🔗</span>
                      <span>Link in Application</span>
                    </button>
                  )}
                </div>

                {selectedDataset.categories && selectedDataset.categories.length > 0 && (
                  <div className="mt-3.5 flex flex-wrap items-center gap-2" data-testid="catalog-categories">
                    <span className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">Categories:</span>
                    {selectedDataset.categories.map((c) => (
                      <StatusBadge key={c.id} tone="info" text={c.name} />
                    ))}
                  </div>
                )}

                {/* M3 Pill Tabs */}
                <div className="mt-4 pt-4 border-t border-[var(--md-sys-color-outline-variant)]/40">
                  <div className="inline-flex flex-wrap items-center gap-1 rounded-full bg-[var(--md-sys-color-surface-container-low)] p-1 border border-[var(--md-sys-color-outline-variant)]/40">
                    <button
                      type="button"
                      onClick={() => setActiveTab("connections")}
                      className={tabClass(activeTab === "connections")}
                    >
                      Connections &amp; Permissions
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab("records")}
                      className={tabClass(activeTab === "records")}
                    >
                      Records ({selectedDataset.record_count ?? selectedDataset.size?.label ?? "size not shown"})
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab("schema")}
                      className={tabClass(activeTab === "schema")}
                    >
                      Schema &amp; Standard CEDS Elements ({selectedDataset.fields.length})
                    </button>
                    {selectedDataset.sample && (
                      <button
                        type="button"
                        onClick={() => setActiveTab("sample")}
                        className={tabClass(activeTab === "sample")}
                      >
                        Sample
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Sub-tab Content Panels */}
              <div>
                {activeTab === "connections" && (
                  <div
                    data-testid="dataset-connections-note"
                    className="bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/50 rounded-2xl shadow-[var(--md-sys-elevation-1)] p-5 space-y-2"
                  >
                    <h4 className="text-sm font-semibold text-[var(--md-sys-color-on-surface)]">
                      Connected apps and access governance
                    </h4>
                    <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] leading-relaxed">
                      Select any connected application card in the Data Flow Map above to inspect its tables, linked datasets, live access verdict, and MCP prompt without leaving the navigator.
                    </p>
                  </div>
                )}

                {activeTab === "records" && (
                  <div
                    data-testid="dataset-records-note"
                    className="bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/50 rounded-2xl shadow-[var(--md-sys-elevation-1)] p-6 space-y-2"
                  >
                    <h4 className="text-sm font-semibold text-[var(--md-sys-color-on-surface)]">
                      {rowsText(selectedDataset)}, read-only
                    </h4>
                    <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] leading-relaxed">
                      The catalog shows what a dataset holds, never its rows. A dataset is a copy of another system&apos;s data. Its
                      rows are read through its own app, under that app&apos;s access rules, and only its sync changes them.
                    </p>
                  </div>
                )}

                {activeTab === "schema" && (
                  <div className="bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/50 rounded-2xl overflow-hidden shadow-[var(--md-sys-elevation-1)]">
                    <div className="px-5 py-3.5 bg-[var(--md-sys-color-surface-container-low)] border-b border-[var(--md-sys-color-outline-variant)]/40">
                      <h4 className="text-xs font-semibold text-[var(--md-sys-color-on-surface)]">
                        Formal Schema Fields &amp; Standard Governance Elements
                      </h4>
                    </div>
                    <div className="divide-y divide-[var(--md-sys-color-outline-variant)]/40">
                      {selectedDataset.fields.map((f, i) =>
                        f.restricted ? (
                          <div
                            key={`restricted-${i}`}
                            className="px-5 py-4 text-xs text-[var(--md-sys-color-on-surface-variant)] italic"
                          >
                            🔒 {f.label}
                          </div>
                        ) : (
                          <div
                            key={f.name ?? i}
                            className="px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs"
                          >
                            <div>
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-semibold text-[var(--md-sys-color-on-surface)]">{f.label}</span>
                                <span className="font-mono text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                                  ({f.name})
                                </span>
                                <span className="px-2 py-0.5 rounded-full text-[10px] bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface-variant)] font-mono">
                                  {f.field_type}
                                </span>
                                {f.required && (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] bg-[var(--md-sys-color-warn-container)] text-[var(--md-sys-color-on-warn-container)] font-medium">
                                    Required
                                  </span>
                                )}
                                {f.ferpa_sensitive && (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)] font-semibold">
                                    🔒 FERPA Sensitive
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="flex items-center gap-2">
                              {f.ceds_code ? (
                                <span className="px-2.5 py-1 rounded-full bg-[var(--md-sys-color-info-container)] text-[var(--md-sys-color-on-info-container)] font-mono text-[11px] font-medium">
                                  CEDS v11: {f.ceds_code}
                                </span>
                              ) : (
                                <span className="text-[var(--md-sys-color-on-surface-variant)] text-[11px]">
                                  Unmapped custom attribute
                                </span>
                              )}
                            </div>
                          </div>
                        ),
                      )}
                    </div>
                  </div>
                )}

                {activeTab === "sample" && selectedDataset.sample && (
                  <div className="space-y-3" data-testid="catalog-sample">
                    <Banner kind="info">{selectedDataset.sample.note}</Banner>
                    <div className="bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/50 rounded-2xl overflow-x-auto shadow-[var(--md-sys-elevation-1)]">
                      <table className="min-w-full text-xs">
                        <thead>
                          <tr className="bg-[var(--md-sys-color-surface-container-low)] text-left text-[var(--md-sys-color-on-surface-variant)] border-b border-[var(--md-sys-color-outline-variant)]/40">
                            {selectedDataset.fields
                              .filter((f) => !f.restricted)
                              .map((f) => (
                                <th key={f.name} className="px-4 py-3 font-semibold">
                                  {f.label}
                                </th>
                              ))}
                          </tr>
                        </thead>
                        <tbody>
                          {selectedDataset.sample.rows.map((row, i) => (
                            <tr
                              key={i}
                              className="border-t border-[var(--md-sys-color-outline-variant)]/30 hover:bg-[var(--md-sys-state-hover)] transition-colors"
                            >
                              {selectedDataset.fields
                                .filter((f) => !f.restricted)
                                .map((f) => (
                                  <td
                                    key={f.name}
                                    className="px-4 py-2.5 font-mono text-[var(--md-sys-color-on-surface)]"
                                  >
                                    {String(row[f.name ?? ""] ?? "")}
                                  </td>
                                ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>

              {requesting && (
                <RequestAccessDrawer
                  key={selectedDataset.id}
                  dataset={selectedDataset}
                  open
                  onClose={() => setRequesting(false)}
                />
              )}
            </div>
          )}
        </div>
      </div>

      {/* Reusable Dynamic App Flyout */}
      <AppFlyoutSheet
        open={Boolean(flyoutApp)}
        appSlug={flyoutApp?.slug ?? null}
        appTitle={flyoutApp?.title}
        onClose={() => setFlyoutApp(null)}
        onOpenWorkspace={onOpenWorkspace}
        onSelectDataset={handleDrillToDatasetId}
        knownDatasets={datasets}
      />
    </div>
  );
};
