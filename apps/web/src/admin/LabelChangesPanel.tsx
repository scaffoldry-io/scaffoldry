import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  dataGovernanceApi,
  errorMessageOf,
  toUtcRfc3339,
  type CatalogPolicyDataset,
  type LabelChangeDetail,
  type LabelChangeStatus,
  type LabelChangeSummary,
  type OpenWorkChoice,
  type SensitivityCategoryConfig,
} from "../dataGovernanceApi";
import { Banner, Drawer, EmptyState, ErrorState, FormField, Skeleton, StatusBadge, type BadgeTone } from "../ui";

const buttonClass =
  "px-3 py-1.5 text-sm font-medium rounded border border-gray-300 dark:border-gray-700 disabled:opacity-50 disabled:cursor-not-allowed";
const primaryButtonClass =
  "px-3.5 py-1.5 text-sm font-medium rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed";
const dangerButtonClass =
  "px-3.5 py-1.5 text-sm font-medium rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed";
const inputClass =
  "w-full text-sm rounded border border-gray-300 dark:border-gray-700 p-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100";

function statusTone(status: LabelChangeStatus | string): BadgeTone {
  switch (status) {
    case "Applied":
    case "Approved":
      return "ok";
    case "Pending":
    case "Scheduled":
    case "Requested":
      return "warn";
    case "Declined":
    case "Withdrawn":
      return "bad";
    default:
      return "neutral";
  }
}

function toggleItem(list: string[], item: string): string[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

function parseList(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function LabelChangesPanel() {
  const [changes, setChanges] = useState<LabelChangeSummary[] | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [listError, setListError] = useState<unknown>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<LabelChangeDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<unknown>(null);

  // Decision controls (openWork starts empty and is NEVER pre-selected)
  const [openWork, setOpenWork] = useState<"" | OpenWorkChoice>("");
  const [effectiveAt, setEffectiveAt] = useState("");
  const [decisionReason, setDecisionReason] = useState("");
  const [planReason, setPlanReason] = useState("");
  const [withdrawReason, setWithdrawReason] = useState("");
  const [exceptionReasons, setExceptionReasons] = useState<Record<string, string>>({});
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const [actionStatus, setActionStatus] = useState<string | null>(null);

  // Proposal drawer state
  const [proposing, setProposing] = useState(false);
  const [catalogDatasets, setCatalogDatasets] = useState<CatalogPolicyDataset[]>([]);
  const [categories, setCategories] = useState<SensitivityCategoryConfig[]>([]);
  const [proposeDatasetId, setProposeDatasetId] = useState("");
  const [proposeKind, setProposeKind] = useState<"floor" | "tags">("floor");
  const [proposeFloor, setProposeFloor] = useState<string[]>([]);
  const [proposeAddTags, setProposeAddTags] = useState<string[]>([]);
  const [proposeRemoveTags, setProposeRemoveTags] = useState<string[]>([]);
  const [proposeRecords, setProposeRecords] = useState("");
  const [proposeReason, setProposeReason] = useState("");
  const [proposeBusy, setProposeBusy] = useState(false);
  const [proposeError, setProposeError] = useState<unknown>(null);

  const loadList = useCallback(async () => {
    setListError(null);
    try {
      const rows = await dataGovernanceApi.listLabelChanges(statusFilter ? { status: statusFilter } : undefined);
      setChanges(rows);
    } catch (e) {
      setListError(e);
      setChanges([]);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const loadDetail = useCallback(async (id: string) => {
    setSelectedId(id);
    setDetailLoading(true);
    setDetailError(null);
    setActionError(null);
    setActionStatus(null);
    setOpenWork("");
    setEffectiveAt("");
    setDecisionReason("");
    setPlanReason("");
    setWithdrawReason("");
    setExceptionReasons({});
    try {
      const res = await dataGovernanceApi.getLabelChange(id);
      setDetail(res);
    } catch (e) {
      setDetailError(e);
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const openProposeDrawer = async () => {
    setProposing(true);
    setProposeError(null);
    setProposeDatasetId("");
    setProposeKind("floor");
    setProposeFloor([]);
    setProposeAddTags([]);
    setProposeRemoveTags([]);
    setProposeRecords("");
    setProposeReason("");
    const [dsRes, catRes] = await Promise.allSettled([
      dataGovernanceApi.listCatalogDatasets(),
      dataGovernanceApi.listSensitivitySettings(),
    ]);
    if (dsRes.status === "fulfilled") {
      setCatalogDatasets(dsRes.value.datasets.filter((d) => d.kind !== "published"));
    } else {
      setCatalogDatasets([]);
    }
    if (catRes.status === "fulfilled") {
      setCategories(catRes.value.categories ?? []);
    } else {
      setCategories([]);
    }
  };

  const handleProposeSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!proposeDatasetId.trim() || !proposeReason.trim() || proposeBusy) return;
    setProposeBusy(true);
    setProposeError(null);
    try {
      const body =
        proposeKind === "floor"
          ? { kind: "floor" as const, floor: [...proposeFloor].sort(), reason: proposeReason.trim() }
          : {
              kind: "tags" as const,
              add: [...proposeAddTags].sort(),
              remove: [...proposeRemoveTags].sort(),
              records: parseList(proposeRecords),
              reason: proposeReason.trim(),
            };
      const created = await dataGovernanceApi.proposeLabelChange(proposeDatasetId.trim(), body);
      setProposing(false);
      await loadList();
      await loadDetail(created.id);
    } catch (err) {
      setProposeError(err);
    } finally {
      setProposeBusy(false);
    }
  };

  const runAction = async (work: () => Promise<void>, successMessage: string) => {
    if (!selectedId) return;
    setActionBusy(true);
    setActionError(null);
    setActionStatus(null);
    try {
      await work();
      setActionStatus(successMessage);
      await loadList();
      await loadDetail(selectedId);
    } catch (err) {
      setActionError(err);
    } finally {
      setActionBusy(false);
    }
  };

  const evaluation = detail?.evaluation;
  const change = detail?.change;
  const schedule = detail?.schedule;
  const hasLockedOut = (evaluation?.locked_out.count ?? 0) > 0;
  const needsOpenWork = Boolean(evaluation?.decision.open_work_choice_required || hasLockedOut);
  const missingOpenWork = needsOpenWork && openWork === "";
  const missingDate = openWork === "date" && !effectiveAt.trim();

  const lockedOutSection = evaluation && (
    <section
      key="locked_out"
      data-testid="eval-locked-out"
      aria-labelledby="eval-locked-out-heading"
      className={
        hasLockedOut
          ? "rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 p-4 space-y-2"
          : "rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-2"
      }
    >
      <h4 id="eval-locked-out-heading" className="text-sm font-semibold text-gray-900 dark:text-gray-100">
        {hasLockedOut
          ? `Open work that would be locked out (${evaluation.locked_out.count})`
          : "Open work"}
      </h4>
      {!hasLockedOut ? (
        <p className="text-sm text-gray-600 dark:text-gray-400">
          No one with open work would be locked out.
        </p>
      ) : (
        <ul className="space-y-2 text-sm">
          {evaluation.locked_out.people.map((entry) => (
            <li key={entry.person} className="rounded bg-white/80 dark:bg-gray-900/60 p-2 border border-amber-200 dark:border-amber-900">
              <div className="font-medium text-gray-900 dark:text-gray-100">{entry.person}</div>
              <ul className="mt-1 space-y-1 text-xs text-gray-700 dark:text-gray-300">
                {entry.work.map((w, idx) => (
                  <li key={`${entry.person}-${w.instance}-${idx}`}>
                    {`${w.kind} ${w.instance}${w.step ? ` (step ${w.step})` : ""}${w.rule ? ` (rule ${w.rule})` : ""}${w.note ? `. ${w.note}` : ""}`}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );

  const whatChangesSection = evaluation && (
    <section
      key="what_changes"
      data-testid="eval-what-changes"
      aria-labelledby="eval-what-heading"
      className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-2"
    >
      <h4 id="eval-what-heading" className="text-sm font-semibold text-gray-900 dark:text-gray-100">
        What changes
      </h4>
      <p className="text-sm text-gray-700 dark:text-gray-300">
        {`Kind: ${evaluation.what_changes.kind}. Affected rows: ${evaluation.what_changes.rows}.`}
      </p>
      {evaluation.what_changes.kind === "floor" && (
        <p className="text-sm text-gray-700 dark:text-gray-300">
          {`Floor changes from ${evaluation.what_changes.floor_from?.join(", ") || "none"} to ${evaluation.what_changes.floor_to?.join(", ") || "none"}.`}
        </p>
      )}
      <p className="text-sm text-gray-700 dark:text-gray-300">
        {`Added: ${evaluation.what_changes.add.join(", ") || "none"}. Removed: ${evaluation.what_changes.remove.join(", ") || "none"}.`}
      </p>
      {evaluation.what_changes.examples.length > 0 && (
        <p className="text-xs text-gray-600 dark:text-gray-400">
          Example record IDs: {evaluation.what_changes.examples.join(", ")}
        </p>
      )}
      <p className="text-xs text-gray-500">{evaluation.what_changes.fields}.</p>
    </section>
  );

  const whySection = evaluation && (
    <section
      key="why"
      data-testid="eval-why"
      aria-labelledby="eval-why-heading"
      className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-2"
    >
      <h4 id="eval-why-heading" className="text-sm font-semibold text-gray-900 dark:text-gray-100">
        Why
      </h4>
      <p className="text-sm text-gray-700 dark:text-gray-300">{evaluation.why.sentence}</p>
      <p className="text-xs text-gray-500">Source: {evaluation.why.source}</p>
    </section>
  );

  const accessSection = evaluation && (
    <section
      key="access"
      data-testid="eval-access"
      aria-labelledby="eval-access-heading"
      className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-3"
    >
      <h4 id="eval-access-heading" className="text-sm font-semibold text-gray-900 dark:text-gray-100">
        Who gains and loses access
      </h4>
      <p className="text-xs text-gray-600 dark:text-gray-400">
        {`${evaluation.access.people_counted} people evaluated. ${evaluation.access.basis}`}
      </p>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
        <div>
          <h5 className="text-xs font-semibold text-emerald-700 dark:text-emerald-300 uppercase">
            Gains access ({evaluation.access.gain.people})
          </h5>
          {evaluation.access.gain.by_position.length === 0 ? (
            <p className="text-xs text-gray-500 mt-1">No one gains access.</p>
          ) : (
            <ul className="mt-1 space-y-1 text-xs">
              {evaluation.access.gain.by_position.map((b, i) => (
                <li key={`gain-${i}`}>
                  {`${b.position ?? "No listed position"} at ${b.unit ?? "any unit"}: ${b.people}`}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h5 className="text-xs font-semibold text-red-700 dark:text-red-300 uppercase">
            Loses access ({evaluation.access.lose.people})
          </h5>
          {evaluation.access.lose.by_position.length === 0 ? (
            <p className="text-xs text-gray-500 mt-1">No one loses access.</p>
          ) : (
            <ul className="mt-1 space-y-1 text-xs">
              {evaluation.access.lose.by_position.map((b, i) => (
                <li key={`lose-${i}`}>
                  {`${b.position ?? "No listed position"} at ${b.unit ?? "any unit"}: ${b.people}`}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );

  const dependsOnSection = evaluation && (
    <section
      key="depends_on"
      data-testid="eval-depends-on"
      aria-labelledby="eval-depends-heading"
      className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-2"
    >
      <h4 id="eval-depends-heading" className="text-sm font-semibold text-gray-900 dark:text-gray-100">
        What depends on this data
      </h4>
      <ul className="space-y-1 text-xs text-gray-700 dark:text-gray-300">
        <li>Apps: {evaluation.depends_on.apps.map((a) => a.title || a.slug).join(", ") || "none"}</li>
        <li>Open processes: {evaluation.depends_on.processes.length}</li>
        <li>Open tasks: {evaluation.depends_on.tasks.length}</li>
        <li>
          Automations: {evaluation.depends_on.automations.map((a) => a.name).join(", ") || "none"}
        </li>
        <li>Active shares: {evaluation.depends_on.shares.length}</li>
        <li>Scheduled exports: {evaluation.depends_on.exports.length}</li>
      </ul>
      {evaluation.depends_on.not_yet_listed && (
        <p className="text-xs text-gray-500">{evaluation.depends_on.not_yet_listed}.</p>
      )}
    </section>
  );

  const undoSection = evaluation && (
    <section
      key="undo"
      data-testid="eval-undo"
      aria-labelledby="eval-undo-heading"
      className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-1"
    >
      <h4 id="eval-undo-heading" className="text-sm font-semibold text-gray-900 dark:text-gray-100">
        How to undo
      </h4>
      <p className="text-sm text-gray-700 dark:text-gray-300">{evaluation.undo.text}</p>
      <p className="text-xs text-gray-500">
        {`Approvals needed to undo: ${evaluation.undo.approvals_needed}. Authorized: ${evaluation.undo.who}.`}
      </p>
    </section>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <label htmlFor="lc-status-filter" className="block text-xs text-gray-500">
            Status
          </label>
          <select
            id="lc-status-filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2 py-1.5 text-sm"
          >
            <option value="">All statuses</option>
            <option value="Pending">Pending</option>
            <option value="Scheduled">Scheduled</option>
            <option value="Approved">Approved (held)</option>
            <option value="Applied">Applied</option>
            <option value="Declined">Declined</option>
            <option value="Withdrawn">Withdrawn</option>
          </select>
        </div>
        <button type="button" className={primaryButtonClass} onClick={() => void openProposeDrawer()}>
          Propose label change
        </button>
      </div>

      {listError !== null && <ErrorState error={listError} message={errorMessageOf(listError)} onRetry={() => void loadList()} />}

      {changes === null ? (
        <Skeleton rows={3} />
      ) : changes.length === 0 ? (
        <EmptyState title="No label changes" description="No label changes match the current filter." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label="Label changes">
            <thead>
              <tr className="text-left text-xs text-gray-500">
                <th className="pr-3 py-1">Dataset</th>
                <th className="pr-3">Kind</th>
                <th className="pr-3">Status</th>
                <th className="pr-3">Proposed by</th>
                <th className="pr-3">Effective date</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {changes.map((c) => (
                <tr key={c.id} className="border-t border-gray-200 dark:border-gray-800">
                  <td className="pr-3 py-2 font-mono text-xs">{c.dataset_id}</td>
                  <td className="pr-3 capitalize">
                    {c.kind}
                    {c.removes_protection && (
                      <span className="ml-2">
                        <StatusBadge tone="warn" text="Removes protection" />
                      </span>
                    )}
                  </td>
                  <td className="pr-3">
                    <StatusBadge tone={statusTone(c.status)} text={c.status} />
                  </td>
                  <td className="pr-3 text-xs">{c.proposed_by}</td>
                  <td className="pr-3 text-xs">{c.effective_at ?? "Immediate"}</td>
                  <td>
                    <button
                      type="button"
                      className={buttonClass}
                      aria-label={`Review ${c.id}`}
                      onClick={() => void loadDetail(c.id)}
                    >
                      Review
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Steward Evaluation & Decision Panel */}
      {selectedId && (
        <div className="rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-5 space-y-5">
          <div className="flex items-center justify-between border-b border-gray-200 dark:border-gray-800 pb-3">
            <div className="flex items-center gap-2">
              <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">
                Label change evaluation
              </h3>
              {change && <StatusBadge tone={statusTone(change.status)} text={change.status} />}
            </div>
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                setSelectedId(null);
                setDetail(null);
              }}
            >
              Close evaluation
            </button>
          </div>

          {detailLoading && <Skeleton rows={4} />}
          {!detailLoading && detailError !== null && (
            <ErrorState error={detailError} message={errorMessageOf(detailError)} onRetry={() => void loadDetail(selectedId)} />
          )}

          {!detailLoading && detail && change && evaluation && (
            <div data-testid="label-change-evaluation" className="space-y-4">
              {hasLockedOut
                ? [lockedOutSection, whatChangesSection, whySection, accessSection, dependsOnSection, undoSection]
                : [whatChangesSection, whySection, accessSection, dependsOnSection, lockedOutSection, undoSection]}

              {actionError !== null && <ErrorState error={actionError} message={errorMessageOf(actionError)} />}
              {actionStatus && (
                <p role="status" className="text-sm font-medium text-emerald-700 dark:text-emerald-300">
                  {actionStatus}
                </p>
              )}

              {/* Pending Steward Decision Controls */}
              {change.status === "Pending" && (
                <section aria-labelledby="lc-decide-heading" className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-4">
                  <h4 id="lc-decide-heading" className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                    Steward decision
                  </h4>

                  {evaluation.decision.removes_protection && (
                    <Banner kind="info" label="Two-person approval rule">
                      This change removes protection. The person who proposed it cannot approve it.
                    </Banner>
                  )}

                  <fieldset className="space-y-2">
                    <legend className="text-xs font-medium text-gray-700 dark:text-gray-300">
                      {needsOpenWork
                        ? "How to treat open work (required, no default is chosen)"
                        : "When to apply this change (optional)"}
                    </legend>
                    {evaluation.options.map((opt) => (
                      <label key={opt.id} className="flex items-start gap-2 text-sm cursor-pointer">
                        <input
                          type="radio"
                          name="open-work-choice"
                          value={opt.id}
                          checked={openWork === opt.id}
                          onChange={() => setOpenWork(opt.id)}
                          className="mt-1"
                        />
                        <span>{opt.text}</span>
                      </label>
                    ))}
                  </fieldset>

                  {openWork === "date" && (
                    <FormField
                      id="lc-effective-at"
                      label="Effective date and time (UTC)"
                      hint={`Must be at least ${evaluation.options.find((o) => o.id === "date")?.min_days ?? 1} days from now.`}
                      required
                    >
                      {(props) => (
                        <input
                          {...props}
                          type="datetime-local"
                          value={effectiveAt}
                          onChange={(e) => setEffectiveAt(e.target.value)}
                          className={inputClass}
                        />
                      )}
                    </FormField>
                  )}

                  <FormField id="lc-decision-reason" label="Decision reason" required>
                    {(props) => (
                      <textarea
                        {...props}
                        rows={2}
                        maxLength={500}
                        value={decisionReason}
                        onChange={(e) => setDecisionReason(e.target.value)}
                        className={inputClass}
                        placeholder="Record the reason for your decision."
                      />
                    )}
                  </FormField>

                  {missingOpenWork && (
                    <p className="text-xs text-amber-800 dark:text-amber-200">
                      Choose how to treat open work before approving.
                    </p>
                  )}

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className={primaryButtonClass}
                      disabled={actionBusy || !decisionReason.trim() || missingOpenWork || missingDate}
                      onClick={() =>
                        void runAction(async () => {
                          await dataGovernanceApi.decideLabelChange(change.id, {
                            decision: "approve",
                            reason: decisionReason.trim(),
                            ...(openWork ? { open_work: openWork } : {}),
                            ...(openWork === "date" ? { effective_at: toUtcRfc3339(effectiveAt) } : {}),
                          });
                        }, "Decision recorded.")
                      }
                    >
                      Approve change
                    </button>
                    <button
                      type="button"
                      className={dangerButtonClass}
                      disabled={actionBusy || !decisionReason.trim()}
                      onClick={() =>
                        void runAction(async () => {
                          await dataGovernanceApi.decideLabelChange(change.id, {
                            decision: "decline",
                            reason: decisionReason.trim(),
                          });
                        }, "Label change declined.")
                      }
                    >
                      Decline change
                    </button>
                  </div>
                </section>
              )}

              {/* Approved (held for new_work_only) Controls */}
              {change.status === "Approved" && (
                <section aria-labelledby="lc-held-heading" className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-3">
                  <h4 id="lc-held-heading" className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                    Held for new work only
                  </h4>
                  <p className="text-sm text-gray-700 dark:text-gray-300">
                    This change was approved and held. Apply it once the open work on these rows has ended.
                  </p>
                  <div className="flex flex-wrap items-end gap-3">
                    <button
                      type="button"
                      className={primaryButtonClass}
                      disabled={actionBusy}
                      onClick={() =>
                        void runAction(async () => {
                          await dataGovernanceApi.applyLabelChange(change.id);
                        }, "Held label change applied.")
                      }
                    >
                      Apply held change
                    </button>
                  </div>
                </section>
              )}

              {/* Scheduled Change: Communications Plan, Withdrawal, and Exceptions */}
              {schedule && (
                <section aria-labelledby="lc-plan-heading" className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 id="lc-plan-heading" className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                      Communications plan
                    </h4>
                    {schedule.plan_approved_at ? (
                      <StatusBadge tone="ok" text="Plan approved" />
                    ) : (
                      <StatusBadge tone="warn" text="Waiting for plan approval" />
                    )}
                  </div>

                  <p className="text-xs text-gray-600 dark:text-gray-400">
                    {`Effective date: ${schedule.plan.effective_at}. Notice period: ${schedule.plan.notice_days} days (minimum ${schedule.plan.notice_days_min} days). Channels: ${schedule.plan.channels.join(", ")}.`}
                  </p>

                  <p className="text-xs text-gray-600 dark:text-gray-400">
                    {`Notices recorded: ${schedule.notices.sent} of ${schedule.notices.audience} (${schedule.notices.delivered} delivered).`}
                  </p>

                  <div className="space-y-2">
                    {schedule.plan.audiences.map((aud) => (
                      <div key={aud.id} className="rounded border border-gray-200 dark:border-gray-700 p-2.5 text-xs">
                        <div className="font-semibold text-gray-900 dark:text-gray-100">
                          {`${aud.name} (${aud.count})`}
                        </div>
                        <p className="mt-1 text-gray-700 dark:text-gray-300">{aud.told}</p>
                      </div>
                    ))}
                  </div>

                  {change.status === "Scheduled" && !schedule.plan_approved_at && (
                    <div className="space-y-2 border-t border-gray-200 dark:border-gray-800 pt-3">
                      <p className="text-xs text-gray-600 dark:text-gray-400">
                        Nothing has changed and nobody has been told yet. Approve this plan to send notices.
                      </p>
                      <FormField id="lc-plan-reason" label="Reason to approve plan" required>
                        {(props) => (
                          <input
                            {...props}
                            type="text"
                            maxLength={500}
                            value={planReason}
                            onChange={(e) => setPlanReason(e.target.value)}
                            className={inputClass}
                          />
                        )}
                      </FormField>
                      <button
                        type="button"
                        className={primaryButtonClass}
                        disabled={actionBusy || !planReason.trim()}
                        onClick={() =>
                          void runAction(async () => {
                            await dataGovernanceApi.approveLabelChangePlan(change.id, planReason.trim());
                          }, "Communications plan approved and notices sent.")
                        }
                      >
                        Approve communications plan
                      </button>
                    </div>
                  )}

                  {/* Pending & Decided Exceptions */}
                  <div className="space-y-2 border-t border-gray-200 dark:border-gray-800 pt-3">
                    <h5 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                      Exception requests ({schedule.exceptions.length})
                    </h5>
                    {schedule.exceptions.length === 0 ? (
                      <p className="text-xs text-gray-500">No exceptions have been requested.</p>
                    ) : (
                      <ul className="space-y-3">
                        {schedule.exceptions.map((ex) => (
                          <li key={ex.id} className="rounded border border-gray-200 dark:border-gray-700 p-3 space-y-2 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-gray-900 dark:text-gray-100">{ex.person}</span>
                              <StatusBadge tone={statusTone(ex.status)} text={ex.status} />
                            </div>
                            <p className="text-gray-700 dark:text-gray-300">{ex.justification}</p>
                            <p className="text-gray-500">Expires: {ex.expires_at}</p>
                            {ex.decided_by && (
                              <p className="text-gray-500">
                                {`Decided by ${ex.decided_by}${ex.decision_note ? `: ${ex.decision_note}` : ""}`}
                              </p>
                            )}
                            {ex.status === "Requested" && change.status === "Scheduled" && (
                              <div className="space-y-2 pt-1">
                                <input
                                  type="text"
                                  aria-label={`Decision reason for ${ex.person} exception`}
                                  placeholder="Reason for exception decision"
                                  maxLength={500}
                                  value={exceptionReasons[ex.id] ?? ""}
                                  onChange={(e) =>
                                    setExceptionReasons((prev) => ({ ...prev, [ex.id]: e.target.value }))
                                  }
                                  className={inputClass}
                                />
                                <div className="flex flex-wrap gap-2">
                                  <button
                                    type="button"
                                    className={primaryButtonClass}
                                    aria-label={`Approve exception for ${ex.person}`}
                                    disabled={actionBusy || !(exceptionReasons[ex.id] ?? "").trim()}
                                    onClick={() =>
                                      void runAction(async () => {
                                        await dataGovernanceApi.decideLabelChangeException(change.id, ex.id, {
                                          decision: "approve",
                                          reason: (exceptionReasons[ex.id] ?? "").trim(),
                                        });
                                      }, `Exception approved for ${ex.person}.`)
                                    }
                                  >
                                    Approve exception
                                  </button>
                                  <button
                                    type="button"
                                    className={dangerButtonClass}
                                    aria-label={`Decline exception for ${ex.person}`}
                                    disabled={actionBusy || !(exceptionReasons[ex.id] ?? "").trim()}
                                    onClick={() =>
                                      void runAction(async () => {
                                        await dataGovernanceApi.decideLabelChangeException(change.id, ex.id, {
                                          decision: "decline",
                                          reason: (exceptionReasons[ex.id] ?? "").trim(),
                                        });
                                      }, `Exception declined for ${ex.person}.`)
                                    }
                                  >
                                    Decline exception
                                  </button>
                                </div>
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {/* Withdraw Scheduled Change */}
                  {change.status === "Scheduled" && (
                    <div className="space-y-2 border-t border-gray-200 dark:border-gray-800 pt-3">
                      <h5 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                        Withdraw scheduled change
                      </h5>
                      <p className="text-xs text-gray-600 dark:text-gray-400">
                        Withdrawing closes this scheduled change, ends its exception grants, and notifies everyone who was told.
                      </p>
                      <FormField id="lc-withdraw-reason" label="Reason to withdraw" required>
                        {(props) => (
                          <input
                            {...props}
                            type="text"
                            maxLength={500}
                            value={withdrawReason}
                            onChange={(e) => setWithdrawReason(e.target.value)}
                            className={inputClass}
                          />
                        )}
                      </FormField>
                      <button
                        type="button"
                        className={dangerButtonClass}
                        disabled={actionBusy || !withdrawReason.trim()}
                        onClick={() =>
                          void runAction(async () => {
                            await dataGovernanceApi.withdrawLabelChange(change.id, withdrawReason.trim());
                          }, "Scheduled change withdrawn.")
                        }
                      >
                        Withdraw scheduled change
                      </button>
                    </div>
                  )}
                </section>
              )}
            </div>
          )}
        </div>
      )}

      {/* Propose Label Change Drawer */}
      <Drawer
        open={proposing}
        onClose={() => setProposing(false)}
        title="Propose a label change"
        testId="propose-label-change-drawer"
      >
        <form onSubmit={handleProposeSubmit} className="space-y-4 text-sm">
          <p className="text-xs text-gray-600 dark:text-gray-400">
            Proposing a change stores it as pending. Nothing changes until a steward reviews the evaluation and decides.
          </p>

          <FormField id="lc-propose-dataset" label="Dataset" required>
            {(props) =>
              catalogDatasets.length > 0 ? (
                <select
                  {...props}
                  value={proposeDatasetId}
                  onChange={(e) => setProposeDatasetId(e.target.value)}
                  className={inputClass}
                >
                  <option value="">Choose a dataset</option>
                  {catalogDatasets.map((d) => (
                    <option key={d.dataset_id ?? d.id} value={d.dataset_id ?? d.id}>
                      {d.name} ({d.dataset_id ?? d.id})
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  {...props}
                  type="text"
                  value={proposeDatasetId}
                  onChange={(e) => setProposeDatasetId(e.target.value)}
                  className={inputClass}
                  placeholder="Dataset ID"
                />
              )
            }
          </FormField>

          <FormField id="lc-propose-kind" label="Change kind" required>
            {(props) => (
              <select
                {...props}
                value={proposeKind}
                onChange={(e) => setProposeKind(e.target.value as "floor" | "tags")}
                className={inputClass}
              >
                <option value="floor">Dataset floor</option>
                <option value="tags">Row tags</option>
              </select>
            )}
          </FormField>

          {proposeKind === "floor" ? (
            <fieldset className="space-y-2 rounded border border-gray-200 dark:border-gray-700 p-3">
              <legend className="text-xs font-medium text-gray-700 dark:text-gray-300 px-1">
                Target floor categories
              </legend>
              {categories.length === 0 ? (
                <p className="text-xs text-gray-500">No sensitivity categories loaded.</p>
              ) : (
                <div className="space-y-1">
                  {categories.map((cat) => (
                    <label key={cat.id} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={proposeFloor.includes(cat.id)}
                        onChange={() => setProposeFloor((prev) => toggleItem(prev, cat.id))}
                      />
                      <span>
                        {cat.name} ({cat.id})
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
          ) : (
            <div className="space-y-3">
              <fieldset className="space-y-1 rounded border border-gray-200 dark:border-gray-700 p-3">
                <legend className="text-xs font-medium text-gray-700 dark:text-gray-300 px-1">
                  Tags to add
                </legend>
                {categories.map((cat) => (
                  <label key={`add-${cat.id}`} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      aria-label={`Add tag ${cat.id}`}
                      checked={proposeAddTags.includes(cat.id)}
                      onChange={() => setProposeAddTags((prev) => toggleItem(prev, cat.id))}
                    />
                    <span>
                      {cat.name} ({cat.id})
                    </span>
                  </label>
                ))}
              </fieldset>
              <fieldset className="space-y-1 rounded border border-gray-200 dark:border-gray-700 p-3">
                <legend className="text-xs font-medium text-gray-700 dark:text-gray-300 px-1">
                  Tags to remove
                </legend>
                {categories.map((cat) => (
                  <label key={`rem-${cat.id}`} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      aria-label={`Remove tag ${cat.id}`}
                      checked={proposeRemoveTags.includes(cat.id)}
                      onChange={() => setProposeRemoveTags((prev) => toggleItem(prev, cat.id))}
                    />
                    <span>
                      {cat.name} ({cat.id})
                    </span>
                  </label>
                ))}
              </fieldset>
              <FormField id="lc-propose-records" label="Record IDs" hint="Separate IDs with commas or new lines." required>
                {(props) => (
                  <textarea
                    {...props}
                    rows={3}
                    value={proposeRecords}
                    onChange={(e) => setProposeRecords(e.target.value)}
                    className={inputClass}
                  />
                )}
              </FormField>
            </div>
          )}

          <FormField id="lc-propose-reason" label="Reason for label change" required>
            {(props) => (
              <textarea
                {...props}
                rows={2}
                maxLength={500}
                value={proposeReason}
                onChange={(e) => setProposeReason(e.target.value)}
                className={inputClass}
              />
            )}
          </FormField>

          {proposeError !== null && <ErrorState error={proposeError} message={errorMessageOf(proposeError)} />}

          <div className="flex justify-end">
            <button
              type="submit"
              className={primaryButtonClass}
              disabled={
                proposeBusy ||
                !proposeDatasetId.trim() ||
                !proposeReason.trim() ||
                (proposeKind === "tags" && parseList(proposeRecords).length === 0)
              }
            >
              {proposeBusy ? "Submitting..." : "Submit proposal"}
            </button>
          </div>
        </form>
      </Drawer>
    </div>
  );
}
