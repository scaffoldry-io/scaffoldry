import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { FlowSystemUserPanel } from "../admin/FlowSystemUserPanel";
import { Flows } from "../admin/Flows";
import { apiClient, setAuthToken, type AdminFlow } from "../api";
import type { SystemUserGrant, SystemUserView } from "../sharesAndSystemUsersApi";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : status === 201 ? "Created" : "Error",
    json: async () => body,
  } as Response;
}

const sampleFlow = (over: Partial<AdminFlow> = {}): AdminFlow => ({
  rule_id: "flow-1",
  name: "Open aid file",
  app_slug: "admissions",
  version: 2,
  home_workspace: "ws-a",
  home_workspace_name: "Admissions",
  crosses_workspaces: true,
  reads_sensitive: false,
  parties: [{ workspace_id: "ws-a", name: "Admissions", approved_by: "owner@state.edu", approved_at: "2026-11-10T09:00:00Z" }],
  grants: "This flow may read Students: email.",
  last_run: { at: "2026-11-14T08:00:00Z", status: "Completed" },
  runs_last_7_days: 5,
  failures_last_7_days: 0,
  state: "Active",
  ...over,
});

const sampleGrant = (over: Partial<SystemUserGrant> = {}): SystemUserGrant => ({
  id: "grant-1",
  flow_id: "flow-1",
  dataset: "ds-awards",
  app_slug: "aid",
  table_id: "awards",
  action: "read",
  fields: ["amount", "status"],
  reason: "Sync aid status to admissions",
  approved_by: "aid.steward@state.edu",
  approved_at: "2026-11-01T10:00:00Z",
  review_by: "2027-06-01T23:59:59Z",
  status: "Active",
  sentence: "May read Financial Aid / Awards: amount, status.",
  revoked_by: null,
  revoke_reason: null,
  ...over,
});

const sampleSystemUser = (over: Partial<SystemUserView> = {}): SystemUserView => ({
  flow_id: "flow-1",
  identity: "flow:flow-1",
  app_slug: "admissions",
  name: "Open aid file",
  notes: "Syncs award records",
  owner: {
    kind: "position",
    id: "aid_director@22222222-2222-2222-2222-222222222222",
    people: ["director@state.edu"],
  },
  created_by: "owner@state.edu",
  created_at: "2026-11-01T09:00:00Z",
  grants: [sampleGrant()],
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

describe("Flows and FlowSystemUserPanel", () => {
  it("opens from Flows and registers a flow as a system user with an owner", async () => {
    vi.spyOn(apiClient, "adminFlows").mockResolvedValue({ flows: [sampleFlow()] });

    const created = sampleSystemUser({ grants: [] });
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/data/system-users/flow-1" && (!init?.method || init.method === "GET")) {
        return Promise.resolve(jsonResponse({ error: "System user not found", code: "not_found" }, 404));
      }
      if (url === "/api/v1/data/system-users" && init?.method === "POST") {
        return Promise.resolve(jsonResponse(created, 201));
      }
      if (url === "/api/v1/data/datasets") {
        return Promise.resolve(
          jsonResponse({
            total: 1,
            datasets: [{ id: "ds-awards", app_slug: "aid", app_title: "Financial Aid", table_id: "awards", name: "Awards" }],
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<Flows />);
    fireEvent.click(await screen.findByRole("button", { name: /system user for open aid file/i }));

    expect(await screen.findByText(/not registered as a system user/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/owner kind/i), { target: { value: "position" } });
    fireEvent.change(screen.getByLabelText(/owner id/i), {
      target: { value: "aid_director@22222222-2222-2222-2222-222222222222" },
    });
    fireEvent.change(screen.getByLabelText(/notes/i), { target: { value: "Syncs award records" } });
    fireEvent.click(screen.getByRole("button", { name: /register system user/i }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/data/system-users",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            flow_id: "flow-1",
            owner: { kind: "position", id: "aid_director@22222222-2222-2222-2222-222222222222" },
            name: "Open aid file",
            notes: "Syncs award records",
          }),
        }),
      ),
    );

    expect(await screen.findByText("flow:flow-1")).toBeInTheDocument();
    expect(screen.getByText(/director@state\.edu/)).toBeInTheDocument();
  });

  it("displays grant sentences, approves a scoped dataset grant, and revokes an active grant", async () => {
    const newGrant = sampleGrant({
      id: "grant-2",
      action: "write",
      fields: ["note", "status"],
      reason: "Automation updates award status",
      review_by: "2026-12-15T23:59:59Z",
      sentence: "May set Financial Aid / Awards: note, status.",
    });

    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/data/system-users/flow-1" && (!init?.method || init.method === "GET")) {
        return Promise.resolve(jsonResponse(sampleSystemUser()));
      }
      if (url === "/api/v1/data/datasets") {
        return Promise.resolve(
          jsonResponse({
            total: 1,
            datasets: [{ id: "ds-awards", app_slug: "aid", app_title: "Financial Aid", table_id: "awards", name: "Awards" }],
          }),
        );
      }
      if (url === "/api/v1/data/system-users/flow-1/grants" && init?.method === "POST") {
        return Promise.resolve(jsonResponse(newGrant, 201));
      }
      if (url === "/api/v1/data/system-users/flow-1/grants/grant-1/revoke" && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse(
            sampleGrant({
              status: "Revoked",
              revoked_by: "owner@state.edu",
              revoke_reason: "Automation retired",
            }),
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<FlowSystemUserPanel flowId="flow-1" flowName="Open aid file" appSlug="admissions" />);

    const grantItem = await screen.findByTestId("system-grant-grant-1");
    expect(within(grantItem).getByText("May read Financial Aid / Awards: amount, status.")).toBeInTheDocument();
    expect(within(grantItem).getByText("Active")).toBeInTheDocument();

    // Approve a scoped write grant
    fireEvent.change(screen.getByLabelText(/^dataset/i), { target: { value: "ds-awards" } });
    fireEvent.change(screen.getByLabelText(/^action/i), { target: { value: "write" } });
    fireEvent.change(screen.getByLabelText(/^fields/i), { target: { value: "status, note" } });
    fireEvent.change(screen.getByLabelText(/review date/i), { target: { value: "2026-12-15" } });
    fireEvent.change(screen.getByLabelText(/^reason/i), { target: { value: "Automation updates award status" } });
    fireEvent.click(screen.getByRole("button", { name: /approve grant/i }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/data/system-users/flow-1/grants",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            dataset: "ds-awards",
            action: "write",
            fields: ["status", "note"],
            review_by: "2026-12-15T23:59:59Z",
            reason: "Automation updates award status",
          }),
        }),
      ),
    );

    expect(await screen.findByText("May set Financial Aid / Awards: note, status.")).toBeInTheDocument();

    // Revoke grant-1 with required reason
    fireEvent.click(within(screen.getByTestId("system-grant-grant-1")).getByRole("button", { name: /revoke/i }));
    const confirmRevoke = await screen.findByRole("button", { name: /revoke grant/i });
    expect(confirmRevoke).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/reason for decision/i), { target: { value: "Automation retired" } });
    fireEvent.click(confirmRevoke);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/data/system-users/flow-1/grants/grant-1/revoke",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ reason: "Automation retired" }),
        }),
      ),
    );

    const revokedItem = await screen.findByTestId("system-grant-grant-1");
    expect(within(revokedItem).getByText("Revoked")).toBeInTheDocument();
    expect(within(revokedItem).queryByRole("button", { name: /revoke/i })).not.toBeInTheDocument();
  });

  it("shows visible errors on 403 and 400 responses and does not mask 403 as unregistered", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      jsonResponse({ error: "Only the owner of this automation manages it", code: "forbidden" }, 403),
    ) as unknown as typeof fetch;

    const { unmount } = render(<FlowSystemUserPanel flowId="flow-1" flowName="Open aid file" />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Only the owner of this automation/i);
    expect(screen.queryByRole("button", { name: /register system user/i })).not.toBeInTheDocument();
    unmount();

    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/data/system-users/flow-1") {
        return Promise.resolve(jsonResponse(sampleSystemUser({ grants: [] })));
      }
      if (url === "/api/v1/data/datasets") {
        return Promise.resolve(
          jsonResponse({
            total: 1,
            datasets: [{ id: "ds-awards", app_slug: "aid", app_title: "Financial Aid", table_id: "awards", name: "Awards" }],
          }),
        );
      }
      if (url === "/api/v1/data/system-users/flow-1/grants" && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse(
            {
              error: "'ssn' is a sensitive field. An automation is not given a sensitive field",
              code: "bad_request",
            },
            400,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<FlowSystemUserPanel flowId="flow-1" flowName="Open aid file" />);
    await screen.findByLabelText(/^dataset/i);
    fireEvent.change(screen.getByLabelText(/^fields/i), { target: { value: "ssn" } });
    fireEvent.change(screen.getByLabelText(/review date/i), { target: { value: "2026-12-15" } });
    fireEvent.change(screen.getByLabelText(/^reason/i), { target: { value: "Trying sensitive field" } });
    fireEvent.click(screen.getByRole("button", { name: /approve grant/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/An automation is not given a sensitive field/i);
  });

  it("shows a visible error on 403 when approving a grant the caller does not hold", async () => {
    global.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/data/system-users/flow-1") {
        return Promise.resolve(jsonResponse(sampleSystemUser({ grants: [] })));
      }
      if (url === "/api/v1/data/datasets") {
        return Promise.resolve(
          jsonResponse({
            total: 1,
            datasets: [{ id: "ds-awards", app_slug: "aid", app_title: "Financial Aid", table_id: "awards", name: "Awards" }],
          }),
        );
      }
      if (url === "/api/v1/data/system-users/flow-1/grants" && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse(
            {
              error: "You do not hold read access to Financial Aid / Awards: amount yourself. Nobody can grant more access than they hold.",
              code: "forbidden",
            },
            403,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    }) as unknown as typeof fetch;

    render(<FlowSystemUserPanel flowId="flow-1" flowName="Open aid file" />);
    await screen.findByLabelText(/^dataset/i);
    fireEvent.change(screen.getByLabelText(/^fields/i), { target: { value: "amount" } });
    fireEvent.change(screen.getByLabelText(/review date/i), { target: { value: "2026-12-15" } });
    fireEvent.change(screen.getByLabelText(/^reason/i), { target: { value: "Need read access" } });
    fireEvent.click(screen.getByRole("button", { name: /approve grant/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Nobody can grant more access than they hold/i);
  });
});
