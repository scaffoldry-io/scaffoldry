import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { ImportWizard } from "../ImportWizard";
import { AppBuilder } from "../AppBuilder";
import { setAuthToken } from "../api";
import type { AppTable, RegisteredApp } from "../types";

const mockTable: AppTable = {
  id: "tbl-faculty",
  name: "Faculty Directory",
  slug: "faculty",
  fields: [
    { name: "name", label: "Full Name", field_type: "Text", required: true, ferpa_sensitive: false },
    { name: "email", label: "Email Address", field_type: "Email", required: false, ferpa_sensitive: false },
    { name: "salary", label: "Salary", field_type: "Number", required: false, ferpa_sensitive: false },
    {
      name: "dept",
      label: "Department",
      field_type: "Select",
      required: false,
      ferpa_sensitive: false,
      select_options: ["CS", "Math", "Physics"],
    },
  ],
  records: [],
};

const studioApp: RegisteredApp = {
  slug: "faculty-app",
  title: "Faculty Directory",
  orgCode: "SCI",
  department: "Science",
  customDomain: "faculty.science.state.edu",
  verified: true,
  hermCapability: "",
  cedsDomain: "",
  status: "Published",
  updatedAt: "2026-10-14",
  recordsCount: 0,
  workspaceId: "ws-1",
  collaborators: [],
  manifest: {
    slug: "faculty-app",
    title: "Faculty Directory",
    description: "Faculty records",
    organization_code: "SCI",
    department: "Science",
    custom_domain: "faculty.science.state.edu",
    custom_domain_verified: true,
    tables: [mockTable],
    relationships: [],
    views: [{ id: "v1", table_id: "tbl-faculty", title: "All faculty", view_type: "Grid", fields: mockTable.fields }],
    pages: [
      {
        id: "page-1",
        slug: "overview",
        title: "Overview",
        icon: "📄",
        description: "Summary",
        components: [],
      },
    ],
    ceds_mappings: {},
  },
};

type RecordedCall = {
  method: string;
  path: string;
  query: string;
  headers: Record<string, string>;
  bodyText?: string;
  bodyJson?: any;
};

type MockReply = {
  status?: number;
  body?: unknown;
  text?: string;
};

function stubServer(handler: (call: RecordedCall) => MockReply | undefined) {
  const calls: RecordedCall[] = [];
  global.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const rawUrl = String(input);
    const [urlBase, query = ""] = rawUrl.split("?");
    const path = urlBase.replace(/^.*\/api\/v1/, "");
    const method = (init.method || "GET").toUpperCase();
    const headers: Record<string, string> = {};
    if (init.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((v, k) => {
          headers[k.toLowerCase()] = v;
        });
      } else if (Array.isArray(init.headers)) {
        for (const [k, v] of init.headers) headers[k.toLowerCase()] = v;
      } else {
        for (const [k, v] of Object.entries(init.headers)) headers[k.toLowerCase()] = String(v);
      }
    }

    let bodyText: string | undefined;
    let bodyJson: any;
    if (typeof init.body === "string") {
      bodyText = init.body;
      try {
        bodyJson = JSON.parse(init.body);
      } catch {
        bodyJson = undefined;
      }
    } else if (init.body instanceof Blob) {
      bodyText = await init.body.text();
    }

    const call: RecordedCall = { method, path, query, headers, bodyText, bodyJson };
    calls.push(call);

    const reply = handler(call) ?? { status: 404, body: { error: `Unhandled ${method} ${path}` } };
    const status = reply.status ?? 200;
    const ok = status >= 200 && status < 300;
    return {
      ok,
      status,
      statusText: ok ? "OK" : "Error",
      json: async () => reply.body,
      text: async () => (reply.text !== undefined ? reply.text : JSON.stringify(reply.body ?? {})),
      blob: async () => new Blob([reply.text ?? ""], { type: "text/csv;charset=utf-8" }),
    } as unknown as Response;
  }) as unknown as typeof fetch;

  return calls;
}

const SAMPLE_ANALYZE_RESULT = {
  delimiter: ",",
  encoding: "UTF-8",
  columns: ["name", "email", "salary", "dept"],
  sample: [
    { name: "Alice", email: "alice@state.edu", salary: "90000", dept: "CS" },
    { name: "Bob", email: "bob-invalid", salary: "not_a_number", dept: "Biology" },
  ],
  inferred_types: {
    name: "text",
    email: "email",
    salary: "number",
    dept: "text",
  },
};

describe("ImportWizard — server-backed import flow", () => {
  beforeEach(() => {
    setAuthToken("test-session-token");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the 4 steps and supports Escape close with ARIA live status", () => {
    const onClose = vi.fn();
    render(
      <ImportWizard
        isOpen={true}
        onClose={onClose}
        activeTable={mockTable}
        appSlug="faculty-app"
      />
    );

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("1. Choose a file")).toBeInTheDocument();
    expect(screen.getByText("2. Match columns")).toBeInTheDocument();
    expect(screen.getByText("3. Check")).toBeInTheDocument();
    expect(screen.getByText("4. Import")).toBeInTheDocument();

    const statusRegion = screen.getByRole("status");
    expect(statusRegion).toHaveAttribute("aria-live", "polite");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("(a) dry-run uploads file, calls server dry-run route, and displays rejected rows and unit_default notice", async () => {
    const calls = stubServer((c) => {
      if (c.method === "POST" && c.path === "/apps/faculty-app/imports") {
        return {
          status: 201,
          body: { import_id: "imp-1", id: "imp-1", job_id: "job-analyze-1", status: "uploaded" },
        };
      }
      if (c.method === "GET" && c.path === "/jobs/job-analyze-1") {
        return {
          body: {
            id: "job-analyze-1",
            kind: "import_analyze",
            state: "done",
            progress_done: 1,
            progress_total: 1,
            result: SAMPLE_ANALYZE_RESULT,
            error: null,
          },
        };
      }
      if (c.method === "POST" && c.path === "/apps/faculty-app/imports/imp-1/dry-run") {
        return { body: { job_id: "job-dry-1", status: "validating" } };
      }
      if (c.method === "GET" && c.path === "/jobs/job-dry-1") {
        return {
          body: {
            id: "job-dry-1",
            kind: "import_validate",
            state: "done",
            progress_done: 2,
            progress_total: 2,
            result: {
              valid_count: 1,
              invalid_count: 1,
              create_count: 1,
              update_count: 0,
              errors: [
                {
                  row: 2,
                  column: "salary",
                  message: "Row 2: 'not_a_number' is not a valid number for 'salary'",
                },
              ],
              unit_default: {
                field: "dept",
                unit_id: "unit-sci",
                unit_name: "Science",
                blank_rows: 1,
                message: "1 row leaves 'dept' blank and takes the dataset's unit, Science.",
              },
            },
            error: null,
          },
        };
      }
    });

    render(
      <ImportWizard
        isOpen={true}
        onClose={vi.fn()}
        activeTable={mockTable}
        appSlug="faculty-app"
        initialText={`name,email,salary,dept\nAlice,alice@state.edu,90000,CS\nBob,bob-invalid,not_a_number,Biology`}
      />
    );

    // Step 1 -> upload + analyze -> Step 2
    fireEvent.click(screen.getByRole("button", { name: /match columns/i }));
    await waitFor(() => {
      expect(screen.getByTestId("csv-map-select-name")).toHaveValue("name");
    });

    // Verify upload included auth header and X-File-Name
    const uploadCall = calls.find((c) => c.method === "POST" && c.path === "/apps/faculty-app/imports");
    expect(uploadCall).toBeDefined();
    expect(uploadCall?.headers["authorization"]).toBe("Bearer test-session-token");
    expect(uploadCall?.headers["x-file-name"]).toBeTruthy();

    // Configure upsert key and select strategy before dry-run
    fireEvent.change(screen.getByLabelText(/upsert key/i), { target: { value: "email" } });
    fireEvent.change(screen.getByLabelText(/unknown select option strategy/i), { target: { value: "blank" } });

    // Step 2 -> server dry-run -> Step 3
    fireEvent.click(screen.getByRole("button", { name: /check data/i }));

    await waitFor(() => {
      expect(screen.getByText(/Row 2: 'not_a_number' is not a valid number for 'salary'/i)).toBeInTheDocument();
    });

    // Server dry-run route was called with target_table, column_mappings, upsert_key, and select_strategies
    const dryRunCall = calls.find((c) => c.method === "POST" && c.path === "/apps/faculty-app/imports/imp-1/dry-run");
    expect(dryRunCall).toBeDefined();
    expect(dryRunCall?.bodyJson).toMatchObject({
      target_table: "tbl-faculty",
      upsert_key: "email",
      column_mappings: {
        name: "name",
        email: "email",
        salary: "salary",
        dept: "dept",
      },
      select_strategies: {
        dept: "blank",
      },
    });

    // unit_default notice from server is displayed
    expect(screen.getByText(/1 row leaves 'dept' blank and takes the dataset's unit, Science\./i)).toBeInTheDocument();

    // Import button stays disabled until user opts into skipping invalid rows
    const importBtn = screen.getByRole("button", { name: /^import 1 record/i });
    expect(importBtn).toBeDisabled();
  });

  it("(b) selecting 'This file came from another tool' sends preset: 'other_tool' in mapping payload and renders decisions", async () => {
    const calls = stubServer((c) => {
      if (c.method === "POST" && c.path === "/apps/faculty-app/imports") {
        return {
          status: 201,
          body: { import_id: "imp-2", id: "imp-2", job_id: "job-analyze-2", status: "uploaded" },
        };
      }
      if (c.method === "GET" && c.path === "/jobs/job-analyze-2") {
        return {
          body: {
            id: "job-analyze-2",
            kind: "import_analyze",
            state: "done",
            progress_done: 1,
            progress_total: 1,
            result: SAMPLE_ANALYZE_RESULT,
            error: null,
          },
        };
      }
      if (c.method === "POST" && c.path === "/apps/faculty-app/imports/imp-2/dry-run") {
        return { body: { job_id: "job-dry-2", status: "validating" } };
      }
      if (c.method === "GET" && c.path === "/jobs/job-dry-2") {
        return {
          body: {
            id: "job-dry-2",
            kind: "import_validate",
            state: "done",
            progress_done: 2,
            progress_total: 2,
            result: {
              valid_count: 2,
              invalid_count: 0,
              create_count: 2,
              update_count: 0,
              errors: [],
              decisions: [
                {
                  id: "currency:salary",
                  kind: "currency",
                  column: "salary",
                  field: "salary",
                  sentence: 'Column "salary" is money. Currency signs and thousands marks are removed.',
                  enabled: true,
                },
              ],
            },
            error: null,
          },
        };
      }
    });

    render(
      <ImportWizard
        isOpen={true}
        onClose={vi.fn()}
        activeTable={mockTable}
        appSlug="faculty-app"
        initialText={`name,email,salary,dept\nAlice,alice@state.edu,$90,000,CS`}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /match columns/i }));
    await waitFor(() => {
      expect(screen.getByLabelText(/this file came from another tool/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText(/this file came from another tool/i));
    fireEvent.click(screen.getByRole("button", { name: /check data/i }));

    await waitFor(() => {
      expect(screen.getByText(/Column "salary" is money/i)).toBeInTheDocument();
    });

    const dryRunCall = calls.find((c) => c.method === "POST" && c.path === "/apps/faculty-app/imports/imp-2/dry-run");
    expect(dryRunCall?.bodyJson?.preset).toBe("other_tool");

    // Turning off a decision re-runs dry-run with preset_off containing that decision id
    fireEvent.click(screen.getByLabelText(/Column "salary" is money/i));
    await waitFor(() => {
      const dryRunCalls = calls.filter(
        (c) => c.method === "POST" && c.path === "/apps/faculty-app/imports/imp-2/dry-run"
      );
      expect(dryRunCalls).toHaveLength(2);
      expect(dryRunCalls[1].bodyJson?.preset).toBe("other_tool");
      expect(dryRunCalls[1].bodyJson?.preset_off).toEqual(["currency:salary"]);
    });
  });

  it("(c) execute calls server run endpoint with accept_errors and polls job status until completion", async () => {
    let runPollCount = 0;
    const onComplete = vi.fn();

    const calls = stubServer((c) => {
      if (c.method === "POST" && c.path === "/apps/faculty-app/imports") {
        return {
          status: 201,
          body: { import_id: "imp-3", id: "imp-3", job_id: "job-analyze-3", status: "uploaded" },
        };
      }
      if (c.method === "GET" && c.path === "/jobs/job-analyze-3") {
        return {
          body: {
            id: "job-analyze-3",
            kind: "import_analyze",
            state: "done",
            progress_done: 1,
            progress_total: 1,
            result: SAMPLE_ANALYZE_RESULT,
            error: null,
          },
        };
      }
      if (c.method === "POST" && c.path === "/apps/faculty-app/imports/imp-3/dry-run") {
        return { body: { job_id: "job-dry-3", status: "validating" } };
      }
      if (c.method === "GET" && c.path === "/jobs/job-dry-3") {
        return {
          body: {
            id: "job-dry-3",
            kind: "import_validate",
            state: "done",
            progress_done: 2,
            progress_total: 2,
            result: {
              valid_count: 1,
              invalid_count: 1,
              create_count: 1,
              update_count: 0,
              errors: [{ row: 2, column: "salary", message: "Row 2: bad number" }],
            },
            error: null,
          },
        };
      }
      if (c.method === "POST" && c.path === "/apps/faculty-app/imports/imp-3/run") {
        return { body: { job_id: "job-run-3", status: "running" } };
      }
      if (c.method === "GET" && c.path === "/jobs/job-run-3") {
        runPollCount += 1;
        if (runPollCount === 1) {
          return {
            body: {
              id: "job-run-3",
              kind: "import_run",
              state: "running",
              progress_done: 1,
              progress_total: 2,
              result: null,
              error: null,
            },
          };
        }
        return {
          body: {
            id: "job-run-3",
            kind: "import_run",
            state: "done",
            progress_done: 2,
            progress_total: 2,
            result: {
              created_count: 1,
              updated_count: 0,
              rejected_count: 1,
              rejected_file_ref_id: "ref-rej-3",
            },
            error: null,
          },
        };
      }
      if (c.method === "GET" && c.path === "/apps/faculty-app/imports/imp-3/rejected") {
        return { text: "name,email,salary,dept,_import_error\nBob,bob,bad,Biology,bad number\n" };
      }
    });

    render(
      <ImportWizard
        isOpen={true}
        onClose={vi.fn()}
        activeTable={mockTable}
        appSlug="faculty-app"
        initialText={`name,email,salary,dept\nAlice,alice@state.edu,90000,CS\nBob,bob,bad,Biology`}
        onImportComplete={onComplete}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /match columns/i }));
    await waitFor(() => expect(screen.getByTestId("csv-map-select-name")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /check data/i }));
    await waitFor(() => expect(screen.getByLabelText(/skip invalid rows/i)).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText(/skip invalid rows/i));
    fireEvent.click(screen.getByRole("button", { name: /^import 1 record/i }));

    await waitFor(() => {
      expect(screen.getByTestId("download-rejected-rows-btn")).toBeInTheDocument();
    });

    const runCall = calls.find((c) => c.method === "POST" && c.path === "/apps/faculty-app/imports/imp-3/run");
    expect(runCall).toBeDefined();
    expect(runCall?.query).toBe("accept_errors=true");
    expect(runPollCount).toBe(2);
    expect(onComplete).toHaveBeenCalledWith(1, 1);

    // Downloading rejected rows calls the real server /rejected route
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    URL.createObjectURL = vi.fn(() => "blob:rejected-csv");
    URL.revokeObjectURL = vi.fn();
    try {
      fireEvent.click(screen.getByTestId("download-rejected-rows-btn"));
      await waitFor(() => {
        expect(calls.some((c) => c.method === "GET" && c.path === "/apps/faculty-app/imports/imp-3/rejected")).toBe(true);
      });
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      anchorClickSpy.mockRestore();
    }
  });

  it("(d) surfaces server HTTP errors and failed job states visibly and never swallows them", async () => {
    stubServer((c) => {
      if (c.method === "POST" && c.path === "/apps/faculty-app/imports") {
        return {
          status: 400,
          body: {
            error: "File exceeds import.max_mb limit of 100 MB.",
            code: "bad_request",
          },
        };
      }
    });

    render(
      <ImportWizard
        isOpen={true}
        onClose={vi.fn()}
        activeTable={mockTable}
        appSlug="faculty-app"
        initialText={`name,email\nAlice,alice@state.edu`}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /match columns/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/File exceeds import\.max_mb limit of 100 MB\./i);
    // Remains on step 1 instead of pretending upload succeeded
    expect(screen.getByTestId("csv-textarea-input")).toBeInTheDocument();
  });

  it("(d2) surfaces failed dry-run job errors visibly with retry", async () => {
    stubServer((c) => {
      if (c.method === "POST" && c.path === "/apps/faculty-app/imports") {
        return {
          status: 201,
          body: { import_id: "imp-fail", id: "imp-fail", job_id: "job-analyze-fail", status: "uploaded" },
        };
      }
      if (c.method === "GET" && c.path === "/jobs/job-analyze-fail") {
        return {
          body: {
            id: "job-analyze-fail",
            kind: "import_analyze",
            state: "done",
            progress_done: 1,
            progress_total: 1,
            result: SAMPLE_ANALYZE_RESULT,
            error: null,
          },
        };
      }
      if (c.method === "POST" && c.path === "/apps/faculty-app/imports/imp-fail/dry-run") {
        return { body: { job_id: "job-dry-fail", status: "validating" } };
      }
      if (c.method === "GET" && c.path === "/jobs/job-dry-fail") {
        return {
          body: {
            id: "job-dry-fail",
            kind: "import_validate",
            state: "failed",
            progress_done: 0,
            progress_total: null,
            result: null,
            error: "Invalid file encoding: only UTF-8 is supported.",
            code: "job_failed",
          },
        };
      }
    });

    render(
      <ImportWizard
        isOpen={true}
        onClose={vi.fn()}
        activeTable={mockTable}
        appSlug="faculty-app"
        initialText={`name,email\nAlice,alice@state.edu`}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /match columns/i }));
    await waitFor(() => expect(screen.getByTestId("csv-map-select-name")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /check data/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Invalid file encoding: only UTF-8 is supported\./i);
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });
  it("(d3) surfaces failed import run job errors visibly and offers retry", async () => {
    stubServer((c) => {
      if (c.method === "POST" && c.path === "/apps/faculty-app/imports") {
        return {
          status: 201,
          body: { import_id: "imp-run-fail", id: "imp-run-fail", job_id: "job-analyze-rf", status: "uploaded" },
        };
      }
      if (c.method === "GET" && c.path === "/jobs/job-analyze-rf") {
        return {
          body: {
            id: "job-analyze-rf",
            kind: "import_analyze",
            state: "done",
            progress_done: 1,
            progress_total: 1,
            result: SAMPLE_ANALYZE_RESULT,
            error: null,
          },
        };
      }
      if (c.method === "POST" && c.path === "/apps/faculty-app/imports/imp-run-fail/dry-run") {
        return { body: { job_id: "job-dry-rf", status: "validating" } };
      }
      if (c.method === "GET" && c.path === "/jobs/job-dry-rf") {
        return {
          body: {
            id: "job-dry-rf",
            kind: "import_validate",
            state: "done",
            progress_done: 1,
            progress_total: 1,
            result: { valid_count: 1, invalid_count: 0, create_count: 1, update_count: 0, errors: [] },
            error: null,
          },
        };
      }
      if (c.method === "POST" && c.path === "/apps/faculty-app/imports/imp-run-fail/run") {
        return { body: { job_id: "job-run-rf", status: "running" } };
      }
      if (c.method === "GET" && c.path === "/jobs/job-run-rf") {
        return {
          body: {
            id: "job-run-rf",
            kind: "import_run",
            state: "failed",
            progress_done: 0,
            progress_total: 1,
            result: null,
            error: "Row 1: this key is already used",
            code: "job_failed",
          },
        };
      }
    });

    render(
      <ImportWizard
        isOpen={true}
        onClose={vi.fn()}
        activeTable={mockTable}
        appSlug="faculty-app"
        initialText={`name,email,salary,dept\nAlice,alice@state.edu,90000,CS`}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /match columns/i }));
    await waitFor(() => expect(screen.getByTestId("csv-map-select-name")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /check data/i }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^import 1 record/i })).not.toBeDisabled());

    fireEvent.click(screen.getByRole("button", { name: /^import 1 record/i }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Row 1: this key is already used/i);
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });
});

describe("AppBuilder — honest non-saving Studio fields", () => {
  beforeEach(() => {
    setAuthToken("test-session-token");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("(e) does not silently accept a non-saving custom domain and explains how domains are set", async () => {
    const calls = stubServer((c) => {
      if (c.path === "/auth/me") {
        return { body: { user: { eppn: "owner@state.edu", affiliation: "faculty" } } };
      }
    });

    render(
      <AppBuilder
        app={studioApp}
        onBack={vi.fn()}
        onOpenPublishedApp={vi.fn()}
      />
    );

    await waitFor(() => expect(calls.some((c) => c.path === "/auth/me")).toBe(true));

    // Canvas tab shows upfront notice that page layout edits are preview-only
    expect(screen.getByText(/page layout changes are not stored/i)).toBeInTheDocument();

    // Settings tab disables custom domain input and explains why
    fireEvent.click(screen.getByTestId("tab-btn-settings"));
    const domainInput = screen.getByLabelText(/custom domain host/i);
    expect(domainInput).toBeDisabled();
    expect(domainInput).toHaveValue("faculty.science.state.edu");
    expect(screen.getByText(/custom domains cannot be changed here/i)).toBeInTheDocument();
  });
});
