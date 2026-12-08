import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { DataGrid } from "../DataGrid";
import { DataShapingToolbar } from "../DataShapingToolbar";
import { DatasetExplorer } from "../DatasetExplorer";
import { RecordDetailDrawer } from "../RecordDetailDrawer";
import { NewRecordDrawer } from "../NewRecordDrawer";
import { StandaloneIntakeForm } from "../StandaloneIntakeForm";
import { setAuthToken } from "../api";
import type { AppTable, RegisteredApp } from "../types";

const sampleTable: AppTable = {
  id: "tbl_grants",
  name: "Grants",
  slug: "grants",
  primary_field: "title",
  fields: [
    { name: "title", label: "Title", field_type: "Text", required: true },
    { name: "amount", label: "Amount", field_type: "Currency" },
  ],
  records: [
    { id: "rec-1", title: "Lab Equipment", amount: 12000 },
  ],
};

const sampleApp: RegisteredApp = {
  id: "app-1",
  slug: "grants-app",
  title: "Grants Portal",
  department: "Research",
  orgCode: "UNI",
  manifest: {
    version: "1.0",
    tables: [sampleTable],
    views: [{ id: "v1", name: "All", table_id: "tbl_grants", fields: sampleTable.fields }],
  },
} as unknown as RegisteredApp;

describe("M3 workspace, grid, catalog, and side-sheet polish", () => {
  beforeEach(() => setAuthToken("tok"));

  it("renders DataGrid with M3 tonal header and surface container", () => {
    const { container } = render(
      <DataGrid
        fields={sampleTable.fields}
        records={sampleTable.records ?? []}
        onPatch={vi.fn()}
      />
    );
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain("--md-sys-color-surface-container-lowest");
    const headerRow = container.querySelector("thead tr");
    expect(headerRow?.className).toContain("--md-sys-color-surface-container-low");
  });

  it("renders DataShapingToolbar with pill filter/sort chips and M3 primary Add Record button", () => {
    render(
      <DataShapingToolbar
        activeTable={sampleTable}
        compoundFilter={{
          conjunction: "AND",
          clauses: [{ id: "c1", field_name: "title", operator: "contains", value: "Lab" }],
        }}
        setCompoundFilter={vi.fn()}
        isFilterPopoverOpen={false}
        setIsFilterPopoverOpen={vi.fn()}
        handleUpdateFilterClause={vi.fn()}
        handleRemoveFilterClause={vi.fn()}
        handleAddFilterClause={vi.fn()}
        sortRules={[{ id: "s1", field_name: "title", direction: "asc" }]}
        setSortRules={vi.fn()}
        isSortPopoverOpen={false}
        setIsSortPopoverOpen={vi.fn()}
        handleUpdateSortRule={vi.fn()}
        handleRemoveSortRule={vi.fn()}
        handleAddSortRule={vi.fn()}
        groupByField={null}
        setGroupByField={vi.fn()}
        rowDensity="medium"
        setRowDensity={vi.fn()}
        tableSearchFilter=""
        setTableSearchFilter={vi.fn()}
        onExportCsv={vi.fn()}
        onAddRow={vi.fn()}
      />
    );
    const filterBtn = screen.getByTestId("toolbar-filter-btn");
    const sortBtn = screen.getByTestId("toolbar-sort-btn");
    const addBtn = screen.getByTestId("toolbar-add-record-btn");
    expect(filterBtn.className).toContain("rounded-full");
    expect(filterBtn.className).toContain("--md-sys-color-secondary-container");
    expect(sortBtn.className).toContain("rounded-full");
    expect(sortBtn.className).toContain("--md-sys-color-secondary-container");
    expect(addBtn.className).toContain("m3-btn-filled");
  });

  it("renders DatasetExplorer with pill search, facet chips, and M3 filled Request access CTA", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({
        total: 2,
        datasets: [
          {
            id: "ds-1",
            name: "Course Catalog",
            description: "Published courses",
            department: "Registrar",
            organization: "Uni",
            sensitivity_level: "Public",
            record_count: 100,
            fields: [{ name: "code", label: "Code", field_type: "Text" }],
          },
          {
            id: "ds-2",
            name: "Campus Spaces",
            description: "Room inventory",
            department: "Facilities",
            organization: "Uni",
            sensitivity_level: "Public",
            record_count: 50,
            fields: [{ name: "room", label: "Room", field_type: "Text" }],
          },
        ],
      }),
    }) as unknown as typeof fetch;

    render(<DatasetExplorer />);
    const searchInput = await screen.findByLabelText("Search the catalog");
    expect(searchInput.className).toContain("rounded-full");
    expect(searchInput.className).toContain("--md-sys-color-surface-container-high");

    const requestBtn = screen.getByRole("button", { name: "Request access" });
    expect(requestBtn.className).toContain("m3-btn-filled");

    // Department facet chip filters sidebar list
    const facetBar = screen.getByLabelText("Department filter chips");
    expect(facetBar).toBeTruthy();
    expect(screen.getByText("Catalog (2)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Facilities" }));
    expect(screen.getByText("Catalog (1)")).toBeTruthy();
  });

  it("renders RecordDetailDrawer, NewRecordDrawer, and StandaloneIntakeForm with M3 tonal cards and pill buttons", () => {
    const { unmount } = render(
      <RecordDetailDrawer
        selectedRecordId="rec-1"
        onClose={vi.fn()}
        activeTable={sampleTable}
        tables={[sampleTable]}
        setTables={vi.fn()}
        onUpdateRecordField={vi.fn()}
        onDuplicateRecord={vi.fn()}
        onDeleteRecord={vi.fn()}
      />
    );
    const drawer = screen.getByTestId("record-detail-drawer");
    expect(drawer.className).toContain("--md-sys-color-scrim");
    const tagsSection = screen.getByTestId("record-tags-section");
    expect(tagsSection.className).toContain("rounded-2xl");
    expect(tagsSection.className).toContain("--md-sys-color-surface-container-low");
    unmount();

    const { unmount: unmountNew } = render(
      <NewRecordDrawer
        open
        onClose={vi.fn()}
        fields={sampleTable.fields}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
      />
    );
    const saveBtn = screen.getByRole("button", { name: "Save record" });
    expect(saveBtn.className).toContain("m3-btn-filled");
    unmountNew();

    render(<StandaloneIntakeForm app={sampleApp} />);
    const submitBtn = screen.getByTestId("submit-intake-form-btn");
    expect(submitBtn.className).toContain("m3-btn-filled");
  });
});
