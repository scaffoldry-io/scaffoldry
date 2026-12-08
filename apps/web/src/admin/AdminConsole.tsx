import { Processes } from "./Processes";
import { Audit } from "./Audit";
import { Security } from "./Security";
import React, { useState, useEffect } from "react";
import { Overview } from "./Overview";
import { Jobs } from "./Jobs";
import { LegalHolds } from "./LegalHolds";
import { Secrets } from "./Secrets";
import { OutboundAccess } from "./OutboundAccess";
import { Connections } from "./Connections";
import { Shares } from "./Shares";
import { Guests } from "./Guests";
import { Flows } from "./Flows";
import { DataGovernance } from "./DataGovernance";
import { SensitiveContent } from "./SensitiveContent";
import { Webhooks } from "./Webhooks";
import { PolicyLibrary } from "./PolicyLibrary";
import { People } from "./People";
import { Positions } from "./Positions";
import { Authority } from "./Authority";
import { OutsideApps } from "./OutsideApps";
import { Access } from "./Access";
import { Workspaces } from "./Workspaces";
import { PolicyOscal } from "./PolicyOscal";
import { AdminConsoleView } from "../AdminConsoleView";
import { apiClient } from "../api";
import { Persona, RegisteredApp, LedgerEntryItem } from "../types";
import { getHubForTab, type AdminTab, type AdminTabDef } from "./adminHubs";

export interface AdminConsoleProps {
  activePersona?: Persona;
  isImpersonating?: boolean;
  realAdmin?: Persona | null;
  handleStopImpersonation?: () => void;
  navigateTo?: (path: string) => void;
  /** The path the console is showing, for sections with views of their own. */
  currentPath?: string;
  adminTab?: AdminTab;
  setAdminTab?: (tab: AdminTab) => void;
  apps?: RegisteredApp[];
  ledger?: LedgerEntryItem[];
  setNotificationToast?: React.Dispatch<React.SetStateAction<string | null>>;
  setErrorToast?: (message: string) => void;
  personas?: Persona[];
  handleStartImpersonation?: (user: Persona) => void;
}

export function AdminConsole({
  activePersona,
  isImpersonating = false,
  realAdmin = null,
  handleStopImpersonation = () => {},
  navigateTo = () => {},
  currentPath,
  adminTab: controlledTab,
  setAdminTab: setControlledTab,
  apps = [],
  ledger = [],
  setNotificationToast = () => {},
  setErrorToast,
  personas = [],
  handleStartImpersonation = () => {},
}: AdminConsoleProps) {
  const [internalTab, setInternalTab] = useState<AdminTab>(controlledTab ?? "overview");

  const currentTab = controlledTab ?? internalTab;
  const activeHub = getHubForTab(currentTab);
  const visibleHubTabs = activeHub.tabs.filter(
    (t) => !t.centralAdminOnly || !activePersona || activePersona.affiliation === "central_admin"
  );

  const handleSelectHubTab = (tabDef: AdminTabDef) => {
    setInternalTab(tabDef.id);
    setControlledTab?.(tabDef.id);
    navigateTo?.(tabDef.path);
  };

  const [apiAllowed, setApiAllowed] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    apiClient
      .getCurrentUser()
      .then((res) => {
        if (!active) return;
        const allowed = Boolean(
          res.is_platform_admin ||
            res.user?.affiliation === "compliance" ||
            res.user?.affiliation === "central_admin"
        );
        setApiAllowed(allowed);
      })
      .catch(() => {
        if (!active) return;
        setApiAllowed(null);
      });
    return () => {
      active = false;
    };
  }, [activePersona]);

  const isPersonaAllowed = activePersona
    ? Boolean(
        activePersona.isAdmin ||
          activePersona.affiliation === "central_admin" ||
          activePersona.affiliation === "compliance"
      )
    : true;

  const isDenied = !isPersonaAllowed || apiAllowed === false;

  if (isDenied) {
    return (
      <div
        data-testid="admin-access-denied"
        className="p-8 max-w-xl mx-auto my-12 rounded-3xl bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-bad)]/30 shadow-[var(--md-sys-elevation-2)] text-center space-y-4 animate-fade-in"
      >
        <div className="w-12 h-12 mx-auto rounded-full bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)] flex items-center justify-center text-xl font-bold">
          🛡️
        </div>
        <h3 className="text-lg font-bold text-[var(--md-sys-color-on-surface)]">
          403 Forbidden: Cedar Policy Authorization Required
        </h3>
        <p className="text-sm text-[var(--md-sys-color-on-surface-variant)] leading-relaxed">
          The sovereign platform security boundary strictly restricts the Administrative Console to
          Platform Administrators (central_admin) and authorized Compliance Officers.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="admin-console-shell">
      {visibleHubTabs.length > 1 && (
        <div
          data-testid="admin-hub-subnav"
          className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-primary)]">
              {activeHub.label}
            </div>
            <div className="text-xs text-[var(--md-sys-color-on-surface-variant)] truncate">
              {activeHub.description}
            </div>
          </div>
          <div
            role="tablist"
            aria-label={`${activeHub.label} sections`}
            className="flex flex-wrap items-center gap-1.5"
          >
            {visibleHubTabs.map((tabDef) => {
              const isSelected = currentTab === tabDef.id;
              return (
                <button
                  key={tabDef.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  data-testid={`admin-hub-pill-${tabDef.id}`}
                  onClick={() => handleSelectHubTab(tabDef)}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                    isSelected
                      ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold shadow-2xs"
                      : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)] hover:text-[var(--md-sys-color-on-surface)]"
                  }`}
                >
                  {tabDef.shortLabel ?? tabDef.label}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {currentTab === "overview" ? (
        <Overview />
      ) : currentTab === "jobs" ? (
        <Jobs />
      ) : currentTab === "positions" ? (
        <Positions />
      ) : currentTab === "access" ? (
        <Access />
      ) : currentTab === "authority" ? (
        <Authority />
      ) : currentTab === "clients" ? (
        <OutsideApps />
      ) : currentTab === "holds" ? (
        <LegalHolds />
      ) : currentTab === "processes" ? (
        <Processes onEditInBuilder={(slug) => navigateTo?.(`/builder/${slug}/automations`)} />
      ) : currentTab === "secrets" ? (
        <Secrets />
      ) : currentTab === "outbound" ? (
        <OutboundAccess />
      ) : currentTab === "connections" ? (
        <Connections />
      ) : currentTab === "shares" ? (
        <Shares />
      ) : currentTab === "guests" ? (
        <Guests />
      ) : currentTab === "flows" ? (
        <Flows />
      ) : currentTab === "governance" ? (
        <DataGovernance />
      ) : currentTab === "content" ? (
        <SensitiveContent />
      ) : currentTab === "webhooks" ? (
        <Webhooks />
      ) : currentTab === "library" ? (
        <PolicyLibrary path={currentPath?.startsWith("/admin/library") ? currentPath : "/admin/library"} navigate={navigateTo ?? (() => {})} />
      ) : currentTab === "workspaces" ? (
        <Workspaces />
      ) : currentTab === "policy" ? (
        <PolicyOscal />
      ) : currentTab === "ledger" ? (
        <Audit />
      ) : currentTab === "security" ? (
        <Security />
      ) : currentTab === "people" ? (
        <People
          onImpersonate={(row) =>
            handleStartImpersonation({
              eppn: row.user_name,
              name: row.display_name,
              affiliation: (["faculty", "staff", "student", "compliance", "central_admin"] as const).find((a) => a === row.affiliation) ?? "staff",
              department: "",
              roleTitle: "",
              isAdmin: row.platform_admin,
            })
          }
        />
      ) : (
        <AdminConsoleView
          activePersona={activePersona ?? { eppn: "admin@state.edu", name: "Admin", affiliation: "central_admin", department: "IT", roleTitle: "Admin", isAdmin: true }}
          isImpersonating={isImpersonating}
          realAdmin={realAdmin}
          handleStopImpersonation={handleStopImpersonation}
          navigateTo={navigateTo}
          adminTab={currentTab as any}
          apps={apps}
          ledger={ledger}
          setNotificationToast={setNotificationToast}
          setErrorToast={setErrorToast}
          personas={personas}
          handleStartImpersonation={handleStartImpersonation}
        />
      )}
    </div>
  );
}
