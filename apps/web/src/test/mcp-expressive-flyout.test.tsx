import "@testing-library/jest-dom";
import React, { useState } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { McpConnectFlyout } from "../McpConnectFlyout";
import { TodayHome } from "../TodayHome";
import AdminDesk from "../AdminDesk";
import { setAuthToken } from "../api";

describe("McpConnectFlyout (MCP-Native Paradigm Hub)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    localStorage.setItem("scaffoldry_token", "session-tok");
    setAuthToken("session-tok");
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("displays live /api/v1/mcp URL, enforces max-3 toolsets, reflects mcp:<toolset> OAuth scopes in snippets, mints personal token cleanly without scope, never stores secret in localStorage, and clears secret on close", async () => {
    const mintedSecret = "scf_agent_live_once_998877";
    const postBodies: any[] = [];

    global.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      const path = String(url).replace(/^.*\/api\/v1/, "").split("?")[0];
      if (path === "/me/proposals/to-decide") {
        return Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          json: async () => ({ proposals: [] }),
        });
      }
      if (path === "/auth/tokens" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        postBodies.push(body);
        return Promise.resolve({
          ok: true,
          status: 201,
          statusText: "Created",
          json: async () => ({
            id: "tok-mcp-1",
            token: mintedSecret,
            label: body.label,
            kind: body.kind,
            created_at: "2026-12-08T00:00:00Z",
            expires_at: "2027-01-07T00:00:00Z",
            scope: body.scope ?? null,
          }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, statusText: "OK", json: async () => ({}) });
    }) as unknown as typeof fetch;

    const Wrapper = () => {
      const [open, setOpen] = useState(true);
      return (
        <div>
          <button type="button" data-testid="reopen-flyout-btn" onClick={() => setOpen(true)}>
            Reopen
          </button>
          <McpConnectFlyout
            open={open}
            onClose={() => setOpen(false)}
            isAdmin={true}
            eppn="jordan.lee@state.edu"
          />
        </div>
      );
    };

    render(<Wrapper />);

    // Live MCP endpoint banner
    const expectedUrl = `${window.location.origin}/api/v1/mcp`;
    expect(screen.getByTestId("mcp-endpoint-url")).toHaveTextContent(expectedUrl);
    expect(screen.getByText(/Scaffoldry runs no model\./i)).toBeInTheDocument();

    // Toolset rule: core is always on & disabled; max 3 chosen from data, build, access, governance, admin
    expect(screen.getByText(/Choose up to 3 toolsets\. Core is always included\./i)).toBeInTheDocument();
    const coreBox = screen.getByRole("checkbox", { name: /Core:/i });
    const dataBox = screen.getByRole("checkbox", { name: /Data:/i });
    const buildBox = screen.getByRole("checkbox", { name: /Build:/i });
    const accessBox = screen.getByRole("checkbox", { name: /Access:/i });
    const governanceBox = screen.getByRole("checkbox", { name: /Governance:/i });
    const adminBox = screen.getByRole("checkbox", { name: /Admin:/i });

    expect(coreBox).toBeChecked();
    expect(coreBox).toBeDisabled();
    expect(dataBox).toBeChecked();
    expect(buildBox).not.toBeChecked();
    expect(accessBox).not.toBeChecked();
    expect(governanceBox).not.toBeChecked();
    expect(adminBox).not.toBeChecked();

    // Pick 2 more (total 3 chosen: data, build, governance) -> 4th & 5th unticked boxes become disabled
    fireEvent.click(buildBox);
    fireEvent.click(governanceBox);

    expect(buildBox).toBeChecked();
    expect(governanceBox).toBeChecked();
    expect(accessBox).toBeDisabled();
    expect(adminBox).toBeDisabled();

    // Unticking one re-enables the others
    fireEvent.click(governanceBox);
    expect(accessBox).toBeEnabled();
    expect(adminBox).toBeEnabled();
    fireEvent.click(governanceBox);

    // Client quick-setup tabs switch cleanly and reflect live MCP URL + mcp:<toolset> OAuth scopes (never mcp:core)
    const claudeSnippet = screen.getByTestId("mcp-client-snippet");
    expect(claudeSnippet).toHaveTextContent(expectedUrl);
    expect(claudeSnippet).toHaveTextContent("mcp:data mcp:build mcp:governance");
    expect(claudeSnippet.textContent).not.toContain("mcp:core");

    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    const codexSnippet = screen.getByTestId("mcp-client-snippet");
    expect(codexSnippet).toHaveTextContent(expectedUrl);
    expect(codexSnippet).toHaveTextContent('"mcp:data"');
    expect(codexSnippet).toHaveTextContent('"mcp:build"');
    expect(codexSnippet).toHaveTextContent('"mcp:governance"');
    expect(codexSnippet.textContent).not.toContain("mcp:core");

    fireEvent.click(screen.getByRole("tab", { name: "MCP JSON" }));
    const jsonSnippet = screen.getByTestId("mcp-client-snippet");
    expect(jsonSnippet).toHaveTextContent(expectedUrl);
    expect(jsonSnippet).toHaveTextContent('"scope": "mcp:data mcp:build mcp:governance"');
    expect(jsonSnippet.textContent).not.toContain("mcp:core");

    // Default mode: Personal agent token omits `scope` so live POST /api/v1/auth/tokens returns 201
    expect(screen.getByTestId("mcp-limit-token-toggle")).not.toBeChecked();
    fireEvent.change(screen.getByLabelText(/Token label/i), { target: { value: "Claude Code Desk" } });
    fireEvent.change(screen.getByLabelText(/Expires in days/i), { target: { value: "14" } });
    fireEvent.submit(screen.getByTestId("mcp-mint-token-form"));

    await waitFor(() => {
      expect(postBodies).toHaveLength(1);
    });
    expect(postBodies[0]).toEqual({
      label: "Claude Code Desk",
      days: 14,
      kind: "agent",
    });
    expect("scope" in postBodies[0]).toBe(false);

    // Secret shown once in read-only copyable box
    const secretInput = (await screen.findByTestId("mcp-minted-secret-input")) as HTMLInputElement;
    expect(secretInput).toHaveAttribute("readonly");
    expect(secretInput.value).toBe(mintedSecret);
    expect(screen.getByText(/Copy this token now\. It is not shown again\./i)).toBeInTheDocument();

    // Secret is NEVER written to localStorage
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      const v = k ? localStorage.getItem(k) || "" : "";
      expect(v).not.toContain(mintedSecret);
    }

    // Close and reopen: secret is cleared
    fireEvent.click(screen.getByTestId("mcp-connect-flyout-close"));
    expect(screen.queryByTestId("mcp-connect-flyout")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("reopen-flyout-btn"));
    expect(await screen.findByTestId("mcp-connect-flyout")).toBeInTheDocument();
    expect(screen.queryByTestId("mcp-minted-secret-input")).not.toBeInTheDocument();
  });

  it("supports optional app + table token limiting with valid TokenScope payload (apps, tables, ops, toolsets)", async () => {
    const postBodies: any[] = [];

    global.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      const path = String(url).replace(/^.*\/api\/v1/, "").split("?")[0];
      if (path === "/me/proposals/to-decide") {
        return Promise.resolve({ ok: true, status: 200, statusText: "OK", json: async () => ({ proposals: [] }) });
      }
      if (path === "/auth/tokens" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        postBodies.push(body);
        return Promise.resolve({
          ok: true,
          status: 201,
          statusText: "Created",
          json: async () => ({
            id: "tok-limited-1",
            token: "scf_limited_secret_456",
            label: body.label,
            kind: body.kind,
            created_at: "2026-12-08T00:00:00Z",
            expires_at: "2027-01-07T00:00:00Z",
            scope: body.scope,
          }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, statusText: "OK", json: async () => ({}) });
    }) as unknown as typeof fetch;

    render(<McpConnectFlyout open={true} onClose={vi.fn()} isAdmin={false} />);

    // Pick data + build toolsets
    fireEvent.click(screen.getByRole("checkbox", { name: /Build:/i }));

    // Enable optional app & table limit
    const limitToggle = screen.getByTestId("mcp-limit-token-toggle");
    fireEvent.click(limitToggle);
    expect(limitToggle).toBeChecked();

    // Missing app/table triggers visible validation alert instead of sending an invalid scope
    fireEvent.change(screen.getByLabelText(/Token label/i), { target: { value: "Bio Lab Bot" } });
    fireEvent.submit(screen.getByTestId("mcp-mint-token-form"));
    expect(await screen.findByTestId("mcp-mint-error")).toHaveAttribute("role", "alert");
    expect(postBodies).toHaveLength(0);

    // Fill app slug, table ID, and ops (read + create)
    fireEvent.change(screen.getByLabelText(/App slug/i), { target: { value: "bio-lab-inventory" } });
    fireEvent.change(screen.getByLabelText(/Table ID/i), { target: { value: "specimens" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /^Create$/i }));
    fireEvent.submit(screen.getByTestId("mcp-mint-token-form"));

    await waitFor(() => {
      expect(postBodies).toHaveLength(1);
    });
    expect(postBodies[0]).toEqual({
      label: "Bio Lab Bot",
      days: 30,
      kind: "agent",
      scope: {
        apps: ["bio-lab-inventory"],
        tables: {
          specimens: ["read", "create"],
        },
        toolsets: ["data", "build"],
      },
    });

    const secretInput = (await screen.findByTestId("mcp-minted-secret-input")) as HTMLInputElement;
    expect(secretInput.value).toBe("scf_limited_secret_456");
  });

  it("hides the admin toolset for non-admin users", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({ proposals: [] }),
    }) as unknown as typeof fetch;

    render(
      <McpConnectFlyout
        open={true}
        onClose={vi.fn()}
        isAdmin={false}
        eppn="sarah.connor@state.edu"
      />
    );

    expect(screen.getByRole("checkbox", { name: /Data:/i })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Admin:/i })).not.toBeInTheDocument();
  });

  it("loads and renders waiting proposals from GET /api/v1/me/proposals/to-decide and surfaces errors visibly", async () => {
    const onNavigateToProposals = vi.fn();

    global.fetch = vi.fn().mockImplementation((url: string) => {
      const path = String(url).replace(/^.*\/api\/v1/, "").split("?")[0];
      if (path === "/me/proposals/to-decide") {
        return Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          json: async () => ({
            proposals: [
              {
                proposal_id: "prop-42",
                workspace_id: "ws-bio-lab",
                app_slug: "bio-lab-inventory",
                summary: "Add biosafety level column to specimens table",
                proposed_by: "claude-agent@state.edu",
                created_at: "2026-12-08T01:15:00Z",
                tier: "Moderate",
                path: "second_person",
                reasons: ["Changes a restricted table schema"],
              },
            ],
          }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, statusText: "OK", json: async () => ({}) });
    }) as unknown as typeof fetch;

    const { unmount } = render(
      <McpConnectFlyout
        open={true}
        onClose={vi.fn()}
        isAdmin={false}
        onNavigateToProposals={onNavigateToProposals}
      />
    );

    const list = await screen.findByTestId("mcp-pending-proposals");
    expect(within(list).getByText("Add biosafety level column to specimens table")).toBeInTheDocument();
    expect(within(list).getByText(/bio-lab-inventory/)).toBeInTheDocument();
    expect(within(list).getByText(/Moderate/i)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("mcp-review-proposal-prop-42"));
    expect(onNavigateToProposals).toHaveBeenCalledWith("prop-42");
    unmount();

    // Now test error surfacing without swallowing
    global.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      const path = String(url).replace(/^.*\/api\/v1/, "").split("?")[0];
      if (path === "/me/proposals/to-decide") {
        return Promise.resolve({
          ok: false,
          status: 503,
          statusText: "Service Unavailable",
          json: async () => ({ error: "Proposal queue temporarily unavailable" }),
        });
      }
      if (path === "/auth/tokens" && init?.method === "POST") {
        return Promise.resolve({
          ok: false,
          status: 400,
          statusText: "Bad Request",
          json: async () => ({ error: "Agent token creation is disabled by platform policy" }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, statusText: "OK", json: async () => ({}) });
    }) as unknown as typeof fetch;

    render(<McpConnectFlyout open={true} onClose={vi.fn()} isAdmin={false} />);

    const propErr = await screen.findByTestId("mcp-proposals-error");
    expect(propErr).toHaveAttribute("role", "alert");
    expect(propErr).toHaveTextContent(/Proposal queue temporarily unavailable/i);

    fireEvent.change(screen.getByLabelText(/Token label/i), { target: { value: "Blocked Agent" } });
    fireEvent.submit(screen.getByTestId("mcp-mint-token-form"));

    const mintErr = await screen.findByTestId("mcp-mint-error");
    expect(mintErr).toHaveAttribute("role", "alert");
    expect(mintErr).toHaveTextContent(/Agent token creation is disabled by platform policy/i);
  });
});

describe("TodayHome expressive command center quick actions", () => {
  it("renders Data Navigator and Connect AI Tool (MCP) quick actions with hero surface and contextual chips", () => {
    const onOpenDataNavigator = vi.fn();
    const onOpenMcpConnect = vi.fn();
    const onOpenWork = vi.fn();
    const onOpenCommandPalette = vi.fn();

    render(
      <TodayHome
        personName="Dr. Sarah Connor"
        roleLabel="Department Chair & Professor"
        workspaceName="Computer Science & Systems Lab"
        pendingDecisions={2}
        openTasks={1}
        quickApps={[]}
        onOpenWork={onOpenWork}
        onOpenApp={vi.fn()}
        onOpenCommandPalette={onOpenCommandPalette}
        onOpenDataNavigator={onOpenDataNavigator}
        onOpenMcpConnect={onOpenMcpConnect}
      />
    );

    const home = screen.getByTestId("today-home");
    expect(home.className).toContain("m3-hero-surface");
    expect(screen.getByText("Department Chair & Professor")).toBeInTheDocument();
    expect(screen.getByText("Computer Science & Systems Lab")).toBeInTheDocument();

    const dataNavBtn = screen.getByTestId("today-open-data-navigator-btn");
    expect(dataNavBtn.className).toContain("m3-interactive-card");
    fireEvent.click(dataNavBtn);
    expect(onOpenDataNavigator).toHaveBeenCalledTimes(1);

    const mcpBtn = screen.getByTestId("today-connect-mcp-btn");
    expect(mcpBtn.className).toContain("m3-interactive-card");
    fireEvent.click(mcpBtn);
    expect(onOpenMcpConnect).toHaveBeenCalledTimes(1);
  });
});

describe("AdminDesk Top App Bar MCP trigger, Data Navigator, and dynamic breadcrumbs", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    localStorage.setItem("scaffoldry_token", "tok");
    setAuthToken("tok");
    global.fetch = vi.fn().mockImplementation((url: string) => {
      const path = String(url).replace(/^.*\/api\/v1/, "").split("?")[0];
      const body =
        path === "/auth/me"
          ? { user: { eppn: "jordan.lee@state.edu", name: "Jordan Lee", affiliation: "central_admin", department: "Central Enterprise IT" } }
          : path === "/me/apps"
          ? { apps: [] }
          : path === "/me/proposals/to-decide"
          ? { proposals: [] }
          : path === "/datasets"
          ? { total: 0, datasets: [] }
          : path === "/admin/overview"
          ? {
              server: { version: "0.1.0", applied_migrations: [], database_worker_count: 4 },
              people: { active: 1, on_hold: 0, inactive: 0, platform_admins: 1, active_tokens: { agent: 0, scim: 0 } },
              organization: { unit_count: 1 },
              workspaces: { workspace_count: 1, app_count: 1 },
              processes: { waiting_instance_count: 0 },
              ledger: { entry_count: 0, head_hash: "0000" },
            }
          : [];
      return Promise.resolve({ ok: true, status: 200, statusText: "OK", json: async () => body });
    }) as unknown as typeof fetch;
  });

  it("exposes open-mcp-flyout-btn in the Top App Bar and opens the MCP flyout", async () => {
    window.history.pushState({}, "", "/");
    render(<AdminDesk initialPath="/" />);

    const trigger = await screen.findByTestId("open-mcp-flyout-btn");
    expect(trigger).toBeInTheDocument();
    expect(trigger.className).toContain("m3-mcp-pill");

    fireEvent.click(trigger);
    expect(await screen.findByTestId("mcp-connect-flyout")).toBeInTheDocument();
  });

  it("renders interactive breadcrumb strip when switching to Data Navigator and Admin hubs, and jumps back on click", async () => {
    window.history.pushState({}, "", "/");
    render(<AdminDesk initialPath="/" />);

    // Open Data Navigator from rail
    const dataNavRailBtn = await screen.findByRole("button", { name: /Data Navigator/i });
    fireEvent.click(dataNavRailBtn);
    expect(window.location.pathname).toBe("/datasets");

    const breadcrumb = await screen.findByRole("navigation", { name: "Breadcrumb" });
    expect(breadcrumb.className).toContain("m3-breadcrumb-bar");
    expect(within(breadcrumb).getByText("Data Navigator")).toBeInTheDocument();

    // Jump back to Home via breadcrumb
    fireEvent.click(within(breadcrumb).getByRole("button", { name: "Home" }));
    expect(window.location.pathname).toBe("/");

    // Jump into an Admin hub via Command Palette and verify multi-level breadcrumb
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const palette = await screen.findByRole("dialog", { name: "Quick navigation" });
    fireEvent.change(within(palette).getByLabelText("Quick navigation search"), { target: { value: "Legal holds" } });
    fireEvent.click(within(palette).getByRole("option", { name: /^Legal holds/ }));
    expect(window.location.pathname).toBe("/admin/holds");

    const adminBreadcrumb = await screen.findByRole("navigation", { name: "Breadcrumb" });
    expect(within(adminBreadcrumb).getByRole("button", { name: "Home" })).toBeInTheDocument();
    expect(within(adminBreadcrumb).getByRole("button", { name: "Admin" })).toBeInTheDocument();
    expect(within(adminBreadcrumb).getByRole("button", { name: "Data & Governance" })).toBeInTheDocument();
    expect(within(adminBreadcrumb).getByText("Legal holds")).toBeInTheDocument();

    // Click Admin breadcrumb to jump back to /admin
    fireEvent.click(within(adminBreadcrumb).getByRole("button", { name: "Admin" }));
    expect(window.location.pathname).toBe("/admin");
  });

  it("exposes Connect AI Tool (MCP) in the Command Palette", async () => {
    window.history.pushState({}, "", "/");
    render(<AdminDesk initialPath="/" />);

    await screen.findByTestId("open-mcp-flyout-btn");
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const palette = await screen.findByRole("dialog", { name: "Quick navigation" });
    fireEvent.change(within(palette).getByLabelText("Quick navigation search"), { target: { value: "Connect AI Tool" } });
    fireEvent.click(within(palette).getByRole("option", { name: /Connect AI Tool \(MCP\)/i }));

    expect(await screen.findByTestId("mcp-connect-flyout")).toBeInTheDocument();
  });
});
