import "@testing-library/jest-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { ADMIN_HUBS, ALL_ADMIN_TABS, getHubForTab, type AdminTab } from "../admin/adminHubs";
import { AdminConsole } from "../admin/AdminConsole";
import AdminDesk from "../AdminDesk";
import { TodayHome } from "../TodayHome";
import { apiClient, setAuthToken } from "../api";
import type { Persona } from "../types";

const EXPECTED_ALL_26_TABS: AdminTab[] = [
  "overview",
  "org",
  "people",
  "positions",
  "access",
  "guests",
  "clients",
  "impersonation",
  "governance",
  "content",
  "holds",
  "connections",
  "shares",
  "authority",
  "library",
  "policy",
  "processes",
  "flows",
  "ledger",
  "workspaces",
  "jobs",
  "webhooks",
  "outbound",
  "secrets",
  "security",
  "settings",
];

const mockAdmin: Persona = {
  eppn: "jordan.lee@state.edu",
  name: "Jordan Lee",
  affiliation: "central_admin",
  department: "Central Enterprise IT",
  roleTitle: "Enterprise Architect",
  isAdmin: true,
};

describe("M3 Admin 5-Hub Information Architecture (adminHubs.ts)", () => {
  it("maps all 26 admin tabs into exactly 5 hubs with zero orphans and zero duplicates", () => {
    expect(ADMIN_HUBS).toHaveLength(5);
    expect(ADMIN_HUBS.map((h) => h.id)).toEqual([
      "overview",
      "people_access",
      "data_governance",
      "policies_processes",
      "platform",
    ]);

    const mappedIds = ALL_ADMIN_TABS.map((t) => t.id);
    expect(mappedIds).toHaveLength(26);
    expect(new Set(mappedIds).size).toBe(26);

    for (const tab of EXPECTED_ALL_26_TABS) {
      expect(mappedIds).toContain(tab);
      const hub = getHubForTab(tab);
      expect(hub.tabs.some((t) => t.id === tab)).toBe(true);
    }
  });

  it("assigns unique routes and testIds to every admin tab", () => {
    const paths = ALL_ADMIN_TABS.map((t) => t.path);
    const testIds = ALL_ADMIN_TABS.map((t) => t.testId);
    expect(new Set(paths).size).toBe(26);
    expect(new Set(testIds).size).toBe(26);
  });
});

describe("M3 AdminConsole hub sub-navigation pill bar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(apiClient, "getCurrentUser").mockResolvedValue({
      user: { affiliation: "central_admin" },
      is_impersonating: false,
      original_admin: null,
      is_platform_admin: true,
    });
    vi.spyOn(apiClient, "getAdminOverview").mockResolvedValue({
      server: { version: "0.1.0", applied_migrations: [], database_worker_count: 4 },
      people: { active: 1, on_hold: 0, inactive: 0, platform_admins: 1, active_tokens: { agent: 0, scim: 0 } },
      organization: { unit_count: 1 },
      workspaces: { workspace_count: 1, app_count: 1 },
      processes: { waiting_instance_count: 0 },
      ledger: { entry_count: 0, head_hash: "0000" },
    });
    vi.spyOn(apiClient, "adminListUsers").mockResolvedValue({ users: [], next_cursor: null });
    vi.spyOn(apiClient, "listOrganizations").mockResolvedValue([]);
  });

  it("does not render a multi-tab sub-nav bar on the single-tab Overview hub", () => {
    render(<AdminConsole activePersona={mockAdmin} adminTab="overview" />);
    expect(screen.queryByTestId("admin-hub-subnav")).not.toBeInTheDocument();
  });

  it("renders sibling hub pills for multi-tab hubs and switches tabs cleanly", () => {
    const setAdminTab = vi.fn();
    const navigateTo = vi.fn();

    render(
      <AdminConsole
        activePersona={mockAdmin}
        adminTab="people"
        setAdminTab={setAdminTab}
        navigateTo={navigateTo}
      />
    );

    const subnav = screen.getByTestId("admin-hub-subnav");
    expect(subnav).toBeInTheDocument();
    expect(within(subnav).getByText("People & Access")).toBeInTheDocument();

    const peoplePill = screen.getByTestId("admin-hub-pill-people");
    expect(peoplePill).toHaveAttribute("aria-selected", "true");

    const positionsPill = screen.getByTestId("admin-hub-pill-positions");
    expect(positionsPill).toHaveAttribute("aria-selected", "false");

    fireEvent.click(positionsPill);
    expect(setAdminTab).toHaveBeenCalledWith("positions");
    expect(navigateTo).toHaveBeenCalledWith("/admin/positions");
  });
});

describe("M3 TodayHome dynamic landing surface", () => {
  it("renders dynamic waiting counts, quick-launch apps, and quick-jump trigger", () => {
    const onOpenWork = vi.fn();
    const onOpenApp = vi.fn();
    const onOpenCommandPalette = vi.fn();

    render(
      <TodayHome
        personName="Jordan Lee"
        pendingDecisions={3}
        openTasks={2}
        quickApps={[
          { slug: "grants", title: "Grant Approvals", department: "Research", scope: "workspace", workspace_id: "ws-1" },
          { slug: "travel", title: "Travel Requests", department: "Finance", scope: "app", workspace_id: "ws-2" },
        ]}
        onOpenWork={onOpenWork}
        onOpenApp={onOpenApp}
        onOpenCommandPalette={onOpenCommandPalette}
      />
    );

    expect(screen.getByTestId("today-home")).toBeInTheDocument();
    expect(screen.getByText(/Jordan Lee/)).toBeInTheDocument();
    expect(screen.getByTestId("today-decisions-count")).toHaveTextContent("3");
    expect(screen.getByTestId("today-tasks-count")).toHaveTextContent("2");

    fireEvent.click(screen.getByTestId("today-open-work-btn"));
    expect(onOpenWork).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Open Grant Approvals/i }));
    expect(onOpenApp).toHaveBeenCalledWith("grants");

    fireEvent.click(screen.getByTestId("today-quick-jump-btn"));
    expect(onOpenCommandPalette).toHaveBeenCalledTimes(1);
  });

  it("renders a calm caught-up state when nothing is waiting", () => {
    render(
      <TodayHome
        personName="Dr. Marie Curie"
        pendingDecisions={0}
        openTasks={0}
        quickApps={[]}
        onOpenWork={() => {}}
        onOpenApp={() => {}}
        onOpenCommandPalette={() => {}}
      />
    );

    expect(screen.getByText(/All caught up/i)).toBeInTheDocument();
    expect(screen.queryByTestId("today-quick-apps")).not.toBeInTheDocument();
  });
});

describe("M3 App Shell Command Palette & Collapsible Admin Hubs", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    localStorage.setItem("scaffoldry_token", "tok");
    setAuthToken("tok");
    window.history.pushState({}, "", "/admin");
    global.fetch = vi.fn().mockImplementation((url) => {
      const path = String(url).replace(/^.*\/api\/v1/, "").split("?")[0];
      const body =
        path === "/auth/me"
          ? { user: { eppn: "jordan.lee@state.edu", name: "Jordan Lee", affiliation: "central_admin", department: "IT" } }
          : path === "/me/apps"
          ? { apps: [] }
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
      return Promise.resolve({ ok: true, status: 200, statusText: "", json: async () => body });
    }) as unknown as typeof fetch;
  });

  it("opens CommandPalette via Cmd+K and collapses/expands admin hub groups", async () => {
    render(<AdminDesk initialPath="/admin" />);

    const toggle = await screen.findByTestId("admin-hub-toggle-platform");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("admin-jobs-tab-btn")).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("admin-jobs-tab-btn")).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("admin-jobs-tab-btn")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const dialog = await screen.findByRole("dialog", { name: "Quick navigation" });
    expect(dialog).toBeInTheDocument();

    const input = within(dialog).getByLabelText("Quick navigation search");
    fireEvent.change(input, { target: { value: "Legal holds" } });
    fireEvent.click(within(dialog).getByRole("option", { name: /^Legal holds/ }));
    expect(window.location.pathname).toBe("/admin/holds");
  });
});
