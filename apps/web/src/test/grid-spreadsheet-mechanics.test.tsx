import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within, renderHook, act, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { DataGrid } from "../DataGrid";
import { setAuthToken } from "../api";
import { useAppRecords } from "../useAppRecords";
import type { AppTable, FieldSpec } from "../types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const baseFields: FieldSpec[] = [
  { name: "name", label: "Name", field_type: "Text", required: true, ferpa_sensitive: false },
  { name: "amount", label: "Amount", field_type: "Number", required: false, ferpa_sensitive: false },
  { name: "status", label: "Status", field_type: "Select", select_options: ["Draft", "Review", "Approved"], required: false, ferpa_sensitive: false },
  { name: "active", label: "Active", field_type: "Checkbox", required: false, ferpa_sensitive: false },
  { name: "computed", label: "Computed", field_type: "Formula", formula_expression: "{amount} * 2", required: false, ferpa_sensitive: false },
];

const baseRecords: Record<string, unknown>[] = [
  { id: "r1", name: "Alpha", amount: 100, status: "Approved", active: true, computed: 200 },
  { id: "r2", name: "Beta", amount: 200, status: "Draft", active: false, computed: 400 },
  { id: "r3", name: "Gamma", amount: 300, status: "Draft", active: false, computed: 600 },
];

type FetchCall = {
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: any;
};

function stubServer(
  replies: (call: FetchCall) => { status?: number; body?: unknown } | undefined
) {
  const calls: FetchCall[] = [];
  global.fetch = vi.fn().mockImplementation((url: RequestInfo | URL, options: RequestInit = {}) => {
    const path = String(url).replace(/^.*\/api\/v1/, "");
    const rawHeaders = (options.headers || {}) as Record<string, string>;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      headers[k.toLowerCase()] = v;
    }
    const call: FetchCall = {
      method: (options.method || "GET").toUpperCase(),
      path,
      headers,
      body: options.body ? JSON.parse(String(options.body)) : undefined,
    };
    calls.push(call);
    const reply = replies(call) ?? { status: 404, body: { error: "not found" } };
    const status = reply.status ?? 200;
    return Promise.resolve({
      ok: status < 400,
      status,
      statusText: "",
      json: async () => reply.body,
    });
  }) as unknown as typeof fetch;
  return calls;
}

describe("DataGrid spreadsheet mechanics", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1. dragging grid-fill-handle down 2 rows previews targets and calls onBatchPatch with one shared batchId", async () => {
    const onPatch = vi.fn();
    const onBatchPatch = vi.fn();
    const onUndoBatch = vi.fn().mockResolvedValue({ batch_id: "undo-1" });

    render(
      <DataGrid
        fields={baseFields}
        records={baseRecords}
        onPatch={onPatch}
        onBatchPatch={onBatchPatch}
        onUndoBatch={onUndoBatch}
      />
    );

    const sourceCell = screen.getByTestId("cell-r1-status");
    fireEvent.mouseDown(sourceCell);
    fireEvent.mouseUp(window);

    const fillHandle = screen.getByTestId("grid-fill-handle");
    fireEvent.mouseDown(fillHandle);

    const targetRow2 = screen.getByTestId("cell-r2-status");
    const targetRow3 = screen.getByTestId("cell-r3-status");

    fireEvent.mouseEnter(targetRow2);
    expect(targetRow2).toHaveAttribute("data-fill-preview", "true");

    fireEvent.mouseEnter(targetRow3);
    expect(targetRow2).toHaveAttribute("data-fill-preview", "true");
    expect(targetRow3).toHaveAttribute("data-fill-preview", "true");

    fireEvent.mouseUp(window);

    expect(targetRow2).not.toHaveAttribute("data-fill-preview", "true");
    expect(onBatchPatch).toHaveBeenCalledTimes(1);
    const [patches, batchId] = onBatchPatch.mock.calls[0];
    expect(batchId).toMatch(UUID_RE);
    expect(patches).toEqual([
      { recordId: "r2", changes: { status: "Approved" } },
      { recordId: "r3", changes: { status: "Approved" } },
    ]);
    expect(onPatch).not.toHaveBeenCalled();

    // Ctrl+Z undoes that exact fill batch
    fireEvent.keyDown(screen.getByTestId("cell-r3-status"), { key: "z", ctrlKey: true });
    await waitFor(() => expect(onUndoBatch).toHaveBeenCalledWith(batchId));
  });

  it("2. bulk edit popover updates all selected rows in one onBatchPatch call with one batchId", () => {
    const onBatchPatch = vi.fn();
    render(
      <DataGrid
        fields={baseFields}
        records={baseRecords}
        onPatch={vi.fn()}
        onBatchPatch={onBatchPatch}
      />
    );

    // Drag-select rows r1..r3 in the status column
    fireEvent.mouseDown(screen.getByTestId("cell-r1-status"));
    fireEvent.mouseEnter(screen.getByTestId("cell-r3-status"));
    fireEvent.mouseUp(window);

    const bulkBtn = screen.getByTestId("grid-bulk-edit-btn");
    fireEvent.click(bulkBtn);

    const popover = screen.getByTestId("grid-bulk-edit-popover");
    expect(popover).toBeInTheDocument();

    // Read-only Formula column must not appear in field options
    const fieldSelect = within(popover).getByLabelText(/field/i) as HTMLSelectElement;
    const fieldValues = Array.from(fieldSelect.options).map((o) => o.value);
    expect(fieldValues).not.toContain("computed");
    expect(fieldSelect.value).toBe("status");

    // Pick Review for Status
    const valueSelect = within(popover).getByLabelText(/value/i) as HTMLSelectElement;
    fireEvent.change(valueSelect, { target: { value: "Review" } });

    const applyBtn = within(popover).getByRole("button", { name: /apply to 3 rows/i });
    fireEvent.click(applyBtn);

    expect(onBatchPatch).toHaveBeenCalledTimes(1);
    const [patches, batchId] = onBatchPatch.mock.calls[0];
    expect(batchId).toMatch(UUID_RE);
    expect(patches).toEqual([
      { recordId: "r1", changes: { status: "Review" } },
      { recordId: "r2", changes: { status: "Review" } },
      { recordId: "r3", changes: { status: "Review" } },
    ]);
    expect(screen.queryByTestId("grid-bulk-edit-popover")).not.toBeInTheDocument();
  });

  it("3. multi-column CSV paste coalesces changes per recordId and appends overflow rows via onInlineCreateRow", async () => {
    const onBatchPatch = vi.fn();
    const onInlineCreateRow = vi.fn();
    const csv = '"Alpha, Inc",550\n"Beta, LLC",650\n"Delta Corp",750\n"Epsilon Lab",850';

    Object.assign(navigator, {
      clipboard: {
        readText: vi.fn().mockResolvedValue(csv),
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });

    render(
      <DataGrid
        fields={baseFields}
        records={baseRecords.slice(0, 2)}
        onPatch={vi.fn()}
        onBatchPatch={onBatchPatch}
        onInlineCreateRow={onInlineCreateRow}
      />
    );

    const cell = screen.getByTestId("cell-r1-name");
    fireEvent.mouseDown(cell);
    fireEvent.mouseUp(window);
    fireEvent.keyDown(cell, { key: "v", ctrlKey: true });

    await waitFor(() => expect(onBatchPatch).toHaveBeenCalledTimes(1));
    const [patches, batchId] = onBatchPatch.mock.calls[0];
    expect(batchId).toMatch(UUID_RE);
    expect(patches).toEqual([
      { recordId: "r1", changes: { name: "Alpha, Inc", amount: 550 } },
      { recordId: "r2", changes: { name: "Beta, LLC", amount: 650 } },
    ]);

    await waitFor(() => expect(onInlineCreateRow).toHaveBeenCalledTimes(2));
    expect(onInlineCreateRow).toHaveBeenNthCalledWith(1, { name: "Delta Corp", amount: 750 });
    expect(onInlineCreateRow).toHaveBeenNthCalledWith(2, { name: "Epsilon Lab", amount: 850 });
  });

  it("4. inline + Add row draft accepts typed values, submits on Enter, resets, and cancels on Escape", async () => {
    const onInlineCreateRow = vi.fn().mockResolvedValue(undefined);

    render(
      <DataGrid
        fields={baseFields}
        records={baseRecords}
        onPatch={vi.fn()}
        onInlineCreateRow={onInlineCreateRow}
      />
    );

    const addRow = screen.getByTestId("grid-inline-add-row");
    fireEvent.click(within(addRow).getByRole("button", { name: /\+ add row/i }));

    const nameInput = within(addRow).getByLabelText(/new row name/i) as HTMLInputElement;
    const amountInput = within(addRow).getByLabelText(/new row amount/i) as HTMLInputElement;

    fireEvent.change(nameInput, { target: { value: "Delta" } });
    fireEvent.keyDown(nameInput, { key: "Tab" });
    expect(amountInput).toHaveFocus();

    fireEvent.change(amountInput, { target: { value: "420" } });
    fireEvent.keyDown(amountInput, { key: "Enter" });

    await waitFor(() => {
      expect(onInlineCreateRow).toHaveBeenCalledTimes(1);
    });
    expect(onInlineCreateRow).toHaveBeenCalledWith({ name: "Delta", amount: 420 });

    // Resets for rapid entry
    await waitFor(() => expect(nameInput.value).toBe(""));
    expect(amountInput.value).toBe("");

    // Escape cancels cleanly
    fireEvent.keyDown(nameInput, { key: "Escape" });
    expect(within(screen.getByTestId("grid-inline-add-row")).getByRole("button", { name: /\+ add row/i })).toBeInTheDocument();
  });

  it("5. right-clicking a column header opens the menu and Filter by this column calls onHeaderFilter", () => {
    const onHeaderFilter = vi.fn();

    render(
      <DataGrid
        fields={baseFields}
        records={baseRecords}
        onPatch={vi.fn()}
        onHeaderFilter={onHeaderFilter}
      />
    );

    const statusHeader = screen.getByText("Status").closest("th") as HTMLElement;
    fireEvent.contextMenu(statusHeader);

    const filterBtn = screen.getByText("Filter by this column");
    expect(filterBtn).toBeInTheDocument();

    fireEvent.click(filterBtn);
    expect(onHeaderFilter).toHaveBeenCalledWith("status");
    expect(screen.queryByText("Filter by this column")).not.toBeInTheDocument();
  });

  it("6. clicking a LinkCell chip or legacy Relation pill calls onOpenLinkedRecord", () => {
    const onOpenLinkedRecord = vi.fn();
    const programsTable: AppTable = {
      id: "tbl_programs",
      name: "Programs",
      slug: "programs",
      primary_field: "title",
      fields: [{ name: "title", label: "Title", field_type: "Text", required: true, ferpa_sensitive: false }],
      records: [{ id: "prog-1", title: "Bioengineering" }],
    };
    const mentorsTable: AppTable = {
      id: "tbl_mentors",
      name: "Mentors",
      slug: "mentors",
      primary_field: "name",
      fields: [{ name: "name", label: "Name", field_type: "Text", required: true, ferpa_sensitive: false }],
      records: [{ id: "m-1", name: "Dr. Lovelace" }],
    };
    const linkFields: FieldSpec[] = [
      { name: "name", label: "Name", field_type: "Text", required: true, ferpa_sensitive: false },
      {
        name: "program",
        label: "Program",
        field_type: "Link",
        required: false,
        ferpa_sensitive: false,
        link_target_table: "tbl_programs",
        link_target_app: "catalog-app",
      },
      {
        name: "mentor",
        label: "Mentor",
        field_type: "Relation",
        required: false,
        ferpa_sensitive: false,
        target_table_id: "tbl_mentors",
        target_display_field: "name",
      },
    ];

    render(
      <DataGrid
        appSlug="admissions"
        fields={linkFields}
        records={[{ id: "a1", name: "Ada", program: ["prog-1"], mentor: "m-1" }]}
        tables={[programsTable, mentorsTable]}
        onPatch={vi.fn()}
        onOpenLinkedRecord={onOpenLinkedRecord}
      />
    );

    // Click modern LinkCell chip button
    fireEvent.click(screen.getByRole("button", { name: "Bioengineering" }));
    expect(onOpenLinkedRecord).toHaveBeenCalledWith("tbl_programs", "prog-1", "catalog-app");

    // Click legacy Relation pill button
    fireEvent.click(screen.getByTestId("link-pill-a1-m-1"));
    expect(onOpenLinkedRecord).toHaveBeenCalledWith("tbl_mentors", "m-1", undefined);
  });
});

describe("useAppRecords batch saves, table-scoped writes, and server batch undo", () => {
  beforeEach(() => {
    setAuthToken("tok");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("7. saveBatch coalesces same-row edits into one PATCH with x-scaffoldry-batch, and undoBatch posts undo and reloads", async () => {
    let serverRows = [
      { id: "r1", data: { _table_id: "grants", name: "Alpha", amount: 10 }, version: 1 },
      { id: "r2", data: { _table_id: "grants", name: "Beta", amount: 20 }, version: 3 },
    ];

    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/apps/finance/tables/grants/records") {
        return { body: { records: serverRows, upcoming_changes: [] } };
      }
      if (c.method === "PATCH" && c.path === "/apps/finance/tables/grants/records/r1") {
        const updated = { id: "r1", data: c.body.data, version: c.body.version + 1 };
        serverRows = serverRows.map((r) => (r.id === "r1" ? updated : r));
        return { body: updated };
      }
      if (c.method === "PATCH" && c.path === "/apps/finance/tables/grants/records/r2") {
        const updated = { id: "r2", data: c.body.data, version: c.body.version + 1 };
        serverRows = serverRows.map((r) => (r.id === "r2" ? updated : r));
        return { body: updated };
      }
      if (c.method === "POST" && c.path === "/apps/finance/history/11111111-1111-4111-8111-111111111111/undo") {
        serverRows = [
          { id: "r1", data: { _table_id: "grants", name: "Alpha", amount: 10 }, version: 3 },
          { id: "r2", data: { _table_id: "grants", name: "Beta", amount: 20 }, version: 5 },
        ];
        return { body: { batch_id: "22222222-2222-4222-8222-222222222222", records: 2 } };
      }
    });

    const { result } = renderHook(() => useAppRecords("finance", "grants"));
    await waitFor(() => expect(result.current.records).toHaveLength(2));

    const sharedBatch = "11111111-1111-4111-8111-111111111111";
    await act(async () => {
      await result.current.saveBatch(
        [
          { recordId: "r1", changes: { name: "Alpha Updated" } },
          { recordId: "r1", changes: { amount: 99 } },
          { recordId: "r2", changes: { amount: 250 } },
        ],
        sharedBatch
      );
    });

    // Same-row edits for r1 were coalesced into ONE PATCH; r2 got ONE PATCH
    const patches = calls.filter((c) => c.method === "PATCH");
    expect(patches).toHaveLength(2);
    expect(patches[0].path).toBe("/apps/finance/tables/grants/records/r1");
    expect(patches[0].headers["x-scaffoldry-batch"]).toBe(sharedBatch);
    expect(patches[0].body).toEqual({
      version: 1,
      data: { _table_id: "grants", name: "Alpha Updated", amount: 99 },
    });
    expect(patches[1].path).toBe("/apps/finance/tables/grants/records/r2");
    expect(patches[1].headers["x-scaffoldry-batch"]).toBe(sharedBatch);
    expect(patches[1].body).toEqual({
      version: 3,
      data: { _table_id: "grants", name: "Beta", amount: 250 },
    });

    // Local records reflect server-returned versions and data
    expect(result.current.records.find((r) => r.id === "r1")?.version).toBe(2);
    expect(result.current.records.find((r) => r.id === "r1")?.data.amount).toBe(99);
    expect(result.current.records.find((r) => r.id === "r2")?.version).toBe(4);

    // undoBatch calls POST /apps/{slug}/history/{batchId}/undo and reloads rows
    await act(async () => {
      await result.current.undoBatch(sharedBatch);
    });

    const undoCall = calls.find((c) => c.method === "POST" && c.path.endsWith("/undo"));
    expect(undoCall).toBeDefined();
    expect(undoCall?.path).toBe(`/apps/finance/history/${sharedBatch}/undo`);
    expect(result.current.records.find((r) => r.id === "r1")?.data.name).toBe("Alpha");
    expect(result.current.records.find((r) => r.id === "r1")?.data.amount).toBe(10);
    expect(result.current.records.find((r) => r.id === "r2")?.data.amount).toBe(20);
  });

  it("handles 409 version conflicts safely during saveBatch by reloading the conflicting row", async () => {
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/apps/a/records") {
        return {
          body: {
            records: [
              { id: "r1", data: { name: "Mine" }, version: 1 },
              { id: "r2", data: { name: "Second" }, version: 1 },
            ],
          },
        };
      }
      if (c.method === "PATCH" && c.path === "/apps/a/records/r1") {
        return { status: 409, body: { error: "stale", code: "version_conflict" } };
      }
      if (c.method === "GET" && c.path === "/apps/a/records/r1") {
        return { body: { id: "r1", data: { name: "Theirs" }, version: 2 } };
      }
      if (c.method === "PATCH" && c.path === "/apps/a/records/r2") {
        return { body: { id: "r2", data: c.body.data, version: 2 } };
      }
    });

    const { result } = renderHook(() => useAppRecords("a"));
    await waitFor(() => expect(result.current.records).toHaveLength(2));

    await act(async () => {
      await result.current.saveBatch([
        { recordId: "r1", changes: { name: "StaleEdit" } },
        { recordId: "r2", changes: { name: "FreshEdit" } },
      ]);
    });

    // Both PATCHes carried the same generated UUID x-scaffoldry-batch header
    const patches = calls.filter((c) => c.method === "PATCH");
    expect(patches).toHaveLength(2);
    expect(patches[0].headers["x-scaffoldry-batch"]).toMatch(UUID_RE);
    expect(patches[1].headers["x-scaffoldry-batch"]).toBe(patches[0].headers["x-scaffoldry-batch"]);

    // Conflicting r1 reloaded to server version, non-conflicting r2 updated cleanly
    expect(result.current.records.find((r) => r.id === "r1")?.data.name).toBe("Theirs");
    expect(result.current.records.find((r) => r.id === "r2")?.data.name).toBe("FreshEdit");
    expect(result.current.notice).toContain("Someone else changed this first.");
  });

  it("sends x-scaffoldry-batch and uses table-scoped paths on create and save", async () => {
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/apps/lab/tables/samples/records") {
        return { body: { records: [{ id: "s1", data: { _table_id: "samples", code: "S-1" }, version: 1 }] } };
      }
      if (c.method === "POST" && c.path === "/apps/lab/tables/samples/records") {
        return { status: 201, body: { id: "s2", data: c.body.data, version: 1 } };
      }
      if (c.method === "PATCH" && c.path === "/apps/lab/tables/samples/records/s1") {
        return { body: { id: "s1", data: c.body.data, version: 2 } };
      }
    });

    const { result } = renderHook(() => useAppRecords("lab", "samples"));
    await waitFor(() => expect(result.current.records).toHaveLength(1));

    const batchCreate = "33333333-3333-4333-8333-333333333333";
    const batchSave = "44444444-4444-4444-8444-444444444444";

    await act(async () => {
      await result.current.create({ code: "S-2" }, batchCreate);
    });
    await act(async () => {
      await result.current.save("s1", "code", "S-1B", batchSave);
    });

    const postCall = calls.find((c) => c.method === "POST");
    expect(postCall?.path).toBe("/apps/lab/tables/samples/records");
    expect(postCall?.headers["x-scaffoldry-batch"]).toBe(batchCreate);

    const patchCall = calls.find((c) => c.method === "PATCH");
    expect(patchCall?.path).toBe("/apps/lab/tables/samples/records/s1");
    expect(patchCall?.headers["x-scaffoldry-batch"]).toBe(batchSave);
    expect(patchCall?.body).toEqual({ version: 1, data: { _table_id: "samples", code: "S-1B" } });
  });
});

describe("DataGrid spreadsheet mechanics edge cases", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("caps overflow pasted rows safely at 100 rows per paste", async () => {
    const onInlineCreateRow = vi.fn().mockResolvedValue(undefined);
    const lines = Array.from({ length: 115 }, (_, i) => `Row ${i + 1},${i + 1}`).join("\n");

    Object.assign(navigator, {
      clipboard: {
        readText: vi.fn().mockResolvedValue(lines),
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });

    render(
      <DataGrid
        fields={baseFields}
        records={[baseRecords[0]]}
        onPatch={vi.fn()}
        onBatchPatch={vi.fn()}
        onInlineCreateRow={onInlineCreateRow}
      />
    );

    const cell = screen.getByTestId("cell-r1-name");
    fireEvent.mouseDown(cell);
    fireEvent.mouseUp(window);
    fireEvent.keyDown(cell, { key: "v", ctrlKey: true });

    await waitFor(() => expect(onInlineCreateRow).toHaveBeenCalledTimes(100));
  });

  it("bulk edit supports Checkbox and Number fields and pushes an undoable batch gesture", async () => {
    const onBatchPatch = vi.fn();
    const onUndoBatch = vi.fn().mockResolvedValue({ batch_id: "undo-bulk-1" });

    render(
      <DataGrid
        fields={baseFields}
        records={baseRecords}
        onPatch={vi.fn()}
        onBatchPatch={onBatchPatch}
        onUndoBatch={onUndoBatch}
      />
    );

    // Single cell selection still exposes Bulk edit button
    const firstCell = screen.getByTestId("cell-r1-name");
    fireEvent.mouseDown(firstCell);
    fireEvent.mouseEnter(screen.getByTestId("cell-r2-name"));
    fireEvent.mouseUp(window);

    fireEvent.click(screen.getByTestId("grid-bulk-edit-btn"));
    const popover = screen.getByTestId("grid-bulk-edit-popover");

    // Switch target field to Checkbox (active)
    const fieldSelect = within(popover).getByTestId("grid-bulk-edit-field");
    fireEvent.change(fieldSelect, { target: { value: "active" } });

    const checkbox = within(popover).getByTestId("grid-bulk-edit-value") as HTMLInputElement;
    expect(checkbox.type).toBe("checkbox");
    fireEvent.click(checkbox);
    fireEvent.click(within(popover).getByTestId("grid-bulk-edit-apply"));

    expect(onBatchPatch).toHaveBeenCalledTimes(1);
    const [patches, batchId] = onBatchPatch.mock.calls[0];
    expect(patches).toEqual([
      { recordId: "r1", changes: { active: true } },
      { recordId: "r2", changes: { active: true } },
    ]);

    // Ctrl+Z undoes the bulk edit batch
    fireEvent.keyDown(screen.getByTestId("cell-r2-name"), { key: "z", ctrlKey: true });
    await waitFor(() => expect(onUndoBatch).toHaveBeenCalledWith(batchId));
  });
});
