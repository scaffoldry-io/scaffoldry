import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { AppTable, FieldSpec } from "../types";
import {
  validateCellValue,
  validateTableRecords,
  buildAutoPopulatedDefaults,
  computeLiveAutoPopulatedFields,
  rankNearestUnits,
  previewServerFormula,
  cellIssueKey,
  type OrgUnitOption,
} from "../gridValidation";
import { UnitPicker } from "../UnitPicker";
import { DataGrid } from "../DataGrid";
import { NewRecordDrawer } from "../NewRecordDrawer";
import { setAuthToken } from "../api";

const orgUnits: OrgUnitOption[] = [
  {
    id: "u-root",
    parent_id: null,
    name: "State University",
    code: "UNI",
    org_type: "Institution",
    hierarchy_key: "academic",
  },
  {
    id: "u-sci",
    parent_id: "u-root",
    name: "College of Science",
    code: "COS",
    org_type: "College",
    hierarchy_key: "academic",
  },
  {
    id: "u-phys",
    parent_id: "u-sci",
    name: "Physics",
    code: "PHYS",
    org_type: "Department",
    hierarchy_key: "academic",
  },
  {
    id: "u-chem",
    parent_id: "u-sci",
    name: "Chemistry",
    code: "CHEM",
    org_type: "Department",
    hierarchy_key: "academic",
  },
  {
    id: "u-physio",
    parent_id: "u-sci",
    name: "Physiology",
    code: "PHYSIO",
    org_type: "Department",
    hierarchy_key: "academic",
  },
  {
    id: "u-bio",
    parent_id: "u-sci",
    name: "Biology",
    code: "BIO",
    org_type: "Department",
    hierarchy_key: "academic",
  },
  {
    id: "u-fin",
    parent_id: null,
    name: "Central Finance",
    code: "FIN",
    org_type: "Institution",
    hierarchy_key: "finance",
  },
];

describe("1. validateCellValue — critical data validation & Levenshtein unit suggestions", () => {
  it("flags blank required fields and allows optional blank fields", () => {
    const reqText: FieldSpec = {
      name: "title",
      label: "Title",
      field_type: "Text",
      required: true,
      ferpa_sensitive: false,
    };
    const optText: FieldSpec = { ...reqText, required: false };

    expect(validateCellValue(reqText, "")?.code).toBe("required");
    expect(validateCellValue(reqText, "   ")?.code).toBe("required");
    expect(validateCellValue(reqText, null)?.code).toBe("required");
    expect(validateCellValue(reqText, "Grant A")).toBeNull();
    expect(validateCellValue(optText, "")).toBeNull();
  });

  it("validates Email, Url, Number/Currency/Percent min & max, Date, pattern, and Select/MultiSelect options", () => {
    const emailField: FieldSpec = {
      name: "contact_email",
      label: "Contact Email",
      field_type: "Email",
      required: false,
      ferpa_sensitive: false,
    };
    expect(validateCellValue(emailField, "not-an-email")?.code).toBe("email");
    expect(validateCellValue(emailField, "ada@university.edu")).toBeNull();

    const urlField: FieldSpec = {
      name: "homepage",
      label: "Homepage",
      field_type: "Url",
      required: false,
      ferpa_sensitive: false,
    };
    expect(validateCellValue(urlField, "ftp://example.edu")?.code).toBe("url");
    expect(validateCellValue(urlField, "example.edu")?.code).toBe("url");
    expect(validateCellValue(urlField, "https://science.example.edu/labs")).toBeNull();

    const budgetField: FieldSpec = {
      name: "budget",
      label: "Budget",
      field_type: "Currency",
      required: false,
      ferpa_sensitive: false,
      min: 100,
      max: 50000,
    };
    expect(validateCellValue(budgetField, "abc")?.code).toBe("number");
    expect(validateCellValue(budgetField, 50)?.code).toBe("min");
    expect(validateCellValue(budgetField, 75000)?.code).toBe("max");
    expect(validateCellValue(budgetField, 1500)).toBeNull();

    const dateField: FieldSpec = {
      name: "due_date",
      label: "Due Date",
      field_type: "Date",
      required: false,
      ferpa_sensitive: false,
    };
    expect(validateCellValue(dateField, "2026-02-31")?.code).toBe("date");
    expect(validateCellValue(dateField, "not-a-date")?.code).toBe("date");
    expect(validateCellValue(dateField, "2026-06-15")).toBeNull();

    const selectField: FieldSpec = {
      name: "status",
      label: "Status",
      field_type: "Select",
      required: false,
      ferpa_sensitive: false,
      select_options: [
        { id: "draft", label: "Draft" },
        { id: "approved", label: "Approved" },
      ],
    };
    expect(validateCellValue(selectField, "archived")?.code).toBe("select");
    expect(validateCellValue(selectField, "draft")).toBeNull();
    expect(validateCellValue(selectField, "Approved")).toBeNull();

    const codeField: FieldSpec = {
      name: "grant_code",
      label: "Grant Code",
      field_type: "Text",
      required: false,
      ferpa_sensitive: false,
      pattern: "^GR-[0-9]{4}$",
    };
    expect(validateCellValue(codeField, "BAD-12")?.code).toBe("pattern");
    expect(validateCellValue(codeField, "GR-2026")).toBeNull();
  });

  it("ranks nearest units by Levenshtein distance matching server rules and suggests Physics (PHYS) for 'Physic'", () => {
    const unitField: FieldSpec = {
      name: "dept_unit",
      label: "Department Unit",
      field_type: "Unit",
      hierarchy: "academic",
      required: false,
      ferpa_sensitive: false,
    };

    const issue = validateCellValue(unitField, "Physic", { orgUnits });
    expect(issue).not.toBeNull();
    expect(issue?.code).toBe("unit_unknown");
    expect(issue?.message).toContain("'Physic' is not on the governed list.");
    expect(issue?.message).toContain("Physics (PHYS)");
    expect(issue?.suggestions?.length).toBeLessThanOrEqual(3);
    expect(issue?.suggestions?.[0]).toMatchObject({ id: "u-phys", name: "Physics", code: "PHYS" });

    // Hierarchy scoping excludes finance units when academic hierarchy is specified
    const academicNear = rankNearestUnits("FIN", orgUnits, "academic");
    expect(academicNear.some((u) => u.id === "u-fin")).toBe(false);

    // Valid unit id passes
    expect(validateCellValue(unitField, "u-phys", { orgUnits })).toBeNull();
    // Wrong hierarchy unit id fails
    expect(validateCellValue(unitField, "u-fin", { orgUnits })?.code).toBe("unit_unknown");
  });
});

describe("2. validateTableRecords — duplicate declared business keys & cell aggregation", () => {
  it("detects duplicate declared business keys with case_fold: true and aggregates cell issues", () => {
    const table: AppTable = {
      id: "tbl-courses",
      name: "Courses",
      slug: "courses",
      key: { fields: ["course_code"], case_fold: true },
      unit_field: "unit_id",
      unit_required: true,
      fields: [
        { name: "course_code", label: "Course Code", field_type: "Text", required: true, ferpa_sensitive: false },
        { name: "lead_email", label: "Lead Email", field_type: "Email", required: false, ferpa_sensitive: false },
        { name: "unit_id", label: "Unit", field_type: "Unit", hierarchy: "academic", required: false, ferpa_sensitive: false },
      ],
    };

    const records = [
      { id: "r1", course_code: "PHYS-101", lead_email: "curie@uni.edu", unit_id: "u-phys" },
      { id: "r2", course_code: "phys-101", lead_email: "bad-email", unit_id: "" },
      { id: "r3", course_code: "CHEM-201", lead_email: "ok@uni.edu", unit_id: "Physic" },
    ];

    const report = validateTableRecords(table, records, { orgUnits });

    expect(report.duplicateKeyIssues).toHaveLength(2);
    expect(report.issuesByCell.get(cellIssueKey("r1", "course_code"))?.code).toBe("duplicate_key");
    expect(report.issuesByCell.get(cellIssueKey("r2", "course_code"))?.code).toBe("duplicate_key");
    expect(report.issuesByCell.get(cellIssueKey("r2", "lead_email"))?.code).toBe("email");
    expect(report.issuesByCell.get(cellIssueKey("r2", "unit_id"))?.code).toBe("unit_required");
    expect(report.issuesByCell.get(cellIssueKey("r3", "unit_id"))?.code).toBe("unit_unknown");
    expect(report.errorCount).toBe(3);
    expect(report.warningCount).toBe(2);
    expect(report.totalCount).toBe(5);
  });
});

describe("3. UnitPicker — searchable combobox, hierarchy breadcrumbs & typo quick-fix", () => {
  it("filters org units, shows hierarchy breadcrumb, surfaces nearest matches for typos, and applies one-click suggestion", () => {
    const onChange = vi.fn();
    render(
      <UnitPicker
        id="unit-picker-test"
        label="Department Unit"
        value=""
        onChange={onChange}
        units={orgUnits}
        hierarchy="academic"
        defaultUnitId="u-phys"
        required={false}
      />
    );

    // Shows dataset default calm hint when optional
    expect(screen.getByText(/Leave blank to use dataset default: Physics \(PHYS\)/i)).toBeInTheDocument();

    const combo = screen.getByRole("combobox");
    fireEvent.focus(combo);

    // Breadcrumb and code pill visible in listbox
    const listbox = screen.getByRole("listbox");
    expect(within(listbox).getByText("PHYS")).toBeInTheDocument();
    expect(within(listbox).getByText(/College of Science › Physics/)).toBeInTheDocument();

    // Substring filter narrows options cleanly
    fireEvent.change(combo, { target: { value: "Phys" } });
    expect(within(listbox).getByText("Physics")).toBeInTheDocument();
    expect(within(listbox).getByText("Physiology")).toBeInTheDocument();
    expect(within(listbox).queryByText("Chemistry")).not.toBeInTheDocument();

    // Typing a non-matching typo surfaces top 3 Levenshtein nearest-unit quick-pick pills
    fireEvent.change(combo, { target: { value: "Phisics" } });
    const suggestionBtn = screen.getByRole("button", { name: /Physics \(PHYS\)/i });
    expect(suggestionBtn).toBeInTheDocument();

    // Clicking the suggestion applies the canonical unit id
    fireEvent.click(suggestionBtn);
    expect(onChange).toHaveBeenCalledWith("u-phys");
  });

  it("supports keyboard navigation with ArrowDown, Enter, and Escape", () => {
    const onChange = vi.fn();
    render(
      <UnitPicker
        id="unit-picker-kbd"
        label="Department Unit"
        value=""
        onChange={onChange}
        units={orgUnits}
        hierarchy="academic"
      />
    );

    const combo = screen.getByRole("combobox");
    fireEvent.focus(combo);
    fireEvent.change(combo, { target: { value: "Phys" } });
    fireEvent.keyDown(combo, { key: "ArrowDown" });
    fireEvent.keyDown(combo, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("u-physio");

    fireEvent.focus(combo);
    fireEvent.keyDown(combo, { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});

describe("4. GridValidationBar + DataGrid — alerts, jump-to-issue, column governance glyphs & auto pill", () => {
  it("displays 'N validation alerts', jumps to invalid cell on click, and renders column governance indicators", () => {
    const table: AppTable = {
      id: "tbl-grants",
      name: "Grants",
      slug: "grants",
      key: { fields: ["grant_code"], case_fold: true },
      unit_field: "unit_id",
      fields: [
        { name: "grant_code", label: "Grant Code", field_type: "Text", required: true, ferpa_sensitive: false },
        { name: "pi_email", label: "PI Email", field_type: "Email", required: true, ferpa_sensitive: true },
        { name: "unit_id", label: "Department", field_type: "Unit", hierarchy: "academic", required: false, ferpa_sensitive: false },
        { name: "total_with_overhead", label: "Total With Overhead", field_type: "Formula", formula_expression: "{amount} * 1.1", required: false, ferpa_sensitive: false },
      ],
    };

    const records = [
      { id: "g1", grant_code: "GR-100", pi_email: "good@uni.edu", unit_id: "u-phys", total_with_overhead: 1100 },
      { id: "g2", grant_code: "GR-200", pi_email: "not-valid", unit_id: "Physic", total_with_overhead: 2200 },
    ];

    const handlePatch = vi.fn();
    render(
      <DataGrid
        table={table}
        fields={table.fields}
        records={records}
        orgUnits={orgUnits}
        onPatch={handlePatch}
      />
    );

    // Validation status bar displays exact alert count and governance chips
    expect(screen.getByText(/2 validation alerts/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Declared business key")).toBeInTheDocument();
    expect(screen.getByLabelText("Governed unit column")).toBeInTheDocument();
    expect(screen.getByLabelText("Auto-populated Formula column")).toBeInTheDocument();
    expect(screen.getByLabelText("Sensitive field")).toBeInTheDocument();

    // Auto-populated cell carries subtle "Auto" pill
    const formulaCell = screen.getByTestId("cell-g1-total_with_overhead");
    expect(within(formulaCell).getByText("Auto")).toBeInTheDocument();

    // Invalid cells carry aria-invalid="true" and visible error icon (not color alone)
    const badEmailCell = screen.getByTestId("cell-g2-pi_email");
    expect(badEmailCell).toHaveAttribute("aria-invalid", "true");
    const badUnitCell = screen.getByTestId("cell-g2-unit_id");
    expect(badUnitCell).toHaveAttribute("aria-invalid", "true");

    // Clicking "Jump to next issue" focuses the first invalid cell, clicking again moves to the next
    const jumpBtn = screen.getByRole("button", { name: /Jump to next issue/i });
    fireEvent.click(jumpBtn);
    expect(badEmailCell).toHaveAttribute("data-focused", "true");

    fireEvent.click(jumpBtn);
    expect(badUnitCell).toHaveAttribute("data-focused", "true");

    // Focused invalid Unit cell displays nearest-unit quick-fix popover and patches on click
    const popover = screen.getByTestId("cell-issue-popover-g2-unit_id");
    expect(popover).toHaveTextContent(/Did you mean: Physics \(PHYS\)/i);
    const fixBtn = within(popover).getByRole("button", { name: /Use Physics \(PHYS\)/i });
    fireEvent.click(fixBtn);
    expect(handlePatch).toHaveBeenCalledWith("g2", "unit_id", "u-phys", expect.any(String));
  });

  it("displays emerald 'All rows valid' chip when all rows pass validation", () => {
    const table: AppTable = {
      id: "tbl-clean",
      name: "Clean",
      slug: "clean",
      fields: [
        { name: "title", label: "Title", field_type: "Text", required: true, ferpa_sensitive: false },
      ],
    };

    render(
      <DataGrid
        table={table}
        fields={table.fields}
        records={[{ id: "r1", title: "Valid Item" }]}
        onPatch={vi.fn()}
      />
    );

    expect(screen.getByText(/All rows valid/i)).toBeInTheDocument();
  });
});

describe("5. NewRecordDrawer — auto-populated defaults, inline/submit validation & live Formula/Lookup preview", () => {
  beforeEach(() => setAuthToken("tok"));
  afterEach(() => vi.restoreAllMocks());

  it("auto-populates defaults with badge, blocks invalid required/email input, and updates live Formula/Lookup preview", async () => {
    const facultyTable: AppTable = {
      id: "tbl-faculty",
      name: "Faculty",
      slug: "faculty",
      primary_field: "name",
      fields: [
        { name: "name", label: "Name", field_type: "Text", required: true, ferpa_sensitive: false },
        { name: "office", label: "Office", field_type: "Text", required: false, ferpa_sensitive: false },
      ],
      records: [
        { id: "fac-1", name: "Dr. Marie Curie", office: "Hall 302" },
        { id: "fac-2", name: "Dr. Alan Turing", office: "Math 110" },
      ],
    };

    const grantsTable: AppTable = {
      id: "tbl-grants",
      name: "Grants",
      slug: "grants",
      unit_field: "unit_id",
      unit_required: false,
      default_unit_id: "u-phys",
      fields: [
        { name: "title", label: "Grant Title", field_type: "Text", required: true, ferpa_sensitive: false },
        { name: "status", label: "Status", field_type: "Select", required: false, ferpa_sensitive: false, default_value: "Draft", select_options: ["Draft", "Submitted", "Approved"] },
        { name: "contact_email", label: "Contact Email", field_type: "Email", required: true, ferpa_sensitive: false },
        { name: "unit_id", label: "Department Unit", field_type: "Unit", hierarchy: "academic", required: false, ferpa_sensitive: false },
        { name: "amount", label: "Base Amount", field_type: "Currency", required: false, ferpa_sensitive: false },
        {
          name: "lead_id",
          label: "Lead Investigator",
          field_type: "Relation",
          required: false,
          ferpa_sensitive: false,
          target_table_id: "tbl-faculty",
          target_display_field: "name",
        },
        {
          name: "lead_office",
          label: "Investigator Office",
          field_type: "Lookup",
          required: false,
          ferpa_sensitive: false,
          target_table_id: "tbl-faculty",
          target_display_field: "office",
          computed_via: "lead_id",
        },
        {
          name: "total_with_overhead",
          label: "Total With Overhead",
          field_type: "Formula",
          required: false,
          ferpa_sensitive: false,
          formula_expression: "{amount} * 1.1",
        },
      ],
    };

    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <NewRecordDrawer
        open
        onClose={vi.fn()}
        fields={grantsTable.fields}
        table={grantsTable}
        tables={[grantsTable, facultyTable]}
        orgUnits={orgUnits}
        currentUser="curie@uni.edu"
        onSubmit={onSubmit}
      />
    );

    // 1. Auto-populated field default ("Draft") and dataset unit default ("u-phys" -> Physics) show "Auto-populated" badges
    const statusAutoBadge = screen.getByTestId("auto-badge-status");
    expect(statusAutoBadge).toHaveTextContent("Auto-populated");
    expect(statusAutoBadge).toHaveAttribute("title", "Field default");

    const unitAutoBadge = screen.getByTestId("auto-badge-unit_id");
    expect(unitAutoBadge).toHaveTextContent("Auto-populated");
    expect(unitAutoBadge).toHaveAttribute("title", "Dataset unit default");

    // Editing status clears its "Auto-populated" badge
    fireEvent.change(screen.getByLabelText(/Status/i), { target: { value: "Submitted" } });
    expect(screen.queryByTestId("auto-badge-status")).not.toBeInTheDocument();

    // 2. Blocks invalid required/email input on submit with accessible error messages
    fireEvent.change(screen.getByLabelText(/Contact Email/i), { target: { value: "not-an-email" } });
    fireEvent.click(screen.getByRole("button", { name: /Save record/i }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/Grant Title is required/i)).toBeInTheDocument();
    expect(screen.getByText(/Contact Email must be a valid email address/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Contact Email/i)).toHaveAttribute("aria-invalid", "true");

    // 3. Live Formula & Lookup preview card updates as inputs change
    const previewCard = screen.getByTestId("auto-populated-preview-card");
    expect(previewCard).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Base Amount/i), { target: { value: "1000" } });
    expect(within(previewCard).getByText("1100")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Lead Investigator/i), { target: { value: "fac-1" } });
    expect(within(previewCard).getByText("Hall 302")).toBeInTheDocument();

    // 4. Fixing required & email fields allows submit
    fireEvent.change(screen.getByLabelText(/Grant Title/i), { target: { value: "Photonics Grant" } });
    fireEvent.change(screen.getByLabelText(/Contact Email/i), { target: { value: "curie@uni.edu" } });
    fireEvent.click(screen.getByRole("button", { name: /Save record/i }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Photonics Grant",
        status: "Submitted",
        contact_email: "curie@uni.edu",
        unit_id: "u-phys",
        amount: 1000,
        lead_id: "fac-1",
      })
    );
  });

  it("buildAutoPopulatedDefaults does not silently fill unit_field when unit_required is true, and previewServerFormula posts to /formula/preview", async () => {
    const strictTable: AppTable = {
      id: "tbl-strict",
      name: "Strict",
      slug: "strict",
      unit_field: "unit_id",
      unit_required: true,
      default_unit_id: "u-phys",
      fields: [
        { name: "unit_id", label: "Unit", field_type: "Unit", required: false, ferpa_sensitive: false },
        { name: "created_by", label: "Created By", field_type: "CreatedBy", required: false, ferpa_sensitive: false },
        { name: "created_at", label: "Created At", field_type: "CreatedTime", required: false, ferpa_sensitive: false },
      ],
    };

    const res = buildAutoPopulatedDefaults(strictTable, { currentUser: "ada@uni.edu", defaultUnitId: "u-phys" });
    expect(res.values.unit_id).toBeUndefined();
    expect(res.autoFields.unit_id).toBeUndefined();
    expect(res.values.created_by).toBe("ada@uni.edu");
    expect(res.autoFields.created_by).toBe("System field");
    expect(typeof res.values.created_at).toBe("string");
    expect(res.autoFields.created_at).toBe("System field");

    // Verify pure computeLiveAutoPopulatedFields with linkedRecordsMap
    const lookupTable: AppTable = {
      id: "tbl-l",
      name: "L",
      slug: "l",
      fields: [
        { name: "qty", label: "Qty", field_type: "Number", required: false, ferpa_sensitive: false },
        { name: "price", label: "Price", field_type: "Currency", required: false, ferpa_sensitive: false },
        { name: "subtotal", label: "Subtotal", field_type: "Formula", formula_expression: "{qty} * {price}", required: false, ferpa_sensitive: false },
        { name: "dept_ref", label: "Dept", field_type: "Relation", target_table_id: "tbl-d", target_display_field: "name", required: false, ferpa_sensitive: false },
        { name: "dept_head", label: "Dept Head", field_type: "Lookup", target_table_id: "tbl-d", target_display_field: "head", computed_via: "dept_ref", required: false, ferpa_sensitive: false },
      ],
    };
    const live = computeLiveAutoPopulatedFields(
      lookupTable,
      { qty: 4, price: 25, dept_ref: "d1" },
      { d1: { id: "d1", name: "Physics", head: "Dr. Bohr" } }
    );
    expect(live.computed.subtotal).toBe(100);
    expect(live.computed.dept_head).toBe("Dr. Bohr");

    // Verify previewServerFormula exact request contract against /api/v1/formula/preview
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ valid: true, result: 42, problems: [], error: null, error_pos: null }),
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const preview = await previewServerFormula({
        expression: "{qty} * 2",
        tableId: "tbl-l",
        appSlug: "grants-app",
        record: { qty: 21 },
      });
      expect(preview?.valid).toBe(true);
      expect(preview?.result).toBe(42);
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/formula/preview",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            expression: "{qty} * 2",
            table_id: "tbl-l",
            app_slug: "grants-app",
            record: { qty: 21 },
          }),
        })
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
