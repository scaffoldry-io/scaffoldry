import "@testing-library/jest-dom";
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { AddFieldDrawer } from "../AddFieldDrawer";
import { LinkedFieldModal } from "../LinkedFieldModal";
import { DerivedFieldModal } from "../DerivedFieldModal";
import { apiClient } from "../api";
import type { AppTable, FieldSpec, PublishedDataset } from "../types";

const grantsTable: AppTable = {
  id: "tbl-grants",
  name: "Grants",
  slug: "grants",
  primary_field: "title",
  fields: [
    { name: "title", label: "Grant Title", field_type: "Text", required: true, ferpa_sensitive: false },
    { name: "budget", label: "Budget", field_type: "Currency", required: true, ferpa_sensitive: false, currency_symbol: "$" },
    { name: "spent", label: "Spent", field_type: "Number", required: false, ferpa_sensitive: false },
    {
      name: "faculty",
      label: "Faculty",
      field_type: "Link",
      required: false,
      ferpa_sensitive: false,
      link_target_table: "tbl-faculty",
      target_table_id: "tbl-faculty",
      link_cardinality: "Many",
      link_related_field: "grants",
    },
    {
      name: "allocations",
      label: "Allocations",
      field_type: "Link",
      required: false,
      ferpa_sensitive: false,
      link_target_table: "tbl-allocations",
      target_table_id: "tbl-allocations",
      link_cardinality: "Many",
    },
    {
      name: "program_ref",
      label: "Program Catalog",
      field_type: "Link",
      required: false,
      ferpa_sensitive: false,
      link_target_app: "registrar-programs",
      link_target_table: "programs",
      target_table_id: "programs",
      link_cardinality: "One",
    },
  ],
  records: [{ id: "g1", title: "Quantum Optics", budget: 500000, spent: 120000 }],
};

const facultyTable: AppTable = {
  id: "tbl-faculty",
  name: "Faculty",
  slug: "faculty",
  primary_field: "name",
  fields: [
    { name: "name", label: "Faculty Name", field_type: "Text", required: true, ferpa_sensitive: false },
    { name: "email", label: "Email", field_type: "Email", required: true, ferpa_sensitive: false },
    { name: "department", label: "Department", field_type: "Text", required: false, ferpa_sensitive: false },
  ],
  records: [],
};

const allocationsTable: AppTable = {
  id: "tbl-allocations",
  name: "Allocations",
  slug: "allocations",
  primary_field: "quarter",
  fields: [
    { name: "quarter", label: "Quarter", field_type: "Text", required: true, ferpa_sensitive: false },
    { name: "amount", label: "Amount", field_type: "Currency", required: true, ferpa_sensitive: false },
  ],
  records: [],
};

const sampleTables: AppTable[] = [grantsTable, facultyTable, allocationsTable];

const sampleDatasets: (PublishedDataset & { app_slug?: string; table_id?: string })[] = [
  {
    id: "ds-registrar-programs",
    app_slug: "registrar-programs",
    table_id: "programs",
    name: "Academic Programs",
    description: "Official university degree and certificate catalog.",
    department: "Registrar",
    organization: "Academic Affairs",
    sensitivity_level: "internal",
    record_count: 142,
    published_at: "2026-09-01T00:00:00Z",
    fields: [
      { name: "code", label: "Program Code", field_type: "Text", required: true, ferpa_sensitive: false },
      { name: "title", label: "Program Title", field_type: "Text", required: true, ferpa_sensitive: false },
    ],
  },
];

describe("Wave A: AddFieldDrawer categorized M3 field creator", () => {
  it("renders all field categories including Unit, MultiSelect, Rating, Link, Lookup, Rollup, Count, and Formula", () => {
    render(
      <AddFieldDrawer
        open
        onClose={vi.fn()}
        existingNames={["title"]}
        onAdd={vi.fn()}
        onPickLink={vi.fn()}
        onPickDerived={vi.fn()}
        hasLinkFields={false}
      />
    );

    expect(screen.getByText("Text & Numbers")).toBeInTheDocument();
    expect(screen.getByText("Choice, People & Dates")).toBeInTheDocument();
    expect(screen.getByText("Relationships & Rollups")).toBeInTheDocument();
    expect(screen.getByText("Computed")).toBeInTheDocument();

    for (const fieldType of ["Unit", "MultiSelect", "Rating", "Link", "Lookup", "Rollup", "Count", "Formula"]) {
      expect(screen.getByTestId(`field-type-option-${fieldType}`)).toBeInTheDocument();
    }

    // Helpful hint when table has no Link fields yet
    expect(screen.getByTestId("add-field-link-hint")).toHaveTextContent(/Link field/i);
  });

  it("creates Select and MultiSelect options as { id, label, color }[] with Required and FERPA toggles", () => {
    const onAdd = vi.fn();
    const onClose = vi.fn();

    render(
      <AddFieldDrawer
        open
        onClose={onClose}
        existingNames={["title"]}
        onAdd={onAdd}
        onAddLinked={vi.fn()}
      />
    );

    fireEvent.change(screen.getByTestId("add-field-label-input"), { target: { value: "Review Tags" } });
    fireEvent.click(screen.getByTestId("field-type-option-MultiSelect"));
    fireEvent.change(screen.getByTestId("add-field-choices-input"), {
      target: { value: "Quantum, Optics, Quantum, Priority" },
    });
    fireEvent.click(screen.getByTestId("add-field-required-checkbox"));
    fireEvent.click(screen.getByTestId("add-field-sensitive-checkbox"));
    fireEvent.submit(screen.getByTestId("add-field-form"));

    expect(onAdd).toHaveBeenCalledTimes(1);
    const created: FieldSpec = onAdd.mock.calls[0][0];
    expect(created.name).toBe("review_tags");
    expect(created.label).toBe("Review Tags");
    expect(created.field_type).toBe("MultiSelect");
    expect(created.required).toBe(true);
    expect(created.ferpa_sensitive).toBe(true);
    expect(created.select_options).toHaveLength(3);
    expect(created.select_options?.[0]).toEqual(
      expect.objectContaining({ id: "Quantum", label: "Quantum", color: expect.any(String) })
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("creates Currency with symbol and default value, and Unit with hierarchy", () => {
    const onAdd = vi.fn();

    const { rerender } = render(
      <AddFieldDrawer
        open
        onClose={vi.fn()}
        existingNames={[]}
        onAdd={onAdd}
        onAddLinked={vi.fn()}
      />
    );

    fireEvent.change(screen.getByTestId("add-field-label-input"), { target: { value: "Award Amount" } });
    fireEvent.click(screen.getByTestId("field-type-option-Currency"));
    fireEvent.change(screen.getByTestId("add-field-currency-symbol-input"), { target: { value: "EUR" } });
    fireEvent.change(screen.getByTestId("add-field-default-input"), { target: { value: "5000" } });
    fireEvent.submit(screen.getByTestId("add-field-form"));

    expect(onAdd).toHaveBeenLastCalledWith(
      expect.objectContaining({
        name: "award_amount",
        field_type: "Currency",
        currency_symbol: "EUR",
        default: 5000,
        default_value: 5000,
      })
    );

    rerender(
      <AddFieldDrawer
        open
        onClose={vi.fn()}
        existingNames={["award_amount"]}
        onAdd={onAdd}
        onAddLinked={vi.fn()}
      />
    );

    fireEvent.change(screen.getByTestId("add-field-label-input"), { target: { value: "Home Department" } });
    fireEvent.click(screen.getByTestId("field-type-option-Unit"));
    fireEvent.change(screen.getByTestId("add-field-unit-hierarchy-input"), { target: { value: "academic" } });
    fireEvent.submit(screen.getByTestId("add-field-form"));

    expect(onAdd).toHaveBeenLastCalledWith(
      expect.objectContaining({
        name: "home_department",
        field_type: "Unit",
        hierarchy: "academic",
      })
    );
  });

  it("delegates Link picks to onPickLink and derived picks to onPickDerived", () => {
    const onPickLink = vi.fn();
    const onPickDerived = vi.fn();
    const onClose = vi.fn();

    render(
      <AddFieldDrawer
        open
        onClose={onClose}
        existingNames={[]}
        onAdd={vi.fn()}
        onPickLink={onPickLink}
        onPickDerived={onPickDerived}
        hasLinkFields
      />
    );

    fireEvent.click(screen.getByTestId("field-type-option-Link"));
    expect(onPickLink).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("field-type-option-Lookup"));
    expect(onPickDerived).toHaveBeenCalledWith("Lookup");

    fireEvent.click(screen.getByTestId("field-type-option-Rollup"));
    expect(onPickDerived).toHaveBeenCalledWith("Rollup");

    fireEvent.click(screen.getByTestId("field-type-option-Count"));
    expect(onPickDerived).toHaveBeenCalledWith("Count");

    fireEvent.click(screen.getByTestId("field-type-option-Formula"));
    expect(onPickDerived).toHaveBeenCalledWith("Formula");
  });
});

describe("Wave A: LinkedFieldModal first-class two-way Link fields & synced datasets", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("creates a real field_type: 'Link' with link_target_table, link_cardinality, and optional two-way mirror field", () => {
    const onSave = vi.fn();
    const onClose = vi.fn();

    render(
      <LinkedFieldModal
        isOpen
        onClose={onClose}
        tables={sampleTables}
        activeTableId="tbl-grants"
        onSave={onSave}
      />
    );

    fireEvent.change(screen.getByTestId("link-field-label-input"), { target: { value: "Faculty Leads" } });
    fireEvent.change(screen.getByTestId("link-target-table-select"), { target: { value: "tbl-faculty" } });
    fireEvent.click(screen.getByTestId("link-cardinality-multiple"));

    // Enable two-way mirror
    const twoWayToggle = screen.getByTestId("link-two-way-checkbox");
    fireEvent.click(twoWayToggle);
    fireEvent.change(screen.getByTestId("link-mirror-field-input"), { target: { value: "Grants" } });

    // Live plain-English preview card updates reactively
    const preview = screen.getByTestId("link-relationship-preview");
    expect(preview).toHaveTextContent(/Each row in Grants can link to many rows in Faculty/i);
    expect(preview).toHaveTextContent(/two-way mirror: Grants on Faculty/i);

    fireEvent.click(screen.getByTestId("save-linked-field-btn"));

    expect(onSave).toHaveBeenCalledTimes(1);
    const [savedField, mirror] = onSave.mock.calls[0];
    expect(savedField.field_type).toBe("Link");
    expect(savedField.link_target_table).toBe("tbl-faculty");
    expect(savedField.link_target_app).toBeUndefined();
    expect(savedField.link_cardinality).toBe("Many");
    expect(savedField.link_related_field).toBe("grants");
    expect(savedField.target_display_field).toBe("name");

    expect(mirror).toBeDefined();
    expect(mirror.targetTableId).toBe("tbl-faculty");
    expect(mirror.field.field_type).toBe("Link");
    expect(mirror.field.name).toBe("grants");
    expect(mirror.field.link_target_table).toBe("tbl-grants");
    expect(mirror.field.link_related_field).toBe(savedField.name);
    expect(onClose).toHaveBeenCalled();
  });

  it("switches to Synced institutional dataset mode, fetches datasets via apiClient.listDatasets, and emits link_target_app + link_target_table", async () => {
    const listSpy = vi.spyOn(apiClient, "listDatasets").mockResolvedValue(sampleDatasets);
    const onSave = vi.fn();

    render(
      <LinkedFieldModal
        isOpen
        onClose={vi.fn()}
        tables={sampleTables}
        activeTableId="tbl-grants"
        onSave={onSave}
      />
    );

    fireEvent.click(screen.getByTestId("link-source-dataset-btn"));

    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("link-target-dataset-select")).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("link-field-label-input"), { target: { value: "Degree Program" } });
    fireEvent.change(screen.getByTestId("link-target-dataset-select"), { target: { value: "ds-registrar-programs" } });
    fireEvent.click(screen.getByTestId("link-cardinality-single"));

    // Two-way mirror is not offered for read-only synced datasets
    expect(screen.queryByTestId("link-two-way-checkbox")).not.toBeInTheDocument();
    expect(screen.getByTestId("link-relationship-preview")).toHaveTextContent(/Academic Programs/i);

    fireEvent.click(screen.getByTestId("save-linked-field-btn"));

    expect(onSave).toHaveBeenCalledTimes(1);
    const [savedField, mirror] = onSave.mock.calls[0];
    expect(savedField.field_type).toBe("Link");
    expect(savedField.link_target_app).toBe("registrar-programs");
    expect(savedField.link_target_table).toBe("programs");
    expect(savedField.link_cardinality).toBe("One");
    expect(savedField.link_related_field).toBeUndefined();
    expect(mirror).toBeUndefined();
  });

  it("shows an accessible error state without swallowing errors when listDatasets fails", async () => {
    vi.spyOn(apiClient, "listDatasets").mockRejectedValue(new Error("Catalog service offline"));

    render(
      <LinkedFieldModal
        isOpen
        onClose={vi.fn()}
        tables={sampleTables}
        activeTableId="tbl-grants"
        onSave={vi.fn()}
      />
    );

    fireEvent.click(screen.getByTestId("link-source-dataset-btn"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Catalog service offline/i);
  });
});

describe("Wave A: DerivedFieldModal (Lookup, Rollup, Count, Formula)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("builds a Lookup FieldSpec matching exact Rust manifest keys (computed_via + target_display_field)", () => {
    const onSave = vi.fn();

    render(
      <DerivedFieldModal
        open
        onClose={vi.fn()}
        activeTable={grantsTable}
        tables={sampleTables}
        appSlug="physics-grants"
        initialKind="Lookup"
        onSave={onSave}
      />
    );

    fireEvent.change(screen.getByTestId("derived-field-label-input"), { target: { value: "Faculty Email" } });
    fireEvent.change(screen.getByTestId("derived-link-field-select"), { target: { value: "faculty" } });
    fireEvent.change(screen.getByTestId("derived-target-field-select"), { target: { value: "email" } });
    fireEvent.click(screen.getByTestId("save-derived-field-btn"));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "faculty_email",
        label: "Faculty Email",
        field_type: "Lookup",
        computed_via: "faculty",
        linked_field: "faculty",
        target_table_id: "tbl-faculty",
        target_display_field: "email",
      })
    );
  });

  it("builds a Rollup (sum) FieldSpec matching exact Rust manifest keys", () => {
    const onSave = vi.fn();

    render(
      <DerivedFieldModal
        open
        onClose={vi.fn()}
        activeTable={grantsTable}
        tables={sampleTables}
        appSlug="physics-grants"
        initialKind="Rollup"
        onSave={onSave}
      />
    );

    fireEvent.change(screen.getByTestId("derived-field-label-input"), { target: { value: "Total Allocated" } });
    fireEvent.change(screen.getByTestId("derived-link-field-select"), { target: { value: "allocations" } });
    fireEvent.change(screen.getByTestId("derived-target-field-select"), { target: { value: "amount" } });
    fireEvent.change(screen.getByTestId("derived-rollup-function-select"), { target: { value: "sum" } });
    fireEvent.click(screen.getByTestId("save-derived-field-btn"));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "total_allocated",
        label: "Total Allocated",
        field_type: "Rollup",
        computed_via: "allocations",
        target_table_id: "tbl-allocations",
        target_display_field: "amount",
        rollup_function: "sum",
      })
    );
  });

  it("builds a Count FieldSpec matching exact Rust manifest keys", () => {
    const onSave = vi.fn();

    render(
      <DerivedFieldModal
        open
        onClose={vi.fn()}
        activeTable={grantsTable}
        tables={sampleTables}
        appSlug="physics-grants"
        initialKind="Count"
        onSave={onSave}
      />
    );

    fireEvent.change(screen.getByTestId("derived-field-label-input"), { target: { value: "Allocation Count" } });
    fireEvent.change(screen.getByTestId("derived-link-field-select"), { target: { value: "allocations" } });
    fireEvent.click(screen.getByTestId("save-derived-field-btn"));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "allocation_count",
        label: "Allocation Count",
        field_type: "Count",
        computed_via: "allocations",
        target_table_id: "tbl-allocations",
      })
    );
  });

  it("builds a Formula FieldSpec with clickable column tokens and previews valid and invalid results via POST /api/v1/formula/preview", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            valid: true,
            result: 380000,
            problems: [],
            error: null,
            error_pos: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            valid: false,
            result: null,
            problems: [{ message: "Expected closing parenthesis ')'", position: 11 }],
            error: "Expected closing parenthesis ')'",
            error_pos: 11,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    const onSave = vi.fn();

    render(
      <DerivedFieldModal
        open
        onClose={vi.fn()}
        activeTable={grantsTable}
        tables={sampleTables}
        appSlug="physics-grants"
        initialKind="Formula"
        onSave={onSave}
      />
    );

    fireEvent.change(screen.getByTestId("derived-field-label-input"), { target: { value: "Remaining Budget" } });

    // Click column token chips to insert {budget} and {spent}
    fireEvent.click(screen.getByTestId("formula-token-budget"));
    const exprInput = screen.getByTestId("derived-formula-input") as HTMLTextAreaElement;
    expect(exprInput.value).toContain("{budget}");

    fireEvent.change(exprInput, { target: { value: "{budget} - {spent}" } });
    fireEvent.click(screen.getByTestId("test-formula-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("derived-formula-preview-valid")).toHaveTextContent("380000");
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/formula/preview",
      expect.objectContaining({
        method: "POST",
        body: expect.stringContaining('"expression":"{budget} - {spent}"'),
      })
    );

    // Save the valid formula
    fireEvent.click(screen.getByTestId("save-derived-field-btn"));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "remaining_budget",
        label: "Remaining Budget",
        field_type: "Formula",
        formula_expression: "{budget} - {spent}",
      })
    );

    // Now test an invalid expression and verify error message + position
    fireEvent.change(exprInput, { target: { value: "{budget} * (" } });
    fireEvent.click(screen.getByTestId("test-formula-btn"));

    const errorCard = await screen.findByTestId("derived-formula-preview-error");
    expect(errorCard).toHaveTextContent(/Expected closing parenthesis/i);
    expect(errorCard).toHaveTextContent(/position 11/i);
    expect(screen.getByTestId("derived-formula-error-caret")).toHaveTextContent("^");
  });

  it("blocks Rollup on synced dataset links, shows empty link state, and surfaces formula preview network errors", async () => {
    const onCreateLink = vi.fn();
    const tableWithoutLinks: AppTable = {
      id: "tbl-notes",
      name: "Notes",
      slug: "notes",
      fields: [{ name: "body", label: "Body", field_type: "Text", required: true, ferpa_sensitive: false }],
    };

    const { rerender } = render(
      <DerivedFieldModal
        open
        onClose={vi.fn()}
        activeTable={tableWithoutLinks}
        tables={[tableWithoutLinks]}
        appSlug="physics-grants"
        initialKind="Lookup"
        onSave={vi.fn()}
        onCreateLinkField={onCreateLink}
      />
    );

    expect(screen.getByTestId("save-derived-field-btn")).toBeDisabled();
    fireEvent.click(screen.getByTestId("derived-create-link-btn"));
    expect(onCreateLink).toHaveBeenCalledTimes(1);

    // Selecting a synced dataset link for Rollup warns and disables save
    rerender(
      <DerivedFieldModal
        open
        onClose={vi.fn()}
        activeTable={grantsTable}
        tables={sampleTables}
        appSlug="physics-grants"
        initialKind="Rollup"
        onSave={vi.fn()}
      />
    );

    fireEvent.change(screen.getByTestId("derived-link-field-select"), { target: { value: "program_ref" } });
    expect(screen.getByText(/Only Lookup can read a synced dataset link/i)).toBeInTheDocument();
    expect(screen.getByTestId("save-derived-field-btn")).toBeDisabled();

    // Formula preview network failure is shown in an alert, never swallowed
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Preview service unavailable")));
    fireEvent.click(screen.getByTestId("derived-kind-Formula"));
    fireEvent.change(screen.getByTestId("derived-formula-input"), { target: { value: "{budget} * 2" } });
    fireEvent.click(screen.getByTestId("test-formula-btn"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Preview service unavailable/i);
  });

  it("supports inline Lookup creation inside AddFieldDrawer when onPickDerived is omitted", () => {
    const onAdd = vi.fn();
    render(
      <AddFieldDrawer
        open
        onClose={vi.fn()}
        existingNames={["title", "faculty"]}
        onAdd={onAdd}
        availableLinkFields={grantsTable.fields.filter((f) => f.field_type === "Link")}
        tables={sampleTables}
      />
    );

    fireEvent.change(screen.getByTestId("add-field-label-input"), { target: { value: "Faculty Dept" } });
    fireEvent.click(screen.getByTestId("field-type-option-Lookup"));
    fireEvent.change(screen.getByTestId("add-field-inline-link-select"), { target: { value: "faculty" } });
    fireEvent.change(screen.getByTestId("add-field-inline-target-select"), { target: { value: "department" } });
    fireEvent.submit(screen.getByTestId("add-field-form"));

    expect(onAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "faculty_dept",
        field_type: "Lookup",
        computed_via: "faculty",
        target_table_id: "tbl-faculty",
        target_display_field: "department",
      })
    );
  });
});
