import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { MultiViewWorkspace } from "../MultiViewWorkspace";
import { PublishedAppView } from "../PublishedAppView";
import { setAuthToken } from "../api";
import type { AppTable, FieldSpec, RegisteredApp } from "../types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Call = {
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: any;
};

type Reply = { status?: number; body?: unknown };

function stubServer(handler: (call: Call) => Reply | undefined) {
  const calls: Call[] = [];
  global.fetch = vi.fn().mockImplementation((url: RequestInfo | URL, options: RequestInit = {}) => {
    const path = String(url).replace(/^.*\/api\/v1/, "");
    const rawHeaders = (options.headers || {}) as Record<string, string>;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      headers[k.toLowerCase()] = v;
    }
    const call: Call = {
      method: (options.method || "GET").toUpperCase(),
      path,
      headers,
      body: options.body ? JSON.parse(String(options.body)) : undefined,
    };
    calls.push(call);
    const reply = handler(call) ?? { status: 404, body: { error: `unhandled ${call.method} ${call.path}` } };
    const status = reply.status ?? 200;
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      statusText: status === 202 ? "Accepted" : status < 400 ? "OK" : "Error",
      json: async () => reply.body,
    });
  }) as unknown as typeof fetch;
  return calls;
}

const admissionsFields: FieldSpec[] = [
  { name: "applicant", label: "Applicant", field_type: "Text", required: false, ferpa_sensitive: false },
  { name: "status", label: "Status", field_type: "Select", select_options: ["Pending", "Review", "Admitted"], required: false, ferpa_sensitive: false },
  { name: "score", label: "Score", field_type: "Number", required: false, ferpa_sensitive: false },
  {
    name: "advisor",
    label: "Advisor",
    field_type: "Link",
    required: false,
    ferpa_sensitive: false,
    link_target_table: "faculty",
    target_table_id: "faculty",
    link_cardinality: "One",
    link_related_field: "advisees",
  },
];

const facultyFields: FieldSpec[] = [
  { name: "name", label: "Faculty Name", field_type: "Text", required: false, ferpa_sensitive: false },
  { name: "department", label: "Department", field_type: "Text", required: false, ferpa_sensitive: false },
  {
    name: "advisees",
    label: "Advisees",
    field_type: "Link",
    required: false,
    ferpa_sensitive: false,
    link_target_table: "admissions",
    target_table_id: "admissions",
    link_cardinality: "Many",
    link_related_field: "advisor",
  },
];

function makeWorkbookApp(overrides?: { tables?: AppTable[]; views?: any[]; version?: number }): RegisteredApp {
  const tables: AppTable[] = overrides?.tables ?? [
    {
      id: "admissions",
      name: "Admissions",
      slug: "admissions",
      primary_field: "applicant",
      fields: admissionsFields,
    },
    {
      id: "faculty",
      name: "Faculty",
      slug: "faculty",
      primary_field: "name",
      fields: facultyFields,
    },
  ];
  const views = overrides?.views ?? [
    {
      id: "11111111-1111-4111-8111-111111111111",
      table_id: "admissions",
      title: "All Admissions",
      view_type: "Grid",
      fields: admissionsFields,
    },
  ];
  return {
    slug: "grad-admissions",
    title: "Graduate Admissions",
    orgCode: "GRAD",
    department: "Graduate School",
    customDomain: "",
    verified: false,
    hermCapability: "",
    cedsDomain: "",
    status: "Published",
    updatedAt: "",
    recordsCount: 0,
    workspaceId: "ws-grad",
    collaborators: [],
    manifest: {
      slug: "grad-admissions",
      title: "Graduate Admissions",
      description: "Graduate admissions workbook",
      organization_code: "GRAD",
      department: "Graduate School",
      custom_domain_verified: false,
      tables,
      views,
      ceds_mappings: {},
      version: overrides?.version ?? 3,
    },
  } as unknown as RegisteredApp;
}

const admissionsRows = [
  { id: "adm-1", version: 1, data: { _table_id: "admissions", applicant: "Jane Doe", status: "Admitted", score: 94, advisor: "fac-1" } },
  { id: "adm-2", version: 1, data: { _table_id: "admissions", applicant: "Sam Patel", status: "Pending", score: 82, advisor: "fac-2" } },
];

const facultyRows = [
  { id: "fac-1", version: 2, data: { _table_id: "faculty", name: "Dr. Smith", department: "Physics", advisees: ["adm-1"] } },
  { id: "fac-2", version: 1, data: { _table_id: "faculty", name: "Dr. Rivera", department: "Biology", advisees: ["adm-2"] } },
];

describe("Wave B: Workbook table tabs, dynamic schema, drill-in drawer, and spreadsheet integration", () => {
  beforeEach(() => {
    setAuthToken("tok");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1a. WorkbookTableBar renders all tables, switches tabs with click & keyboard, and adds a new table via PUT 200", async () => {
    const onManifestUpdated = vi.fn();
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/apps/grad-admissions/tables/admissions/records") {
        return { body: { records: admissionsRows, upcoming_changes: [] } };
      }
      if (c.method === "GET" && c.path === "/apps/grad-admissions/tables/faculty/records") {
        return { body: { records: facultyRows, upcoming_changes: [] } };
      }
      if (c.method === "GET" && c.path === "/apps/grad-admissions/tables/fellowships/records") {
        return { body: { records: [], upcoming_changes: [] } };
      }
      if (c.method === "PUT" && c.path === "/apps/grad-admissions") {
        return { status: 200, body: { ...c.body, version: 4 } };
      }
    });

    render(
      <MultiViewWorkspace
        app={makeWorkbookApp()}
        onBack={() => {}}
        onOpenStudio={() => {}}
        onManifestUpdated={onManifestUpdated}
      />
    );

    const tablist = screen.getByRole("tablist", { name: "Workbook tables" });
    const admissionsTab = within(tablist).getByRole("tab", { name: /Admissions/i });
    const facultyTab = within(tablist).getByRole("tab", { name: /Faculty/i });

    expect(admissionsTab).toHaveAttribute("aria-selected", "true");
    expect(facultyTab).toHaveAttribute("aria-selected", "false");
    expect(await screen.findByText("Jane Doe")).toBeInTheDocument();
    expect(screen.getByTestId("workbook-table-count-admissions")).toHaveTextContent("2");
    expect(screen.getByTestId("workbook-table-links-admissions")).toBeInTheDocument();

    // Keyboard ArrowRight switches to Faculty tab
    fireEvent.keyDown(admissionsTab, { key: "ArrowRight" });
    expect(facultyTab).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("Dr. Smith")).toBeInTheDocument();

    // Click "+ Add table" and submit CreateTableModal
    fireEvent.click(screen.getByTestId("workbook-add-table-btn"));
    const dialog = await screen.findByRole("dialog");
    const nameInput = within(dialog).getByPlaceholderText(/Milestone Reviews/i);
    fireEvent.change(nameInput, { target: { value: "Fellowships" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Create Table/i }));

    await waitFor(() => expect(calls.some((c) => c.method === "PUT" && c.path === "/apps/grad-admissions")).toBe(true));
    const put = calls.find((c) => c.method === "PUT" && c.path === "/apps/grad-admissions")!;
    expect(put.body.version).toBe(3);
    expect(put.body.tables.some((t: AppTable) => t.name === "Fellowships")).toBe(true);

    expect(await screen.findByRole("tab", { name: /Fellowships/i })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("Schema updated")).toBeInTheDocument();
    expect(onManifestUpdated).toHaveBeenCalledTimes(1);
    expect(onManifestUpdated.mock.calls[0][0].version).toBe(4);
  });

  it("1b. Shows calm warning banner on HTTP 202 pending proposal without mutating live workbook tabs", async () => {
    stubServer((c) => {
      if (c.method === "GET" && c.path === "/apps/grad-admissions/tables/admissions/records") {
        return { body: { records: admissionsRows, upcoming_changes: [] } };
      }
      if (c.method === "PUT" && c.path === "/apps/grad-admissions") {
        return { status: 202, body: { status: "pending", proposal_id: "prop-42" } };
      }
    });

    render(<PublishedAppView app={makeWorkbookApp()} />);
    expect(await screen.findByText("Jane Doe")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("workbook-add-table-btn"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByPlaceholderText(/Milestone Reviews/i), { target: { value: "Disbursements" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Create Table/i }));

    expect(
      await screen.findByText("Submitted as a proposal for approval. Changes go live once approved.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /Disbursements/i })).not.toBeInTheDocument();
  });

  it("2. Clicking '+' column button adds a plain column and a two-way Link field updating both tables via PUT /apps/{slug}", async () => {
    let manifestVersion = 3;
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/apps/grad-admissions/tables/admissions/records") {
        return { body: { records: admissionsRows, upcoming_changes: [] } };
      }
      if (c.method === "PUT" && c.path === "/apps/grad-admissions") {
        manifestVersion += 1;
        return { status: 200, body: { ...c.body, version: manifestVersion } };
      }
    });

    render(<MultiViewWorkspace app={makeWorkbookApp()} onBack={() => {}} onOpenStudio={() => {}} />);
    await screen.findByText("Jane Doe");

    // Add plain column via '+' trailing header
    fireEvent.click(screen.getByTestId("grid-add-column-btn"));
    const addDrawer = await screen.findByTestId("add-field-drawer");
    fireEvent.change(within(addDrawer).getByTestId("add-field-label-input"), { target: { value: "Cohort Year" } });
    fireEvent.click(within(addDrawer).getByTestId("field-type-option-Number"));
    fireEvent.click(within(addDrawer).getByTestId("add-field-submit-btn"));

    await waitFor(() => expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1));
    const firstPut = calls.filter((c) => c.method === "PUT")[0];
    expect(firstPut.body.tables[0].fields.some((f: FieldSpec) => f.name === "cohort_year" && f.field_type === "Number")).toBe(true);
    expect(await screen.findByRole("columnheader", { name: /Cohort Year/i })).toBeInTheDocument();

    // Add two-way Link column via '+' -> Link -> LinkedFieldModal
    fireEvent.click(screen.getByTestId("grid-add-column-btn"));
    const addDrawer2 = await screen.findByTestId("add-field-drawer");
    fireEvent.click(within(addDrawer2).getByTestId("field-type-option-Link"));

    const linkModal = await screen.findByTestId("link-characteristics-modal");
    fireEvent.change(within(linkModal).getByTestId("link-field-label-input"), { target: { value: "Committee Chair" } });
    fireEvent.change(within(linkModal).getByTestId("link-target-table-select"), { target: { value: "faculty" } });
    fireEvent.click(within(linkModal).getByTestId("link-two-way-checkbox"));
    fireEvent.change(within(linkModal).getByTestId("link-mirror-field-input"), { target: { value: "Chaired Applicants" } });
    fireEvent.click(within(linkModal).getByTestId("save-linked-field-btn"));

    await waitFor(() => expect(calls.filter((c) => c.method === "PUT")).toHaveLength(2));
    const secondPut = calls.filter((c) => c.method === "PUT")[1];
    expect(secondPut.body.version).toBe(4);
    const updatedAdmissions = secondPut.body.tables.find((t: AppTable) => t.id === "admissions")!;
    const updatedFaculty = secondPut.body.tables.find((t: AppTable) => t.id === "faculty")!;
    expect(updatedAdmissions.fields.some((f: FieldSpec) => f.name === "committee_chair" && f.field_type === "Link" && f.link_related_field === "chaired_applicants")).toBe(true);
    expect(updatedFaculty.fields.some((f: FieldSpec) => f.name === "chaired_applicants" && f.field_type === "Link" && f.link_target_table === "admissions" && f.link_related_field === "committee_chair")).toBe(true);
  });

  it("3. Column header menu renames a column, deletes a column via ConfirmAction, persists view chrome, and filters by column", async () => {
    let manifestVersion = 3;
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/apps/grad-admissions/tables/admissions/records") {
        return { body: { records: admissionsRows, upcoming_changes: [] } };
      }
      if (c.method === "PUT" && c.path === "/apps/grad-admissions") {
        manifestVersion += 1;
        return { status: 200, body: { ...c.body, version: manifestVersion } };
      }
      if (c.method === "PUT" && c.path === "/apps/grad-admissions/views/11111111-1111-4111-8111-111111111111") {
        return { status: 200, body: { view: { id: "11111111-1111-4111-8111-111111111111", version: 2, config: c.body.config }, index_state: "ready" } };
      }
    });

    render(<MultiViewWorkspace app={makeWorkbookApp()} onBack={() => {}} onOpenStudio={() => {}} />);
    await screen.findByText("Jane Doe");
    expect(screen.getByText("Sam Patel")).toBeInTheDocument();

    // Filter by column from header menu
    fireEvent.click(screen.getByTestId("column-menu-btn-applicant"));
    fireEvent.click(screen.getByTestId("header-filter-applicant"));
    const filterPopover = await screen.findByTestId("filter-popover");
    const filterInput = within(filterPopover).getByPlaceholderText("Value...");
    fireEvent.change(filterInput, { target: { value: "Jane" } });
    expect(screen.getByText("Jane Doe")).toBeInTheDocument();
    expect(screen.queryByText("Sam Patel")).not.toBeInTheDocument();

    // Clear filter so both rows return
    fireEvent.click(within(filterPopover).getByRole("button", { name: "Clear All" }));
    expect(screen.getByText("Sam Patel")).toBeInTheDocument();

    // Sort Ascending persists view chrome to PUT /apps/{slug}/views/{id}
    fireEvent.click(screen.getByTestId("column-menu-btn-score"));
    fireEvent.click(screen.getByRole("button", { name: "Sort Ascending" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PUT" && c.path === "/apps/grad-admissions/views/11111111-1111-4111-8111-111111111111")).toBe(true)
    );

    // Rename column inline via header menu
    fireEvent.click(screen.getByTestId("column-menu-btn-score"));
    const renameInput = screen.getByTestId("header-rename-input-score");
    fireEvent.change(renameInput, { target: { value: "Review Score" } });
    fireEvent.click(screen.getByTestId("header-rename-save-score"));

    await waitFor(() => expect(calls.filter((c) => c.method === "PUT" && c.path === "/apps/grad-admissions")).toHaveLength(1));
    expect(await screen.findByRole("columnheader", { name: /Review Score/i })).toBeInTheDocument();

    // Delete column using inline ConfirmAction (never window.confirm)
    const confirmSpy = vi.spyOn(window, "confirm");
    fireEvent.click(screen.getByTestId("column-menu-btn-score"));
    fireEvent.click(screen.getByTestId("header-delete-column-score"));
    const confirmModal = await screen.findByTestId("delete-column-confirm");
    fireEvent.click(within(confirmModal).getByRole("button", { name: /Delete Review Score/i }));

    await waitFor(() => expect(calls.filter((c) => c.method === "PUT" && c.path === "/apps/grad-admissions")).toHaveLength(2));
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId("column-menu-btn-score")).not.toBeInTheDocument();
  });

  it("4. RecordDrillInDrawer opens from linked chip or row Open, drills A -> B with breadcrumb trail, and switches to Faculty tab", async () => {
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/apps/grad-admissions/tables/admissions/records") {
        return { body: { records: admissionsRows, upcoming_changes: [] } };
      }
      if (c.method === "GET" && c.path === "/apps/grad-admissions/tables/faculty/records") {
        return { body: { records: facultyRows, upcoming_changes: [] } };
      }
      if (c.method === "GET" && c.path === "/apps/grad-admissions/tables/faculty/records/fac-1") {
        return { body: facultyRows[0] };
      }
      if (c.method === "GET" && c.path === "/apps/grad-admissions/records/adm-1/history") {
        return { body: { entries: [], next_cursor: null } };
      }
      if (c.method === "GET" && c.path === "/apps/grad-admissions/records/fac-1/history") {
        return { body: { entries: [], next_cursor: null } };
      }
      if (c.method === "GET" && /\/hold$/.test(c.path)) {
        return { body: { held: false, marker: null, holds: [] } };
      }
    });

    render(<MultiViewWorkspace app={makeWorkbookApp()} onBack={() => {}} onOpenStudio={() => {}} />);
    await screen.findByText("Jane Doe");

    // First: clicking a linked record chip right in the grid opens RecordDrillInDrawer on Faculty record fac-1
    const advisorCell = screen.getByTestId("cell-adm-1-advisor");
    fireEvent.click(within(advisorCell).getByRole("button", { name: "fac-1" }));

    expect(await screen.findByTestId("detail-primary-title-input")).toHaveValue("Dr. Smith");
    expect(calls.some((c) => c.method === "GET" && c.path === "/apps/grad-admissions/tables/faculty/records/fac-1")).toBe(true);
    expect(screen.getByTestId("drill-switch-table-btn")).toHaveTextContent("Open in Faculty tab");

    // Close and test nested drill-in from Table A row -> Table B linked record
    fireEvent.click(screen.getByTestId("detail-close-btn"));
    await waitFor(() => expect(screen.queryByTestId("record-detail-drawer")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /open jane doe/i }));
    expect(await screen.findByTestId("detail-primary-title-input")).toHaveValue("Jane Doe");

    const linkedSection = screen.getByTestId("linked-records-advisor");
    fireEvent.click(within(linkedSection).getByRole("button", { name: /Open/i }));

    // Breadcrumb trail shows Admissions › Jane Doe -> Faculty › Dr. Smith
    const crumbs = await screen.findByTestId("drill-in-breadcrumbs");
    expect(crumbs).toHaveTextContent("Admissions › Jane Doe");
    expect(crumbs).toHaveTextContent("Faculty › Dr. Smith");

    // Jumping back via breadcrumb 0 returns to Jane Doe
    fireEvent.click(screen.getByTestId("drill-breadcrumb-0"));
    expect(await screen.findByTestId("detail-primary-title-input")).toHaveValue("Jane Doe");

    // Drill again and click "Open in Faculty tab" to switch workbook tab
    fireEvent.click(within(screen.getByTestId("linked-records-advisor")).getByRole("button", { name: /Open/i }));
    const switchBtn = await screen.findByTestId("drill-switch-table-btn");
    fireEvent.click(switchBtn);

    const facultyTab = screen.getByRole("tab", { name: /Faculty/i });
    expect(facultyTab).toHaveAttribute("aria-selected", "true");
    await waitFor(() =>
      expect(calls.some((c) => c.method === "GET" && c.path === "/apps/grad-admissions/tables/faculty/records")).toBe(true)
    );
  });

  it("5. Wires onBatchPatch (fill-down), onUndoBatch (Ctrl+Z), onInlineCreateRow, and ImportWizard end-to-end", async () => {
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/apps/grad-admissions/tables/admissions/records") {
        return { body: { records: admissionsRows, upcoming_changes: [] } };
      }
      if (c.method === "PATCH" && c.path.startsWith("/apps/grad-admissions/tables/admissions/records/")) {
        const id = c.path.split("/").pop()!;
        return { body: { id, version: (c.body.version ?? 1) + 1, data: c.body.data } };
      }
      if (c.method === "POST" && /^\/apps\/grad-admissions\/history\/[^/]+\/undo$/.test(c.path)) {
        return { body: { batch_id: "undo-batch-1", records: 1 } };
      }
      if (c.method === "POST" && c.path === "/apps/grad-admissions/tables/admissions/records") {
        return { status: 201, body: { id: "adm-3", version: 1, data: c.body.data } };
      }
    });

    render(<MultiViewWorkspace app={makeWorkbookApp()} onBack={() => {}} onOpenStudio={() => {}} />);
    await screen.findByText("Jane Doe");

    // Drag-fill status from row 1 to row 2 -> saveBatch with one UUID x-scaffoldry-batch header
    const sourceCell = screen.getByTestId("cell-adm-1-status");
    fireEvent.mouseDown(sourceCell);
    fireEvent.mouseUp(window);
    fireEvent.mouseDown(screen.getByTestId("grid-fill-handle"));
    fireEvent.mouseEnter(screen.getByTestId("cell-adm-2-status"));
    fireEvent.mouseUp(window);

    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.path).toBe("/apps/grad-admissions/tables/admissions/records/adm-2");
    expect(patch.body.data.status).toBe("Admitted");
    const batchId = patch.headers["x-scaffoldry-batch"];
    expect(batchId).toMatch(UUID_RE);

    // Ctrl+Z triggers undoBatch on that exact batchId
    fireEvent.keyDown(screen.getByTestId("cell-adm-2-status"), { key: "z", ctrlKey: true });
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.path === `/apps/grad-admissions/history/${batchId}/undo`)).toBe(true)
    );

    // Inline "+ Add row" calls onInlineCreateRow -> POST /tables/admissions/records
    fireEvent.click(screen.getByTestId("grid-inline-add-row-btn"));
    const inlineInput = screen.getByTestId("inline-add-input-applicant");
    fireEvent.change(inlineInput, { target: { value: "Alex Kim" } });
    fireEvent.keyDown(inlineInput, { key: "Enter" });

    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.path === "/apps/grad-admissions/tables/admissions/records")).toBe(true)
    );
    expect(await screen.findByText("Alex Kim")).toBeInTheDocument();

    // Workspace Import button opens ImportWizard
    fireEvent.click(screen.getByTestId("workspace-import-btn"));
    expect(await screen.findByTestId("csv-import-modal")).toBeInTheDocument();
  });

  it("6. Surfaces visible errors on failed schema saves and failed drill-in record fetches (zero swallowed errors)", async () => {
    let failGetRecord = true;
    stubServer((c) => {
      if (c.method === "GET" && c.path === "/apps/grad-admissions/tables/admissions/records") {
        return { body: { records: admissionsRows, upcoming_changes: [] } };
      }
      if (c.method === "PUT" && c.path === "/apps/grad-admissions") {
        return { status: 403, body: { error: "Only workspace owners may alter schema." } };
      }
      if (c.method === "GET" && c.path === "/apps/grad-admissions/tables/faculty/records/fac-1") {
        if (failGetRecord) {
          failGetRecord = false;
          return { status: 500, body: { error: "Database temporarily unavailable." } };
        }
        return { body: facultyRows[0] };
      }
      if (c.method === "GET" && /\/(history|hold)$/.test(c.path)) {
        return { body: { entries: [], next_cursor: null, held: false, marker: null, holds: [] } };
      }
    });

    render(<MultiViewWorkspace app={makeWorkbookApp()} onBack={() => {}} onOpenStudio={() => {}} />);
    await screen.findByText("Jane Doe");

    // Failed schema save shows visible error state
    fireEvent.click(screen.getByTestId("grid-add-column-btn"));
    const drawer = await screen.findByTestId("add-field-drawer");
    fireEvent.change(within(drawer).getByTestId("add-field-label-input"), { target: { value: "Blocked Col" } });
    fireEvent.click(within(drawer).getByTestId("add-field-submit-btn"));
    expect(await screen.findByTestId("schema-error-banner")).toBeInTheDocument();

    // Failed drill-in fetch shows ErrorState with Retry, then succeeds on Retry
    const advisorCell = screen.getByTestId("cell-adm-1-advisor");
    fireEvent.click(within(advisorCell).getByRole("button", { name: "fac-1" }));
    const errorModal = await screen.findByTestId("record-drill-in-error");
    expect(within(errorModal).getByRole("alert")).toBeInTheDocument();

    fireEvent.click(within(errorModal).getByRole("button", { name: /Retry|Try again/i }));
    expect(await screen.findByTestId("detail-primary-title-input")).toHaveValue("Dr. Smith");
  });

  it("7. Supports Insert column left, DerivedFieldModal (Lookup), and PublishedAppView manifest sync", async () => {
    let manifestVersion = 3;
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/apps/grad-admissions/tables/admissions/records") {
        return { body: { records: admissionsRows, upcoming_changes: [] } };
      }
      if (c.method === "PUT" && c.path === "/apps/grad-admissions") {
        manifestVersion += 1;
        return { status: 200, body: { ...c.body, version: manifestVersion } };
      }
    });

    render(<PublishedAppView app={makeWorkbookApp()} />);
    await screen.findByText("Jane Doe");

    // Insert column left of "status" (index 1)
    fireEvent.click(screen.getByTestId("column-menu-btn-status"));
    fireEvent.click(screen.getByTestId("header-insert-left-status"));
    const addDrawer = await screen.findByTestId("add-field-drawer");
    fireEvent.click(within(addDrawer).getByTestId("field-type-option-Lookup"));

    const derivedModal = await screen.findByTestId("derived-field-modal");
    fireEvent.change(within(derivedModal).getByTestId("derived-field-label-input"), { target: { value: "Advisor Dept" } });
    fireEvent.change(within(derivedModal).getByTestId("derived-target-field-select"), { target: { value: "department" } });
    fireEvent.click(within(derivedModal).getByTestId("save-derived-field-btn"));

    await waitFor(() => expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1));
    const put = calls.find((c) => c.method === "PUT")!;
    const fieldNames = put.body.tables[0].fields.map((f: FieldSpec) => f.name);
    // Inserted at index 1 (immediately left of "status")
    expect(fieldNames).toEqual(["applicant", "advisor_dept", "status", "score", "advisor"]);
    expect(await screen.findByRole("columnheader", { name: /Advisor Dept/i })).toBeInTheDocument();
  });
});
