import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { setAuthToken } from "../api";
import { DatasetPolicyDrawer } from "../admin/DatasetPolicyDrawer";
import { DataGovernance } from "../admin/DataGovernance";
import { RecordDetailDrawer } from "../RecordDetailDrawer";
import type { AppTable, FieldSpec } from "../types";

type Call = { method: string; path: string; body?: any };
type Reply = { status?: number; body?: unknown };

function stubServer(handler: (call: Call) => Reply | undefined) {
  const calls: Call[] = [];
  global.fetch = vi.fn().mockImplementation((url, options: RequestInit = {}) => {
    const raw = String(url).replace(/^.*\/api\/v1/, "");
    const call: Call = {
      method: (options.method || "GET").toUpperCase(),
      path: raw,
      body: options.body ? JSON.parse(String(options.body)) : undefined,
    };
    calls.push(call);
    const reply = handler(call) ?? { status: 404, body: { error: `Unhandled ${call.method} ${call.path}` } };
    const status = reply.status ?? 200;
    return Promise.resolve({
      ok: status < 400,
      status,
      statusText: status >= 400 ? "Error" : "OK",
      json: async () => reply.body,
    });
  }) as unknown as typeof fetch;
  return calls;
}

const sampleDataset = {
  id: "ds-1",
  dataset_id: "ds-1",
  kind: "table" as const,
  name: "Student Enrollments",
  description: "Active term enrollments",
  department: "Registrar",
  organization: "REG",
  sensitivity_level: "Internal",
  app_slug: "registrar",
  app_title: "Registrar",
  table_id: "enrollments",
  steward: { position_key: "registrar", position: "University Registrar" },
  discoverability: "everyone" as const,
  restricted_fields: ["ssn"],
  request_fields: ["reason"],
  fields: [
    { name: "student_id", label: "Student ID", field_type: "Text", required: true, ferpa_sensitive: false, restricted: false },
    { name: "gpa", label: "GPA", field_type: "Number", required: false, ferpa_sensitive: true, restricted: false },
    { label: "a restricted field", description: "a restricted field", restricted: true },
  ],
  categories: [{ id: "ferpa", name: "FERPA" }],
  record_count: 120,
};

const sampleOrgs = [
  { id: "11111111-1111-1111-1111-111111111111", parent_id: null, name: "State University", code: "STATE", org_type: "Institution" },
  { id: "22222222-2222-2222-2222-222222222222", parent_id: "11111111-1111-1111-1111-111111111111", name: "Registrar Office", code: "REG", org_type: "Department" },
];

const samplePositions = {
  positions: [
    { key: "registrar", name: "University Registrar", org_types: ["Department"], max_holders: 2, holder_count: 1, retired: false },
    { key: "dean", name: "Dean", org_types: ["College"], max_holders: 1, holder_count: 1, retired: false },
    { key: "old_role", name: "Retired Role", org_types: ["Department"], max_holders: 1, holder_count: 0, retired: true },
  ],
};

const sampleSensitivity = {
  categories: [
    { id: "ferpa", name: "FERPA Education Records", source: "20 USC 1232g", protected: true, detectors: [], requires: [{ position: "registrar", reach: "unit_and_below" }], conditions: ["ferpa_training"] },
    { id: "phi", name: "Health Information", source: "HIPAA", protected: true, detectors: [], requires: [], conditions: [] },
  ],
  detectors: [],
  presets: [],
};

beforeEach(() => {
  setAuthToken("tok");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DatasetPolicyDrawer", () => {
  it("loads policy details, requires a reason, and saves discoverability, restricted fields, steward, and request fields", async () => {
    const onSaved = vi.fn();
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/datasets/ds-1") return { body: sampleDataset };
      if (c.method === "GET" && c.path === "/orgs") return { body: sampleOrgs };
      if (c.method === "GET" && c.path === "/admin/positions") return { body: samplePositions };
      if (c.method === "GET" && c.path === "/admin/sensitivity-settings") return { body: sampleSensitivity };
      if (c.method === "PUT" && c.path === "/admin/datasets/ds-1/discoverability") {
        return {
          body: {
            id: "ds-1",
            dataset_id: "ds-1",
            discoverability: c.body.discoverability,
            restricted_fields: c.body.restricted_fields,
            steward_position: c.body.steward_position,
            request_fields: c.body.request_fields,
          },
        };
      }
    });

    render(<DatasetPolicyDrawer datasetId="ds-1" onClose={() => {}} onSaved={onSaved} />);

    await screen.findByText(/Student Enrollments/);
    const saveBtn = screen.getByRole("button", { name: /Save catalog policy/i });
    expect(saveBtn).toBeDisabled();

    // Switch discoverability to specific units and pick Registrar Office
    fireEvent.change(screen.getByLabelText("Discoverability"), { target: { value: "units" } });
    fireEvent.click(screen.getByLabelText("Registrar Office"));

    // Change steward to Dean
    fireEvent.change(screen.getByLabelText("Steward position"), { target: { value: "dean" } });

    // Restrict gpa in addition to already-restricted ssn
    expect(screen.getByLabelText("Restrict field ssn")).toBeChecked();
    fireEvent.click(screen.getByLabelText("Restrict field gpa"));

    // Add project to request_fields
    fireEvent.click(screen.getByLabelText("Request field project"));

    // Still disabled without reason
    expect(saveBtn).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Reason for policy change/i), {
      target: { value: "Limit catalog discovery to Registrar Office." },
    });
    expect(saveBtn).toBeEnabled();
    fireEvent.click(saveBtn);

    await waitFor(() => expect(calls.some((c) => c.method === "PUT" && c.path === "/admin/datasets/ds-1/discoverability")).toBe(true));
    const put = calls.find((c) => c.method === "PUT" && c.path === "/admin/datasets/ds-1/discoverability")!;
    expect(put.body).toEqual({
      discoverability: { units: ["22222222-2222-2222-2222-222222222222"] },
      restricted_fields: ["gpa", "ssn"],
      steward_position: "dean",
      request_fields: ["reason", "project"],
      reason: "Limit catalog discovery to Registrar Office.",
    });
    expect(onSaved).toHaveBeenCalled();
  });

  it("raises label floor with a required reason and shows server error visibly when lowering is rejected", async () => {
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/datasets/ds-1") return { body: sampleDataset };
      if (c.method === "GET" && c.path === "/orgs") return { body: sampleOrgs };
      if (c.method === "GET" && c.path === "/admin/positions") return { body: samplePositions };
      if (c.method === "GET" && c.path === "/admin/sensitivity-settings") return { body: sampleSensitivity };
      if (c.method === "PUT" && c.path === "/admin/datasets/ds-1/label-floor") {
        if (!c.body.floor.includes("ferpa")) {
          return { status: 409, body: { error: "Lowering a floor widens who reads every row of the dataset." } };
        }
        return { body: { id: "ds-1", dataset_id: "ds-1", floor: c.body.floor, was: ["ferpa"] } };
      }
    });

    render(<DatasetPolicyDrawer datasetId="ds-1" onClose={() => {}} />);
    await screen.findByText(/Student Enrollments/);

    const floorBtn = screen.getByRole("button", { name: /Raise label floor/i });
    expect(floorBtn).toBeDisabled();

    fireEvent.click(screen.getByLabelText(/FERPA Education Records/i));
    fireEvent.click(screen.getByLabelText(/Health Information/i));
    expect(floorBtn).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Reason for label floor/i), {
      target: { value: "Rows now carry health notes." },
    });
    expect(floorBtn).toBeEnabled();
    fireEvent.click(floorBtn);

    await waitFor(() => expect(calls.some((c) => c.method === "PUT" && c.path === "/admin/datasets/ds-1/label-floor")).toBe(true));
    const firstPut = calls.find((c) => c.method === "PUT" && c.path === "/admin/datasets/ds-1/label-floor")!;
    expect(firstPut.body).toEqual({
      floor: ["ferpa", "phi"],
      reason: "Rows now carry health notes.",
    });

    // Unchecking ferpa triggers 409 from server and displays it visibly
    fireEvent.click(screen.getByLabelText(/FERPA Education Records/i));
    fireEvent.change(screen.getByLabelText(/Reason for label floor/i), {
      target: { value: "Attempt to remove FERPA floor." },
    });
    fireEvent.click(floorBtn);

    expect(await screen.findByRole("alert")).toHaveTextContent(/Lowering a floor widens who reads every row/i);
  });

  it("supports hidden and positions discoverability modes and surfaces policy save errors visibly", async () => {
    let failNext = true;
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/datasets/ds-1") return { body: sampleDataset };
      if (c.method === "GET" && c.path === "/orgs") return { body: sampleOrgs };
      if (c.method === "GET" && c.path === "/admin/positions") return { body: samplePositions };
      if (c.method === "GET" && c.path === "/admin/sensitivity-settings") return { body: sampleSensitivity };
      if (c.method === "PUT" && c.path === "/admin/datasets/ds-1/discoverability") {
        if (failNext) {
          failNext = false;
          return { status: 400, body: { error: "'old_role' is not a position" } };
        }
        return {
          body: {
            id: "ds-1",
            dataset_id: "ds-1",
            discoverability: c.body.discoverability,
            restricted_fields: c.body.restricted_fields,
            steward_position: c.body.steward_position,
            request_fields: c.body.request_fields,
          },
        };
      }
    });

    render(<DatasetPolicyDrawer datasetId="ds-1" onClose={() => {}} />);
    await screen.findByText(/Student Enrollments/);

    fireEvent.change(screen.getByLabelText("Discoverability"), { target: { value: "positions" } });
    const saveBtn = screen.getByRole("button", { name: /Save catalog policy/i });
    fireEvent.change(screen.getByLabelText(/Reason for policy change/i), { target: { value: "Limit to Deans." } });
    // Still disabled with 0 positions picked
    expect(saveBtn).toBeDisabled();

    fireEvent.click(screen.getByLabelText("Dean"));
    expect(saveBtn).toBeEnabled();
    fireEvent.click(saveBtn);

    expect(await screen.findByRole("alert")).toHaveTextContent(/'old_role' is not a position/i);

    fireEvent.change(screen.getByLabelText("Discoverability"), { target: { value: "hidden" } });
    fireEvent.click(saveBtn);

    await waitFor(() => expect(calls.filter((c) => c.method === "PUT")).toHaveLength(2));
    expect(calls.filter((c) => c.method === "PUT")[0].body.discoverability).toEqual({ positions: ["dean"] });
    expect(calls.filter((c) => c.method === "PUT")[1].body.discoverability).toBe("hidden");
  });
});

describe("DataGovernance catalog policy and category requirements/conditions", () => {
  it("opens DatasetPolicyDrawer from the Catalog policy tab and edits category requires and conditions", async () => {
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path.startsWith("/admin/fields")) return { body: { fields: [], total: 0, next_cursor: null } };
      if (c.method === "GET" && c.path === "/datasets") return { body: { total: 1, truncated: false, datasets: [sampleDataset] } };
      if (c.method === "GET" && c.path === "/datasets/ds-1") return { body: sampleDataset };
      if (c.method === "GET" && c.path === "/orgs") return { body: sampleOrgs };
      if (c.method === "GET" && c.path === "/admin/positions") return { body: samplePositions };
      if (c.method === "GET" && c.path === "/admin/sensitivity-settings") return { body: sampleSensitivity };
      if (c.method === "GET" && c.path === "/settings") {
        return {
          body: {
            "sensitivity.categories": sampleSensitivity.categories,
            "sensitivity.conditions": [{ id: "ferpa_training", name: "FERPA Training", owner: "registrar" }],
          },
        };
      }
      if (c.method === "PUT" && c.path.startsWith("/settings/sensitivity.conditions")) return { body: { key: "sensitivity.conditions", value: c.body } };
      if (c.method === "PUT" && c.path.startsWith("/settings/sensitivity.categories")) return { body: { key: "sensitivity.categories", value: c.body } };
    });

    render(<DataGovernance />);

    // Open Catalog policy tab and launch drawer
    fireEvent.click(screen.getByRole("tab", { name: "Catalog policy" }));
    expect(await screen.findByText("Student Enrollments")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Edit policy for Student Enrollments/i }));
    expect(await screen.findByTestId("dataset-policy-drawer")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));

    // Open Categories & conditions tab
    fireEvent.click(screen.getByRole("tab", { name: "Categories & conditions" }));
    expect(await screen.findByText("FERPA Education Records")).toBeInTheDocument();

    // Add a new condition
    fireEvent.change(screen.getByLabelText("Condition ID"), { target: { value: "hipaa_training" } });
    fireEvent.change(screen.getByLabelText("Condition name"), { target: { value: "HIPAA Training" } });
    fireEvent.change(screen.getByLabelText("Condition owner"), { target: { value: "registrar" } });
    fireEvent.click(screen.getByRole("button", { name: "Add condition" }));

    fireEvent.change(screen.getByLabelText(/Reason for conditions change/i), { target: { value: "Add HIPAA training gate." } });
    fireEvent.click(screen.getByRole("button", { name: "Save conditions" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT" && c.path.startsWith("/settings/sensitivity.conditions"))).toBe(true));

    // Add a requirement (position + reach) to phi category and attach condition
    const phiSection = screen.getByTestId("category-card-phi");
    fireEvent.change(within(phiSection).getByLabelText("Position for Health Information"), { target: { value: "dean" } });
    fireEvent.change(within(phiSection).getByLabelText("Reach for Health Information"), { target: { value: "unit" } });
    fireEvent.click(within(phiSection).getByRole("button", { name: "Add requirement" }));
    fireEvent.click(within(phiSection).getByLabelText(/HIPAA Training/i));

    fireEvent.change(screen.getByLabelText(/Reason for category rules change/i), { target: { value: "Require dean reach and HIPAA training for PHI." } });
    fireEvent.click(screen.getByRole("button", { name: "Save category rules" }));

    await waitFor(() => expect(calls.some((c) => c.method === "PUT" && c.path.startsWith("/settings/sensitivity.categories"))).toBe(true));
    const catPut = calls.find((c) => c.method === "PUT" && c.path.startsWith("/settings/sensitivity.categories"))!;
    const savedPhi = catPut.body.find((c: any) => c.id === "phi");
    expect(savedPhi.requires).toEqual([{ position: "dean", reach: "unit" }]);
    expect(savedPhi.conditions).toEqual(["hipaa_training"]);
  });

  it("displays server errors visibly when saving category rules fails", async () => {
    stubServer((c) => {
      if (c.method === "GET" && c.path.startsWith("/admin/fields")) return { body: { fields: [], total: 0, next_cursor: null } };
      if (c.method === "GET" && c.path === "/admin/positions") return { body: samplePositions };
      if (c.method === "GET" && c.path === "/settings") {
        return {
          body: {
            "sensitivity.categories": sampleSensitivity.categories,
            "sensitivity.conditions": [{ id: "ferpa_training", name: "FERPA Training", owner: "registrar" }],
          },
        };
      }
      if (c.method === "PUT" && c.path.startsWith("/settings/sensitivity.categories")) {
        return { status: 400, body: { error: "sensitivity.categories[0].conditions[0]: condition is not listed" } };
      }
    });

    render(<DataGovernance />);
    fireEvent.click(screen.getByRole("tab", { name: "Categories & conditions" }));
    await screen.findByText("FERPA Education Records");

    fireEvent.change(screen.getByLabelText(/Reason for category rules change/i), { target: { value: "Test invalid save" } });
    fireEvent.click(screen.getByRole("button", { name: "Save category rules" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/condition is not listed/i);
  });
});

describe("RecordDetailDrawer row _tags", () => {
  const fields = [
    { name: "title", label: "Title", field_type: "Text", required: false, ferpa_sensitive: false },
  ] as FieldSpec[];

  it("displays row _tags, adds a tag through the server, and shows server 403 error if tag removal is forbidden", async () => {
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/apps/adm/records/r1/hold") return { body: { held: false } };
      if (c.method === "GET" && c.path === "/apps/adm/records/r1") {
        return { body: { id: "r1", version: 3, data: { title: "Case A", _tags: ["ferpa"] } } };
      }
      if (c.method === "PATCH" && c.path === "/apps/adm/records/r1") {
        const nextTags: string[] = c.body.data._tags ?? [];
        if (!nextTags.includes("ferpa")) {
          return {
            status: 403,
            body: { error: "Removing the tag 'ferpa' widens who reads this row. A Platform Admin or a compliance officer does that." },
          };
        }
        return { body: { id: "r1", version: 4, data: { title: "Case A", _tags: nextTags } } };
      }
    });

    const onUpdate = vi.fn();
    const table = {
      id: "cases",
      name: "Cases",
      slug: "cases",
      primary_field: "title",
      fields,
      records: [{ id: "r1", title: "Case A", _tags: ["ferpa"] }],
    } as unknown as AppTable;

    render(
      <RecordDetailDrawer
        selectedRecordId="r1"
        onClose={() => {}}
        activeTable={table}
        tables={[table]}
        setTables={() => {}}
        appSlug="adm"
        viewer={{ eppn: "editor@state.edu", role: "editor" }}
        onUpdateRecordField={onUpdate}
        onDuplicateRecord={() => {}}
        onDeleteRecord={() => {}}
      />
    );

    const tagSection = screen.getByTestId("record-tags-section");
    expect(within(tagSection).getByText("ferpa")).toBeInTheDocument();

    // Add a new tag
    fireEvent.change(within(tagSection).getByLabelText("Add sensitivity tag"), { target: { value: "phi" } });
    fireEvent.click(within(tagSection).getByRole("button", { name: "Add tag" }));

    await waitFor(() => expect(calls.some((c) => c.method === "PATCH" && c.path === "/apps/adm/records/r1")).toBe(true));
    expect(onUpdate).toHaveBeenCalledWith("r1", "_tags", ["ferpa", "phi"]);

    // Attempting to remove protected tag 'ferpa' shows the 403 error visibly and keeps 'ferpa'
    fireEvent.click(within(tagSection).getByRole("button", { name: "Remove tag ferpa" }));
    expect(await within(tagSection).findByRole("alert")).toHaveTextContent(/Removing the tag 'ferpa' widens who reads this row/i);
    expect(within(tagSection).getByText("ferpa")).toBeInTheDocument();
  });
});
