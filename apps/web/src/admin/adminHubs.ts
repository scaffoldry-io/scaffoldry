export type AdminTab =
  | "overview"
  | "org"
  | "people"
  | "positions"
  | "access"
  | "guests"
  | "clients"
  | "impersonation"
  | "governance"
  | "content"
  | "holds"
  | "connections"
  | "shares"
  | "authority"
  | "library"
  | "policy"
  | "processes"
  | "flows"
  | "ledger"
  | "workspaces"
  | "jobs"
  | "webhooks"
  | "outbound"
  | "secrets"
  | "security"
  | "settings";

export type AdminHubId =
  | "overview"
  | "people_access"
  | "data_governance"
  | "policies_processes"
  | "platform";

export interface AdminTabDef {
  id: AdminTab;
  label: string;
  shortLabel?: string;
  path: string;
  testId: string;
  centralAdminOnly?: boolean;
  keywords?: string[];
}

export interface AdminHub {
  id: AdminHubId;
  label: string;
  description: string;
  tabs: AdminTabDef[];
}

export const ADMIN_HUBS: AdminHub[] = [
  {
    id: "overview",
    label: "Overview",
    description: "Platform health, counts, and ledger status",
    tabs: [
      {
        id: "overview",
        label: "Overview",
        path: "/admin",
        testId: "admin-overview-tab-btn",
        keywords: ["health", "status", "summary", "dashboard"],
      },
    ],
  },
  {
    id: "people_access",
    label: "People & Access",
    description: "Directory, units, positions, guests, and impersonation",
    tabs: [
      {
        id: "org",
        label: "Organization",
        path: "/admin/org",
        testId: "admin-org-tab-btn",
        keywords: ["units", "departments", "colleges", "hierarchy"],
      },
      {
        id: "people",
        label: "People",
        path: "/admin/people",
        testId: "admin-people-tab-btn",
        keywords: ["users", "directory", "scim", "accounts"],
      },
      {
        id: "positions",
        label: "Positions",
        path: "/admin/positions",
        testId: "admin-positions-tab-btn",
        keywords: ["roles", "appointments", "chairs", "deans"],
      },
      {
        id: "access",
        label: "Access",
        path: "/admin/access",
        testId: "admin-access-tab-btn",
        keywords: ["grants", "permissions", "entitlements", "cedar"],
      },
      {
        id: "guests",
        label: "Guests",
        path: "/admin/guests",
        testId: "admin-guests-tab-btn",
        keywords: ["external", "visitors", "invites"],
      },
      {
        id: "clients",
        label: "Outside apps",
        path: "/admin/clients",
        testId: "admin-clients-tab-btn",
        keywords: ["oauth", "clients", "integrations", "api"],
      },
      {
        id: "impersonation",
        label: "Identity & Impersonation",
        path: "/admin/impersonation",
        testId: "admin-impersonation-tab-btn",
        keywords: ["act as", "ac-02", "support", "session"],
      },
    ],
  },
  {
    id: "data_governance",
    label: "Data & Governance",
    description: "Classification, sensitive content, legal holds, and sharing",
    tabs: [
      {
        id: "governance",
        label: "Data governance",
        path: "/admin/governance",
        testId: "admin-governance-tab-btn",
        keywords: ["retention", "classification", "ferpa", "hipaa"],
      },
      {
        id: "content",
        label: "Sensitive content",
        path: "/admin/sensitive-content",
        testId: "admin-content-tab-btn",
        keywords: ["dlp", "pii", "redaction", "scanning"],
      },
      {
        id: "holds",
        label: "Legal holds",
        path: "/admin/holds",
        testId: "admin-holds-tab-btn",
        keywords: ["preservation", "litigation", "ediscovery"],
      },
      {
        id: "connections",
        label: "Connections",
        path: "/admin/connections",
        testId: "admin-connections-tab-btn",
        keywords: ["connectors", "databases", "sync"],
      },
      {
        id: "shares",
        label: "Shares",
        path: "/admin/shares",
        testId: "admin-shares-tab-btn",
        keywords: ["sharing", "links", "cross-unit"],
      },
    ],
  },
  {
    id: "policies_processes",
    label: "Policies & Processes",
    description: "Decision authority, OSCAL lattice, workflows, and audit trail",
    tabs: [
      {
        id: "authority",
        label: "Decision authority",
        path: "/admin/authority",
        testId: "admin-authority-tab-btn",
        keywords: ["approvers", "delegation", "sign-off"],
      },
      {
        id: "library",
        label: "Policy library",
        path: "/admin/library",
        testId: "admin-library-tab-btn",
        keywords: ["rules", "published", "standards"],
      },
      {
        id: "policy",
        label: "Policy & OSCAL Lattice",
        shortLabel: "OSCAL lattice",
        path: "/admin/policy",
        testId: "admin-policy-tab-btn",
        keywords: ["oscal", "cedar", "controls", "nist"],
      },
      {
        id: "processes",
        label: "Process insights",
        path: "/admin/processes",
        testId: "admin-processes-tab-btn",
        keywords: ["workflows", "bottlenecks", "sla", "metrics"],
      },
      {
        id: "flows",
        label: "Flows",
        path: "/admin/flows",
        testId: "admin-flows-tab-btn",
        keywords: ["automations", "triggers", "pipelines"],
      },
      {
        id: "ledger",
        label: "Audit",
        shortLabel: "Audit ledger",
        path: "/admin/ledger",
        testId: "admin-ledger-tab-btn",
        keywords: ["ledger", "logs", "hash chain", "compliance"],
      },
    ],
  },
  {
    id: "platform",
    label: "Platform",
    description: "Workspaces, background jobs, outbound access, and settings",
    tabs: [
      {
        id: "workspaces",
        label: "Workspaces & Apps",
        path: "/admin/workspaces",
        testId: "admin-workspaces-tab-btn",
        keywords: ["apps", "catalog", "owners"],
      },
      {
        id: "jobs",
        label: "Jobs Queue",
        path: "/admin/jobs",
        testId: "admin-jobs-tab-btn",
        keywords: ["workers", "background", "queue", "tasks"],
      },
      {
        id: "webhooks",
        label: "Webhooks",
        path: "/admin/webhooks",
        testId: "admin-webhooks-tab-btn",
        keywords: ["events", "callbacks", "deliveries"],
      },
      {
        id: "outbound",
        label: "Outbound access",
        path: "/admin/outbound",
        testId: "admin-outbound-tab-btn",
        keywords: ["egress", "allowlist", "network", "domains"],
      },
      {
        id: "secrets",
        label: "Secrets",
        path: "/admin/secrets",
        testId: "admin-secrets-tab-btn",
        keywords: ["keys", "credentials", "vault"],
      },
      {
        id: "security",
        label: "Security",
        path: "/admin/security",
        testId: "admin-security-tab-btn",
        keywords: ["posture", "controls", "hardening", "tokens"],
      },
      {
        id: "settings",
        label: "Platform Settings",
        path: "/admin/settings",
        testId: "admin-settings-tab-btn",
        centralAdminOnly: true,
        keywords: ["configuration", "flags", "limits"],
      },
    ],
  },
];

export const ALL_ADMIN_TABS: AdminTabDef[] = ADMIN_HUBS.flatMap((hub) => hub.tabs);

export function getHubForTab(tab: AdminTab): AdminHub {
  return ADMIN_HUBS.find((hub) => hub.tabs.some((t) => t.id === tab)) ?? ADMIN_HUBS[0];
}

export function getTabDef(tab: AdminTab): AdminTabDef {
  return ALL_ADMIN_TABS.find((t) => t.id === tab) ?? ADMIN_HUBS[0].tabs[0];
}
