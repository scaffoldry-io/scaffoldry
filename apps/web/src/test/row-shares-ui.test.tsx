import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { RowShareDrawer } from "../RowShareDrawer";
import { RowSharesPanel } from "../admin/RowSharesPanel";
import { Access } from "../admin/Access";
import { ShareDialog } from "../ShareDialog";
import { apiClient, setAuthToken } from "../api";
import type { RowShare, RowShareAssessment } from "../sharesAndSystemUsersApi";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : status === 201 ? "Created" : "Error",
    json: async () => body,
  } as Response;
}

const sampleAssessment = (over: Partial<RowShareAssessment> = {}): RowShareAssessment => ({
  version: 1,
  source: "server_precheck",
  reason: { fits: "not_assessed", characters: 10, short: true },
  exposure: {
    rows: 2,
    rows_inside_default: 0,
    rows_beyond_default: 1,
    rows_restricted: 1,
    fields: ["student", "amount"],
    access: "write",
    categories: ["ferpa"],
    protected_fields: ["amount"],
  },
  duration: { days: 120, max_days: 90, too_long: true },
  unusual: ["write_access", "restricted_category", "longer_than_setting", "protected_field", "short_justification"],
  narrative: null,
  advisory: "These are the server's own checks, with no model. They are advice. A person decides.",
  ...over,
});

const sampleShare = (over: Partial<RowShare> = {}): RowShare => ({
  id: "sh-1",
  dataset_id: "ds-awards",
  status: "Requested",
  kind: "restricted",
  grantee: "dana@state.edu",
  access: "write",
  fields: ["student", "amount"],
  records: ["rec-1", "rec-2"],
  categories: ["ferpa"],
  justification: "Short note",
  requested_by: "alice@state.edu",
  requested_at: "2026-11-01T10:00:00Z",
  expires_at: "2026-12-30T23:59:59Z",
  assessment: sampleAssessment(),
  decided_by: null,
  decided_at: null,
  decision_note: null,
  ended_at: null,
  ...over,
});

beforeEach(() => {
  localStorage.setItem("scaffoldry_token", "test-token");
  setAuthToken("test-token");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RowShareDrawer", () => {
  it("requests a row share and displays server assessment counts, duration, and unusual flags", async () => {
    const created = {
      ...sampleShare(),
      next: "A steward other than you and the grantee decides it: POST /api/v1/data/row-shares/sh-1/decide. Nothing opens before then.",
    };
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(created, 201));
    global.fetch = fetchMock as unknown as typeof fetch;

    render(
      <RowShareDrawer
        open
        onClose={vi.fn()}
        datasetId="ds-awards"
        datasetLabel="Awards"
        recordIds={["rec-1", "rec-2"]}
        availableFields={["student", "amount", "notes"]}
      />,
    );

    fireEvent.change(screen.getByLabelText(/grantee/i), { target: { value: "dana@state.edu" } });
    fireEvent.click(screen.getByRole("radio", { name: /read and write/i }));
    fireEvent.click(screen.getByLabelText("student"));
    fireEvent.click(screen.getByLabelText("amount"));
    fireEvent.change(screen.getByLabelText(/justification/i), { target: { value: "Short note" } });
    fireEvent.change(screen.getByLabelText(/expiry date/i), { target: { value: "2026-12-30" } });

    fireEvent.click(screen.getByRole("button", { name: /request row share/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/v1/data/datasets/ds-awards/row-shares");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer test-token");
    expect(JSON.parse(init.body)).toEqual({
      records: ["rec-1", "rec-2"],
      fields: ["student", "amount"],
      access: "write",
      grantee: "dana@state.edu",
      justification: "Short note",
      expires_at: "2026-12-30T23:59:59Z",
    });

    const assessment = await screen.findByTestId("row-share-assessment");
    expect(within(assessment).getByText(/inside default/i)).toBeInTheDocument();
    expect(within(assessment).getByText(/beyond default/i)).toBeInTheDocument();
    expect(within(assessment).getByText(/restricted rows/i)).toBeInTheDocument();
    expect(within(assessment).getByText(/120 days/i)).toBeInTheDocument();
    expect(within(assessment).getByText(/90 days/i)).toBeInTheDocument();
    expect(within(assessment).getByText("Write access")).toBeInTheDocument();
    expect(within(assessment).getByText("Restricted category")).toBeInTheDocument();
    expect(within(assessment).getByText("Longer than policy limit")).toBeInTheDocument();
    expect(within(assessment).getByText("Protected field")).toBeInTheDocument();
    expect(within(assessment).getByText("Short justification")).toBeInTheDocument();
    expect(within(assessment).getByText(/These are the server's own checks/i)).toBeInTheDocument();
  });

  it("shows a plain notice when the grantee already has access (HTTP 200 stored: false)", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        stored: false,
        kind: "default",
        why: "This person already reads this, so a share is not needed. Nothing was stored and nothing changed.",
      }),
    ) as unknown as typeof fetch;

    render(
      <RowShareDrawer
        open
        onClose={vi.fn()}
        datasetId="ds-awards"
        recordIds={["rec-1"]}
        availableFields={["student"]}
      />,
    );

    fireEvent.change(screen.getByLabelText(/grantee/i), { target: { value: "dana@state.edu" } });
    fireEvent.click(screen.getByLabelText("student"));
    fireEvent.change(screen.getByLabelText(/justification/i), { target: { value: "Reviewing award record" } });
    fireEvent.change(screen.getByLabelText(/expiry date/i), { target: { value: "2026-12-30" } });
    fireEvent.click(screen.getByRole("button", { name: /request row share/i }));

    expect(await screen.findByText(/This person already reads this/i)).toBeInTheDocument();
  });

  it("renders a visible error alert on 400 response", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      jsonResponse({ error: "expires_at is in the past", code: "bad_request" }, 400),
    ) as unknown as typeof fetch;

    render(
      <RowShareDrawer
        open
        onClose={vi.fn()}
        datasetId="ds-awards"
        recordIds={["rec-1"]}
        availableFields={["student"]}
      />,
    );

    fireEvent.change(screen.getByLabelText(/grantee/i), { target: { value: "dana@state.edu" } });
    fireEvent.click(screen.getByLabelText("student"));
    fireEvent.change(screen.getByLabelText(/justification/i), { target: { value: "Checking past date error" } });
    fireEvent.change(screen.getByLabelText(/expiry date/i), { target: { value: "2020-01-01" } });
    fireEvent.click(screen.getByRole("button", { name: /request row share/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/expires_at is in the past/i);
  });
});

describe("ShareDialog row-share integration", () => {
  it("opens RowShareDrawer when dataset context is provided", async () => {
    vi.spyOn(apiClient, "listShares").mockResolvedValue({
      shares: [],
      options: { scopes: ["institution"], public: { allowed: false, reason: null }, default_days: 30, max_days: 90 },
    });

    render(
      <ShareDialog
        appSlug="grants"
        viewId="v1"
        viewName="Awards"
        datasetId="ds-awards"
        recordIds={["rec-1"]}
        availableFields={["student", "amount"]}
      />,
    );

    const openBtn = await screen.findByRole("button", { name: /share specific rows/i });
    fireEvent.click(openBtn);
    expect(await screen.findByTestId("row-share-drawer")).toBeInTheDocument();
  });
});

describe("RowSharesPanel and Access integration", () => {
  it("lists pending requests with assessments and lets a steward approve or decline with a required reason", async () => {
    const pending1 = sampleShare({ id: "sh-1", grantee: "dana@state.edu" });
    const pending2 = sampleShare({
      id: "sh-2",
      grantee: "evan@state.edu",
      access: "read",
      kind: "beyond",
      assessment: sampleAssessment({
        exposure: {
          rows: 1,
          rows_inside_default: 0,
          rows_beyond_default: 1,
          rows_restricted: 0,
          fields: ["student"],
          access: "read",
          categories: [],
          protected_fields: [],
        },
        duration: { days: 14, max_days: 90, too_long: false },
        unusual: [],
      }),
    });

    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/data/datasets") {
        return Promise.resolve(
          jsonResponse({
            total: 1,
            datasets: [{ id: "ds-awards", app_slug: "grants", app_title: "Grants", table_id: "awards", name: "Awards" }],
          }),
        );
      }
      if (url === "/api/v1/data/datasets/ds-awards/row-shares?status=Requested") {
        return Promise.resolve(jsonResponse({ shares: [pending1, pending2] }));
      }
      if (url === "/api/v1/data/datasets/ds-awards/row-shares?status=Live") {
        return Promise.resolve(jsonResponse({ shares: [] }));
      }
      if (url === "/api/v1/data/row-shares/sh-1/decide" && init?.method === "POST") {
        return Promise.resolve(jsonResponse({ ...pending1, status: "Approved" }));
      }
      if (url === "/api/v1/data/row-shares/sh-2/decide" && init?.method === "POST") {
        return Promise.resolve(jsonResponse({ ...pending2, status: "Declined" }));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<RowSharesPanel />);

    const card1 = await screen.findByTestId("row-share-pending-sh-1");
    expect(within(card1).getByText(/dana@state\.edu/)).toBeInTheDocument();
    expect(within(card1).getByText("Restricted category")).toBeInTheDocument();
    expect(within(card1).getByText(/120 days/i)).toBeInTheDocument();

    fireEvent.click(within(card1).getByRole("button", { name: /^approve/i }));
    const confirmApprove = await screen.findByRole("button", { name: /approve row share/i });
    expect(confirmApprove).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/reason for decision/i), { target: { value: "Steward verified need" } });
    fireEvent.click(confirmApprove);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/data/row-shares/sh-1/decide",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ decision: "approve", reason: "Steward verified need" }),
        }),
      ),
    );

    const card2 = await screen.findByTestId("row-share-pending-sh-2");
    fireEvent.click(within(card2).getByRole("button", { name: /^decline/i }));
    const confirmDecline = await screen.findByRole("button", { name: /decline row share/i });
    expect(confirmDecline).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/reason for decision/i), { target: { value: "Outside scope" } });
    fireEvent.click(confirmDecline);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/data/row-shares/sh-2/decide",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ decision: "decline", reason: "Outside scope" }),
        }),
      ),
    );
  });

  it("displays live shares and revokes a live share early with a required reason", async () => {
    const live = sampleShare({
      id: "sh-live",
      status: "Approved",
      decided_by: "steward@state.edu",
      decided_at: "2026-11-02T10:00:00Z",
      decision_note: "Approved for audit",
    });

    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/data/datasets") {
        return Promise.resolve(
          jsonResponse({
            total: 1,
            datasets: [{ id: "ds-awards", app_slug: "grants", app_title: "Grants", table_id: "awards", name: "Awards" }],
          }),
        );
      }
      if (url === "/api/v1/data/datasets/ds-awards/row-shares?status=Requested") {
        return Promise.resolve(jsonResponse({ shares: [] }));
      }
      if (url === "/api/v1/data/datasets/ds-awards/row-shares?status=Live") {
        return Promise.resolve(jsonResponse({ shares: [live] }));
      }
      if (url === "/api/v1/data/row-shares/sh-live/withdraw" && init?.method === "POST") {
        return Promise.resolve(jsonResponse({ ...live, status: "Withdrawn" }));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<RowSharesPanel />);

    const liveCard = await screen.findByTestId("row-share-live-sh-live");
    expect(within(liveCard).getByText(/dana@state\.edu/)).toBeInTheDocument();
    expect(within(liveCard).getByText(/steward@state\.edu/)).toBeInTheDocument();

    fireEvent.click(within(liveCard).getByRole("button", { name: /revoke/i }));
    const confirmRevoke = await screen.findByRole("button", { name: /revoke row share/i });
    expect(confirmRevoke).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/reason for decision/i), { target: { value: "Audit completed early" } });
    fireEvent.click(confirmRevoke);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/data/row-shares/sh-live/withdraw",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ reason: "Audit completed early" }),
        }),
      ),
    );
  });

  it("shows a visible error on 403 when listing or deciding row shares", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/v1/data/datasets") {
        return Promise.resolve(
          jsonResponse({
            total: 1,
            datasets: [{ id: "ds-awards", app_slug: "grants", app_title: "Grants", table_id: "awards", name: "Awards" }],
          }),
        );
      }
      if (url.includes("/row-shares")) {
        return Promise.resolve(
          jsonResponse(
            {
              error: "Only the owners of the rows, the dataset's steward, a Platform Admin or a compliance officer list its shares",
              code: "forbidden",
            },
            403,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<RowSharesPanel />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Only the owners of the rows/i);
  });

  it("shows a visible error alert on 403 when a requester tries to decide their own share", async () => {
    const pending = sampleShare({ id: "sh-self" });
    global.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/data/datasets") {
        return Promise.resolve(
          jsonResponse({
            total: 1,
            datasets: [{ id: "ds-awards", app_slug: "grants", app_title: "Grants", table_id: "awards", name: "Awards" }],
          }),
        );
      }
      if (url === "/api/v1/data/datasets/ds-awards/row-shares?status=Requested") {
        return Promise.resolve(jsonResponse({ shares: [pending] }));
      }
      if (url === "/api/v1/data/datasets/ds-awards/row-shares?status=Live") {
        return Promise.resolve(jsonResponse({ shares: [] }));
      }
      if (url === "/api/v1/data/row-shares/sh-self/decide" && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse(
            { error: "Nobody decides a share they asked for or that is for them. A second person must", code: "forbidden" },
            403,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    }) as unknown as typeof fetch;

    render(<RowSharesPanel />);
    const card = await screen.findByTestId("row-share-pending-sh-self");
    fireEvent.click(within(card).getByRole("button", { name: /^approve/i }));
    fireEvent.change(await screen.findByLabelText(/reason for decision/i), { target: { value: "Self approval attempt" } });
    fireEvent.click(screen.getByRole("button", { name: /approve row share/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Nobody decides a share they asked for/i);
  });

  it("is wired into Access as the Row shares tab", async () => {
    vi.spyOn(apiClient, "getCurrentUser").mockResolvedValue({
      user: { eppn: "admin@state.edu", name: "Admin", affiliation: "central_admin" },
      is_impersonating: false,
      original_admin: null,
      is_platform_admin: true,
    });
    vi.spyOn(apiClient, "accessHierarchies").mockResolvedValue([]);
    vi.spyOn(apiClient, "accessGrants").mockResolvedValue({ grants: [], changes: [], next_cursor: null });

    global.fetch = vi.fn().mockImplementation((url: string) => {
      if (url === "/api/v1/data/datasets") {
        return Promise.resolve(jsonResponse({ total: 0, datasets: [] }));
      }
      return Promise.resolve(jsonResponse({ shares: [] }));
    }) as unknown as typeof fetch;

    render(<Access />);
    fireEvent.click(await screen.findByRole("tab", { name: /row shares/i }));
    expect(await screen.findByTestId("row-shares-panel")).toBeInTheDocument();
  });
});
