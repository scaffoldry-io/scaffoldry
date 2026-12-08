import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { setAuthToken } from "../api";
import { DatasetExplorer } from "../DatasetExplorer";
import { HierarchyTree } from "../HierarchyTree";
import { DataConnectionMap } from "../DataConnectionMap";
import { AppFlyoutSheet } from "../AppFlyoutSheet";
import type { NavigatorDataset, OrgTreeNode, ConnectedAppRef } from "../navigatorApi";

const ORGS: OrgTreeNode[] = [
  { id: "org-inst", parent_id: null, name: "State University", code: "UNI", org_type: "Institution", hierarchy_key: "academic" },
  { id: "org-sci", parent_id: "org-inst", name: "College of Sciences", code: "SCI", org_type: "College", hierarchy_key: "academic" },
  { id: "org-chem", parent_id: "org-sci", name: "Chemistry", code: "CHEM", org_type: "Department", hierarchy_key: "academic" },
  { id: "org-bio", parent_id: "org-sci", name: "Biology", code: "BIO", org_type: "Department", hierarchy_key: "academic" },
  { id: "org-chem-grad", parent_id: "org-chem", name: "PhD Chemistry", code: "CHEM-PHD", org_type: "Program", hierarchy_key: "academic" },
  { id: "org-ops", parent_id: "org-inst", name: "Campus Operations", code: "OPS", org_type: "College", hierarchy_key: "academic" },
];

const CHEM_DATASET: NavigatorDataset = {
  id: "ds-enroll",
  dataset_id: "ds-enroll",
  kind: "table",
  name: "Course Enrollment",
  description: "Active course enrollment roster for Chemistry programs.",
  department: "Registrar",
  organization: "CHEM",
  sensitivity_level: "Restricted / FERPA",
  herm_capability_id: "HERM-AD-01",
  unit: { id: "org-chem", name: "Chemistry", code: "CHEM" },
  steward: { position_key: "chair", position: "Department Chair" },
  categories: [{ id: "ferpa", name: "FERPA" }],
  used_by_apps: 2,
  app_slug: "chem-enroll",
  app_title: "Chemistry Enrollment Portal",
  table_id: "tbl_enrollments",
  discoverability: "everyone",
  record_count: 140,
  size: { masked: false, approx: 140, label: "about 140 rows" },
  freshness: "2026-11-28",
  request_fields: ["reason", "duration"],
  fields: [
    { name: "student_id", label: "Student ID", field_type: "Text", required: true, ferpa_sensitive: true, ceds_code: "001071" },
    { name: "course_code", label: "Course Code", field_type: "Text", required: true, ferpa_sensitive: false },
  ],
  sample: {
    synthetic: true,
    note: "Made up from the schema. It holds no stored value.",
    rows: [{ student_id: "Sample Student ID 1", course_code: "Sample Course Code 1" }],
  },
};

const CHEM_LAB_DATASET: NavigatorDataset = {
  id: "ds-lab-safety",
  dataset_id: "ds-lab-safety",
  kind: "published",
  name: "Graduate Lab Safety",
  description: "Safety certification checklist for Chemistry doctoral labs.",
  department: "Safety",
  organization: "CHEM-PHD",
  sensitivity_level: "Internal",
  unit: { id: "org-chem-grad", name: "PhD Chemistry", code: "CHEM-PHD" },
  steward: { position_key: "safety_lead", position: "Lab Safety Lead" },
  categories: [],
  used_by_apps: 1,
  record_count: 35,
  size: { masked: false, approx: 35, label: "about 35 rows" },
  freshness: "2026-11-25",
  fields: [{ name: "cert_code", label: "Certification", field_type: "Text", required: true, ferpa_sensitive: false }],
};

const OPS_DATASET: NavigatorDataset = {
  id: "ds-rooms",
  dataset_id: "ds-rooms",
  kind: "published",
  name: "Room Inventory",
  description: "Campus buildings and classroom capacities.",
  department: "Facilities",
  organization: "OPS",
  sensitivity_level: "Public",
  unit: { id: "org-ops", name: "Campus Operations", code: "OPS" },
  steward: null,
  categories: [],
  used_by_apps: 0,
  record_count: 85,
  size: { masked: false, approx: 85, label: "about 85 rows" },
  freshness: "2026-11-22",
  fields: [{ name: "room_code", label: "Room Code", field_type: "Text", required: true, ferpa_sensitive: false }],
};

const ALL_DATASETS: NavigatorDataset[] = [CHEM_DATASET, CHEM_LAB_DATASET, OPS_DATASET];

const GRANTED_EXPLAIN = {
  person: "dana@state.edu",
  object: "table:chem-enroll/tbl_enrollments",
  role: "editor",
  platform_admin: false,
  reached: [
    {
      grant_id: 42,
      source: "stored",
      holder: "position:chair@org-chem",
      role: "editor",
      anchor: "unit:org-chem",
      anchor_name: "Chemistry",
      depth: null,
      domain: null,
      path: ["org-chem", "app:chem-enroll"],
      path_names: ["Chemistry", "Chemistry Enrollment Portal"],
    },
  ],
  missed: [],
  sealed_by: [],
  policy: { action: "read_app", allowed: true, deciding: "permit-unit-members", reasons: [], error: null },
  guards: [],
  rules: ["row_rule_active_term"],
};

const DENIED_EXPLAIN = {
  person: "guest@state.edu",
  object: "table:chem-enroll/tbl_enrollments",
  role: null,
  platform_admin: false,
  reached: [],
  missed: [
    {
      grant_id: 99,
      source: "stored",
      holder: "unit:org-ops",
      role: "viewer",
      anchor: "unit:org-ops",
      anchor_name: "Campus Operations",
      depth: 0,
      domain: null,
      axis: "unit:academic",
    },
  ],
  sealed_by: [],
  policy: { action: "read_app", allowed: false, deciding: null, reasons: ["No matching grant"], error: null },
  guards: [],
  rules: [],
};

const APP_MANIFEST = {
  slug: "chem-enroll",
  title: "Chemistry Enrollment Portal",
  description: "Manages course rosters, lab assignments, and advising approvals.",
  organization_code: "CHEM",
  department: "Registrar",
  workspace_id: "ws-chem",
  custom_domain_verified: false,
  version: 3,
  views: [],
  ceds_mappings: {},
  tables: [
    {
      id: "tbl_enrollments",
      name: "Enrollments",
      slug: "enrollments",
      fields: [
        { name: "student_id", label: "Student ID", field_type: "Text", required: true, ferpa_sensitive: true },
        { name: "lab_safety", label: "Lab Safety", field_type: "Link", required: false, ferpa_sensitive: false, linked_dataset_id: "ds-lab-safety" },
        { name: "course_code", label: "Course Code", field_type: "Text", required: true, ferpa_sensitive: false },
      ],
    },
    {
      id: "tbl_sections",
      name: "Lab Sections",
      slug: "lab-sections",
      fields: [
        { name: "section_code", label: "Section Code", field_type: "Text", required: true, ferpa_sensitive: false },
      ],
    },
  ],
};

function serve(handler: (path: string) => { status?: number; body: unknown }) {
  const calls: string[] = [];
  global.fetch = vi.fn().mockImplementation((url) => {
    const path = String(url).replace(/^.*\/api\/v1/, "");
    calls.push(path);
    const r = handler(path);
    const status = r.status ?? 200;
    return Promise.resolve({
      ok: status < 400,
      status,
      statusText: status >= 400 ? "Error" : "OK",
      json: async () => r.body,
    });
  }) as unknown as typeof fetch;
  return calls;
}

describe("Visual Data Navigator", () => {
  beforeEach(() => {
    setAuthToken("tok");
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  describe("HierarchyTree", () => {
    it("builds nested org tree, rolls up descendant dataset counts and sensitivity indicator, filters on click, and clears on All units", () => {
      const onSelectOrg = vi.fn();
      const onSelectCategory = vi.fn();
      const onSelectDepartment = vi.fn();

      render(
        <HierarchyTree
          orgs={ORGS}
          datasets={ALL_DATASETS}
          selectedOrgId={null}
          onSelectOrg={onSelectOrg}
          selectedCategory={null}
          onSelectCategory={onSelectCategory}
          selectedDepartment="all"
          onSelectDepartment={onSelectDepartment}
        />
      );

      const tree = screen.getByRole("tree", { name: /Organizational hierarchy/i });
      expect(tree).toBeTruthy();

      // All units root option shows total count across all datasets
      const allUnits = screen.getByTestId("org-tree-all");
      expect(allUnits.textContent).toContain("All units");
      expect(allUnits.textContent).toContain("3");

      // Rollups: State University (3), College of Sciences (2), Chemistry (2: CHEM + CHEM-PHD), PhD Chemistry (1), Campus Operations (1)
      expect(screen.getByTestId("org-count-org-inst").textContent).toBe("3");
      expect(screen.getByTestId("org-count-org-sci").textContent).toBe("2");
      expect(screen.getByTestId("org-count-org-chem").textContent).toBe("2");
      expect(screen.getByTestId("org-count-org-chem-grad").textContent).toBe("1");
      expect(screen.getByTestId("org-count-org-ops").textContent).toBe("1");

      // Displays unit code and org type badges
      const chemItem = screen.getByTestId("org-node-org-chem");
      expect(chemItem.textContent).toContain("CHEM");
      expect(chemItem.textContent).toContain("Department");

      // Sensitivity indicator dot + text label on subtrees holding protected datasets (Chemistry has FERPA, Ops is Public)
      expect(within(chemItem).getByTestId("org-sensitive-org-chem").textContent).toContain("Protected");
      const opsItem = screen.getByTestId("org-node-org-ops");
      expect(within(opsItem).queryByTestId("org-sensitive-org-ops")).toBeNull();

      // Click Chemistry node selects it
      fireEvent.click(chemItem);
      expect(onSelectOrg).toHaveBeenCalledWith("org-chem");

      // Click All units clears selection
      fireEvent.click(allUnits);
      expect(onSelectOrg).toHaveBeenCalledWith(null);

      // Keyboard collapse / expand on College of Sciences
      const sciItem = screen.getByTestId("org-node-org-sci");
      expect(sciItem.getAttribute("aria-expanded")).toBe("true");
      fireEvent.keyDown(sciItem, { key: "ArrowLeft" });
      expect(sciItem.getAttribute("aria-expanded")).toBe("false");
      fireEvent.keyDown(sciItem, { key: "ArrowRight" });
      expect(sciItem.getAttribute("aria-expanded")).toBe("true");

      // Taxonomy category chip toggles FERPA filter
      fireEvent.click(screen.getByTestId("taxonomy-category-ferpa"));
      expect(onSelectCategory).toHaveBeenCalledWith("ferpa");
    });
  });

  describe("DataConnectionMap", () => {
    it("renders origin/taxonomy, center dataset hero, SVG connector paths, connected apps, and live /access/explain verdict", async () => {
      const calls = serve((p) => {
        if (p.startsWith("/access/explain")) return { body: GRANTED_EXPLAIN };
        return { body: {} };
      });
      const onOpenAppFlyout = vi.fn();
      const onRequestAccess = vi.fn();
      const onInspectSchema = vi.fn();
      const connectedApps: ConnectedAppRef[] = [
        { slug: "chem-enroll", title: "Chemistry Enrollment Portal", role: "source", table_id: "tbl_enrollments" },
        { slug: "advising-hub", title: "Advising Hub", role: "linked" },
      ];

      render(
        <DataConnectionMap
          dataset={CHEM_DATASET}
          orgs={ORGS}
          connectedApps={connectedApps}
          onOpenAppFlyout={onOpenAppFlyout}
          onRequestAccess={onRequestAccess}
          onInspectSchema={onInspectSchema}
        />
      );

      // Origin & Taxonomy column
      const originCard = screen.getByTestId("map-origin-card");
      expect(originCard.textContent).toContain("State University");
      expect(originCard.textContent).toContain("College of Sciences");
      expect(originCard.textContent).toContain("Chemistry");
      expect(originCard.textContent).toContain("Department Chair");
      expect(originCard.textContent).toContain("FERPA");
      expect(originCard.textContent).toContain("Discoverable by everyone");

      // Center hero node
      const hero = screen.getByTestId("map-dataset-hero");
      expect(hero.textContent).toContain("Course Enrollment");
      expect(hero.textContent).toContain("about 140 rows");
      expect(hero.textContent).toContain("2 fields");
      expect(hero.textContent).toContain("2026-11-28");

      // Hand-crafted SVG Bezier connector paths
      const svgPaths = document.querySelectorAll('[data-testid="connection-map-svg"] path');
      expect(svgPaths.length).toBeGreaterThanOrEqual(2);
      expect(svgPaths[0].getAttribute("d")).toMatch(/^M.*C/);

      // Live /access/explain verdict
      await waitFor(() => {
        expect(calls.some((p) => p === "/access/explain?object=table%3Achem-enroll%2Ftbl_enrollments")).toBe(true);
      });
      const lens = screen.getByTestId("map-permissions-lens");
      await waitFor(() => {
        expect(lens.textContent).toContain("Access granted");
        expect(lens.textContent).toContain("editor");
        expect(lens.textContent).toContain("Chemistry");
      });

      // Clicking a connected app invokes onOpenAppFlyout
      fireEvent.click(screen.getByTestId("connected-app-chem-enroll"));
      expect(onOpenAppFlyout).toHaveBeenCalledWith("chem-enroll", "Chemistry Enrollment Portal");

      // Quick actions
      fireEvent.click(screen.getByRole("button", { name: "Inspect schema" }));
      expect(onInspectSchema).toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "Copy MCP query" }));
      await waitFor(() => {
        expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining("ds-enroll"));
      });
    });

    it("shows denied verdict with an access request trigger when /access/explain returns no role", async () => {
      serve((p) => {
        if (p.startsWith("/access/explain")) return { body: DENIED_EXPLAIN };
        return { body: {} };
      });
      const onRequestAccess = vi.fn();

      render(
        <DataConnectionMap
          dataset={CHEM_DATASET}
          orgs={ORGS}
          connectedApps={[{ slug: "chem-enroll", title: "Chemistry Enrollment Portal", role: "source" }]}
          onOpenAppFlyout={vi.fn()}
          onRequestAccess={onRequestAccess}
          onInspectSchema={vi.fn()}
        />
      );

      const lens = screen.getByTestId("map-permissions-lens");
      await waitFor(() => {
        expect(lens.textContent).toContain("No direct access");
      });
      fireEvent.click(within(lens).getByRole("button", { name: /Ask for access/i }));
      expect(onRequestAccess).toHaveBeenCalled();
    });

    it("renders a visible error alert without swallowing errors when /access/explain returns 403 or 500", async () => {
      serve((p) => {
        if (p.startsWith("/access/explain")) {
          return { status: 403, body: { error: "You may explain your own access only" } };
        }
        return { body: {} };
      });

      render(
        <DataConnectionMap
          dataset={CHEM_DATASET}
          orgs={ORGS}
          connectedApps={[{ slug: "chem-enroll", title: "Chemistry Enrollment Portal", role: "source" }]}
          onOpenAppFlyout={vi.fn()}
          onRequestAccess={vi.fn()}
          onInspectSchema={vi.fn()}
        />
      );

      const err = await screen.findByTestId("permissions-lens-error");
      expect(err.getAttribute("role")).toBe("alert");
      expect(err.textContent).toContain("You may explain your own access only");
    });
  });

  describe("AppFlyoutSheet", () => {
    it("fetches /apps/{slug} and /access/explain, displays tables, linked datasets, MCP prompt copy, and workspace navigation", async () => {
      const calls = serve((p) => {
        if (p === "/apps/chem-enroll") return { body: APP_MANIFEST };
        if (p.startsWith("/access/explain")) return { body: { ...GRANTED_EXPLAIN, object: "app:chem-enroll" } };
        return { body: {} };
      });
      const onOpenWorkspace = vi.fn();
      const onSelectDataset = vi.fn();
      const onClose = vi.fn();

      render(
        <AppFlyoutSheet
          open
          appSlug="chem-enroll"
          appTitle="Chemistry Enrollment Portal"
          onClose={onClose}
          onOpenWorkspace={onOpenWorkspace}
          onSelectDataset={onSelectDataset}
          knownDatasets={ALL_DATASETS}
        />
      );

      await waitFor(() => {
        expect(calls).toContain("/apps/chem-enroll");
        expect(calls).toContain("/access/explain?object=app%3Achem-enroll");
      });

      const dialog = screen.getByRole("dialog");
      await waitFor(() => {
        expect(dialog.textContent).toContain("Enrollments");
        expect(dialog.textContent).toContain("Lab Sections");
        expect(dialog.textContent).toContain("1 sensitive field");
        expect(dialog.textContent).toContain("Access granted");
      });

      // Clicking a linked dataset drills back into the Data Navigator
      fireEvent.click(screen.getByTestId("flyout-linked-dataset-ds-lab-safety"));
      expect(onSelectDataset).toHaveBeenCalledWith("ds-lab-safety");

      // Copy MCP prompt
      fireEvent.click(screen.getByRole("button", { name: /Copy MCP prompt/i }));
      await waitFor(() => {
        expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining("chem-enroll"));
      });

      // Open full workspace
      fireEvent.click(screen.getByRole("button", { name: /Open full workspace/i }));
      expect(onOpenWorkspace).toHaveBeenCalledWith("chem-enroll");
    });

    it("renders visible error alerts when /apps/{slug} returns 500 and /access/explain returns 403", async () => {
      serve((p) => {
        if (p === "/apps/chem-enroll") return { status: 500, body: { error: "Manifest service unavailable" } };
        if (p.startsWith("/access/explain")) return { status: 403, body: { error: "Permission trace denied" } };
        return { body: {} };
      });

      render(
        <AppFlyoutSheet
          open
          appSlug="chem-enroll"
          onClose={vi.fn()}
          onOpenWorkspace={vi.fn()}
        />
      );

      const appErr = await screen.findByTestId("flyout-app-error");
      expect(appErr.getAttribute("role")).toBe("alert");
      expect(appErr.textContent).toContain("Manifest service unavailable");

      const permErr = await screen.findByTestId("flyout-permissions-error");
      expect(permErr.getAttribute("role")).toBe("alert");
      expect(permErr.textContent).toContain("Permission trace denied");
    });
  });

  describe("DatasetExplorer Visual Data Navigator integration", () => {
    it("updates breadcrumb drill-in trail as unit and dataset change, filters by org tree, and opens AppFlyoutSheet in place", async () => {
      serve((p) => {
        if (p === "/datasets") {
          return {
            body: {
              total: ALL_DATASETS.length,
              truncated: false,
              datasets: ALL_DATASETS,
              facets: { units: [], functions: [], categories: [{ name: "FERPA", count: 1 }] },
            },
          };
        }
        if (p === "/orgs") return { body: ORGS };
        if (p === "/data/datasets") {
          return {
            body: {
              total: 1,
              datasets: [{ id: "ds-enroll", app_slug: "chem-enroll", app_title: "Chemistry Enrollment Portal", table_id: "tbl_enrollments", name: "Course Enrollment" }],
            },
          };
        }
        if (p === "/apps/chem-enroll") return { body: APP_MANIFEST };
        if (p.startsWith("/access/explain")) return { body: GRANTED_EXPLAIN };
        return { body: {} };
      });

      const onOpenWorkspace = vi.fn();
      render(<DatasetExplorer onOpenWorkspace={onOpenWorkspace} />);

      // Initial render shows breadcrumb with Data Navigator and selected dataset
      const breadcrumb = await screen.findByRole("navigation", { name: /Data Navigator breadcrumb/i });
      expect(breadcrumb.textContent).toContain("Data Navigator");
      expect(breadcrumb.textContent).toContain("Course Enrollment");

      // Hierarchy tree loads live /orgs and rolls up counts
      const chemNode = await screen.findByTestId("org-node-org-chem");
      fireEvent.click(chemNode);

      // Breadcrumb updates to include selected unit Chemistry, and Campus Operations dataset is filtered out
      await waitFor(() => {
        expect(breadcrumb.textContent).toContain("Chemistry");
      });
      expect(screen.getByText("Catalog (2)")).toBeTruthy();

      // Switch dataset to Graduate Lab Safety -> breadcrumb updates
      fireEvent.click(screen.getByRole("button", { name: /Graduate Lab Safety/i }));
      await waitFor(() => {
        expect(breadcrumb.textContent).toContain("Graduate Lab Safety");
      });

      // Switch back to Course Enrollment and click connected app -> opens AppFlyoutSheet in place
      fireEvent.click(screen.getByRole("button", { name: /Course Enrollment/i }));
      const appBtn = await screen.findByTestId("connected-app-chem-enroll");
      fireEvent.click(appBtn);

      const flyout = await screen.findByTestId("app-flyout-sheet");
      await waitFor(() => {
        expect(flyout.textContent).toContain("Chemistry Enrollment Portal");
        expect(flyout.textContent).toContain("Enrollments");
      });

      // Clicking Open full workspace triggers callback
      fireEvent.click(within(flyout).getByRole("button", { name: /Open full workspace/i }));
      expect(onOpenWorkspace).toHaveBeenCalledWith("chem-enroll");

      // Clicking a linked dataset inside the flyout drills directly back to it in the Data Navigator and closes the flyout
      fireEvent.click(within(flyout).getByTestId("flyout-linked-dataset-ds-lab-safety"));
      await waitFor(() => {
        expect(screen.queryByTestId("app-flyout-sheet")).toBeNull();
        expect(breadcrumb.textContent).toContain("Graduate Lab Safety");
      });

      // Clicking Data Navigator root crumb clears org filter and restores all 3 datasets
      fireEvent.click(within(breadcrumb).getByRole("button", { name: "Data Navigator" }));
      await waitFor(() => {
        expect(screen.getByText("Catalog (3)")).toBeTruthy();
        expect(breadcrumb.textContent).toContain("All units");
      });
    });

    it("retries /access/explain cleanly after a 500 error in DataConnectionMap", async () => {
      let attempt = 0;
      serve((p) => {
        if (p.startsWith("/access/explain")) {
          attempt += 1;
          if (attempt === 1) return { status: 500, body: { error: "Temporary policy timeout" } };
          return { body: GRANTED_EXPLAIN };
        }
        return { body: {} };
      });

      render(
        <DataConnectionMap
          dataset={CHEM_DATASET}
          orgs={ORGS}
          connectedApps={[{ slug: "chem-enroll", title: "Chemistry Enrollment Portal", role: "source" }]}
          onOpenAppFlyout={vi.fn()}
          onRequestAccess={vi.fn()}
          onInspectSchema={vi.fn()}
        />
      );

      const err = await screen.findByTestId("permissions-lens-error");
      expect(err.textContent).toContain("Temporary policy timeout");
      fireEvent.click(within(err).getByRole("button", { name: /Retry check/i }));

      const lens = screen.getByTestId("map-permissions-lens");
      await waitFor(() => {
        expect(lens.textContent).toContain("Access granted");
      });
    });
  });
});
