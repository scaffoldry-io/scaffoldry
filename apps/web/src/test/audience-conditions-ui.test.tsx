import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AudienceAcceptancePanel } from "../admin/AudienceAcceptancePanel";
import { PersonConditionsEditor } from "../admin/PersonConditionsEditor";
import { Access } from "../admin/Access";
import { AccessPeople } from "../admin/AccessPeople";
import { apiClient, setAuthToken } from "../api";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    json: async () => body,
  } as Response;
}

const UNIT_ID = "11111111-1111-1111-1111-111111111111";

beforeEach(() => {
  localStorage.setItem("scaffoldry_token", "test-token");
  setAuthToken("test-token");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AudienceAcceptancePanel", () => {
  it("lists pending receiving-unit acceptances and accepts one with a required reason", async () => {
    let accepted = false;
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/data/datasets") {
        return Promise.resolve(
          jsonResponse({
            total: 1,
            datasets: [{ id: "ds-cases", app_slug: "advising", app_title: "Advising", table_id: "cases", name: "Cases" }],
          }),
        );
      }
      if (url === "/api/v1/data/datasets/ds-cases/audience/pending") {
        return Promise.resolve(
          jsonResponse({
            dataset_id: "ds-cases",
            pending: accepted ? [] : [{ record_id: "rec-42", field: "receiving_unit", unit: UNIT_ID }],
          }),
        );
      }
      if (url === "/api/v1/data/datasets/ds-cases/records/rec-42/audience/accept" && init?.method === "POST") {
        accepted = true;
        return Promise.resolve(
          jsonResponse({
            dataset_id: "ds-cases",
            record_id: "rec-42",
            unit: UNIT_ID,
            accepted_fields: 1,
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AudienceAcceptancePanel />);

    const table = await screen.findByRole("table", { name: /pending audience acceptances/i });
    expect(within(table).getByText("rec-42")).toBeInTheDocument();
    expect(within(table).getByText("receiving_unit")).toBeInTheDocument();
    expect(within(table).getByText(UNIT_ID)).toBeInTheDocument();

    fireEvent.click(within(table).getByRole("button", { name: /accept/i }));
    const confirmButton = await screen.findByRole("button", { name: /accept audience access/i });
    expect(confirmButton).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/reason for decision/i), {
      target: { value: "Receiving unit steward verified transfer" },
    });
    fireEvent.click(confirmButton);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/data/datasets/ds-cases/records/rec-42/audience/accept",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            unit: UNIT_ID,
            reason: "Receiving unit steward verified transfer",
          }),
        }),
      ),
    );

    expect(await screen.findByText(/Accepted 1 field/i)).toBeInTheDocument();
  });

  it("renders a visible error alert on 403 when accepting audience access", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/data/datasets") {
        return Promise.resolve(
          jsonResponse({
            total: 1,
            datasets: [{ id: "ds-cases", app_slug: "advising", app_title: "Advising", table_id: "cases", name: "Cases" }],
          }),
        );
      }
      if (url === "/api/v1/data/datasets/ds-cases/audience/pending") {
        return Promise.resolve(
          jsonResponse({
            dataset_id: "ds-cases",
            pending: [{ record_id: "rec-42", field: "receiving_unit", unit: UNIT_ID }],
          }),
        );
      }
      if (url.endsWith("/audience/accept") && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse(
            {
              error: "Only the steward of the receiving unit, a Platform Admin or a compliance officer accepts a unit's place in an audience",
              code: "forbidden",
            },
            403,
          ),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AudienceAcceptancePanel />);
    const table = await screen.findByRole("table", { name: /pending audience acceptances/i });
    fireEvent.click(within(table).getByRole("button", { name: /accept/i }));
    fireEvent.change(await screen.findByLabelText(/reason for decision/i), { target: { value: "Need access" } });
    fireEvent.click(screen.getByRole("button", { name: /accept audience access/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Only the steward of the receiving unit/i);
  });

  it("is wired into Access as the Audience acceptances tab", async () => {
    vi.spyOn(apiClient, "getCurrentUser").mockResolvedValue({
      user: { eppn: "admin@state.edu", name: "Admin", affiliation: "central_admin" },
      is_impersonating: false,
      original_admin: null,
      is_platform_admin: true,
    });
    vi.spyOn(apiClient, "accessHierarchies").mockResolvedValue([]);
    vi.spyOn(apiClient, "accessGrants").mockResolvedValue({ grants: [], changes: [], next_cursor: null });

    global.fetch = vi.fn().mockResolvedValue(jsonResponse({ total: 0, datasets: [] })) as unknown as typeof fetch;

    render(<Access />);
    fireEvent.click(await screen.findByRole("tab", { name: /audience acceptances/i }));
    expect(await screen.findByTestId("audience-acceptance-panel")).toBeInTheDocument();
  });
});

describe("PersonConditionsEditor and AccessPeople integration", () => {
  it("views, sets, and clears condition expiry dates for a person opened from AccessPeople", async () => {
    let state = {
      person: "dana@state.edu",
      conditions: { ferpa_training: "2026-12-31" } as Record<string, string>,
      sources: {
        ferpa_training: {
          owner: "registrar",
          source: "manual",
          set_by: "admin@state.edu",
          set_at: "2026-01-15T12:00:00Z",
        },
      } as Record<string, { owner?: string; source?: string; set_by?: string; set_at?: string }>,
    };

    vi.spyOn(apiClient, "accessSearchPeople").mockResolvedValue({
      people: [{ eppn: "dana@state.edu", name: "Dana Reyes" }],
      next_cursor: null,
    });
    vi.spyOn(apiClient, "accessReviewPerson").mockResolvedValue({
      person: "dana@state.edu",
      holder_set: { positions: [], units: [], groups: [] },
      grants: [],
      by_hierarchy: {},
    });

    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/admin/people/dana%40state.edu/conditions" && (!init?.method || init.method === "GET")) {
        return Promise.resolve(jsonResponse(state));
      }
      if (url === "/api/v1/admin/people/dana%40state.edu/conditions/hipaa_training" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        state = {
          person: "dana@state.edu",
          conditions: { ...state.conditions, hipaa_training: body.until },
          sources: {
            ...state.sources,
            hipaa_training: {
              owner: body.owner,
              source: body.source,
              set_by: "admin@state.edu",
              set_at: "2026-11-01T10:00:00Z",
            },
          },
        };
        return Promise.resolve(jsonResponse(state));
      }
      if (url === "/api/v1/admin/people/dana%40state.edu/conditions/ferpa_training" && init?.method === "PUT") {
        const nextConds = { ...state.conditions };
        const nextSources = { ...state.sources };
        delete nextConds.ferpa_training;
        delete nextSources.ferpa_training;
        state = { person: "dana@state.edu", conditions: nextConds, sources: nextSources };
        return Promise.resolve(jsonResponse(state));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AccessPeople />);

    fireEvent.change(screen.getByLabelText(/search people/i), { target: { value: "dana" } });
    fireEvent.click(await screen.findByRole("button", { name: /dana reyes/i }));
    fireEvent.click(await screen.findByRole("button", { name: /manage conditions/i }));

    const row = await screen.findByTestId("condition-row-ferpa_training");
    expect(within(row).getByText("2026-12-31")).toBeInTheDocument();
    expect(within(row).getByText(/registrar/i)).toBeInTheDocument();
    expect(within(row).getByText(/manual/i)).toBeInTheDocument();

    // Set a new condition expiry date
    fireEvent.change(screen.getByLabelText(/condition id/i), { target: { value: "hipaa_training" } });
    fireEvent.change(screen.getByLabelText(/last day valid/i), { target: { value: "2027-06-30" } });
    fireEvent.change(screen.getByLabelText(/owner position/i), { target: { value: "compliance_lead" } });
    fireEvent.change(screen.getByLabelText(/^source/i), { target: { value: "sync" } });
    fireEvent.change(screen.getByLabelText(/^reason/i), { target: { value: "Annual training completed" } });
    fireEvent.click(screen.getByRole("button", { name: /save condition/i }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/admin/people/dana%40state.edu/conditions/hipaa_training",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({
            until: "2027-06-30",
            owner: "compliance_lead",
            source: "sync",
            reason: "Annual training completed",
          }),
        }),
      ),
    );
    expect(await screen.findByTestId("condition-row-hipaa_training")).toBeInTheDocument();

    // Clear an existing condition with required reason
    fireEvent.click(within(screen.getByTestId("condition-row-ferpa_training")).getByRole("button", { name: /clear/i }));
    const clearConfirm = await screen.findByRole("button", { name: /clear ferpa_training/i });
    expect(clearConfirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/reason for decision/i), { target: { value: "Training reset requested" } });
    fireEvent.click(clearConfirm);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/admin/people/dana%40state.edu/conditions/ferpa_training",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({
            until: null,
            owner: "registrar",
            source: "manual",
            reason: "Training reset requested",
          }),
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId("condition-row-ferpa_training")).not.toBeInTheDocument());
  });

  it("shows a visible error alert on 403 and 400 condition responses", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(
      jsonResponse({ error: "Only a Platform Admin or a compliance officer manages person conditions", code: "forbidden" }, 403),
    ) as unknown as typeof fetch;

    const { unmount } = render(<PersonConditionsEditor eppn="dana@state.edu" personName="Dana Reyes" />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Only a Platform Admin/i);
    unmount();

    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ person: "dana@state.edu", conditions: {}, sources: {} }))
      .mockResolvedValueOnce(
        jsonResponse(
          { error: "'unknown_cond' is not a condition that settings list (sensitivity.conditions)", code: "bad_request" },
          400,
        ),
      ) as unknown as typeof fetch;

    render(<PersonConditionsEditor eppn="dana@state.edu" personName="Dana Reyes" />);
    await screen.findByLabelText(/condition id/i);
    fireEvent.change(screen.getByLabelText(/condition id/i), { target: { value: "unknown_cond" } });
    fireEvent.change(screen.getByLabelText(/last day valid/i), { target: { value: "2027-01-01" } });
    fireEvent.change(screen.getByLabelText(/^reason/i), { target: { value: "Testing bad condition" } });
    fireEvent.click(screen.getByRole("button", { name: /save condition/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/not a condition that settings list/i);
  });
});
