import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { setAuthToken } from "../api";
import { LabelChangesPanel } from "../admin/LabelChangesPanel";
import { UpcomingChangesBanner } from "../UpcomingChangesBanner";
import { PublishedAppView } from "../PublishedAppView";
import { useAppRecords } from "../useAppRecords";
import type { RegisteredApp } from "../types";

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

const pendingChange = {
  id: "lc-1",
  dataset_id: "ds-1",
  kind: "floor" as const,
  spec: { floor: ["ferpa", "phi"] },
  reason: "Clinic notes added to advising records.",
  source: "person",
  finding_id: null,
  proposed_by: "compliance@state.edu",
  proposed_at: "2026-11-01T10:00:00Z",
  status: "Pending" as const,
  removes_protection: false,
  approvals_needed: 1,
  approved_by: [],
  open_work: null,
  decided_by: null,
  decided_at: null,
  decision_note: null,
  effective_at: null,
  plan_approved_at: null,
};

const heldChange = {
  ...pendingChange,
  id: "lc-2",
  status: "Approved" as const,
  open_work: "new_work_only" as const,
  decided_by: "steward@state.edu",
  decided_at: "2026-11-02T10:00:00Z",
};

const scheduledChange = {
  ...pendingChange,
  id: "lc-3",
  status: "Scheduled" as const,
  open_work: "date" as const,
  effective_at: "2027-01-15T09:00:00Z",
  plan_approved_at: null,
};

const evalWithLockedOut = {
  order: ["locked_out", "what_changes", "why", "access", "depends_on", "options", "undo"],
  locked_out: {
    count: 1,
    people: [
      {
        person: "advisor@state.edu",
        work: [{ kind: "process", instance: "proc-9", rule: "advising-review" }],
      },
    ],
  },
  what_changes: {
    kind: "floor" as const,
    rows: 42,
    add: ["phi"],
    remove: [],
    examples: ["rec-1", "rec-2"],
    fields: "A tag labels the whole row, so every field of each row",
    values: "hidden",
    floor_from: ["ferpa"],
    floor_to: ["ferpa", "phi"],
  },
  why: {
    source: "person",
    finding: null,
    reason: "Clinic notes added to advising records.",
    sentence: "compliance@state.edu proposed it. Clinic notes added to advising records.",
  },
  access: {
    people_counted: 18,
    gain: { people: 0, by_position: [] },
    lose: { people: 4, by_position: [{ position: "Advisor", unit: "Student Affairs", people: 4 }] },
    basis: "Counted from the label requirements in settings.",
  },
  depends_on: {
    apps: [{ slug: "advising", title: "Advising" }],
    processes: [{ id: "proc-9", rule_id: "advising-review" }],
    tasks: [],
    automations: [{ id: "auto-1", name: "Nightly digest" }],
    shares: [],
    exports: [],
  },
  options: [
    { id: "now" as const, available: true, text: "Apply now. People with open work lose access immediately." },
    { id: "new_work_only" as const, available: true, text: "Apply for new work only. Held until open work finishes." },
    { id: "date" as const, available: true, min_days: 30, text: "Apply on a date at least 30 days from now." },
  ],
  undo: {
    text: "Propose a floor change that sets the floor back to what it was.",
    approvals_needed: 1,
    who: "The dataset's steward, a Platform Admin or a compliance officer",
  },
  decision: {
    removes_protection: false,
    approvals_needed: 1,
    approved_by: [],
    open_work_choice_required: true,
  },
};

const scheduleBlock = {
  effective_at: "2027-01-15T09:00:00Z",
  plan: {
    effective_at: "2027-01-15T09:00:00Z",
    notice_days: 35,
    notice_days_min: 30,
    change: { kind: "floor" as const, adds: ["phi"], removes: [] },
    audiences: [
      { id: "lose_access", name: "People who will lose access", count: 4, told: "Access changes on 2027-01-15 and you will lose it." },
      { id: "owners", name: "Owners of the app", count: 2, told: "Apps you own may be affected on 2027-01-15." },
    ],
    timeline: [
      { action: "first_notice", days_before: 35 },
      { action: "effective", days_before: 0 },
    ],
    channels: ["inbox", "email", "api"],
  },
  plan_approved_by: null,
  plan_approved_at: null,
  notices: { audience: 6, sent: 0, delivered: 0 },
  people: [],
  exceptions: [
    {
      id: "ex-1",
      change_id: "lc-3",
      person: "advisor@state.edu",
      justification: "Finishing spring term reviews.",
      expires_at: "2027-02-20T00:00:00Z",
      status: "Requested" as const,
      requested_at: "2026-12-01T12:00:00Z",
      decided_by: null,
      decision_note: null,
      grant_id: null,
    },
  ],
};

beforeEach(() => {
  setAuthToken("tok");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("LabelChangesPanel", () => {
  it("renders locked_out FIRST when non-empty and blocks approve until an explicit open_work choice is picked", async () => {
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/data/label-changes") return { body: { changes: [pendingChange, heldChange] } };
      if (c.method === "GET" && c.path === "/data/label-changes/lc-1") {
        return { body: { change: pendingChange, evaluation: evalWithLockedOut } };
      }
      if (c.method === "POST" && c.path === "/data/label-changes/lc-1/decide") {
        return { body: { id: "lc-1", status: "Approved", open_work: c.body.open_work } };
      }
      if (c.method === "GET" && c.path === "/data/label-changes/lc-2") {
        return { body: { change: heldChange, evaluation: { ...evalWithLockedOut, locked_out: { count: 0, people: [] }, decision: { ...evalWithLockedOut.decision, open_work_choice_required: false } } } };
      }
      if (c.method === "POST" && c.path === "/data/label-changes/lc-2/apply") {
        return { body: { id: "lc-2", status: "Applied" } };
      }
    });

    render(<LabelChangesPanel />);
    expect(await screen.findByRole("table", { name: "Label changes" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Review lc-1/i }));
    const evalBox = await screen.findByTestId("label-change-evaluation");

    // Verify locked_out appears FIRST before what_changes, why, access, depends_on, undo
    const locked = within(evalBox).getByTestId("eval-locked-out");
    const what = within(evalBox).getByTestId("eval-what-changes");
    const why = within(evalBox).getByTestId("eval-why");
    const access = within(evalBox).getByTestId("eval-access");
    const depends = within(evalBox).getByTestId("eval-depends-on");
    const undo = within(evalBox).getByTestId("eval-undo");

    expect(locked.compareDocumentPosition(what) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(what.compareDocumentPosition(why) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(why.compareDocumentPosition(access) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(access.compareDocumentPosition(depends) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(depends.compareDocumentPosition(undo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(within(locked).getByText(/advisor@state\.edu/)).toBeInTheDocument();
    expect(within(access).getByText(/Advisor/)).toBeInTheDocument();
    expect(within(access).getByText(/Student Affairs/)).toBeInTheDocument();

    // No open_work radio is pre-selected
    const radios = within(evalBox).getAllByRole("radio");
    expect(radios.length).toBe(3);
    for (const r of radios) {
      expect(r).not.toBeChecked();
    }

    // Enter reason, approve MUST remain disabled until an open_work choice is picked
    fireEvent.change(screen.getByLabelText(/Decision reason/i), { target: { value: "Reviewed impact." } });
    const approveBtn = screen.getByRole("button", { name: "Approve change" });
    expect(approveBtn).toBeDisabled();

    // Pick new_work_only -> approve becomes enabled
    fireEvent.click(screen.getByLabelText(/Apply for new work only/i));
    expect(approveBtn).toBeEnabled();
    fireEvent.click(approveBtn);

    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/data/label-changes/lc-1/decide")).toBe(true));
    expect(calls.find((c) => c.path === "/data/label-changes/lc-1/decide")?.body).toEqual({
      decision: "approve",
      reason: "Reviewed impact.",
      open_work: "new_work_only",
    });

    // Apply held Approved change
    fireEvent.click(screen.getByRole("button", { name: /Review lc-2/i }));
    const applyBtn = await screen.findByRole("button", { name: "Apply held change" });
    fireEvent.click(applyBtn);
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.path === "/data/label-changes/lc-2/apply")).toBe(true));
  });

  it("supports communications plan approval, withdrawal, exception decisions, and proposing a new label change", async () => {
    let planApproved = false;
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/data/label-changes") return { body: { changes: [scheduledChange] } };
      if (c.method === "GET" && c.path === "/datasets") {
        return { body: { total: 1, truncated: false, datasets: [{ id: "ds-1", dataset_id: "ds-1", kind: "table", name: "Advising Notes", department: "Student Affairs", organization: "SA", sensitivity_level: "Internal", fields: [], record_count: 10 }] } };
      }
      if (c.method === "GET" && c.path === "/admin/sensitivity-settings") {
        return { body: { categories: [{ id: "phi", name: "Health Information", source: "HIPAA", protected: true, detectors: [] }], detectors: [], presets: [] } };
      }
      if (c.method === "GET" && c.path === "/data/label-changes/lc-3") {
        return {
          body: {
            change: { ...scheduledChange, plan_approved_at: planApproved ? "2026-12-01T10:00:00Z" : null },
            evaluation: evalWithLockedOut,
            schedule: { ...scheduleBlock, plan_approved_at: planApproved ? "2026-12-01T10:00:00Z" : null, plan_approved_by: planApproved ? "steward@state.edu" : null },
          },
        };
      }
      if (c.method === "POST" && c.path === "/data/label-changes/lc-3/plan/approve") {
        planApproved = true;
        return { body: { id: "lc-3", status: "Scheduled", notices: { audience: 6, sent: 6, delivered: 6 } } };
      }
      if (c.method === "POST" && c.path === "/data/label-changes/lc-3/exceptions/ex-1/decide") {
        return { body: { ...scheduleBlock.exceptions[0], status: c.body.decision === "approve" ? "Approved" : "Declined" } };
      }
      if (c.method === "POST" && c.path === "/data/label-changes/lc-3/withdraw") {
        return { body: { id: "lc-3", status: "Withdrawn", told: 6, grants_revoked: 1 } };
      }
      if (c.method === "POST" && c.path === "/data/datasets/ds-1/label-changes") {
        return { status: 201, body: { ...pendingChange, id: "lc-new", kind: c.body.kind } };
      }
      if (c.method === "GET" && c.path === "/data/label-changes/lc-new") {
        return { body: { change: { ...pendingChange, id: "lc-new" }, evaluation: evalWithLockedOut } };
      }
    });

    render(<LabelChangesPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /Review lc-3/i }));

    // Communications plan visible
    expect(await screen.findByText(/People who will lose access/i)).toBeInTheDocument();
    expect(screen.getByText(/Access changes on 2027-01-15/i)).toBeInTheDocument();

    // Approve communications plan
    fireEvent.change(screen.getByLabelText(/Reason to approve plan/i), { target: { value: "Notice text verified." } });
    fireEvent.click(screen.getByRole("button", { name: "Approve communications plan" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/data/label-changes/lc-3/plan/approve")).toBe(true));
    expect(calls.find((c) => c.path === "/data/label-changes/lc-3/plan/approve")?.body).toEqual({ reason: "Notice text verified." });

    // Decide pending exception
    fireEvent.change(screen.getByLabelText("Decision reason for advisor@state.edu exception"), { target: { value: "Approved through end of term." } });
    fireEvent.click(screen.getByRole("button", { name: "Approve exception for advisor@state.edu" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/data/label-changes/lc-3/exceptions/ex-1/decide")).toBe(true));
    expect(calls.find((c) => c.path === "/data/label-changes/lc-3/exceptions/ex-1/decide")?.body).toEqual({
      decision: "approve",
      reason: "Approved through end of term.",
    });

    // Withdraw scheduled change
    fireEvent.change(screen.getByLabelText(/Reason to withdraw/i), { target: { value: "Delayed to next semester." } });
    fireEvent.click(screen.getByRole("button", { name: "Withdraw scheduled change" }));
    await waitFor(() => expect(calls.some((c) => c.path === "/data/label-changes/lc-3/withdraw")).toBe(true));
    expect(calls.find((c) => c.path === "/data/label-changes/lc-3/withdraw")?.body).toEqual({ reason: "Delayed to next semester." });

    // Propose a new floor label change
    fireEvent.click(screen.getByRole("button", { name: "Propose label change" }));
    const drawer = await screen.findByTestId("propose-label-change-drawer");
    fireEvent.change(within(drawer).getByLabelText(/Dataset/i), { target: { value: "ds-1" } });
    fireEvent.click(within(drawer).getByLabelText(/Health Information/i));
    fireEvent.change(within(drawer).getByLabelText(/Reason for label change/i), { target: { value: "Add PHI floor to advising notes." } });
    fireEvent.click(within(drawer).getByRole("button", { name: "Submit proposal" }));

    await waitFor(() => expect(calls.some((c) => c.path === "/data/datasets/ds-1/label-changes")).toBe(true));
    expect(calls.find((c) => c.path === "/data/datasets/ds-1/label-changes")?.body).toEqual({
      kind: "floor",
      floor: ["phi"],
      reason: "Add PHI floor to advising notes.",
    });
  });

  it("shows server errors visibly when a steward decision fails", async () => {
    stubServer((c) => {
      if (c.method === "GET" && c.path === "/data/label-changes") return { body: { changes: [pendingChange] } };
      if (c.method === "GET" && c.path === "/data/label-changes/lc-1") {
        return { body: { change: pendingChange, evaluation: { ...evalWithLockedOut, locked_out: { count: 0, people: [] }, decision: { ...evalWithLockedOut.decision, removes_protection: true, open_work_choice_required: false } } } };
      }
      if (c.method === "POST" && c.path === "/data/label-changes/lc-1/decide") {
        return { status: 403, body: { error: "The person who proposed a change that removes protection cannot approve it." } };
      }
    });

    render(<LabelChangesPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /Review lc-1/i }));
    await screen.findByTestId("label-change-evaluation");

    fireEvent.change(screen.getByLabelText(/Decision reason/i), { target: { value: "Approving my own change." } });
    fireEvent.click(screen.getByRole("button", { name: "Approve change" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/cannot approve it/i);
  });

  it("requires effective_at when scheduling on a date, allows declining without an open_work choice, and supports tags proposals", async () => {
    const calls = stubServer((c) => {
      if (c.method === "GET" && c.path === "/data/label-changes") return { body: { changes: [pendingChange] } };
      if (c.method === "GET" && c.path === "/data/label-changes/lc-1") {
        return { body: { change: pendingChange, evaluation: evalWithLockedOut } };
      }
      if (c.method === "POST" && c.path === "/data/label-changes/lc-1/decide") {
        return { body: { id: "lc-1", status: c.body.decision === "decline" ? "Declined" : "Scheduled" } };
      }
      if (c.method === "GET" && c.path === "/datasets") {
        return { body: { total: 1, truncated: false, datasets: [{ id: "ds-1", dataset_id: "ds-1", kind: "table", name: "Advising Notes", department: "Student Affairs", organization: "SA", sensitivity_level: "Internal", fields: [], record_count: 10 }] } };
      }
      if (c.method === "GET" && c.path === "/admin/sensitivity-settings") {
        return { body: { categories: [{ id: "phi", name: "Health Information", source: "HIPAA", protected: true, detectors: [] }], detectors: [], presets: [] } };
      }
      if (c.method === "POST" && c.path === "/data/datasets/ds-1/label-changes") {
        return { status: 201, body: { ...pendingChange, id: "lc-tags", kind: "tags" } };
      }
      if (c.method === "GET" && c.path === "/data/label-changes/lc-tags") {
        return { body: { change: { ...pendingChange, id: "lc-tags", kind: "tags" }, evaluation: evalWithLockedOut } };
      }
    });

    render(<LabelChangesPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /Review lc-1/i }));
    await screen.findByTestId("label-change-evaluation");

    // Decline works with just a reason, no open_work choice required
    fireEvent.change(screen.getByLabelText(/Decision reason/i), { target: { value: "Not ready yet." } });
    const declineBtn = screen.getByRole("button", { name: "Decline change" });
    expect(declineBtn).toBeEnabled();

    // Choosing "date" requires effective_at before Approve enables
    fireEvent.click(screen.getByLabelText(/Apply on a date/i));
    const approveBtn = screen.getByRole("button", { name: "Approve change" });
    expect(approveBtn).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Effective date and time/i), { target: { value: "2027-02-01T09:00" } });
    expect(approveBtn).toBeEnabled();
    fireEvent.click(approveBtn);

    await waitFor(() => expect(calls.some((c) => c.path === "/data/label-changes/lc-1/decide")).toBe(true));
    expect(calls.find((c) => c.path === "/data/label-changes/lc-1/decide")?.body).toEqual({
      decision: "approve",
      reason: "Not ready yet.",
      open_work: "date",
      effective_at: "2027-02-01T09:00:00Z",
    });

    // Propose a tags label change
    fireEvent.click(screen.getByRole("button", { name: "Propose label change" }));
    const drawer = await screen.findByTestId("propose-label-change-drawer");
    fireEvent.change(within(drawer).getByLabelText(/Dataset/i), { target: { value: "ds-1" } });
    fireEvent.change(within(drawer).getByLabelText(/Change kind/i), { target: { value: "tags" } });
    fireEvent.click(within(drawer).getByLabelText("Add tag phi"));
    fireEvent.change(within(drawer).getByLabelText(/Record IDs/i), { target: { value: "rec-1, rec-2" } });
    fireEvent.change(within(drawer).getByLabelText(/Reason for label change/i), { target: { value: "Tag clinic rows." } });
    fireEvent.click(within(drawer).getByRole("button", { name: "Submit proposal" }));

    await waitFor(() => expect(calls.some((c) => c.path === "/data/datasets/ds-1/label-changes")).toBe(true));
    expect(calls.find((c) => c.path === "/data/datasets/ds-1/label-changes")?.body).toEqual({
      kind: "tags",
      add: ["phi"],
      remove: [],
      records: ["rec-1", "rec-2"],
      reason: "Tag clinic rows.",
    });
  });
});

describe("UpcomingChangesBanner and PublishedAppView integration", () => {
  const upcoming = [
    {
      id: "lc-3",
      effective_at: "2027-01-15T09:00:00Z",
      days_left: 30,
      adds: ["phi"],
      removes: [],
      what: "From 2027-01-15, every row of this dataset will carry the label Health Information. You will lose access to them unless you ask for an exception.",
      you_lose_access: true,
      exception: null,
      ask_for_an_exception: "POST /api/v1/data/label-changes/lc-3/exceptions",
    },
  ];

  it("shows notice in UpcomingChangesBanner, submits an exception request, and surfaces server errors visibly", async () => {
    let shouldFail = true;
    const calls = stubServer((c) => {
      if (c.method === "POST" && c.path === "/data/label-changes/lc-3/exceptions") {
        if (shouldFail) {
          shouldFail = false;
          return { status: 400, body: { error: "An exception that ends before the change takes effect is no exception." } };
        }
        return {
          status: 201,
          body: {
            id: "ex-9",
            change_id: "lc-3",
            person: "advisor@state.edu",
            justification: c.body.justification,
            expires_at: c.body.expires_at,
            status: "Requested",
            requested_at: "2026-12-07T00:00:00Z",
            decided_by: null,
            decision_note: null,
            grant_id: null,
          },
        };
      }
    });

    render(<UpcomingChangesBanner changes={upcoming} />);
    expect(screen.getByText(/every row of this dataset will carry the label Health Information/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Request exception" }));
    const drawer = await screen.findByTestId("request-exception-drawer");

    fireEvent.change(within(drawer).getByLabelText(/Justification/i), { target: { value: "Need access for spring advising." } });
    fireEvent.change(within(drawer).getByLabelText(/Keep access until/i), { target: { value: "2027-01-10" } });
    fireEvent.click(within(drawer).getByRole("button", { name: "Submit exception request" }));

    // Server error displayed visibly
    expect(await within(drawer).findByRole("alert")).toHaveTextContent(/ends before the change takes effect/i);

    // Fix date and submit again
    fireEvent.change(within(drawer).getByLabelText(/Keep access until/i), { target: { value: "2027-02-15" } });
    fireEvent.click(within(drawer).getByRole("button", { name: "Submit exception request" }));

    await waitFor(() => expect(calls.filter((c) => c.path === "/data/label-changes/lc-3/exceptions")).toHaveLength(2));
    expect(calls[1].body).toEqual({
      justification: "Need access for spring advising.",
      expires_at: "2027-02-15T23:59:59Z",
    });
    expect(await screen.findByText(/Exception requested/i)).toBeInTheDocument();
  });

  it("surfaces UpcomingChangesBanner in PublishedAppView when table records return upcoming_changes", async () => {
    stubServer((c) => {
      if (c.method === "GET" && c.path === "/apps/advising/tables/notes/records") {
        return { body: { app_slug: "advising", table_id: "notes", records: [], upcoming_changes: upcoming } };
      }
      if (c.method === "GET" && c.path === "/apps/advising/records") {
        return { body: { app_slug: "advising", total: 0, records: [] } };
      }
    });

    const app = {
      slug: "advising",
      title: "Advising",
      orgCode: "SA",
      department: "Student Affairs",
      customDomain: "",
      verified: false,
      hermCapability: "",
      cedsDomain: "",
      status: "Published",
      updatedAt: "",
      recordsCount: 0,
      workspaceId: "ws-1",
      collaborators: [],
      manifest: {
        slug: "advising",
        title: "Advising",
        description: "",
        organization_code: "SA",
        department: "Student Affairs",
        custom_domain_verified: false,
        tables: [{ id: "notes", name: "Notes", slug: "notes", fields: [{ name: "title", label: "Title", field_type: "Text", required: false, ferpa_sensitive: false }] }],
        views: [{ id: "v1", table_id: "notes", title: "All", view_type: "Grid", fields: [{ name: "title", label: "Title", field_type: "Text", required: false, ferpa_sensitive: false }] }],
        ceds_mappings: {},
      },
    } as unknown as RegisteredApp;

    render(<PublishedAppView app={app} />);
    expect(await screen.findByText(/every row of this dataset will carry the label Health Information/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Request exception" })).toBeInTheDocument();
  });

  it("passes upcoming_changes through useAppRecords when a tableId is supplied", async () => {
    stubServer((c) => {
      if (c.method === "GET" && c.path === "/apps/advising/tables/notes/records") {
        return {
          body: {
            app_slug: "advising",
            table_id: "notes",
            records: [{ id: "r1", version: 1, data: { title: "Note 1" } }],
            upcoming_changes: upcoming,
          },
        };
      }
    });

    const { result } = renderHook(() => useAppRecords("advising", "notes"));
    await waitFor(() => expect(result.current.upcomingChanges).toHaveLength(1));
    expect(result.current.records).toHaveLength(1);
    expect(result.current.upcomingChanges[0].id).toBe("lc-3");
  });
});
