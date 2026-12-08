import { UserSettingsModal } from "./UserSettingsModal";
import { DelegationBanner } from "./DelegationPanel";
import { NotificationBell } from "./NotificationBell";
import { TemplatePicker } from "./TemplatePicker";
import React, { useState, useEffect, useRef, Suspense, lazy, useMemo } from "react";
import { DatasetExplorer } from "./DatasetExplorer";
import { MultiViewWorkspace } from "./MultiViewWorkspace";
import { CoBuilderStudioModal } from "./CoBuilderStudioModal";
import { WorkspaceSettingsModal } from "./WorkspaceSettingsModal";
import { apiClient, getAuthToken, setAuthToken, type MyApp, type ProposalRow, type ProposalTrial } from "./api";
import { MyApps } from "./MyApps";
import { Policies } from "./library/Policies";
import { Banner, BackgroundWork, CommandPalette, Skeleton, PreviewBanner, Toast, ViewAsBanner, type CommandPaletteItem } from "./ui";
import { AppManifest, Collaborator, FieldSpec, Persona, PublishedDataset, RegisteredApp, Workspace, WorkflowAutomationRule, LedgerEntryItem, OrganizationNode } from "./types";

const AppBuilder = lazy(() => import("./AppBuilder").then((m) => ({ default: m.AppBuilder })));
const PublishedAppView = lazy(() => import("./PublishedAppView").then((m) => ({ default: m.PublishedAppView })));
const StandaloneIntakeForm = lazy(() => import("./StandaloneIntakeForm").then((m) => ({ default: m.StandaloneIntakeForm })));
import { AdminConsole } from "./admin/AdminConsole";
import { ADMIN_HUBS, getHubForTab, getTabDef, type AdminHubId, type AdminTab } from "./admin/adminHubs";
import { MyWork, MyWorkNav } from "./MyWork";
import { McpConnectFlyout } from "./McpConnectFlyout";

/** `/work`, with or without a query. Not `/workspace/...`, which starts with the same letters. */
const isWorkPath = (p: string) => p === "/work" || p.startsWith("/work?") || p.startsWith("/work/");

const PERSONAS: Persona[] = [
  {
    eppn: "sarah.connor@state.edu",
    name: "Dr. Sarah Connor",
    affiliation: "faculty",
    department: "Computer Science",
    roleTitle: "Department Chair & Professor",
    isAdmin: false,
  },
  {
    eppn: "marcus.vance@state.edu",
    name: "Marcus Vance",
    affiliation: "staff",
    department: "Office of Sponsored Programs",
    roleTitle: "Senior Research Administrator",
    isAdmin: false,
  },
  {
    eppn: "elena.rodriguez@state.edu",
    name: "Elena Rodriguez",
    affiliation: "compliance",
    department: "Institutional Review Board",
    roleTitle: "IRB & Research Compliance Analyst",
    isAdmin: false,
  },
  {
    eppn: "jordan.lee@state.edu",
    name: "Jordan Lee",
    affiliation: "central_admin",
    department: "Central Enterprise IT",
    roleTitle: "Enterprise Identity & Security Architect",
    isAdmin: true,
  },
  {
    eppn: "prof.curie@science.state.edu",
    name: "Dr. Marie Curie",
    affiliation: "faculty",
    department: "biology",
    roleTitle: "Professor & Lab Director",
    isAdmin: false,
  },
  {
    eppn: "student.smith@science.state.edu",
    name: "Alex Smith",
    affiliation: "student",
    department: "biology",
    roleTitle: "Graduate Research Assistant",
    isAdmin: false,
  },
  {
    eppn: "dr.watson@science.state.edu",
    name: "Dr. Arthur Watson",
    affiliation: "staff",
    department: "compliance",
    roleTitle: "Campus FERPA & Export Officer",
    isAdmin: true,
  },
  {
    eppn: "einstein@physics.state.edu",
    name: "Albert Einstein",
    affiliation: "student",
    department: "physics",
    roleTitle: "Physics Research Fellow",
    isAdmin: false,
  },
];

// An app from the server, as the desk holds it. The definition comes from GET /apps/{slug}. Without it the app has no tables.
/** An app the server listed, as the desk holds it. An app is a draft until it has a status or a domain. */
export function registeredAppOf(mine: MyApp, manifest: any | null): RegisteredApp {
  const m = manifest ?? {};
  return {
    slug: mine.slug,
    title: mine.title,
    orgCode: m.organization_code ?? "",
    department: mine.department,
    customDomain: m.custom_domain ?? "",
    verified: !!m.custom_domain_verified,
    hermCapability: m.herm_capability_id ?? "",
    cedsDomain: "",
    status: m.status ?? (m.custom_domain ? "Published" : "Draft"),
    updatedAt: "",
    recordsCount: 0,
    workspaceId: mine.workspace_id,
    collaborators: [],
    manifest: {
      tables: [], views: [], ceds_mappings: {}, custom_domain_verified: false, organization_code: "", ...m,
      slug: mine.slug, title: mine.title, description: m.description ?? mine.description, department: mine.department,
    },
  } as RegisteredApp;
}

// The person a server user is, for the desk. A known demo persona keeps its richer attributes.
function personaOfServerUser(user: { eppn: string; name?: string; affiliation?: string; department?: string }): Persona {
  const found = PERSONAS.find((p) => p.eppn === user.eppn);
  if (found) return found;
  return {
    eppn: user.eppn,
    name: user.name || user.eppn,
    affiliation: (user.affiliation || "faculty") as Persona["affiliation"],
    department: user.department || "General",
    roleTitle: user.affiliation || "Member",
    isAdmin: user.affiliation === "central_admin",
  };
}

export const getUserWorkspaceRole = (
  ws: Workspace,
  persona: Persona
): "owner" | "admin" | "editor" | "viewer" | null => {
  const member = ws.collaborators?.find((c) => c.eppn === persona.eppn);
  if (member) return member.role;
  if (persona.affiliation === "central_admin") return "admin";
  return null;
};

export const canUserManageWorkspace = (ws: Workspace, persona: Persona): boolean => {
  if (persona.affiliation === "central_admin") return true;
  const role = getUserWorkspaceRole(ws, persona);
  return role === "owner" || role === "admin";
};

export const canUserAccessApp = (
  app: RegisteredApp,
  persona: Persona,
  allWorkspaces: Workspace[]
): boolean => {
  // 1. Central Admin has universal supervisory access across all institutional resources
  if (persona.affiliation === "central_admin") return true;

  // 2. Direct collaborator on the app is granted access
  if (app.collaborators?.some((c) => c.eppn === persona.eppn)) return true;

  // 3. Parent workspace security rules & Cedar ABAC sharing boundary
  const ws =
    allWorkspaces.find((w) => w.id === app.workspaceId) ||
    INITIAL_WORKSPACES.find((w) => w.id === app.workspaceId);

  if (!ws) {
    // If no parent workspace, fallback to departmental boundary check
    return app.department.toLowerCase() === persona.department.toLowerCase();
  }

  // A. Restricted Workspace Boundary
  if (ws.visibility === "restricted") {
    const isMember = ws.collaborators?.some((c) => c.eppn === persona.eppn);
    if (!isMember) return false;
  }

  // B. Departmental Realm Isolation
  if (ws.visibility === "departmental") {
    const isMember = ws.collaborators?.some((c) => c.eppn === persona.eppn);
    const matchesDept = ws.department.toLowerCase() === persona.department.toLowerCase();
    if (!isMember && !matchesDept) return false;
  }

  return true;
};

export const INITIAL_WORKSPACES: Workspace[] = [
  {
    id: "ws-bio-lab",
    name: "Biology Research Laboratory",
    code: "BIO",
    organization: "College of Sciences",
    department: "biology",
    description: "Collaborative research protocols, instrumentation registers, and specimen data manifests.",
    icon: "🔬",
    lead: "Dr. Marie Curie",
    appCount: 2,
    visibility: "restricted",
    data_classification: "Level 4 Restricted",
    collaborators: [
      { id: "collab-bio-1", eppn: "prof.curie@science.state.edu", name: "Dr. Marie Curie", role: "owner", department: "biology", scoped_affiliation: "faculty" },
      { id: "collab-bio-2", eppn: "student.smith@science.state.edu", name: "Alex Smith", role: "editor", department: "biology", scoped_affiliation: "student" },
      { id: "collab-bio-3", eppn: "marcus.vance@state.edu", name: "Marcus Vance", role: "viewer", department: "Office of Sponsored Programs", scoped_affiliation: "staff" },
    ],
  },
  {
    id: "ws-physics-optics",
    name: "Physics & Quantum Optics",
    code: "PHYS",
    organization: "College of Sciences",
    department: "physics",
    description: "High-energy laser logs, quantum optics sensor arrays, and space utilization manifests.",
    icon: "⚡",
    lead: "Albert Einstein",
    appCount: 1,
    visibility: "restricted",
    data_classification: "Level 3 Internal",
    collaborators: [
      { id: "collab-phys-1", eppn: "einstein@physics.state.edu", name: "Albert Einstein", role: "owner", department: "physics", scoped_affiliation: "student" },
    ],
  },
  {
    id: "ws-campus-compliance",
    name: "Campus Compliance & Privacy",
    code: "COMPLIANCE",
    organization: "Office of the General Counsel",
    department: "compliance",
    description: "Institutional FERPA disclosure registers, export control logs, and statutory audit records.",
    icon: "🛡️",
    lead: "Dr. Arthur Watson",
    appCount: 1,
    visibility: "departmental",
    data_classification: "Level 4 Restricted",
    collaborators: [
      { id: "collab-comp-1", eppn: "dr.watson@science.state.edu", name: "Dr. Arthur Watson", role: "owner", department: "compliance", scoped_affiliation: "staff" },
      { id: "collab-comp-2", eppn: "elena.rodriguez@state.edu", name: "Elena Rodriguez", role: "admin", department: "Institutional Review Board", scoped_affiliation: "compliance" },
    ],
  },
  {
    id: "ws-cs-research",
    name: "Computer Science & Systems Lab",
    code: "CS",
    organization: "College of Engineering",
    department: "Computer Science",
    description: "Distributed systems, sovereign agent computing, and verifiable lattice architectures.",
    icon: "💻",
    lead: "Dr. Sarah Connor",
    appCount: 1,
    visibility: "restricted",
    data_classification: "Level 2 Campus-Wide",
    collaborators: [
      { id: "collab-cs-1", eppn: "sarah.connor@state.edu", name: "Dr. Sarah Connor", role: "owner", department: "Computer Science", scoped_affiliation: "faculty" },
    ],
  },
];

export const WORKSPACES = INITIAL_WORKSPACES;

const INITIAL_APPS: RegisteredApp[] = [
  {
    slug: "bio-lab-inventory",
    title: "Biology Lab Equipment & Bioassay Register",
    orgCode: "DEPT-BIO",
    department: "biology",
    customDomain: "bio-inventory.science.state.edu",
    verified: true,
    hermCapability: "2.2.3 (Research Grant Administration)",
    cedsDomain: "Facility & Equipment (FICM 210)",
    status: "Published",
    updatedAt: "2026-10-04",
    recordsCount: 142,
    workspaceId: "ws-bio-lab",
    collaborators: [
      { eppn: "prof.curie@science.state.edu", name: "Dr. Marie Curie", role: "owner", department: "biology" },
      { eppn: "student.smith@science.state.edu", name: "Alex Smith", role: "editor", department: "biology" },
    ],
    manifest: {
      slug: "bio-lab-inventory",
      title: "Biology Lab Equipment & Bioassay Register",
      description: "Departmental research instrumentation register mapped to NCES CEDS v11.0",
      organization_code: "DEPT-BIO",
      department: "biology",
      herm_capability_id: "2.2.3",
      custom_domain: "bio-inventory.science.state.edu",
      custom_domain_verified: true,
      views: [
        {
          id: "lab-form",
          title: "Instrument Registration Form",
          view_type: "Form",
          fields: [
            { name: "item_name", label: "Equipment Name", field_type: "Text", required: true, ferpa_sensitive: false },
            { name: "serial_number", label: "Serial Number", field_type: "Text", required: true, ferpa_sensitive: false },
            { name: "operator_eval", label: "Student Operator Evaluation", field_type: "Text", required: false, ferpa_sensitive: true },
          ],
        },
      ],
      ceds_mappings: {
        item_name: "000185",
      },
    },
  },
  {
    slug: "bio-travel-grants",
    title: "Departmental Graduate Travel Authorizations",
    orgCode: "DEPT-BIO",
    department: "biology",
    customDomain: "travel.science.state.edu",
    verified: true,
    hermCapability: "2.2.1 (Research Operations)",
    cedsDomain: "PostsecondaryStudent",
    status: "Collaborating",
    updatedAt: "2026-10-02",
    recordsCount: 38,
    workspaceId: "ws-bio-lab",
    collaborators: [
      { eppn: "prof.curie@science.state.edu", name: "Dr. Marie Curie", role: "owner", department: "biology" },
      { eppn: "student.smith@science.state.edu", name: "Alex Smith", role: "editor", department: "biology" },
      { eppn: "dr.watson@science.state.edu", name: "Dr. Arthur Watson", role: "viewer", department: "compliance" },
    ],
    manifest: {
      slug: "bio-travel-grants",
      title: "Departmental Graduate Travel Authorizations",
      description: "Student grant requests and travel allowances with FERPA protections.",
      organization_code: "DEPT-BIO",
      department: "biology",
      herm_capability_id: "2.2.1",
      custom_domain: "travel.science.state.edu",
      custom_domain_verified: true,
      views: [
        {
          id: "travel-form",
          title: "Travel Grant Authorization Request",
          view_type: "Form",
          fields: [
            { name: "applicant_name", label: "Graduate Applicant", field_type: "Text", required: true, ferpa_sensitive: true },
            { name: "conference_title", label: "Conference / Symposium", field_type: "Text", required: true, ferpa_sensitive: false },
            { name: "requested_budget", label: "Requested Budget ($)", field_type: "Number", required: true, ferpa_sensitive: false },
          ],
        },
      ],
      ceds_mappings: {
        applicant_name: "000115",
      },
    },
  },
  {
    slug: "physics-laser-safety",
    title: "High-Energy Optics & Laser Safety Log",
    orgCode: "DEPT-PHYSICS",
    department: "physics",
    customDomain: "lasers.physics.state.edu",
    verified: true,
    hermCapability: "4.1.2 (Health & Safety Compliance)",
    cedsDomain: "Facility SpaceUtilization",
    status: "Published",
    updatedAt: "2026-09-28",
    recordsCount: 89,
    workspaceId: "ws-physics-optics",
    collaborators: [
      { eppn: "einstein@physics.state.edu", name: "Albert Einstein", role: "owner", department: "physics" },
    ],
    manifest: {
      slug: "physics-laser-safety",
      title: "High-Energy Optics & Laser Safety Log",
      description: "Safety interlock verifications and laser operator logs.",
      organization_code: "DEPT-PHYSICS",
      department: "physics",
      herm_capability_id: "4.1.2",
      custom_domain: "lasers.physics.state.edu",
      custom_domain_verified: true,
      views: [
        {
          id: "laser-form",
          title: "Laser Safety Checklist",
          view_type: "Form",
          fields: [
            { name: "emitter_id", label: "Laser Emitter Identifier", field_type: "Text", required: true, ferpa_sensitive: false },
            { name: "beam_power_watts", label: "Peak Power (Watts)", field_type: "Number", required: true, ferpa_sensitive: false },
          ],
        },
      ],
      ceds_mappings: {
        emitter_id: "000210",
      },
    },
  },
  {
    slug: "compliance-ferpa-requests",
    title: "Institutional FERPA Disclosure Register",
    orgCode: "DIV-COMPLIANCE",
    department: "compliance",
    customDomain: "ferpa-desk.state.edu",
    verified: true,
    hermCapability: "4.2.1 (Statutory Compliance)",
    cedsDomain: "Governance & Authorization",
    status: "Published",
    updatedAt: "2026-10-04",
    recordsCount: 312,
    workspaceId: "ws-campus-compliance",
    collaborators: [
      { eppn: "dr.watson@science.state.edu", name: "Dr. Arthur Watson", role: "owner", department: "compliance" },
    ],
    manifest: {
      slug: "compliance-ferpa-requests",
      title: "Institutional FERPA Disclosure Register",
      description: "Log of authorized FERPA disclosure requests and parental consents.",
      organization_code: "DIV-COMPLIANCE",
      department: "compliance",
      herm_capability_id: "4.2.1",
      custom_domain: "ferpa-desk.state.edu",
      custom_domain_verified: true,
      views: [
        {
          id: "disclosure-form",
          title: "FERPA Disclosure Request Log",
          view_type: "Form",
          fields: [
            { name: "record_subject", label: "Student EPPN", field_type: "Text", required: true, ferpa_sensitive: true },
            { name: "purpose", label: "Disclosure Purpose", field_type: "Text", required: true, ferpa_sensitive: true },
          ],
        },
      ],
      ceds_mappings: {
        record_subject: "000115",
      },
    },
  },
  {
    slug: "cs-ai-benchmarks",
    title: "Computer Science AI & Distributed Systems Testbed",
    orgCode: "DEPT-CS",
    department: "Computer Science",
    customDomain: "benchmarks.cs.state.edu",
    verified: true,
    hermCapability: "2.1.0 (Academic Operations)",
    cedsDomain: "Research Computing",
    status: "Published",
    updatedAt: "2026-10-05",
    recordsCount: 64,
    workspaceId: "ws-cs-research",
    collaborators: [
      { eppn: "sarah.connor@state.edu", name: "Dr. Sarah Connor", role: "owner", department: "Computer Science" },
    ],
    manifest: {
      slug: "cs-ai-benchmarks",
      title: "Computer Science AI & Distributed Systems Testbed",
      description: "Distributed GPU benchmark datasets and cluster resource allocations.",
      organization_code: "DEPT-CS",
      department: "Computer Science",
      herm_capability_id: "2.1.0",
      custom_domain: "benchmarks.cs.state.edu",
      custom_domain_verified: true,
      views: [
        {
          id: "benchmark-grid",
          title: "Cluster Benchmarks",
          view_type: "Grid",
          fields: [
            { name: "model_id", label: "Model Architecture", field_type: "Text", required: true, ferpa_sensitive: false },
            { name: "latency_ms", label: "Inference Latency (ms)", field_type: "Number", required: true, ferpa_sensitive: false },
          ],
        },
      ],
      ceds_mappings: {},
    },
  },
];

const INITIAL_AUTOMATIONS: Record<string, WorkflowAutomationRule[]> = {
  "physics-admissions-review": [
    {
      id: "auto-physics-honors-admit",
      app_slug: "physics-admissions-review",
      name: "Auto-Admit Notification & Audit for High GPA",
      description: "When applicant GPA is >= 3.85 and status is accepted, dispatch notification and audit to ledger.",
      trigger: { type: "RecordUpdated" },
      predicates: [
        {
          field_name: "gpa",
          operator: "GreaterThan",
          expected_value: "3.84",
        },
      ],
      actions: [
        {
          type: "NotifyCollaborator",
          role: "Physics Department Chair",
          message_template: "High GPA candidate accepted for review",
        },
        {
          type: "CreateLedgerAuditEntry",
          summary: "Automated honors ledger entry per physics faculty criteria",
          oscal_control: "AC-03",
        },
      ],
      enabled: true,
    },
  ],
};

const INITIAL_LEDGER: LedgerEntryItem[] = [
  {
    sequence: 0,
    timestamp_iso: "2026-10-04T12:00:00Z",
    previous_hash: "0000000000000000000000000000000000000000000000000000000000000000",
    principal: "prof.curie@science.state.edu",
    organization_code: "DIV-SCIENCES",
    app_slug: "biology-lab-inventory",
    decision_type: "AppPublished",
    oscal_control_id: "CM-03",
    rationale: "Initial publication of Biology Research Chemical Inventory",
    payload_hash: "9f833a6b22c74d64388b3fdf1b7c3d22b6477e60b134ee7c5980a3c4fcfb7999",
    entry_hash: "c3ab8ff13720e8ad9047dd39466b3c8974e592c2fa383d4a3960714caef0c4f2",
  },
  {
    sequence: 1,
    timestamp_iso: "2026-10-04T12:05:00Z",
    previous_hash: "c3ab8ff13720e8ad9047dd39466b3c8974e592c2fa383d4a3960714caef0c4f2",
    principal: "prof.curie@science.state.edu",
    organization_code: "DIV-SCIENCES",
    app_slug: "biology-lab-inventory",
    decision_type: "VanityDnsBound",
    oscal_control_id: "SC-07",
    rationale: "Vanity DNS alias bound with sovereign gateway validation",
    payload_hash: "5d41402abc4b2a76b9719d911017c592b23a9d91a92e105e6b12a84a27546682",
    entry_hash: "82a7f5a2894b92c431ea014dbd42646f8d839352e0081d6f21271167732a3d0f",
  },
  {
    sequence: 2,
    timestamp_iso: "2026-10-04T12:10:00Z",
    previous_hash: "82a7f5a2894b92c431ea014dbd42646f8d839352e0081d6f21271167732a3d0f",
    principal: "dr.watson@science.state.edu",
    organization_code: "DIV-COMPLIANCE",
    app_slug: "physics-admissions-review",
    decision_type: "WorkflowRuleApproved",
    oscal_control_id: "AC-03",
    rationale: "FERPA compliance and GPA threshold auto-admit rule approved",
    payload_hash: "1bc29b36f623ba82aaf6724fd3b167184451cf2e9336744ab97b664291130f0f",
    entry_hash: "b548b1d9894e63e13d9f0a4fb11894d3ae225501d67f5fa2904746f3640b3c66",
  },
  {
    sequence: 3,
    timestamp_iso: "2026-10-04T12:15:00Z",
    previous_hash: "b548b1d9894e63e13d9f0a4fb11894d3ae225501d67f5fa2904746f3640b3c66",
    principal: "dr.watson@science.state.edu",
    organization_code: "DIV-COMPLIANCE",
    app_slug: "compliance-ferpa-requests",
    decision_type: "StatutoryAttestation",
    oscal_control_id: "AU-02",
    rationale: "Institutional statutory compliance attestation for 34 CFR Part 99",
    payload_hash: "b20c29f45612ba84caf6724fd3b167184451cf2e9336744ab97b664291130f78",
    entry_hash: "a43e8bb435f2126e7a68393e1147a468d601b0b556e4313fa4e183761858c211",
  },
];

export interface AdminDeskProps {
  initialPath?: string;
  initialEppn?: string;
}

export const AdminDesk: React.FC<AdminDeskProps> = ({ initialPath, initialEppn }) => {
  // Discreet URL Path Routing State
  const [currentPath, setCurrentPath] = useState<string>(() => {
    if (initialPath) return initialPath;
    if (typeof window !== "undefined") {
      return window.location.pathname;
    }
    return "/";
  });

  const isAdminPath = currentPath === "/admin" || currentPath.startsWith("/admin/");
  const isBuilderPath = currentPath === "/builder" || currentPath.startsWith("/builder/");
  const isAppPath = currentPath === "/app" || currentPath.startsWith("/app/");
  const isFormPath = currentPath === "/form" || currentPath.startsWith("/form/");

  // Active Workspace & Security State
  const [workspaces, setWorkspaces] = useState<Workspace[]>(INITIAL_WORKSPACES);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(() => {
    if (typeof window !== "undefined") {
      const match = window.location.pathname.match(/^\/workspace\/([a-zA-Z0-9_-]+)/);
      if (match && match[1]) {
        return match[1];
      }
    }
    return "ws-cs-research";
  });
  const [pinnedWorkspaceIds, setPinnedWorkspaceIds] = useState<string[]>(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = localStorage.getItem("scaffoldry_pinned_workspaces");
        if (saved) return JSON.parse(saved);
      } catch {
        // Unreadable saved pins start the list empty. Pinning again saves a fresh list.
        return [];
      }
    }
    return [];
  });
  const [workspaceGrouping, setWorkspaceGrouping] = useState<"organization" | "department">("organization");

  const handleTogglePinWorkspace = (e: React.MouseEvent, wsId: string) => {
    e.stopPropagation();
    const isPinned = pinnedWorkspaceIds.includes(wsId);
    const targetWs = workspaces.find((w) => w.id === wsId);
    const updated = isPinned
      ? pinnedWorkspaceIds.filter((id) => id !== wsId)
      : [...pinnedWorkspaceIds, wsId];
    setPinnedWorkspaceIds(updated);
    try {
      localStorage.setItem("scaffoldry_pinned_workspaces", JSON.stringify(updated));
    } catch {
      showToast("Your pinned workspaces could not be saved on this device.");
    }
    showToast(
      isPinned
        ? `Unpinned workspace "${targetWs?.name || wsId}"`
        : `Pinned workspace "${targetWs?.name || wsId}" to top`
    );
  };
  const [workspaceAccessError, setWorkspaceAccessError] = useState<{
    status: number;
    message: string;
    workspaceId: string;
  } | null>(null);
  const [isWorkspaceSettingsOpen, setIsWorkspaceSettingsOpen] = useState<boolean>(false);
  const [navRailExpanded, setNavRailExpanded] = useState<boolean>(() => typeof window === "undefined" || window.innerWidth >= 768);
  const [userMenuOpen, setUserMenuOpen] = useState<boolean>(false);
  const userMenuRef = useRef<HTMLDivElement>(null);

  // Studio & Co-Builder State
  const [studioOpen, setStudioOpen] = useState<boolean>(false);
  const [activeStudioApp, setActiveStudioApp] = useState<RegisteredApp | null>(null);
  const [studioTab, setStudioTab] = useState<"schema" | "collaborators" | "automations" | "preview" | "publish">("schema");
  const [automations, setAutomations] = useState<Record<string, WorkflowAutomationRule[]>>(INITIAL_AUTOMATIONS);

  const handleSaveRule = (appSlug: string, rule: WorkflowAutomationRule) => {
    setAutomations((prev) => {
      const list = prev[appSlug] || [];
      const exists = list.some((r) => r.id === rule.id);
      const updated = exists ? list.map((r) => (r.id === rule.id ? rule : r)) : [...list, rule];
      return { ...prev, [appSlug]: updated };
    });
    setNotificationToast(`Workflow automation rule "${rule.name}" saved.`);
    setTimeout(() => setNotificationToast(null), 3500);
  };

  const handleDeleteRule = (appSlug: string, ruleId: string) => {
    setAutomations((prev) => ({
      ...prev,
      [appSlug]: (prev[appSlug] || []).filter((r) => r.id !== ruleId),
    }));
    setNotificationToast("Workflow rule deleted.");
    setTimeout(() => setNotificationToast(null), 3500);
  };

  const handleToggleRule = (appSlug: string, ruleId: string) => {
    setAutomations((prev) => ({
      ...prev,
      [appSlug]: (prev[appSlug] || []).map((r) => (r.id === ruleId ? { ...r, enabled: !r.enabled } : r)),
    }));
  };

  // Admin Tab State (when on /admin)
  const [adminTab, setAdminTab] = useState<AdminTab>(() => {
    if (typeof window !== "undefined") {
      const p = window.location.pathname;
      if (p === "/admin/jobs") return "jobs";
      if (p === "/admin/org") return "org";
      if (p === "/admin/policy") return "policy";
      if (p === "/admin/ledger") return "ledger";
      if (p === "/admin/security") return "security";
      if (p === "/admin/impersonation") return "impersonation";
      if (p === "/admin/people") return "people";
      if (p === "/admin/positions") return "positions";
      if (p === "/admin/access") return "access";
      if (p === "/admin/authority") return "authority";
      if (p === "/admin/clients") return "clients";
      if (p === "/admin/holds") return "holds";
      if (p === "/admin/processes") return "processes";
      if (p === "/admin/secrets") return "secrets";
      if (p === "/admin/outbound") return "outbound";
      if (p === "/admin/connections") return "connections";
      if (p === "/admin/shares") return "shares";
      if (p === "/admin/guests") return "guests";
      if (p === "/admin/flows") return "flows";
      if (p === "/admin/governance") return "governance";
      if (p === "/admin/sensitive-content") return "content";
      if (p === "/admin/webhooks") return "webhooks";
      if (p === "/admin/library" || p.startsWith("/admin/library/")) return "library";
      if (p === "/admin/workspaces") return "workspaces";
      if (p === "/admin/settings") return "settings";
    }
    return "overview";
  });
  const [ledger, setLedger] = useState<LedgerEntryItem[]>(INITIAL_LEDGER);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [mcpFlyoutOpen, setMcpFlyoutOpen] = useState(false);
  const [collapsedHubs, setCollapsedHubs] = useState<Record<AdminHubId, boolean>>({
    overview: false,
    people_access: false,
    data_governance: false,
    policies_processes: false,
    platform: false,
  });

  useEffect(() => {
    const activeHub = getHubForTab(adminTab);
    setCollapsedHubs((prev) => (prev[activeHub.id] ? { ...prev, [activeHub.id]: false } : prev));
  }, [adminTab]);

  // Theme State
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("scaffoldry-theme") === "dark" ||
        (!localStorage.getItem("scaffoldry-theme") && typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    }
    return true;
  });

  // User Persona & Impersonation State
  const [activePersona, setActivePersona] = useState<Persona>(() => {
    if (initialEppn) {
      const found = PERSONAS.find((p) => p.eppn === initialEppn);
      if (found) return found;
      return {
        eppn: initialEppn,
        name: "Fixture User",
        affiliation: initialEppn.includes("chair") || initialEppn.includes("dean") ? "faculty" : (initialEppn.includes("student") ? "student" : "staff"),
        department: "Physics",
        roleTitle: "User",
        isAdmin: false,
      };
    }
    return PERSONAS[0];
  });
  const [userUnits, setUserUnits] = useState<OrganizationNode[]>([]);
  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(null);
  const [isImpersonating, setIsImpersonating] = useState<boolean>(false);
  const [realAdmin, setRealAdmin] = useState<Persona | null>(null);
  const [loginModalOpen, setLoginModalOpen] = useState<boolean>(false);
  const [userSettingsOpen, setUserSettingsOpen] = useState<boolean>(false);
  const [authToken, setAuthTokenState] = useState<string | null>(getAuthToken());
  const [pasteToken, setPasteToken] = useState("");
  const [signInError, setSignInError] = useState<string | null>(null);

  // A reload restores the stored token but not who it belongs to. Ask the server, and drop a token it refuses.
  useEffect(() => {
    if (!authToken || initialEppn) return;
    let cancelled = false;
    apiClient
      .getCurrentUser()
      .then((me) => {
        if (!cancelled && me?.user) setActivePersona(personaOfServerUser(me.user));
      })
      .catch((err: { status?: number }) => {
        // Only a refusal means the token is bad. An unreachable server must not end the session.
        if (cancelled || err?.status !== 401) return;
        setAuthToken(null);
        setAuthTokenState(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // My apps: the apps this person can reach, and the ones they pinned. Pins live in this browser, as workspace pins do.
  const [myApps, setMyApps] = useState<MyApp[]>([]);
  const [pinnedAppSlugs, setPinnedAppSlugs] = useState<string[]>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem("scaffoldry_pinned_apps") || "[]");
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });
  // Whether the desk's apps came from the server. When they did not, the desk shows built-in sample apps, and says so.
  const [appsStatus, setAppsStatus] = useState<"loading" | "server" | "built-in">("loading");
  const appsFromServer = appsStatus === "server";
  // Whether the workspaces and the ledger came from the server. When they did not, the desk shows built-in samples, and says so.
  const [workspacesFromServer, setWorkspacesFromServer] = useState(true);
  useEffect(() => {
    if (!authToken) {
      setMyApps([]);
      setAppsStatus("built-in");
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const list = await apiClient.listMyApps();
        if (cancelled) return;
        setMyApps(list);
        const full = await Promise.all(
          list.map(async (a) => registeredAppOf(a, await apiClient.getApp(a.slug).catch(() => null)))
        );
        if (cancelled) return;
        setApps(full);
        setAppsStatus("server");
      } catch {
        if (!cancelled) {
          setMyApps([]);
          setAppsStatus("built-in");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authToken, activePersona.eppn]);
  const handleTogglePinApp = (slug: string) => {
    setPinnedAppSlugs((prev) => {
      const next = prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug];
      try {
        localStorage.setItem("scaffoldry_pinned_apps", JSON.stringify(next));
      } catch {
        // Storage can be unavailable. The pin then lasts for this visit only.
      }
      return next;
    });
  };
  const pinnedMyApps = pinnedAppSlugs.map((slug) => myApps.find((a) => a.slug === slug)).filter((a): a is MyApp => !!a);

  const handleTokenSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteToken.trim()) return;
    try {
      setSignInError(null);
      setAuthToken(pasteToken.trim());
      const me = await apiClient.getCurrentUser();
      setAuthTokenState(pasteToken.trim());
      if (me?.user) setActivePersona(personaOfServerUser(me.user));
    } catch (err: any) {
      setAuthToken(null);
      setSignInError(err?.message || "Invalid token");
    }
  };
  const [notificationToast, setNotificationToast] = useState<string | null>(null);
  const [errorToast, setErrorToast] = useState<string | null>(null);

  // A link from a mail is /n/{id} and carries no token. Once there is a session, the desk asks where it leads and goes.
  useEffect(() => {
    if (!authToken || typeof window === "undefined") return;
    const m = window.location.pathname.match(/^\/n\/([A-Za-z0-9-]+)$/);
    if (!m) return;
    let cancelled = false;
    apiClient
      .openNotification(m[1])
      .catch(() => "/")
      .then((path) => {
        if (!cancelled) navigateTo(path);
      });
    return () => {
      cancelled = true;
    };
  }, [authToken]);

  useEffect(() => {
    let cancelled = false;

    const syncWorkspaces = async () => {
      let failed = false;
      const unavailable = () => {
        failed = true;
        return null;
      };
      try {
        const serverWorkspaces = await apiClient.listWorkspaces().catch(unavailable);
        if (!cancelled && Array.isArray(serverWorkspaces) && serverWorkspaces.length > 0) {
          setWorkspaces(serverWorkspaces);
        }
        const serverLedger = await apiClient.getGovernanceLedger().catch(unavailable);
        if (!cancelled && serverLedger && Array.isArray(serverLedger.entries)) {
          // The server sends the newest page first. The desk reads the chain oldest first.
          setLedger([...serverLedger.entries].reverse());
        }
        const serverOrgs = await apiClient.listOrganizations().catch(unavailable);
        if (!cancelled && Array.isArray(serverOrgs)) {
          setUserUnits(serverOrgs);
        }
      } catch {
        failed = true;
      }
      if (!cancelled) setWorkspacesFromServer(!failed);
    };

    syncWorkspaces();

    return () => {
      cancelled = true;
    };
  }, [activePersona.eppn]);

  useEffect(() => {
    let cancelled = false;

    const checkWorkspaceAccess = async () => {
      if (activeWorkspaceId === "all") {
        setWorkspaceAccessError(null);
        return;
      }

      try {
        const wsResp = await apiClient.getWorkspace(activeWorkspaceId);
        if (!cancelled) {
          setWorkspaceAccessError(null);
          if (wsResp && wsResp.workspace) {
            setWorkspaces((prev) =>
              prev.map((w) =>
                w.id === wsResp.workspace.id
                  ? { ...w, ...wsResp.workspace, collaborators: wsResp.collaborators || w.collaborators }
                  : w
              )
            );
          }
        }
      } catch (err: any) {
        if (!cancelled) {
          if (err.status === 403) {
            setWorkspaceAccessError({
              status: 403,
              message: err.message || "403 Forbidden: Cedar Policy restricts access",
              workspaceId: activeWorkspaceId,
            });
          } else {
            // When offline or mocked in unit tests without API server:
            const targetWs = INITIAL_WORKSPACES.find((w) => w.id === activeWorkspaceId);
            const isRestricted =
              targetWs &&
              targetWs.visibility === "restricted" &&
              activePersona.affiliation !== "central_admin" &&
              !targetWs.collaborators.some((c) => c.eppn === activePersona.eppn);

            if (isRestricted) {
              setWorkspaceAccessError({
                status: 403,
                message: `403 Forbidden: Cedar Policy restricts access to ${targetWs.name}`,
                workspaceId: activeWorkspaceId,
              });
            } else {
              setWorkspaceAccessError(null);
            }
          }
        }
      }
    };

    checkWorkspaceAccess();

    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceId, activePersona.eppn]);

  const handleStartImpersonation = (targetPersona: Persona) => {
    const currentAdmin = realAdmin || activePersona;
    if (currentAdmin.affiliation !== "central_admin") {
      showToast("Access Denied: Cedar policy requires central_admin to impersonate users.");
      return;
    }
    setRealAdmin(currentAdmin);
    setIsImpersonating(true);
    setActivePersona(targetPersona);

    const auditEntry: LedgerEntryItem = {
      sequence: ledger.length,
      timestamp_iso: new Date().toISOString(),
      previous_hash: ledger[ledger.length - 1]?.entry_hash || "0".repeat(64),
      principal: currentAdmin.eppn,
      organization_code: "DIV-SECURITY-CENTRAL",
      app_slug: undefined,
      decision_type: "ImpersonationSessionStarted" as any,
      oscal_control_id: "AC-02",
      rationale: `Enterprise administrator ${currentAdmin.name} initiated verified user impersonation of ${targetPersona.name}`,
      payload_hash: `sha256:imp_start:${targetPersona.eppn}:${Date.now()}`,
      entry_hash: `sha256:block:${ledger.length}:${Date.now()}`,
    };
    setLedger((prev) => [...prev, auditEntry]);

    showToast(`Impersonating ${targetPersona.name} (${targetPersona.roleTitle})`);
    navigateTo("/");
  };

  const handleStopImpersonation = () => {
    if (!realAdmin) return;
    const admin = realAdmin;
    const impersonated = activePersona;

    const auditEntry: LedgerEntryItem = {
      sequence: ledger.length,
      timestamp_iso: new Date().toISOString(),
      previous_hash: ledger[ledger.length - 1]?.entry_hash || "0".repeat(64),
      principal: admin.eppn,
      organization_code: "DIV-SECURITY-CENTRAL",
      app_slug: undefined,
      decision_type: "ImpersonationSessionEnded" as any,
      oscal_control_id: "AC-02",
      rationale: `Enterprise administrator ${admin.name} concluded impersonation of ${impersonated.name}`,
      payload_hash: `sha256:imp_end:${impersonated.eppn}:${Date.now()}`,
      entry_hash: `sha256:block:${ledger.length}:${Date.now()}`,
    };
    setLedger((prev) => [...prev, auditEntry]);

    setActivePersona(admin);
    setIsImpersonating(false);
    setRealAdmin(null);
    showToast(`Exited impersonation. Restored administrator session for ${admin.name}`);
    navigateTo("/admin");
  };

  // View as: a read-only look at one app as another person. The view-as token is kept in memory
  // only, so a reload returns to the person's own session and never keeps a view without its banner.
  const [viewAs, setViewAs] = useState<{ appTitle: string; person: string; ownToken: string | null } | null>(null);

  const handleStartViewAs = async (app: RegisteredApp, person: Collaborator) => {
    if (viewAs) return;
    try {
      const ownToken = getAuthToken();
      const started = await apiClient.startViewAs(app.slug, person.eppn);
      setAuthToken(started.token, false);
      setViewAs({ appTitle: app.title, person: started.target.name, ownToken });
      setStudioOpen(false);
      setActiveWorkspaceApp(app);
    } catch (err: any) {
      showToast(err?.message || "The view could not be started.");
    }
  };

  const handleExitViewAs = async () => {
    if (!viewAs) return;
    let revoked = true;
    try {
      await apiClient.stopViewAs();
    } catch {
      revoked = false;
    }
    setAuthToken(viewAs.ownToken);
    setViewAs(null);
    setActiveWorkspaceApp(null);
    if (!revoked) showToast("The view has ended here. The server closes it within 30 minutes.");
  };

  // Preview: a read-only look at a pending proposal as an app. Like view-as, its token is kept in memory only.
  const [preview, setPreview] = useState<{ summary: string; ownToken: string | null } | null>(null);

  const handlePreviewProposal = async (proposal: ProposalRow) => {
    if (preview || viewAs) return;
    try {
      const ownToken = getAuthToken();
      const started = await apiClient.previewProposal(proposal.id);
      setAuthToken(started.token, false);
      try {
        const manifest = await apiClient.getApp(started.app_slug);
        const shown = registeredAppOf(
          {
            slug: started.app_slug,
            title: manifest?.title ?? proposal.app_slug,
            department: manifest?.department ?? "",
            workspace_id: proposal.workspace_id,
            description: manifest?.description ?? "",
          } as MyApp,
          manifest
        );
        setPreview({ summary: started.summary, ownToken });
        setIsWorkspaceSettingsOpen(false);
        setActiveWorkspaceApp(shown);
      } catch (err) {
        setAuthToken(ownToken);
        throw err;
      }
    } catch (err: any) {
      showToast(err?.message || "The preview could not be opened.");
    }
  };

  // A trial copy is an app of the person's own, in a synthetic workspace. It opens as any app does.
  const handleOpenTrial = async (trial: ProposalTrial, proposal: ProposalRow) => {
    try {
      const manifest = await apiClient.getApp(trial.app_slug);
      const shown = registeredAppOf(
        {
          slug: trial.app_slug,
          title: manifest?.title ?? `Trial: ${proposal.app_slug}`,
          department: manifest?.department ?? "",
          workspace_id: trial.workspace_id,
          description: manifest?.description ?? "",
        } as MyApp,
        manifest
      );
      setIsWorkspaceSettingsOpen(false);
      setActiveWorkspaceApp(shown);
      showToast("This is a trial copy. Its records are made up, and nothing you do here reaches the live app.");
    } catch (err: any) {
      showToast(err?.message || "The trial copy could not be opened.");
    }
  };

  const handleStopPreview = async () => {
    if (!preview) return;
    let revoked = true;
    try {
      await apiClient.stopViewAs();
    } catch {
      revoked = false;
    }
    setAuthToken(preview.ownToken);
    setPreview(null);
    setActiveWorkspaceApp(null);
    if (!revoked) showToast("The preview has ended here. The server closes it within 30 minutes.");
  };

  // Applications & Policy Data
  const [apps, setApps] = useState<RegisteredApp[]>(INITIAL_APPS);
  // A direct load of /builder/:slug. The app named in the address comes from the server, never from a built-in sample.
  const builderSlug = isBuilderPath ? currentPath.replace("/builder/", "").replace("/builder", "").split("/")[0] : "";
  const [directApp, setDirectApp] = useState<{ app: RegisteredApp | null; failed: boolean } | null>(null);
  const needsDirect = !!builderSlug && appsStatus === "server" && !apps.some((a) => a.slug === builderSlug) && activeStudioApp?.slug !== builderSlug;
  useEffect(() => {
    if (!needsDirect) return;
    let live = true;
    setDirectApp(null);
    apiClient
      .getApp(builderSlug)
      .then((m) => {
        if (!live) return;
        const x = m as any;
        const mine = { slug: builderSlug, title: x?.title ?? builderSlug, description: x?.description ?? "", department: x?.department ?? "", workspace_id: x?.workspace_id ?? "", scope: "workspace" } as MyApp;
        setDirectApp({ app: registeredAppOf(mine, m), failed: false });
      })
      .catch(() => live && setDirectApp({ app: null, failed: true }));
    return () => {
      live = false;
    };
  }, [needsDirect, builderSlug]);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [activeWorkspaceApp, setActiveWorkspaceApp] = useState<RegisteredApp | null>(null);

  // Navigation View State ("workspaces" | "datasets")
  const [mainView, setMainView] = useState<"workspaces" | "datasets" | "myapps" | "policies" | "work">(() => {
    if (typeof window !== "undefined" && isWorkPath(window.location.pathname)) {
      return "work";
    }
    if (typeof window !== "undefined" && window.location.pathname.startsWith("/datasets")) {
      return "datasets";
    }
    if (typeof window !== "undefined" && window.location.pathname.startsWith("/my-apps")) {
      return "myapps";
    }
    if (typeof window !== "undefined" && window.location.pathname.startsWith("/policies")) {
      return "policies";
    }
    return "workspaces";
  });

  // Sync browser URL via HTML5 History API
  const navigateTo = (path: string) => {
    if (typeof window !== "undefined") {
      window.history.pushState(null, "", path);
      setCurrentPath(path);
      setActiveWorkspaceApp(null);
      if (path.startsWith("/datasets")) {
        setMainView("datasets");
      } else if (path.startsWith("/my-apps")) {
        setMainView("myapps");
      } else if (isWorkPath(path)) {
        setMainView("work");
      } else if (path.startsWith("/policies")) {
        setMainView("policies");
      } else if (path === "/" || path.startsWith("/workspace")) {
        setMainView("workspaces");
      }
      if (path.startsWith("/workspace/")) {
        const wsId = path.replace("/workspace/", "").split("/")[0];
        if (wsId) {
          setActiveWorkspaceId(wsId);
        }
      }
    }
  };

  useEffect(() => {
    const handlePopState = () => {
      const p = window.location.pathname;
      setCurrentPath(p);
      setActiveWorkspaceApp(null);
      if (p.startsWith("/datasets")) {
        setMainView("datasets");
      } else if (p.startsWith("/my-apps")) {
        setMainView("myapps");
      } else if (isWorkPath(p)) {
        setMainView("work");
      } else if (p.startsWith("/policies")) {
        setMainView("policies");
      } else if (p === "/" || p.startsWith("/workspace")) {
        setMainView("workspaces");
      }
      if (p.startsWith("/workspace/")) {
        const wsId = p.replace("/workspace/", "").split("/")[0];
        if (wsId) {
          setActiveWorkspaceId(wsId);
        }
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add("dark");
      localStorage.setItem("scaffoldry-theme", "dark");
    } else {
      root.classList.remove("dark");
      localStorage.setItem("scaffoldry-theme", "light");
    }
  }, [darkMode]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    if (userMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [userMenuOpen]);

  const showToast = (msg: string) => {
    setNotificationToast(msg);
    setTimeout(() => setNotificationToast(null), 3500);
  };

  const handleCreateUnitWorkspace = async () => {
    if (!selectedUnitId) return;
    const unit = userUnits.find((u) => u.id === selectedUnitId);
    const unitName = unit ? unit.name : "Unit";
    try {
      const newWs = await apiClient.createWorkspace({
        name: `${unitName} Workspace`,
        code: `${unit ? unit.code : "WS"}-${Date.now().toString().slice(-4)}`,
        organization: unitName,
        department: unit ? unit.code.toLowerCase() : "general",
        visibility: "departmental",
        organization_id: selectedUnitId,
      } as any);
      setWorkspaces((prev) => [...prev, newWs]);
      setActiveWorkspaceId(newWs.id);
      showToast(`Created workspace for ${unitName}`);
    } catch (err: any) {
      showToast(err.message || "Failed to create workspace");
    }
  };

  // Active Workspace & Security Access
  const currentWorkspace =
    workspaces.find((w) => w.id === activeWorkspaceId) ||
    INITIAL_WORKSPACES.find((w) => w.id === activeWorkspaceId) ||
    workspaces[0];
  const accessibleWorkspaces = workspaces.filter(
    (w) =>
      activePersona.affiliation === "central_admin" ||
      w.collaborators?.some((c) => c.eppn === activePersona.eppn) ||
      (w.visibility !== "restricted" && (
        w.visibility === "institutional" ||
        (w.visibility === "departmental" && w.department.toLowerCase() === activePersona.department.toLowerCase())
      ))
  );

  // Pinned & Grouped Workspaces (Restricted/inaccessible workspaces are completely excluded from lists)
  const pinnedWorkspaces = accessibleWorkspaces.filter((w) => pinnedWorkspaceIds.includes(w.id));
  const unpinnedWorkspaces = accessibleWorkspaces.filter((w) => !pinnedWorkspaceIds.includes(w.id));

  const workspaceGroups = useMemo(() => {
    const groups: { [key: string]: Workspace[] } = {};
    unpinnedWorkspaces.forEach((ws) => {
      const groupKey =
        workspaceGrouping === "department"
          ? (ws.department ? ws.department.charAt(0).toUpperCase() + ws.department.slice(1) : "Other")
          : (ws.organization || "General Academic Workspaces");
      if (!groups[groupKey]) groups[groupKey] = [];
      groups[groupKey].push(ws);
    });
    return groups;
  }, [unpinnedWorkspaces, workspaceGrouping]);
  const userRoleInCurrentWs = getUserWorkspaceRole(currentWorkspace, activePersona);
  const canManageCurrentWs = canUserManageWorkspace(currentWorkspace, activePersona);
  const isTargetRestricted =
    currentWorkspace.visibility === "restricted" &&
    activePersona.affiliation !== "central_admin" &&
    !currentWorkspace.collaborators?.some((c) => c.eppn === activePersona.eppn);
  const hasAccessToCurrentWs = activeWorkspaceId === "all" || (!workspaceAccessError && !isTargetRestricted);

  const handleSaveWorkspaceSettings = (updatedWs: Workspace, auditEntry: LedgerEntryItem) => {
    setWorkspaces((prev) => prev.map((w) => (w.id === updatedWs.id ? updatedWs : w)));
    setLedger((prev) => [...prev, auditEntry]);
    showToast(`Workspace "${updatedWs.name}" security & configuration updated.`);
  };

  // Workspace and App-Level Security Filtered Applications
  // When the apps came from the server, the server already decided which this person may reach, so the desk does not
  // decide again. Only the built-in sample apps are checked here.
  const mayOpenApp = (app: RegisteredApp) => appsFromServer || canUserAccessApp(app, activePersona, workspaces);

  const workspaceApps = apps.filter((app) => {
    // Workspace boundary filter
    if (activeWorkspaceId !== "all" && app.workspaceId !== activeWorkspaceId) {
      return false;
    }

    // App-level Cedar security rules enforcement:
    // Only display applications that the current persona is authorized to access under institutional Cedar ABAC.
    if (!mayOpenApp(app)) {
      return false;
    }

    const matchesSearch =
      app.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      app.slug.toLowerCase().includes(searchQuery.toLowerCase()) ||
      app.customDomain.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesStatus = statusFilter === "all" || app.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  // Open App in Co-Builder Studio (Full-Page Builder)
  const handleOpenStudio = (app: RegisteredApp) => {
    if (!mayOpenApp(app)) {
      showToast(`403 Forbidden: Cedar ABAC restricts access to ${app.title}`);
      return;
    }
    setActiveStudioApp(app);
    setStudioTab("schema");
    navigateTo(`/builder/${app.slug}`);
  };

  // Open App in Standalone Published Runtime
  const handleOpenPublishedApp = (app: RegisteredApp) => {
    if (!mayOpenApp(app)) {
      showToast(`403 Forbidden: Cedar ABAC restricts access to ${app.title}`);
      return;
    }
    setActiveStudioApp(app);
    navigateTo(`/app/${app.slug}`);
  };

  const handleOpenApp = (app: RegisteredApp) => {
    if (!mayOpenApp(app)) {
      showToast(`403 Forbidden: Cedar ABAC restricts access to ${app.title}`);
      return;
    }
    setActiveWorkspaceApp(app);
  };

  const [templatesOpen, setTemplatesOpen] = useState(false);

  // Create New App in Active Workspace. The server creates it, or holds it as a proposal. The desk says which.
  const handleCreateNewApp = async () => {
    if (activeWorkspaceId === "all") {
      showToast("Open a workspace first, then create the app in it.");
      return;
    }
    const newSlug = `app-${Math.random().toString(36).slice(2, 8)}`;
    const department = currentWorkspace.department;
    const field = { name: "record_title", label: "Title / Summary", field_type: "Text", required: true, ferpa_sensitive: false };
    const manifest = {
      slug: newSlug,
      title: "Untitled Application",
      description: "A new application. Add fields to design it.",
      organization_code: `DEPT-${department.toUpperCase()}`,
      department,
      workspace_id: currentWorkspace.id,
      custom_domain_verified: false,
      tables: [{ id: "main", name: "Records", slug: "records", fields: [field], primary_field: "record_title", sample_records: [] }],
      relationships: [],
      views: [{ id: "main-view", table_id: "main", title: "All records", view_type: "Grid", fields: [field] }],
      ceds_mappings: {},
      pages: [],
      access: {},
    };
    try {
      const { status, data } = await apiClient.createApp(currentWorkspace.id, manifest);
      if (status === 202) {
        showToast("Submitted for approval. The app is not live until someone approves it.");
        return;
      }
      const created = registeredAppOf(
        { slug: data?.slug ?? newSlug, title: data?.title ?? manifest.title, description: manifest.description, department, workspace_id: currentWorkspace.id, scope: "workspace" },
        data ?? manifest
      );
      setApps((prev) => [created, ...prev]);
      setActiveStudioApp(created);
      setStudioTab("schema");
      setStudioOpen(true);
      showToast(`Created new app "${created.title}". Ready to co-build.`);
    } catch (e) {
      showToast(`Could not create the app. ${e instanceof Error ? e.message : ""}`.trim());
    }
  };

  // Add Field in Co-Builder Studio
  const handleAddFieldToStudioApp = () => {
    if (!activeStudioApp) return;
    const currentFields = activeStudioApp.manifest.views[0]?.fields || [];
    const fieldIndex = currentFields.length + 1;
    const newField: FieldSpec = {
      name: `field_${fieldIndex}`,
      label: `Field #${fieldIndex}`,
      field_type: "Text",
      required: false,
      ferpa_sensitive: false,
    };
    const updatedManifest: AppManifest = {
      ...activeStudioApp.manifest,
      views: [
        {
          ...activeStudioApp.manifest.views[0],
          fields: [...currentFields, newField],
        },
      ],
    };
    const updatedApp: RegisteredApp = {
      ...activeStudioApp,
      manifest: updatedManifest,
      status: activeStudioApp.status === "Published" ? "Published" : "Collaborating",
    };
    setActiveStudioApp(updatedApp);
    setApps((prev) => prev.map((a) => (a.slug === updatedApp.slug ? updatedApp : a)));
    showToast(`Added field "${newField.label}" to schema.`);
  };

  // Add Linked Dataset Field in Co-Builder Studio
  const handleAddLinkedDatasetField = (dataset: PublishedDataset) => {
    if (!activeStudioApp) return;
    const fieldKey = `${dataset.id}_ref`;
    const newField: FieldSpec = {
      name: fieldKey,
      label: `Assigned ${dataset.name}`,
      field_type: "Relation",
      required: true,
      ferpa_sensitive: dataset.sensitivity_level.includes("FERPA"),
      linked_dataset_id: dataset.id,
      linked_field: dataset.fields[0]?.name || "id",
    };
    const currentFields = activeStudioApp.manifest.views[0]?.fields || [];
    const updatedManifest: AppManifest = {
      ...activeStudioApp.manifest,
      views: [
        {
          ...activeStudioApp.manifest.views[0],
          fields: [...currentFields, newField],
        },
      ],
    };
    const updatedApp: RegisteredApp = {
      ...activeStudioApp,
      manifest: updatedManifest,
      status: activeStudioApp.status === "Published" ? "Published" : "Collaborating",
    };
    setActiveStudioApp(updatedApp);
    setApps((prev) => prev.map((a) => (a.slug === updatedApp.slug ? updatedApp : a)));
    showToast(`Linked dataset "${dataset.name}" as relation field.`);
  };

  // Toggle FERPA sensitivity on field
  const handleToggleFieldFerpa = (fieldName: string) => {
    if (!activeStudioApp) return;
    const currentFields = activeStudioApp.manifest.views[0]?.fields || [];
    const updatedFields = currentFields.map((f) =>
      f.name === fieldName ? { ...f, ferpa_sensitive: !f.ferpa_sensitive } : f
    );
    const updatedManifest: AppManifest = {
      ...activeStudioApp.manifest,
      views: [{ ...activeStudioApp.manifest.views[0], fields: updatedFields }],
    };
    const updatedApp: RegisteredApp = { ...activeStudioApp, manifest: updatedManifest };
    setActiveStudioApp(updatedApp);
    setApps((prev) => prev.map((a) => (a.slug === updatedApp.slug ? updatedApp : a)));
  };

  // Publish App Workflow
  const handlePublishApp = () => {
    if (!activeStudioApp) return;
    const updatedApp: RegisteredApp = {
      ...activeStudioApp,
      status: "Published",
      verified: true,
      manifest: {
        ...activeStudioApp.manifest,
        custom_domain_verified: true,
      },
    };
    setActiveStudioApp(updatedApp);
    setApps((prev) => prev.map((a) => (a.slug === updatedApp.slug ? updatedApp : a)));
    showToast(`Published "${updatedApp.title}" to ${updatedApp.customDomain}!`);
  };

  // Add collaborator to active app
  const handleAddCollaborator = (peer: Persona) => {
    if (!activeStudioApp) return;
    if (activeStudioApp.collaborators.some((c) => c.eppn === peer.eppn)) {
      showToast(`${peer.name} is already a collaborator on this app.`);
      return;
    }
    const newCollaborator: Collaborator = {
      eppn: peer.eppn,
      name: peer.name,
      role: "editor",
      department: peer.department,
    };
    const updatedApp: RegisteredApp = {
      ...activeStudioApp,
      collaborators: [...activeStudioApp.collaborators, newCollaborator],
      status: "Collaborating",
    };
    setActiveStudioApp(updatedApp);
    setApps((prev) => prev.map((a) => (a.slug === updatedApp.slug ? updatedApp : a)));
    showToast(`Added ${peer.name} as editor.`);
  };

  // Launch Studio linked to a published dataset
  const handleUseDatasetInApp = (dataset: PublishedDataset) => {
    const newSlug = `${dataset.id}-intake-${Date.now().toString().slice(-4)}`;
    const newApp: RegisteredApp = {
      slug: newSlug,
      title: `${dataset.name} Intake`,
      orgCode: dataset.department.slice(0, 4).toUpperCase(),
      department: dataset.department.toLowerCase(),
      customDomain: `${newSlug}.scaffoldry.internal`,
      verified: false,
      hermCapability: dataset.herm_capability_id || "ACA-01-APP",
      cedsDomain: "Higher Education / Academic Affairs",
      status: "Draft",
      updatedAt: "Just now",
      recordsCount: 0,
      workspaceId: activeWorkspaceId === "all" ? "ws-bio-lab" : activeWorkspaceId,
      collaborators: [
        {
          eppn: activePersona.eppn,
          name: activePersona.name,
          role: "owner",
          department: activePersona.department,
        },
      ],
      manifest: {
        slug: newSlug,
        title: `${dataset.name} Intake Application`,
        description: `Connected to published institutional dataset: ${dataset.name}`,
        organization_code: dataset.department.slice(0, 4).toUpperCase(),
        department: dataset.department.toLowerCase(),
        custom_domain: `${newSlug}.scaffoldry.internal`,
        custom_domain_verified: false,
        status: "Draft",
        workspace_id: activeWorkspaceId === "all" ? "ws-bio-lab" : activeWorkspaceId,
        views: [
          {
            id: "intake-form",
            title: "Intake Submission",
            view_type: "Form",
            fields: [
              {
                name: "reference_id",
                label: `Linked ${dataset.name}`,
                field_type: "Relation",
                required: true,
                ferpa_sensitive: dataset.sensitivity_level.includes("FERPA"),
                linked_dataset_id: dataset.id,
                linked_field: dataset.fields[0]?.name || "id",
              },
              {
                name: "notes",
                label: "Submission Notes & Justification",
                field_type: "Text",
                required: true,
                ferpa_sensitive: false,
              },
            ],
          },
        ],
        ceds_mappings: {},
        collaborators: [],
      },
    };
    setApps((prev) => [newApp, ...prev]);
    setActiveStudioApp(newApp);
    setStudioOpen(true);
    showToast(`Configured new application linked to ${dataset.name}`);
  };

  // Global Cmd+K / Ctrl+K shortcut for CommandPalette
  useEffect(() => {
    if (!authToken) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [authToken]);

  // Allow embedded views (such as TodayHome inside MyWork) to open the MCP flyout or navigate cleanly.
  useEffect(() => {
    const onOpenMcp = () => setMcpFlyoutOpen(true);
    const onNavigateEvent = (e: Event) => {
      const targetPath = (e as CustomEvent<string>).detail;
      if (typeof targetPath === "string" && targetPath.startsWith("/")) {
        navigateTo(targetPath);
      }
    };
    window.addEventListener("scaffoldry:open-mcp-flyout", onOpenMcp);
    window.addEventListener("scaffoldry:navigate", onNavigateEvent);
    return () => {
      window.removeEventListener("scaffoldry:open-mcp-flyout", onOpenMcp);
      window.removeEventListener("scaffoldry:navigate", onNavigateEvent);
    };
  }, []);

  const commandPaletteItems = useMemo<CommandPaletteItem[]>(() => {
    const items: CommandPaletteItem[] = [
      {
        id: "action-mcp-connect",
        label: "Connect AI Tool (MCP)",
        subtitle: "Copy MCP endpoint, mint scoped agent tokens, and review AI proposals",
        group: "AI & Integrations",
        keywords: ["mcp", "ai", "claude", "codex", "agent", "token", "connect"],
        onSelect: () => {
          setMcpFlyoutOpen(true);
        },
      },
      {
        id: "nav-work",
        label: "Today / My Work",
        subtitle: "Decisions, tasks, reviews, and items waiting on others",
        group: "Workspace",
        keywords: ["today", "inbox", "approvals", "tasks", "work"],
        onSelect: () => {
          setMainView("work");
          navigateTo("/work");
        },
      },
      {
        id: "nav-my-apps",
        label: "My Apps",
        subtitle: "Every application you can open",
        group: "Workspace",
        keywords: ["apps", "pinned", "launcher"],
        onSelect: () => {
          setMainView("myapps");
          navigateTo("/my-apps");
        },
      },
      {
        id: "nav-datasets",
        label: "Data Navigator",
        subtitle: "Institutional taxonomy, published datasets, apps, and permissions",
        group: "Workspace",
        keywords: ["data", "navigator", "catalog", "taxonomy", "tables", "lattice", "datasets"],
        onSelect: () => {
          setMainView("datasets");
          navigateTo("/datasets");
        },
      },
      {
        id: "nav-policies",
        label: "Policies",
        subtitle: "Rules your institution has published",
        group: "Workspace",
        keywords: ["rules", "policy", "standards"],
        onSelect: () => {
          setMainView("policies");
          navigateTo("/policies");
        },
      },
      {
        id: "nav-all-workspaces",
        label: "All Campus Workspaces",
        subtitle: "Browse workspaces across the institution",
        group: "Workspace",
        keywords: ["home", "workspaces", "campus"],
        onSelect: () => {
          setActiveWorkspaceId("all");
          setMainView("workspaces");
          navigateTo("/");
        },
      },
    ];

    const appSource = myApps.length > 0
      ? myApps.map((a) => ({ slug: a.slug, title: a.title, subtitle: a.department || "Application" }))
      : apps.map((a) => ({ slug: a.slug, title: a.title, subtitle: a.department || "Application" }));

    for (const app of appSource) {
      items.push({
        id: `app-${app.slug}`,
        label: app.title,
        subtitle: app.subtitle,
        group: "My Apps",
        keywords: [app.slug, "app", "open"],
        onSelect: () => navigateTo(`/app/${app.slug}`),
      });
    }

    const canSeeAdmin =
      activePersona.isAdmin ||
      activePersona.affiliation === "central_admin" ||
      activePersona.affiliation === "compliance";

    if (canSeeAdmin) {
      for (const hub of ADMIN_HUBS) {
        for (const tab of hub.tabs) {
          if (tab.centralAdminOnly && activePersona.affiliation !== "central_admin") continue;
          items.push({
            id: `admin-${tab.id}`,
            label: tab.label,
            subtitle: hub.description,
            group: `Admin · ${hub.label}`,
            keywords: ["admin", hub.label, ...(tab.keywords ?? [])],
            onSelect: () => {
              setAdminTab(tab.id);
              navigateTo(tab.path);
            },
          });
        }
      }
    }

    return items;
  }, [myApps, apps, activePersona]);

  // Dedicated Full-Page App Builder Route (/builder/:slug)
  if (isBuilderPath) {
    const slug = builderSlug || apps[0]?.slug;
    // The sample apps are only a fallback when the server's list never arrived. They are never shown for an address.
    const waiting = !!builderSlug && activeStudioApp?.slug !== builderSlug && (appsStatus === "loading" || (needsDirect && !directApp));
    if (waiting) {
      return (
        <div data-testid="builder-loading" role="status" aria-label="Loading the app" className="p-8 max-w-3xl mx-auto space-y-3">
          <Skeleton className="h-6 w-1/3" />
          <Skeleton rows={4} className="h-10 w-full" />
        </div>
      );
    }
    if (needsDirect && directApp?.failed) {
      return (
        <div className="p-8 max-w-xl mx-auto my-12 text-center space-y-3">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">This app could not be opened</h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">The studio could not load {builderSlug}. It may not exist, or you may not have access.</p>
          <button type="button" onClick={() => navigateTo("/")} className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold cursor-pointer">Back to the desk</button>
        </div>
      );
    }
    const targetApp = builderSlug
      ? apps.find((a) => a.slug === slug) || (activeStudioApp?.slug === slug ? activeStudioApp : undefined) || (needsDirect ? directApp?.app ?? undefined : undefined)
      : apps[0];
    if (!targetApp) return null;
    const targetWs =
      workspaces.find((w) => w.id === targetApp?.workspaceId) ||
      INITIAL_WORKSPACES.find((w) => w.id === targetApp?.workspaceId) ||
      currentWorkspace;

    if (targetApp && !mayOpenApp(targetApp)) {
      return (
        <div data-testid="workspace-access-denied" className="p-8 max-w-xl mx-auto my-12 bg-white dark:bg-slate-900 rounded-xl border border-rose-200 dark:border-rose-900/60 shadow-lg text-center space-y-4 animate-fade-in">
          <div className="w-12 h-12 mx-auto rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center text-xl font-bold">
            🔒
          </div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">
            403 Forbidden: Cedar Policy Sharing Boundary
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Access to application <strong>{targetApp.title}</strong> ({targetApp.slug}) in workspace <strong>{targetWs.name}</strong> is restricted under institutional Cedar ABAC policy.
          </p>
          <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-lg text-left text-xs font-mono space-y-1">
            <div className="text-slate-500">Principal: <span className="text-slate-700 dark:text-slate-300 font-semibold">{activePersona.eppn}</span></div>
            <div className="text-slate-500">Affiliation: <span className="text-slate-700 dark:text-slate-300 font-semibold">{activePersona.affiliation}</span></div>
            <div className="text-slate-500">Principal Department: <span className="text-slate-700 dark:text-slate-300 font-semibold">{activePersona.department}</span></div>
            <div className="text-slate-500">Workspace Realm: <span className="text-slate-700 dark:text-slate-300 font-semibold">{targetWs.department}</span></div>
            <div className="text-slate-500">Workspace Visibility: <span className="text-amber-600 dark:text-amber-400 font-bold uppercase">{targetWs.visibility || "restricted"}</span></div>
            <div className="text-slate-500">Governing Policy: <span className="text-purple-600 dark:text-purple-400 font-semibold">Action::&quot;access_app&quot; (OSCAL AC-03)</span></div>
          </div>
          <button
            type="button"
            data-testid="switch-to-accessible-workspace-btn"
            onClick={() => navigateTo("/")}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white shadow-xs cursor-pointer transition-colors"
          >
            ← Return to Accessible Workspace
          </button>
        </div>
      );
    }

    return (
      <Suspense fallback={<div className="p-8 text-center text-slate-500">Loading App Builder...</div>}>
        <AppBuilder
          key={targetApp.slug}
          routeSlug={builderSlug || undefined}
          app={targetApp}
          onBack={() => navigateTo("/")}
          onOpenPublishedApp={(s) => navigateTo(`/app/${s}`)}
          onOpenIntakeForm={(tId) => navigateTo(tId ? `/form/${targetApp.slug}/${tId}` : `/form/${targetApp.slug}`)}
          onSaveApp={(updated) => {
            setApps((prev) => prev.map((a) => (a.slug === updated.slug ? updated : a)));
            setActiveStudioApp(updated);
          }}
        />
      </Suspense>
    );
  }

  // Dedicated Standalone Published App Runtime Route (/app/:slug)
  if (isAppPath) {
    const requestedSlug = currentPath.replace("/app/", "").replace("/app", "").split("/")[0];
    // A slug the desk does not have is not a reason to open some other app.
    if (requestedSlug && !apps.some((a) => a.slug === requestedSlug) && activeStudioApp?.slug !== requestedSlug) {
      return (
        <div data-testid="app-not-in-desk" className="p-8 max-w-xl mx-auto my-12 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-lg text-center space-y-4">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">This app cannot open in the desk yet</h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            You can reach <strong>{requestedSlug}</strong>, but the desk does not have it loaded, so it cannot show it here.
          </p>
          <button type="button" onClick={() => navigateTo("/my-apps")} className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold cursor-pointer">
            Back to My apps
          </button>
        </div>
      );
    }
    const slug = requestedSlug || apps[0]?.slug;
    const targetApp = apps.find((a) => a.slug === slug) || activeStudioApp || apps[0];
    const targetWs =
      workspaces.find((w) => w.id === targetApp?.workspaceId) ||
      INITIAL_WORKSPACES.find((w) => w.id === targetApp?.workspaceId) ||
      currentWorkspace;

    if (targetApp && !mayOpenApp(targetApp)) {
      return (
        <div data-testid="workspace-access-denied" className="p-8 max-w-xl mx-auto my-12 bg-white dark:bg-slate-900 rounded-xl border border-rose-200 dark:border-rose-900/60 shadow-lg text-center space-y-4 animate-fade-in">
          <div className="w-12 h-12 mx-auto rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center text-xl font-bold">
            🔒
          </div>
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">
            403 Forbidden: Cedar Policy Sharing Boundary
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Access to application <strong>{targetApp.title}</strong> ({targetApp.slug}) in workspace <strong>{targetWs.name}</strong> is restricted under institutional Cedar ABAC policy.
          </p>
          <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-lg text-left text-xs font-mono space-y-1">
            <div className="text-slate-500">Principal: <span className="text-slate-700 dark:text-slate-300 font-semibold">{activePersona.eppn}</span></div>
            <div className="text-slate-500">Affiliation: <span className="text-slate-700 dark:text-slate-300 font-semibold">{activePersona.affiliation}</span></div>
            <div className="text-slate-500">Principal Department: <span className="text-slate-700 dark:text-slate-300 font-semibold">{activePersona.department}</span></div>
            <div className="text-slate-500">Workspace Realm: <span className="text-slate-700 dark:text-slate-300 font-semibold">{targetWs.department}</span></div>
            <div className="text-slate-500">Workspace Visibility: <span className="text-amber-600 dark:text-amber-400 font-bold uppercase">{targetWs.visibility || "restricted"}</span></div>
            <div className="text-slate-500">Governing Policy: <span className="text-purple-600 dark:text-purple-400 font-semibold">Action::&quot;access_app&quot; (OSCAL AC-03)</span></div>
          </div>
          <button
            type="button"
            data-testid="switch-to-accessible-workspace-btn"
            onClick={() => navigateTo("/")}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white shadow-xs cursor-pointer transition-colors"
          >
            ← Return to Accessible Workspace
          </button>
        </div>
      );
    }

    return (
      <Suspense fallback={<div className="p-8 text-center text-slate-500">Loading Published App...</div>}>
        <PublishedAppView
          app={targetApp}
          onOpenBuilder={(s) => navigateTo(`/builder/${s}`)}
          onOpenIntakeForm={(tId) => navigateTo(tId ? `/form/${targetApp.slug}/${tId}` : `/form/${targetApp.slug}`)}
          onBackToDesk={() => navigateTo("/")}
        />
      </Suspense>
    );
  }

  // Dedicated Standalone Public Intake Form Route (/form/:slug or /form/:slug/:tableId)
  if (isFormPath) {
    const cleanPath = currentPath.replace("/form/", "").replace("/form", "");
    const parts = cleanPath ? cleanPath.split("/").filter(Boolean) : [];
    const slug = parts[0] || apps[0]?.slug;
    const tableId = parts[1] || undefined;
    const targetApp = apps.find((a) => a.slug === slug) || activeStudioApp || apps[0];
    return (
      <Suspense fallback={<div className="p-8 text-center text-slate-500">Loading Intake Form...</div>}>
        <StandaloneIntakeForm
          app={targetApp}
          tableId={tableId}
          onBackToDesk={() => navigateTo("/")}
          onOpenApp={() => navigateTo(`/app/${targetApp.slug}`)}
          onRecordSubmitted={(tblId, rec) => {
            showToast(`Record ${rec.id} submitted to ${targetApp.title} (${tblId}).`);
          }}
        />
      </Suspense>
    );
  }

  if (!authToken) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--md-sys-color-surface)] text-[var(--md-sys-color-on-surface)] p-6 font-sans">
        <div className="max-w-md w-full rounded-3xl bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/80 shadow-[var(--md-sys-elevation-2)] p-8 space-y-6">
          <div className="flex items-center gap-3.5">
            <div className="w-11 h-11 rounded-2xl bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] flex items-center justify-center font-bold text-lg shadow-2xs">
              S
            </div>
            <div>
              <h1 className="text-lg font-semibold text-[var(--md-sys-color-on-surface)] tracking-tight">
                Sign in to Scaffoldry
              </h1>
              <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] mt-0.5">
                Paste your institutional access token to continue
              </p>
            </div>
          </div>
          <form onSubmit={handleTokenSignIn} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="token-sign-in" className="block text-xs font-medium text-[var(--md-sys-color-on-surface-variant)]">
                Paste your token
              </label>
              <input
                id="token-sign-in"
                data-testid="token-sign-in"
                type="password"
                placeholder="Paste your token"
                value={pasteToken}
                onChange={(e) => setPasteToken(e.target.value)}
                className="w-full px-3.5 py-2.5 border border-[var(--md-sys-color-outline)]/70 rounded-xl text-sm bg-[var(--md-sys-color-surface-container-low)] text-[var(--md-sys-color-on-surface)] placeholder:text-[var(--md-sys-color-on-surface-variant)]/70 font-mono focus:outline-none focus:border-[var(--md-sys-color-primary)] transition-colors"
              />
            </div>
            {signInError && (
              <div className="text-xs rounded-xl px-3 py-2 bg-[var(--md-sys-color-bad-container)] text-[var(--md-sys-color-on-bad-container)] font-medium">
                {signInError}
              </div>
            )}
            <button
              type="submit"
              data-testid="token-sign-in-submit"
              className="m3-btn-filled w-full py-2.5 text-sm font-medium cursor-pointer"
            >
              Sign In
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--md-sys-color-surface)] text-[var(--md-sys-color-on-surface)] flex flex-col font-sans transition-colors duration-200">
      {/* Toast Notification */}
      {notificationToast && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-2 px-4 py-3 rounded-lg shadow-lg bg-slate-900 text-white dark:bg-white dark:text-slate-900 text-sm font-medium border border-slate-700 animate-fade-in">
          <span className="text-emerald-400 dark:text-emerald-600">✓</span>
          {notificationToast}
        </div>
      )}

      {errorToast && <Toast tone="error" message={errorToast} onClose={() => setErrorToast(null)} />}

      {/* A delegation in force that this person received: whom they decide for, and until when. */}
      {authToken && (
        <div className="fixed top-16 right-6 z-40 max-w-sm">
          <DelegationBanner />
        </div>
      )}

      {/* The signed-in person's queued and running jobs. It shows nothing when there are none. */}
      <BackgroundWork
        fetchJobs={apiClient.listMyJobs}
        className="fixed bottom-6 left-6 z-40 max-w-sm bg-white dark:bg-slate-900 shadow-lg"
      />

      {/* Stays on screen for the whole of a view-as session, so no one mistakes it for their own. */}
      {viewAs && (
        <div className="sticky top-0 z-50">
          <ViewAsBanner appTitle={viewAs.appTitle} person={viewAs.person} onExit={handleExitViewAs} />
        </div>
      )}

      {/* Stays on screen for the whole of a preview, so no one mistakes a proposed app for the live one. */}
      {preview && (
        <div className="sticky top-0 z-50">
          <PreviewBanner summary={preview.summary} onStop={handleStopPreview} />
        </div>
      )}

      {/* SECURITY IMPERSONATION BANNER (OSCAL AC-02) */}
      {isImpersonating && realAdmin && (
        <div
          data-testid="impersonation-banner"
          className="bg-amber-500 dark:bg-amber-600 text-slate-950 dark:text-white px-4 py-2 border-b border-amber-600 dark:border-amber-700 flex flex-wrap items-center justify-between gap-3 text-xs font-medium shadow-sm z-50 sticky top-0"
        >
          <div className="flex items-center gap-2.5">
            <span className="bg-amber-900 text-amber-100 text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded">
              Impersonation Active (AC-02)
            </span>
            <span>
              Administrator: <strong>{realAdmin.name}</strong> ({realAdmin.roleTitle}) · Acting as:{" "}
              <strong>{activePersona.name}</strong> ({activePersona.roleTitle}, {activePersona.department})
            </span>
          </div>
          <button
            type="button"
            data-testid="exit-impersonation-btn"
            onClick={handleStopImpersonation}
            className="px-3 py-1 bg-slate-950 text-white hover:bg-slate-800 text-xs font-semibold rounded shadow-sm transition-colors cursor-pointer"
          >
            ✕ Exit Impersonation
          </button>
        </div>
      )}

      {/* TOP COMMAND BAR */}
      <header className="sticky top-0 z-40 min-h-16 py-2 bg-[var(--md-sys-color-surface-container-low)] border-b border-[var(--md-sys-color-outline-variant)]/40 px-4 md:px-6 flex items-center justify-between gap-3">
        {/* Left: Brand & Workspace Selector */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setNavRailExpanded(!navRailExpanded)}
            className="p-2 rounded-full hover:bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] transition-colors cursor-pointer"
            title="Toggle Navigation Menu"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => navigateTo("/")}
              className="flex items-center gap-2 text-left cursor-pointer focus:outline-none"
            >
              <img
                src="/logo-mark.png"
                alt="Scaffoldry"
                className="h-7 w-auto object-contain shrink-0"
              />
              <span className="font-extrabold text-base tracking-wider whitespace-nowrap text-[var(--md-sys-color-on-surface)] uppercase font-sans">
                SCAFFOLDRY
              </span>
            </button>
            <div className="h-4 w-px bg-[var(--md-sys-color-outline-variant)]/70 hidden sm:block" />
            <span className="text-xs font-medium whitespace-nowrap text-[var(--md-sys-color-on-surface-variant)] hidden xl:inline">
              Institutional Platform
            </span>
            {isAdminPath && (
              <span className="hidden sm:inline-block text-[10px] font-mono font-semibold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)]">
                /admin console
              </span>
            )}
          </div>

          {/* Active Workspace Switcher (When on workspace view) */}
          {!isAdminPath && (
            <div className="hidden lg:flex items-center gap-2 ml-3">
              <span className="text-xs text-[var(--md-sys-color-on-surface-variant)]">Workspace:</span>
              <select
                data-testid="workspace-switcher-select"
                value={activeWorkspaceId}
                onChange={(e) => {
                  const val = e.target.value;
                  setActiveWorkspaceId(val);
                  if (val === "all") {
                    navigateTo("/");
                  } else {
                    navigateTo(`/workspace/${val}`);
                  }
                }}
                className="text-xs font-medium bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)] rounded-full py-1.5 px-3 text-[var(--md-sys-color-on-surface)] focus:outline-none focus:border-[var(--md-sys-color-primary)] cursor-pointer"
              >
                {pinnedWorkspaces.length > 0 && (
                  <optgroup label="📌 Pinned Workspaces" data-testid="pinned-optgroup">
                    {pinnedWorkspaces.map((ws) => (
                      <option key={`pinned-${ws.id}`} value={ws.id}>
                        📌 {ws.icon} {ws.name} ({ws.department})
                      </option>
                    ))}
                  </optgroup>
                )}
                {(Object.entries(workspaceGroups) as [string, Workspace[]][]).map(([groupTitle, wsList]) => (
                  <optgroup key={groupTitle} label={`🏛️ ${groupTitle}`}>
                    {wsList.map((ws) => (
                      <option key={ws.id} value={ws.id}>
                        {ws.icon} {ws.name} ({ws.department})
                      </option>
                    ))}
                  </optgroup>
                ))}
                <optgroup label="Campus-Wide">
                  <option value="all">🌐 All Campus Workspaces</option>
                </optgroup>
              </select>
            </div>
          )}
        </div>

        {/* Center: Quick Jump (⌘K) Pill, AI / MCP Hub Trigger & Inline Filter */}
        <div className="flex-1 max-w-xl mx-2 md:mx-3 flex items-center justify-end md:justify-start gap-2 min-w-0">
          <button
            type="button"
            data-testid="command-palette-trigger"
            onClick={() => setCommandPaletteOpen(true)}
            aria-label="Quick jump (Command K)"
            className="hidden md:flex items-center justify-between gap-3 px-3.5 py-2 rounded-full bg-[var(--md-sys-color-surface-container-lowest)] hover:bg-[var(--md-sys-color-surface-container)] border border-[var(--md-sys-color-outline-variant)]/80 text-xs text-[var(--md-sys-color-on-surface-variant)] transition-colors cursor-pointer shrink-0 min-w-[180px]"
          >
            <span className="flex items-center gap-2 truncate">
              <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              <span>Quick jump...</span>
            </span>
            <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)]">
              ⌘K
            </kbd>
          </button>

          <button
            type="button"
            data-testid="open-mcp-flyout-btn"
            onClick={() => setMcpFlyoutOpen(true)}
            aria-label="Connect AI Tool (MCP)"
            className="m3-mcp-pill cursor-pointer shrink-0 whitespace-nowrap"
          >
            <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
            <span>AI / MCP</span>
          </button>

          {!isAdminPath && (
            <div className="relative flex-1 min-w-0 hidden md:block">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter workspace apps..."
                className="w-full pl-3.5 pr-7 py-2 text-xs rounded-full bg-[var(--md-sys-color-surface-container)]/70 border border-[var(--md-sys-color-outline-variant)]/60 text-[var(--md-sys-color-on-surface)] placeholder:text-[var(--md-sys-color-on-surface-variant)]/80 focus:outline-none focus:border-[var(--md-sys-color-primary)] focus:bg-[var(--md-sys-color-surface-container-lowest)] transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear filter"
                  className="absolute right-2.5 top-2 text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] text-xs cursor-pointer"
                >
                  ✕
                </button>
              )}
            </div>
          )}
        </div>

        {/* Right: Actions, Theme & User Badge */}
        <div className="flex items-center gap-2 shrink-0">
          <NotificationBell navigate={navigateTo} />

          {!isAdminPath && (
            <button
              type="button"
              onClick={handleCreateNewApp}
              className="hidden sm:inline-flex m3-btn-filled px-3.5 py-1.5 text-xs font-medium cursor-pointer"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 4v16m8-8H4" />
              </svg>
              <span>New App</span>
            </button>
          )}
          {!isAdminPath && activeWorkspaceId !== "all" && (
            <button
              type="button"
              onClick={() => setTemplatesOpen(true)}
              className="hidden sm:inline-flex m3-btn-outlined px-3.5 py-1.5 text-xs font-medium cursor-pointer"
            >
              From a template
            </button>
          )}
          {templatesOpen && <TemplatePicker workspaceId={activeWorkspaceId} onClose={() => setTemplatesOpen(false)} />}

          {/* Theme Toggle */}
          <button
            type="button"
            onClick={() => setDarkMode(!darkMode)}
            className="p-2 rounded-full hover:bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] transition-colors cursor-pointer"
            title={darkMode ? "Switch to Light Mode" : "Switch to Dark Mode"}
          >
            {darkMode ? (
              <svg className="w-4 h-4 text-amber-400" fill="currentColor" viewBox="0 0 20 20">
                <path
                  fillRule="evenodd"
                  d="M10 2a1 1 0 011 1v1a1 1 0 11-2 0V3a1 1 0 011-1zm4 8a4 4 0 11-8 0 4 4 0 018 0zm-.464 4.95l.707.707a1 1 0 001.414-1.414l-.707-.707a1 1 0 00-1.414 1.414zm2.12-10.607a1 1 0 010 1.414l-.706.707a1 1 0 11-1.414-1.414l.707-.707a1 1 0 011.414 0zM17 11a1 1 0 100-2h-1a1 1 0 100 2h1zm-7 4a1 1 0 011 1v1a1 1 0 11-2 0v-1a1 1 0 011-1zM5.05 6.464A1 1 0 106.465 5.05l-.708-.707a1 1 0 00-1.414 1.414l.707.707zm1.414 8.486l-.707.707a1 1 0 01-1.414-1.414l.707-.707a1 1 0 011.414 1.414zM4 11a1 1 0 100-2H3a1 1 0 000 2h1z"
                  clipRule="evenodd"
                />
              </svg>
            ) : (
              <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                <path d="M17.293 13.293A8 8 0 016.707 2.707a8.001 8.001 0 1010.586 10.586z" />
              </svg>
            )}
          </button>

          {/* USER BADGE & DISCREET POP-OVER MENU */}
          <div className="relative" ref={userMenuRef}>
            <button
              type="button"
              onClick={() => setUserMenuOpen(!userMenuOpen)}
              className="flex items-center gap-2 pl-1.5 pr-3 py-1.5 rounded-full bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/70 hover:bg-[var(--md-sys-color-surface-container)] cursor-pointer transition-colors"
              title="User Account & Persona Menu"
            >
              <div className="w-7 h-7 rounded-full bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] font-semibold text-xs flex items-center justify-center uppercase shrink-0">
                {activePersona.name.split(" ").map((n) => n[0]).slice(0, 2).join("")}
              </div>
              <div className="text-left hidden md:block">
                <div className="text-xs font-semibold text-[var(--md-sys-color-on-surface)] leading-tight">
                  {activePersona.name}
                </div>
                <div className="text-[10px] text-[var(--md-sys-color-on-surface-variant)] capitalize leading-tight">
                  {activePersona.affiliation} · {activePersona.department}
                </div>
              </div>
              <svg className={`w-3.5 h-3.5 text-[var(--md-sys-color-on-surface-variant)] transition-transform ${userMenuOpen ? "rotate-180" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
              </svg>
            </button>

            {userMenuOpen && (
              <div className="absolute right-0 mt-2 w-72 bg-[var(--md-sys-color-surface-container-lowest)] rounded-2xl shadow-[var(--md-sys-elevation-3)] border border-[var(--md-sys-color-outline-variant)] p-2 z-50 animate-fade-in text-xs">
                {/* Profile Header */}
                <div className="p-2 border-b border-slate-100 dark:border-slate-800">
                  <div className="font-semibold text-slate-900 dark:text-white">{activePersona.name}</div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 break-all">{activePersona.eppn}</div>
                  <div className="mt-1 flex items-center gap-2">
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                      {activePersona.roleTitle}
                    </span>
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase">
                      {activePersona.affiliation}
                    </span>
                  </div>
                </div>

                {/* Impersonation Status / Controls */}
                {isImpersonating && realAdmin && (
                  <div className="py-2 px-2 border-b border-slate-100 dark:border-slate-800 bg-amber-50/70 dark:bg-amber-950/30 rounded my-1">
                    <div className="text-[10px] uppercase font-bold tracking-wider text-amber-700 dark:text-amber-300 mb-1">
                      ⚠️ Impersonation Active
                    </div>
                    <div className="text-[11px] text-amber-800 dark:text-amber-200">
                      Real Admin: <strong>{realAdmin.name}</strong>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        handleStopImpersonation();
                      }}
                      className="mt-2 w-full py-1 text-center bg-amber-600 hover:bg-amber-700 text-white rounded text-xs font-semibold cursor-pointer shadow-2xs"
                    >
                      Exit Impersonation
                    </button>
                  </div>
                )}

                {/* Admin-Only Actions */}
                {activePersona.affiliation === "central_admin" && (
                  <div className="py-2 border-b border-slate-100 dark:border-slate-800 space-y-1">
                    <div className="text-[10px] uppercase font-bold tracking-wider text-slate-400 px-2 mb-1">
                      Administrative Tools
                    </div>
                    <button
                      type="button"
                      data-testid="menu-impersonation-hub-btn"
                      onClick={() => {
                        setUserMenuOpen(false);
                        navigateTo("/admin/impersonation");
                        setAdminTab("impersonation");
                        showToast("Opened Identity & Impersonation Hub");
                      }}
                      className="w-full text-left px-2 py-1.5 rounded hover:bg-amber-50 dark:hover:bg-amber-950/40 text-amber-800 dark:text-amber-300 transition-colors flex items-center gap-2 cursor-pointer"
                    >
                      <span className="text-amber-500 font-bold">👤</span>
                      <div>
                        <div className="font-semibold text-xs">Directory User Impersonation</div>
                        <div className="text-[10px] text-slate-400">Act as faculty/staff with AC-02 audit</div>
                      </div>
                    </button>
                    {!isAdminPath && (
                      <button
                        type="button"
                        onClick={() => {
                          setUserMenuOpen(false);
                          navigateTo("/admin");
                          showToast("Navigated to discreet path: /admin");
                        }}
                        className="w-full text-left px-2 py-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 transition-colors flex items-center gap-2 cursor-pointer"
                      >
                        <span className="text-slate-400">⚙️</span>
                        <div>
                          <div className="font-semibold text-xs">Admin Console (/admin)</div>
                        </div>
                      </button>
                    )}
                  </div>
                )}

                {/* User Settings */}
                <div className="pt-1 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    data-testid="user-settings-btn"
                    onClick={() => {
                      setUserMenuOpen(false);
                      setUserSettingsOpen(true);
                    }}
                    className="w-full text-left px-2 py-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 transition-colors flex items-center gap-2 cursor-pointer"
                  >
                    <span className="text-slate-400">⚙️</span>
                    <div>
                      <div className="font-semibold text-xs">User Settings</div>
                      <div className="text-[10px] text-slate-400">Mint agent tokens & preferences</div>
                    </div>
                  </button>
                </div>

                {/* Sign In / Switch Account */}
                <div className="pt-2">
                  <button
                    type="button"
                    data-testid="switch-account-modal-btn"
                    onClick={() => {
                      setUserMenuOpen(false);
                      setLoginModalOpen(true);
                    }}
                    className="w-full text-left px-2 py-1.5 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 transition-colors flex items-center gap-2 cursor-pointer"
                  >
                    <span className="text-slate-400">🔑</span>
                    <div>
                      <div className="font-semibold text-xs">Sign In / Switch Identity</div>
                      <div className="text-[10px] text-slate-400">Authenticate InCommon credentials</div>
                    </div>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* DYNAMIC DRILL-IN BREADCRUMB STRIP */}
      {(() => {
        const crumbs: { label: string; onClick?: () => void }[] = [];
        const goHome = () => {
          setActiveWorkspaceApp(null);
          setMainView("workspaces");
          navigateTo("/");
        };

        if (isAdminPath) {
          const hub = getHubForTab(adminTab);
          const tabDef = getTabDef(adminTab);
          crumbs.push({ label: "Home", onClick: goHome });
          crumbs.push({
            label: "Admin",
            onClick: () => {
              setAdminTab("overview");
              navigateTo("/admin");
            },
          });
          if (hub.tabs.length > 1) {
            crumbs.push({
              label: hub.label,
              onClick: () => {
                setAdminTab(hub.tabs[0].id);
                navigateTo(hub.tabs[0].path);
              },
            });
          }
          crumbs.push({ label: tabDef.label });
        } else if (mainView === "datasets") {
          crumbs.push({ label: "Home", onClick: goHome });
          crumbs.push({ label: "Data Navigator" });
        } else if (mainView === "work") {
          crumbs.push({ label: "Home", onClick: goHome });
          crumbs.push({ label: "My Work" });
        } else if (mainView === "myapps") {
          crumbs.push({ label: "Home", onClick: goHome });
          crumbs.push({ label: "My Apps" });
        } else if (mainView === "policies") {
          crumbs.push({ label: "Home", onClick: goHome });
          crumbs.push({ label: "Policies" });
        } else if (activeWorkspaceApp) {
          crumbs.push({ label: "Home", onClick: goHome });
          crumbs.push({
            label: currentWorkspace.name,
            onClick: () => setActiveWorkspaceApp(null),
          });
          crumbs.push({ label: activeWorkspaceApp.title });
        } else if (currentPath.startsWith("/workspace/")) {
          crumbs.push({ label: "Home", onClick: goHome });
          crumbs.push({
            label: "Workspace",
            onClick: () => {
              setActiveWorkspaceId("all");
              navigateTo("/");
            },
          });
          crumbs.push({ label: currentWorkspace.name });
        }

        if (crumbs.length === 0) return null;

        return (
          <nav
            aria-label="Breadcrumb"
            data-testid="dynamic-breadcrumb-bar"
            className="m3-breadcrumb-bar"
          >
            <ol className="flex items-center flex-wrap gap-1.5">
              {crumbs.map((crumb, index) => {
                const isLast = index === crumbs.length - 1;
                return (
                  <li key={`${crumb.label}-${index}`} className="inline-flex items-center gap-1.5">
                    {index > 0 && (
                      <span aria-hidden="true" className="opacity-50 select-none">
                        ›
                      </span>
                    )}
                    {isLast || !crumb.onClick ? (
                      <span
                        aria-current={isLast ? "page" : undefined}
                        className="font-semibold text-[var(--md-sys-color-on-surface)]"
                      >
                        {crumb.label}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={crumb.onClick}
                        className="font-medium text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-primary)] hover:underline cursor-pointer transition-colors"
                      >
                        {crumb.label}
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>
          </nav>
        );
      })()}

      {/* BODY WITH NAVIGATION RAIL & MAIN CONTENT */}
      <div className="flex-1 flex overflow-hidden">
        {/* LEFT NAVIGATION RAIL */}
        <aside
          className={`${
            navRailExpanded ? "w-64" : "w-16"
          } bg-[var(--md-sys-color-surface-container-low)] border-r border-[var(--md-sys-color-outline-variant)]/50 flex flex-col justify-between transition-all duration-200 z-20 shrink-0`}
        >
          <div className="p-3 space-y-5 overflow-y-auto">
            {/* IF ON /admin: 5-Hub M3 Administrative Rail */}
            {isAdminPath ? (
              <div className="space-y-4">
                {navRailExpanded && (
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-primary)] px-2.5 flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-[var(--md-sys-color-primary)]" />
                    <span>Admin Controls (/admin)</span>
                  </div>
                )}
                <nav className="space-y-3" aria-label="Admin hubs">
                  {ADMIN_HUBS.map((hub) => {
                    const visibleTabs = hub.tabs.filter(
                      (t) => !t.centralAdminOnly || activePersona.affiliation === "central_admin"
                    );
                    if (visibleTabs.length === 0) return null;
                    const isHubCollapsed = collapsedHubs[hub.id] && navRailExpanded;
                    const isHubActive = visibleTabs.some((t) => t.id === adminTab);

                    if (visibleTabs.length === 1) {
                      const tabDef = visibleTabs[0];
                      const isActive = adminTab === tabDef.id;
                      return (
                        <div key={hub.id} data-testid={`admin-hub-${hub.id}`}>
                          <button
                            type="button"
                            data-testid={tabDef.testId}
                            onClick={() => {
                              setAdminTab(tabDef.id);
                              navigateTo(tabDef.path);
                            }}
                            title={tabDef.label}
                            className={`w-full flex items-center gap-3 px-3 py-2 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                              isActive
                                ? "bg-amber-50 !bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                                : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70 hover:text-[var(--md-sys-color-on-surface)]"
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                isActive ? "bg-[var(--md-sys-color-primary)]" : "bg-[var(--md-sys-color-outline)]/60"
                              }`}
                            />
                            {navRailExpanded && <span className="truncate">{tabDef.label}</span>}
                          </button>
                        </div>
                      );
                    }

                    return (
                      <div key={hub.id} data-testid={`admin-hub-${hub.id}`} className="space-y-1">
                        {navRailExpanded && (
                          <button
                            type="button"
                            data-testid={`admin-hub-toggle-${hub.id}`}
                            aria-expanded={!isHubCollapsed}
                            onClick={() =>
                              setCollapsedHubs((prev) => ({ ...prev, [hub.id]: !prev[hub.id] }))
                            }
                            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-full text-[11px] font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                              isHubActive
                                ? "text-[var(--md-sys-color-primary)]"
                                : "text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)]"
                            }`}
                          >
                            <span className="truncate">{hub.label}</span>
                            <span aria-hidden="true" className="text-[10px] opacity-75">
                              {isHubCollapsed ? "▸" : "▾"}
                            </span>
                          </button>
                        )}
                        {!isHubCollapsed && (
                          <div className="space-y-0.5">
                            {visibleTabs.map((tabDef) => {
                              const isActive = adminTab === tabDef.id;
                              return (
                                <button
                                  key={tabDef.id}
                                  type="button"
                                  data-testid={tabDef.testId}
                                  onClick={() => {
                                    setAdminTab(tabDef.id);
                                    navigateTo(tabDef.path);
                                  }}
                                  title={tabDef.label}
                                  className={`w-full flex items-center gap-3 px-3 py-2 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                                    isActive
                                      ? "bg-amber-50 !bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                                      : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70 hover:text-[var(--md-sys-color-on-surface)]"
                                  }`}
                                >
                                  <span
                                    aria-hidden="true"
                                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                      isActive ? "bg-[var(--md-sys-color-primary)]" : "bg-[var(--md-sys-color-outline)]/50"
                                    }`}
                                  />
                                  {navRailExpanded && <span className="truncate">{tabDef.label}</span>}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  <div className="pt-3 border-t border-[var(--md-sys-color-outline-variant)]/50">
                    <button
                      type="button"
                      onClick={() => navigateTo("/")}
                      className="w-full flex items-center gap-3 px-3 py-2 rounded-full text-xs font-medium text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70 hover:text-[var(--md-sys-color-on-surface)] transition-colors cursor-pointer"
                    >
                      <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                      </svg>
                      {navRailExpanded && <span>Return to Workspace (/)</span>}
                    </button>
                  </div>
                </nav>
              </div>
            ) : (
              /* PRIMARY END-USER WORKSPACE RAIL */
              <>
                {/* ORG UNIT ADMIN BLOCK */}
                {activePersona.affiliation !== "central_admin" && userUnits.length > 0 && (
                  <div data-testid="unit-admin-rail" className="mb-4 p-2.5 bg-amber-50/60 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/60 rounded-lg space-y-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-400">
                      Org Unit Admin
                    </div>
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Your units
                    </div>
                    <div className="space-y-1">
                      {userUnits.map((unit) => {
                        const isSelected = selectedUnitId === unit.id;
                        return (
                          <button
                            key={unit.id}
                            type="button"
                            data-testid={`unit-rail-${unit.code}`}
                            onClick={() => setSelectedUnitId(isSelected ? null : unit.id)}
                            className={`w-full flex items-center justify-between px-2 py-1.5 rounded text-xs transition-colors cursor-pointer text-left ${
                              isSelected
                                ? "bg-amber-600 text-white font-semibold shadow-xs"
                                : "bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-amber-100/50"
                            }`}
                          >
                            <span className="truncate">{unit.name}</span>
                            <span className="text-[10px] font-mono opacity-80">{unit.code}</span>
                          </button>
                        );
                      })}
                    </div>
                    {selectedUnitId && (
                      <button
                        type="button"
                        data-testid="unit-new-workspace-btn"
                        onClick={handleCreateUnitWorkspace}
                        className="w-full mt-2 px-2.5 py-1.5 text-xs font-semibold rounded bg-amber-600 text-white hover:bg-amber-700 shadow-xs flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <span>+ New workspace</span>
                      </button>
                    )}
                  </div>
                )}
                <div>
                  <div className="flex items-center justify-between px-2 mb-2">
                    {navRailExpanded ? (
                      <>
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                          Workspaces
                        </div>
                        <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800/80 p-0.5 rounded text-[10px]">
                          <button
                            type="button"
                            data-testid="group-by-org-btn"
                            onClick={() => setWorkspaceGrouping("organization")}
                            className={`px-1.5 py-0.5 rounded font-medium transition-colors cursor-pointer ${
                              workspaceGrouping === "organization"
                                ? "bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-400 shadow-2xs font-semibold"
                                : "text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                            }`}
                            title="Group by College / Organization"
                          >
                            College
                          </button>
                          <button
                            type="button"
                            data-testid="group-by-dept-btn"
                            onClick={() => setWorkspaceGrouping("department")}
                            className={`px-1.5 py-0.5 rounded font-medium transition-colors cursor-pointer ${
                              workspaceGrouping === "department"
                                ? "bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-400 shadow-2xs font-semibold"
                                : "text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                            }`}
                            title="Group by Department"
                          >
                            Dept
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="w-full text-center text-[10px] text-slate-400">WS</div>
                    )}
                  </div>
                  <nav className="space-y-2">
                    {/* Pinned Workspaces Section */}
                    {pinnedWorkspaces.length > 0 && (
                      <div className="mb-2" data-testid="pinned-workspaces-group">
                        {navRailExpanded && (
                          <div className="text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400 px-2 mb-1 flex items-center justify-between">
                            <span className="flex items-center gap-1">
                              <span>📌</span>
                              <span>Pinned</span>
                            </span>
                            <span className="text-[9px] font-mono px-1 py-0.2 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300">
                              {pinnedWorkspaces.length}
                            </span>
                          </div>
                        )}
                        <div className="space-y-0.5">
                          {pinnedWorkspaces.map((ws) => {
                            const isActive = activeWorkspaceId === ws.id && mainView === "workspaces";
                            return (
                              <div
                                key={`pinned-${ws.id}`}
                                className={`group w-full flex items-center justify-between px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                                  isActive
                                    ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                                    : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70 hover:text-[var(--md-sys-color-on-surface)]"
                                }`}
                              >
                                <button
                                  type="button"
                                  data-testid={`workspace-rail-btn-${ws.id}`}
                                  onClick={() => {
                                    setActiveWorkspaceId(ws.id);
                                    setMainView("workspaces");
                                    navigateTo(`/workspace/${ws.id}`);
                                  }}
                                  className="flex-1 flex items-center gap-2.5 text-left truncate cursor-pointer py-0.5"
                                  title={ws.name}
                                >
                                  <span className="text-sm shrink-0">{ws.icon}</span>
                                  {navRailExpanded && (
                                    <span className="truncate">{ws.name}</span>
                                  )}
                                </button>
                                {navRailExpanded && (
                                  <div className="flex items-center gap-1 shrink-0 ml-1">
                                    <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500">
                                      {apps.filter((a) => a.workspaceId === ws.id).length}
                                    </span>
                                    <button
                                      type="button"
                                      data-testid={`pin-workspace-${ws.id}`}
                                      onClick={(e) => handleTogglePinWorkspace(e, ws.id)}
                                      title="Unpin workspace"
                                      className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 transition-opacity cursor-pointer text-amber-500 dark:text-amber-400 opacity-100"
                                    >
                                      📌
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Grouped Accessible Workspaces */}
                    {(Object.entries(workspaceGroups) as [string, Workspace[]][]).map(([groupTitle, wsList]) => (
                      <div
                        key={groupTitle}
                        className="mb-2"
                        data-testid={`workspace-group-${groupTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
                      >
                        {navRailExpanded && (
                          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 px-2 mb-1 flex items-center justify-between">
                            <span className="truncate">{groupTitle}</span>
                            <span className="text-[9px] font-mono px-1 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 ml-1">
                              {wsList.length}
                            </span>
                          </div>
                        )}
                        <div className="space-y-0.5">
                          {wsList.map((ws) => {
                            const isActive = activeWorkspaceId === ws.id && mainView === "workspaces";
                            return (
                              <div
                                key={ws.id}
                                className={`group w-full flex items-center justify-between px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                                  isActive
                                    ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                                    : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70 hover:text-[var(--md-sys-color-on-surface)]"
                                }`}
                              >
                                <button
                                  type="button"
                                  data-testid={`workspace-rail-btn-${ws.id}`}
                                  onClick={() => {
                                    setActiveWorkspaceId(ws.id);
                                    setMainView("workspaces");
                                    navigateTo(`/workspace/${ws.id}`);
                                  }}
                                  className="flex-1 flex items-center gap-2.5 text-left truncate cursor-pointer py-0.5"
                                  title={ws.name}
                                >
                                  <span className="text-sm shrink-0">{ws.icon}</span>
                                  {navRailExpanded && (
                                    <span className="truncate">{ws.name}</span>
                                  )}
                                </button>
                                {navRailExpanded && (
                                  <div className="flex items-center gap-1 shrink-0 ml-1">
                                    <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500">
                                      {apps.filter((a) => a.workspaceId === ws.id).length}
                                    </span>
                                    <button
                                      type="button"
                                      data-testid={`pin-workspace-${ws.id}`}
                                      onClick={(e) => handleTogglePinWorkspace(e, ws.id)}
                                      title="Pin workspace to top"
                                      className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 transition-opacity cursor-pointer text-slate-400 opacity-0 group-hover:opacity-100 hover:text-amber-500"
                                    >
                                      📍
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}

                    <div className="pt-1 border-t border-[var(--md-sys-color-outline-variant)]/40">
                      <button
                        type="button"
                        data-testid="all-campus-apps-rail-btn"
                        onClick={() => {
                          setActiveWorkspaceId("all");
                          setMainView("workspaces");
                          navigateTo("/");
                        }}
                        className={`w-full flex items-center gap-3 px-3 py-2 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                          activeWorkspaceId === "all" && mainView === "workspaces"
                            ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                            : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70 hover:text-[var(--md-sys-color-on-surface)]"
                        }`}
                      >
                        <span className="text-sm shrink-0">🌐</span>
                        {navRailExpanded && <span>All Campus Apps</span>}
                      </button>
                    </div>
                  </nav>
                </div>

                {pinnedMyApps.length > 0 && (
                  <div data-testid="pinned-apps-group">
                    {navRailExpanded && (
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)] px-2.5 mb-2">
                        Pinned apps
                      </div>
                    )}
                    <nav className="space-y-1">
                      {pinnedMyApps.map((a) => (
                        <button
                          key={`pinned-app-${a.slug}`}
                          type="button"
                          onClick={() => navigateTo(`/app/${a.slug}`)}
                          className="w-full flex items-center gap-3 px-3 py-2 rounded-full text-xs font-medium text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70 hover:text-[var(--md-sys-color-on-surface)] transition-colors cursor-pointer"
                          title={a.title}
                        >
                          <span className="text-sm shrink-0">📌</span>
                          {navRailExpanded && <span className="flex-1 text-left truncate">{a.title}</span>}
                        </button>
                      ))}
                    </nav>
                  </div>
                )}

                <div>
                  {navRailExpanded && (
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--md-sys-color-on-surface-variant)] px-2.5 mb-2">
                      Data &amp; Studio Tools
                    </div>
                  )}
                  <nav className="space-y-1">
                    <MyWorkNav active={mainView === "work"} expanded={navRailExpanded} onOpen={() => navigateTo("/work")} />
                    <button
                      type="button"
                      data-testid="nav-data-navigator-btn"
                      aria-label="Data Navigator"
                      onClick={() => {
                        setMainView("datasets");
                        navigateTo("/datasets");
                      }}
                      className={`w-full flex items-center gap-3 px-3 py-2 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                        mainView === "datasets"
                          ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                          : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70 hover:text-[var(--md-sys-color-on-surface)]"
                      }`}
                      title="Data Navigator: Institutional taxonomy, datasets, apps & permissions"
                    >
                      <span className="text-sm shrink-0">🗄️</span>
                      {navRailExpanded && (
                        <span className="flex-1 text-left flex items-center justify-between truncate">
                          <span className="truncate">Data Navigator</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)] font-mono font-bold">
                            4
                          </span>
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label="My apps"
                      onClick={() => {
                        setMainView("myapps");
                        navigateTo("/my-apps");
                      }}
                      className={`w-full flex items-center gap-3 px-3 py-2 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                        mainView === "myapps"
                          ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                          : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70 hover:text-[var(--md-sys-color-on-surface)]"
                      }`}
                      title="Apps you can reach"
                    >
                      <span className="text-sm shrink-0">📱</span>
                      {navRailExpanded && (
                        <span className="flex-1 text-left flex items-center justify-between truncate">
                          <span className="truncate">My apps</span>
                          {myApps.length > 0 && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] font-mono font-bold">
                              {myApps.length}
                            </span>
                          )}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label="Policies"
                      onClick={() => {
                        setMainView("policies");
                        navigateTo("/policies");
                      }}
                      className={`w-full flex items-center gap-3 px-3 py-2 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                        mainView === "policies"
                          ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                          : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70 hover:text-[var(--md-sys-color-on-surface)]"
                      }`}
                      title="The rules your institution has published"
                    >
                      <span className="text-sm shrink-0">📜</span>
                      {navRailExpanded && <span className="flex-1 text-left truncate">Policies</span>}
                    </button>

                    <button
                      type="button"
                      onClick={handleCreateNewApp}
                      title="New App Studio"
                      aria-label="New App Studio"
                      className="w-full flex items-center gap-3 px-3 py-2 rounded-full text-xs font-medium text-[var(--md-sys-color-primary)] hover:bg-[var(--md-sys-color-primary-container)]/50 transition-colors cursor-pointer"
                    >
                      <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4v16m8-8H4" />
                      </svg>
                      {navRailExpanded && <span>New App Studio</span>}
                    </button>
                  </nav>
                </div>
              </>
            )}
          </div>

          {/* Rail Footer */}
          {navRailExpanded && (
            <div className="p-3 border-t border-[var(--md-sys-color-outline-variant)]/50 text-[11px] text-[var(--md-sys-color-on-surface-variant)] space-y-1">
              <div className="flex justify-between items-center">
                <span>Identity:</span>
                <span className="font-mono text-[var(--md-sys-color-on-surface)]">{activePersona.affiliation}</span>
              </div>
              <div className="flex justify-between items-center">
                <span>Department:</span>
                <span className="font-mono text-[var(--md-sys-color-on-surface)]">{activePersona.department}</span>
              </div>
              <div className="flex justify-between items-center">
                <span>DNS Ingress:</span>
                <span className="font-mono text-[var(--md-sys-color-on-surface)]">&lt; 1 ms</span>
              </div>
            </div>
          )}
        </aside>

        {/* MAIN CANVAS */}
        <main className="flex-1 min-w-0 overflow-y-auto p-4 md:p-6 bg-[var(--md-sys-color-surface)]">
          {appsStatus === "built-in" && (
            <div data-testid="offline-sample-banner" role="status" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              The server's app list did not load. These are built-in sample apps, and nothing done with them is saved.
            </div>
          )}
          {!workspacesFromServer && (
            <div className="mb-4">
              <Banner kind="warning">
                The server's workspaces and ledger did not load. What you see is built-in sample data, and nothing done with it is saved.
              </Banner>
            </div>
          )}
          {/* DISCREET ADMIN CONSOLE VIEW (/admin) */}
          {isAdminPath ? (
            <AdminConsole
                activePersona={activePersona}
                isImpersonating={isImpersonating}
                realAdmin={realAdmin}
                handleStopImpersonation={handleStopImpersonation}
                navigateTo={navigateTo}
                currentPath={currentPath}
                adminTab={adminTab}
                setAdminTab={setAdminTab}
                apps={apps}
                ledger={ledger}
                setNotificationToast={setNotificationToast}
                setErrorToast={setErrorToast}
                personas={PERSONAS}
                handleStartImpersonation={handleStartImpersonation}
              />
          ) : mainView === "policies" ? (
            <Policies path={currentPath} navigate={navigateTo} />
          ) : mainView === "work" ? (
            <MyWork
              query={typeof window !== "undefined" ? window.location.search : ""}
              navigate={navigateTo}
              personName={activePersona.name}
              quickApps={pinnedMyApps.length > 0 ? pinnedMyApps : myApps}
              onOpenCommandPalette={() => setCommandPaletteOpen(true)}
            />
          ) : mainView === "myapps" ? (
            <MyApps apps={myApps} pinned={pinnedAppSlugs} onTogglePin={handleTogglePinApp} onOpen={(slug) => navigateTo(`/app/${slug}`)} />
          ) : mainView === "datasets" ? (
            /* DATASET EXPLORER & RELATIONAL LATTICE VIEW */
            <DatasetExplorer onUseInApp={handleUseDatasetInApp} />
          ) : activeWorkspaceApp ? (
            /* MULTI-VIEW TABULAR WORKSPACE (GRID, KANBAN, CALENDAR, GALLERY, FORM) */
            <MultiViewWorkspace
              app={activeWorkspaceApp}
              onBack={() => setActiveWorkspaceApp(null)}
              onOpenStudio={() => {
                setActiveStudioApp(activeWorkspaceApp);
                setStudioOpen(true);
              }}
              onRecordCreated={() => showToast("Registered new record with Cedar policy validation.")}
              canSeeActivity
            />
          ) : !hasAccessToCurrentWs ? (
            /* CEDAR ABAC 403 FORBIDDEN WORKSPACE SHARING BOUNDARY */
            <div data-testid="workspace-access-denied" className="p-8 max-w-xl mx-auto my-12 bg-white dark:bg-slate-900 rounded-xl border border-rose-200 dark:border-rose-900/60 shadow-lg text-center space-y-4 animate-fade-in">
              <div className="w-12 h-12 mx-auto rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center text-xl font-bold">
                🔒
              </div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                403 Forbidden: Cedar Policy Sharing Boundary
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Access to workspace <strong>{currentWorkspace.name}</strong> ({currentWorkspace.id}) is restricted to authorized members and departmental peers under institutional Cedar ABAC policy.
              </p>
              <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-lg text-left text-xs font-mono space-y-1">
                <div className="text-slate-500">Principal: <span className="text-slate-700 dark:text-slate-300 font-semibold">{activePersona.eppn}</span></div>
                <div className="text-slate-500">Affiliation: <span className="text-slate-700 dark:text-slate-300 font-semibold">{activePersona.affiliation}</span></div>
                <div className="text-slate-500">Principal Department: <span className="text-slate-700 dark:text-slate-300 font-semibold">{activePersona.department}</span></div>
                <div className="text-slate-500">Workspace Realm: <span className="text-slate-700 dark:text-slate-300 font-semibold">{currentWorkspace.department}</span></div>
                <div className="text-slate-500">Workspace Visibility: <span className="text-amber-600 dark:text-amber-400 font-bold uppercase">{currentWorkspace.visibility || "restricted"}</span></div>
                <div className="text-slate-500">Governing Policy: <span className="text-purple-600 dark:text-purple-400 font-semibold">Action::&quot;access_workspace&quot; (OSCAL AC-03)</span></div>
              </div>
              <button
                type="button"
                data-testid="switch-to-accessible-workspace-btn"
                onClick={() => {
                  const accessible = accessibleWorkspaces[0];
                  if (accessible) {
                    setActiveWorkspaceId(accessible.id);
                  } else {
                    setActiveWorkspaceId("all");
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white shadow-xs cursor-pointer transition-colors"
              >
                Switch to Accessible Workspace
              </button>
            </div>
          ) : (
            /* PRIMARY END-USER WORKSPACE CANVAS (/) */
            <div className="space-y-6 max-w-7xl mx-auto">
              {/* Workspace Header Banner */}
              <div className="m3-hero-surface p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  <div className="w-12 h-12 rounded-2xl bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] border border-[var(--md-sys-color-mcp-border)] flex items-center justify-center text-2xl shadow-xs">
                    {currentWorkspace.icon}
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h1 className="m3-headline text-lg">
                        {currentWorkspace.name}
                      </h1>
                      <span className={`text-[10px] font-mono font-semibold px-2 py-0.5 rounded border ${
                        currentWorkspace.visibility === "restricted"
                          ? "bg-rose-50 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300 border-rose-200 dark:border-rose-800"
                          : currentWorkspace.visibility === "departmental"
                          ? "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border-amber-200 dark:border-amber-800"
                          : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800"
                      }`}>
                        {currentWorkspace.visibility === "restricted" ? "🔒 Members Only" : currentWorkspace.visibility === "departmental" ? "🏢 Departmental" : "🌐 Institutional"}
                      </span>
                      {currentWorkspace.data_classification && (
                        <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
                          {currentWorkspace.data_classification}
                        </span>
                      )}
                      {userRoleInCurrentWs && (
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-blue-50 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                          Role: {userRoleInCurrentWs}
                        </span>
                      )}
                      <button
                        type="button"
                        data-testid={`workspace-header-pin-btn-${currentWorkspace.id}`}
                        onClick={(e) => handleTogglePinWorkspace(e, currentWorkspace.id)}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium border cursor-pointer transition-colors ${
                          pinnedWorkspaceIds.includes(currentWorkspace.id)
                            ? "bg-amber-50 text-amber-700 border-amber-300 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800 font-semibold"
                            : "bg-white text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-750"
                        }`}
                        title={pinnedWorkspaceIds.includes(currentWorkspace.id) ? "Unpin this workspace" : "Pin this workspace to top"}
                      >
                        <span>📌</span>
                        <span>{pinnedWorkspaceIds.includes(currentWorkspace.id) ? "Pinned" : "Pin"}</span>
                      </button>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      {currentWorkspace.description}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="text-right text-xs hidden sm:block">
                    <div className="text-slate-400">Workspace Lead:</div>
                    <div className="font-semibold text-slate-700 dark:text-slate-300">{currentWorkspace.lead}</div>
                  </div>
                  {canManageCurrentWs && (
                    <button
                      type="button"
                      data-testid="workspace-settings-btn"
                      onClick={() => setIsWorkspaceSettingsOpen(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-750 text-slate-700 dark:text-slate-200 shadow-xs cursor-pointer transition-colors"
                      title="Manage Workspace Security, Sharing Boundaries & Collaborators"
                    >
                      <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                      </svg>
                      <span>Security &amp; Settings</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleCreateNewApp}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white shadow-xs cursor-pointer transition-colors"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.5" d="M12 4v16m8-8H4" />
                    </svg>
                    <span>Co-Build New App</span>
                  </button>
                </div>
              </div>

              {/* Workflows phase 6: the decisions of this workspace are in My Work. */}
              <div data-testid="workspace-decisions-link" className="text-xs">
                <button type="button" onClick={() => navigateTo(`/work?workspace=${encodeURIComponent(activeWorkspaceId)}`)} className="underline font-medium text-blue-700 dark:text-blue-300 cursor-pointer">
                  Open the decisions for this workspace in My Work
                </button>
              </div>

              {/* Status Filter Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-1.5 max-w-full overflow-x-auto">
                  <span className="text-slate-400 text-[11px] font-medium whitespace-nowrap shrink-0">Filter by Status:</span>
                  {(["all", "Published", "Collaborating", "Draft"] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setStatusFilter(s)}
                      className={`shrink-0 px-2.5 py-1 rounded-md capitalize transition-colors cursor-pointer ${
                        statusFilter === s
                          ? "bg-slate-200 dark:bg-slate-800 text-blue-600 dark:text-blue-400 font-bold"
                          : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60"
                      }`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
                <div className="text-slate-400 text-xs">
                  Showing <strong>{workspaceApps.length}</strong> applications
                </div>
              </div>

              {/* Applications Card Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {workspaceApps.map((app) => (
                  <div
                    key={app.slug}
                    className="m3-interactive-card p-5 flex flex-col justify-between"
                  >
                    <div>
                      {/* Card Header */}
                      <div className="flex items-center justify-between mb-3">
                        <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                          {app.department}
                        </span>
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                            app.status === "Published"
                              ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800"
                              : app.status === "Collaborating"
                              ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 border border-blue-200 dark:border-blue-800"
                              : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700"
                          }`}
                        >
                          {app.status === "Published" && "✓ "}
                          {app.status}
                        </span>
                      </div>

                      <h3 className="font-bold text-sm text-slate-900 dark:text-white mb-1">
                        {app.title}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mb-3 line-clamp-2">
                        {app.manifest.description}
                      </p>

                      {/* Vanity DNS link */}
                      <div className="flex items-center gap-1 font-mono text-[11px] text-blue-600 dark:text-blue-400 mb-3">
                        <span>🔗</span>
                        <span className="truncate">{app.customDomain}</span>
                      </div>

                      {/* Fields Count & CEDS tags */}
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 space-y-1">
                        <div>Fields: <strong>{app.manifest.views[0]?.fields?.length || 0} inputs</strong></div>
                        {app.hermCapability && <div>HERM: <span className="text-slate-600 dark:text-slate-300">{app.hermCapability}</span></div>}
                      </div>
                    </div>

                    {/* Card Footer: Collaborator Avatars & Action */}
                    <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                      {/* Collaborator Avatars */}
                      <div className="flex -space-x-1.5 overflow-hidden">
                        {app.collaborators.map((c) => (
                          <div
                            key={c.eppn}
                            title={`${c.name} (${c.role})`}
                            className="inline-block h-6 w-6 rounded-full ring-2 ring-white dark:ring-slate-900 bg-blue-600 text-white font-bold text-[10px] text-center leading-6 uppercase"
                          >
                            {c.name[0]}
                          </div>
                        ))}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleOpenPublishedApp(app)}
                          className="inline-flex items-center gap-1 text-xs font-bold px-2 py-1 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 cursor-pointer"
                          title="Open Live Published App"
                        >
                          <span>App ↗</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenStudio(app)}
                          className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-1 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60 cursor-pointer"
                          title="Open Full-Page App Builder"
                        >
                          <span>Builder ✎</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenApp(app)}
                          className="p-1 rounded text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          title="Quick Tabular Grid & Views"
                        >
                          <span>▦</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {workspaceApps.length === 0 && (
                <div className="py-16 text-center bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-8">
                  <div className="text-3xl mb-2">📦</div>
                  <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200">No applications found in this workspace</h3>
                  <p className="text-xs text-slate-500 mt-1 mb-4">Click below to start co-building your first departmental application.</p>
                  <button
                    type="button"
                    onClick={handleCreateNewApp}
                    className="px-3 py-1.5 text-xs font-semibold rounded bg-blue-600 text-white"
                  >
                    + Co-Build First App
                  </button>
                </div>
              )}

              {/* Workspace Security & Configuration Modal */}
              <WorkspaceSettingsModal
                workspace={currentWorkspace}
                activePersona={activePersona}
                allPersonas={PERSONAS}
                isOpen={isWorkspaceSettingsOpen}
                onClose={() => setIsWorkspaceSettingsOpen(false)}
                onSave={handleSaveWorkspaceSettings}
                ledgerEntries={ledger}
                onPreviewProposal={handlePreviewProposal}
                onOpenTrial={handleOpenTrial}
              />
            </div>
          )}
        </main>
      </div>

      {/* CO-BUILDER STUDIO MODAL */}
      <CoBuilderStudioModal
        isOpen={studioOpen}
        onClose={() => setStudioOpen(false)}
        onViewAs={
          !viewAs &&
          activeStudioApp &&
          (activePersona.isAdmin ||
            ["owner", "admin"].includes(activeStudioApp.collaborators.find((c) => c.eppn === activePersona.eppn)?.role ?? ""))
            ? (person) => handleStartViewAs(activeStudioApp, person)
            : undefined
        }
        viewerEppn={activePersona.eppn}
        activeStudioApp={activeStudioApp!}
        setActiveStudioApp={setActiveStudioApp}
        studioTab={studioTab}
        setStudioTab={setStudioTab}
        automations={automations}
        handleSaveRule={handleSaveRule}
        handleDeleteRule={handleDeleteRule}
        handleToggleRule={handleToggleRule}
        handleAddLinkedDatasetField={handleAddLinkedDatasetField}
        handleAddFieldToStudioApp={handleAddFieldToStudioApp}
        handleToggleFieldFerpa={handleToggleFieldFerpa}
        handleAddCollaborator={handleAddCollaborator}
        handlePublishApp={handlePublishApp}
        showToast={showToast}
        personas={PERSONAS}
        setApps={setApps}
      />

      <UserSettingsModal
        isOpen={userSettingsOpen}
        onClose={() => setUserSettingsOpen(false)}
        eppn={activePersona.eppn}
      />

      {/* LOGIN / IDENTITY AUTHENTICATION MODAL */}
      {loginModalOpen && (
        <div
          data-testid="login-modal"
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in"
        >
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Institutional Sign-In (InCommon Federation)
                </h2>
                <p className="text-xs text-slate-500">
                  Select an institutional identity or authenticate credentials
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLoginModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 text-sm cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="space-y-2">
              {PERSONAS.map((p) => (
                <button
                  key={p.eppn}
                  type="button"
                  data-testid={`login-as-${p.eppn}-btn`}
                  onClick={() => {
                    setActivePersona(p);
                    setIsImpersonating(false);
                    setRealAdmin(null);
                    setLoginModalOpen(false);
                    showToast(`Authenticated as ${p.name}`);
                  }}
                  className="w-full text-left p-3 rounded-lg border border-slate-200 dark:border-slate-800 hover:border-blue-500 hover:bg-blue-50/40 dark:hover:bg-blue-950/20 transition-all flex items-center justify-between cursor-pointer"
                >
                  <div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-white">
                      {p.name}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {p.roleTitle} · {p.department}
                    </div>
                    <div className="text-[10px] font-mono text-slate-400">{p.eppn}</div>
                  </div>
                  <span className="text-xs font-semibold text-blue-600 dark:text-blue-400">
                    Sign In →
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        items={commandPaletteItems}
      />

      <McpConnectFlyout
        open={mcpFlyoutOpen}
        onClose={() => setMcpFlyoutOpen(false)}
        isAdmin={activePersona.isAdmin || activePersona.affiliation === "central_admin"}
        eppn={activePersona.eppn}
        onNavigateToProposals={(proposalId) => {
          setMcpFlyoutOpen(false);
          setMainView("work");
          navigateTo(proposalId ? `/work?proposal=${encodeURIComponent(proposalId)}` : "/work");
        }}
      />
    </div>
  );
};

export default AdminDesk;
