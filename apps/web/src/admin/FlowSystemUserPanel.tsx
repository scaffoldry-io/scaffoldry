import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ApiError } from "../api";
import { Banner, ConfirmAction, EmptyState, ErrorState, FormField, Skeleton, StatusBadge } from "../ui";
import {
  apiErrorMessage,
  approveSystemGrant,
  dateInputToRfc3339,
  getSystemUser,
  listAppDatasets,
  registerSystemUser,
  revokeSystemGrant,
  updateSystemUser,
  type AppDatasetSummary,
  type SystemUserGrant,
  type SystemUserGrantAction,
  type SystemUserOwnerKind,
  type SystemUserView,
} from "../sharesAndSystemUsersApi";

const inputClass =
  "w-full text-sm rounded border border-gray-300 dark:border-gray-700 p-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100";

const buttonClass =
  "px-2.5 py-1 text-xs font-medium rounded border border-gray-300 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50";

export interface FlowSystemUserPanelProps {
  flowId: string;
  flowName?: string;
  appSlug?: string;
}

function ownerHint(kind: SystemUserOwnerKind): string {
  if (kind === "user") return "Institutional email address, such as ada@state.edu.";
  if (kind === "group") return "Directory group ID.";
  return "Position key and unit UUID written as position-key@unit-id.";
}

function splitFields(text: string): string[] {
  return text
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function shortDate(iso: string): string {
  return iso.length >= 10 ? iso.slice(0, 10) : iso;
}

export function FlowSystemUserPanel({ flowId, flowName }: FlowSystemUserPanelProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [systemUser, setSystemUser] = useState<SystemUserView | null>(null);

  const [datasets, setDatasets] = useState<AppDatasetSummary[]>([]);
  const [datasetsError, setDatasetsError] = useState<unknown>(null);

  // Registration form
  const [ownerKind, setOwnerKind] = useState<SystemUserOwnerKind>("user");
  const [ownerId, setOwnerId] = useState("");
  const [name, setName] = useState(flowName ?? "");
  const [notes, setNotes] = useState("");
  const [registering, setRegistering] = useState(false);
  const [registerError, setRegisterError] = useState<unknown>(null);

  // Edit owner/details
  const [editing, setEditing] = useState(false);
  const [editOwnerKind, setEditOwnerKind] = useState<SystemUserOwnerKind>("user");
  const [editOwnerId, setEditOwnerId] = useState("");
  const [editName, setEditName] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState<unknown>(null);

  // Approve grant form
  const [grantDataset, setGrantDataset] = useState("");
  const [grantAction, setGrantAction] = useState<SystemUserGrantAction>("read");
  const [grantFields, setGrantFields] = useState("");
  const [grantReviewBy, setGrantReviewBy] = useState("");
  const [grantReason, setGrantReason] = useState("");
  const [approving, setApproving] = useState(false);
  const [grantError, setGrantError] = useState<unknown>(null);

  const [revokingGrant, setRevokingGrant] = useState<SystemUserGrant | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadDatasets = useCallback(async () => {
    setDatasetsError(null);
    try {
      const res = await listAppDatasets();
      setDatasets(res.datasets);
      setGrantDataset((cur) => (cur ? cur : (res.datasets[0]?.id ?? "")));
    } catch (err) {
      setDatasetsError(err);
    }
  }, []);

  const loadSystemUser = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const su = await getSystemUser(flowId);
      setSystemUser(su);
      setEditOwnerKind(su.owner.kind);
      setEditOwnerId(su.owner.id);
      setEditName(su.name);
      setEditNotes(su.notes);
      void loadDatasets();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setSystemUser(null);
      } else {
        setLoadError(err);
      }
    } finally {
      setLoading(false);
    }
  }, [flowId, loadDatasets]);

  useEffect(() => {
    setName(flowName ?? "");
    setNotice(null);
    setRegisterError(null);
    setGrantError(null);
    setUpdateError(null);
    setRevokingGrant(null);
    setEditing(false);
    void loadSystemUser();
  }, [flowId, flowName, loadSystemUser]);

  const handleRegister = async (e: FormEvent) => {
    e.preventDefault();
    if (registering || !ownerId.trim()) return;
    setRegistering(true);
    setRegisterError(null);
    setNotice(null);
    try {
      const created = await registerSystemUser({
        flow_id: flowId,
        owner: { kind: ownerKind, id: ownerId.trim() },
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      setSystemUser(created);
      setEditOwnerKind(created.owner.kind);
      setEditOwnerId(created.owner.id);
      setEditName(created.name);
      setEditNotes(created.notes);
      setNotice("Flow registered as a system user.");
      void loadDatasets();
    } catch (err) {
      setRegisterError(err);
    } finally {
      setRegistering(false);
    }
  };

  const handleUpdate = async (e: FormEvent) => {
    e.preventDefault();
    if (updating || !editOwnerId.trim()) return;
    setUpdating(true);
    setUpdateError(null);
    setNotice(null);
    try {
      const updated = await updateSystemUser(flowId, {
        owner: { kind: editOwnerKind, id: editOwnerId.trim() },
        ...(editName.trim() ? { name: editName.trim() } : {}),
        notes: editNotes.trim(),
      });
      setSystemUser(updated);
      setEditing(false);
      setNotice("System user details updated.");
    } catch (err) {
      setUpdateError(err);
    } finally {
      setUpdating(false);
    }
  };

  const parsedFields = splitFields(grantFields);
  const canApprove =
    !approving &&
    grantDataset.trim().length > 0 &&
    grantReviewBy.trim().length > 0 &&
    grantReason.trim().length > 0 &&
    (grantAction === "create" || parsedFields.length > 0);

  const handleApproveGrant = async (e: FormEvent) => {
    e.preventDefault();
    if (!canApprove) return;
    setApproving(true);
    setGrantError(null);
    setNotice(null);
    try {
      const created = await approveSystemGrant(flowId, {
        dataset: grantDataset.trim(),
        action: grantAction,
        ...(grantAction === "create" ? {} : { fields: parsedFields }),
        review_by: dateInputToRfc3339(grantReviewBy),
        reason: grantReason.trim(),
      });
      setSystemUser((prev) => (prev ? { ...prev, grants: [created, ...prev.grants] } : prev));
      setGrantFields("");
      setGrantReason("");
      setNotice("Grant approved.");
    } catch (err) {
      setGrantError(err);
    } finally {
      setApproving(false);
    }
  };

  if (loading) {
    return (
      <div data-testid="flow-system-user-panel">
        <Skeleton rows={3} />
      </div>
    );
  }

  if (loadError !== null) {
    return (
      <div data-testid="flow-system-user-panel">
        <ErrorState error={loadError} message={apiErrorMessage(loadError)} onRetry={() => void loadSystemUser()} />
      </div>
    );
  }

  if (systemUser === null) {
    return (
      <div className="space-y-4" data-testid="flow-system-user-panel">
        <p className="text-sm text-gray-700 dark:text-gray-300">
          This flow is not registered as a system user yet. Register it with an owner so its data access is controlled by
          explicit grants.
        </p>

        {registerError !== null && (
          <ErrorState error={registerError} message={apiErrorMessage(registerError)} />
        )}

        <form onSubmit={handleRegister} className="space-y-4">
          <FormField id="su-owner-kind" label="Owner kind" required>
            {(props) => (
              <select
                {...props}
                className={inputClass}
                value={ownerKind}
                onChange={(e) => setOwnerKind(e.target.value as SystemUserOwnerKind)}
              >
                <option value="user">Person</option>
                <option value="group">Group</option>
                <option value="position">Position</option>
              </select>
            )}
          </FormField>

          <FormField id="su-owner-id" label="Owner ID" hint={ownerHint(ownerKind)} required>
            {(props) => (
              <input
                {...props}
                type="text"
                className={inputClass}
                value={ownerId}
                onChange={(e) => setOwnerId(e.target.value)}
                placeholder={
                  ownerKind === "user"
                    ? "ada@state.edu"
                    : ownerKind === "group"
                      ? "group-id"
                      : "position-key@unit-id"
                }
              />
            )}
          </FormField>

          <FormField id="su-name" label="System user name">
            {(props) => (
              <input
                {...props}
                type="text"
                className={inputClass}
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={200}
              />
            )}
          </FormField>

          <FormField id="su-notes" label="Notes">
            {(props) => (
              <textarea
                {...props}
                rows={2}
                maxLength={2000}
                className={inputClass}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Describe what this automation runs for."
              />
            )}
          </FormField>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={registering || !ownerId.trim()}
              className="px-4 py-2 text-sm font-medium rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {registering ? "Registering..." : "Register system user"}
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="flow-system-user-panel">
      {notice && (
        <Banner kind="info" label="System user updated">
          {notice}
        </Banner>
      )}

      <section
        aria-label="System user summary"
        className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-2 text-sm"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="font-semibold text-gray-900 dark:text-gray-100">{systemUser.name}</h3>
            <p className="font-mono text-xs text-gray-600 dark:text-gray-400">{systemUser.identity}</p>
          </div>
          <button type="button" className={buttonClass} onClick={() => setEditing((v) => !v)}>
            {editing ? "Cancel edit" : "Edit owner or details"}
          </button>
        </div>

        <p className="text-xs text-gray-700 dark:text-gray-300">
          Owner ({systemUser.owner.kind}): <span className="font-mono">{systemUser.owner.id}</span>
        </p>
        <p className="text-xs text-gray-600 dark:text-gray-400">
          Current owner people:{" "}
          {systemUser.owner.people.length > 0 ? systemUser.owner.people.join(", ") : "None currently assigned"}
        </p>
        {systemUser.notes && <p className="text-xs text-gray-600 dark:text-gray-400">{systemUser.notes}</p>}

        {editing && (
          <form onSubmit={handleUpdate} className="pt-3 border-t border-gray-200 dark:border-gray-800 space-y-3">
            {updateError !== null && <ErrorState error={updateError} message={apiErrorMessage(updateError)} />}
            <FormField id="su-edit-owner-kind" label="Owner kind" required>
              {(props) => (
                <select
                  {...props}
                  className={inputClass}
                  value={editOwnerKind}
                  onChange={(e) => setEditOwnerKind(e.target.value as SystemUserOwnerKind)}
                >
                  <option value="user">Person</option>
                  <option value="group">Group</option>
                  <option value="position">Position</option>
                </select>
              )}
            </FormField>
            <FormField id="su-edit-owner-id" label="Owner ID" hint={ownerHint(editOwnerKind)} required>
              {(props) => (
                <input
                  {...props}
                  type="text"
                  className={inputClass}
                  value={editOwnerId}
                  onChange={(e) => setEditOwnerId(e.target.value)}
                />
              )}
            </FormField>
            <FormField id="su-edit-name" label="System user name">
              {(props) => (
                <input
                  {...props}
                  type="text"
                  className={inputClass}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                />
              )}
            </FormField>
            <FormField id="su-edit-notes" label="Notes">
              {(props) => (
                <textarea
                  {...props}
                  rows={2}
                  className={inputClass}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                />
              )}
            </FormField>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={updating || !editOwnerId.trim()}
                className="px-3 py-1.5 text-xs font-medium rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {updating ? "Saving..." : "Save details"}
              </button>
            </div>
          </form>
        )}
      </section>

      <section aria-label="System user grants" className="space-y-3">
        <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200">Grants</h3>
        {systemUser.grants.length === 0 ? (
          <EmptyState
            title="No grants approved"
            description="This automation cannot read or write any data until a person who holds that access approves a grant."
          />
        ) : (
          <ul className="space-y-2">
            {systemUser.grants.map((grant) => {
              const tone = grant.status === "Active" ? "ok" : grant.status === "Lapsed" ? "warn" : "neutral";
              return (
                <li
                  key={grant.id}
                  data-testid={`system-grant-${grant.id}`}
                  className="rounded-lg border border-gray-200 dark:border-gray-800 p-3 space-y-2 text-sm"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <p className="font-medium text-gray-900 dark:text-gray-100">{grant.sentence}</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge tone={tone} text={grant.status} />
                        <span className="text-xs text-gray-600 dark:text-gray-400">
                          Review by {shortDate(grant.review_by)}. Approved by {grant.approved_by}.
                        </span>
                      </div>
                      <p className="text-xs text-gray-600 dark:text-gray-400">Reason: {grant.reason}</p>
                      {grant.status === "Revoked" && grant.revoked_by && (
                        <p className="text-xs text-gray-600 dark:text-gray-400">
                          Revoked by {grant.revoked_by}
                          {grant.revoke_reason ? `. Reason: ${grant.revoke_reason}` : "."}
                        </p>
                      )}
                    </div>
                    {grant.status === "Active" && (
                      <button
                        type="button"
                        className={buttonClass}
                        aria-label={`Revoke ${grant.sentence}`}
                        onClick={() => setRevokingGrant(grant)}
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {revokingGrant && (
        <div className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-gray-900 dark:text-gray-100">Revoke grant</h4>
            <button type="button" className={buttonClass} onClick={() => setRevokingGrant(null)}>
              Cancel
            </button>
          </div>
          <ConfirmAction
            verb="Revoke"
            target="grant"
            consequence={`Ends "${revokingGrant.sentence}" immediately. Future runs of this flow will stop if they need it.`}
            onConfirm={async (reason) => {
              const revoked = await revokeSystemGrant(flowId, revokingGrant.id, reason.trim());
              setSystemUser((prev) =>
                prev
                  ? {
                      ...prev,
                      grants: prev.grants.map((g) => (g.id === revoked.id ? revoked : g)),
                    }
                  : prev,
              );
              setNotice("Grant revoked.");
            }}
            onSuccess={() => {
              setRevokingGrant(null);
            }}
          />
        </div>
      )}

      <form onSubmit={handleApproveGrant} className="rounded-lg border border-gray-200 dark:border-gray-800 p-4 space-y-3">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">Approve scoped dataset grant</h3>
        <p className="text-xs text-gray-600 dark:text-gray-400">
          You can only grant access that you hold yourself. Sensitive fields cannot be granted to an automation.
        </p>

        {datasetsError !== null && (
          <ErrorState error={datasetsError} message={apiErrorMessage(datasetsError)} onRetry={() => void loadDatasets()} />
        )}
        {grantError !== null && <ErrorState error={grantError} message={apiErrorMessage(grantError)} />}

        <FormField id="su-grant-dataset" label="Dataset" required>
          {(props) =>
            datasets.length > 0 ? (
              <select
                {...props}
                className={inputClass}
                value={grantDataset}
                onChange={(e) => setGrantDataset(e.target.value)}
              >
                {datasets.map((d) => (
                  <option key={d.id} value={d.id}>
                    {`${d.app_title} / ${d.name}`}
                  </option>
                ))}
              </select>
            ) : (
              <input
                {...props}
                type="text"
                className={inputClass}
                value={grantDataset}
                onChange={(e) => setGrantDataset(e.target.value)}
                placeholder="Dataset ID"
              />
            )
          }
        </FormField>

        <FormField id="su-grant-action" label="Action" required>
          {(props) => (
            <select
              {...props}
              className={inputClass}
              value={grantAction}
              onChange={(e) => setGrantAction(e.target.value as SystemUserGrantAction)}
            >
              <option value="read">Read fields</option>
              <option value="write">Write fields</option>
              <option value="create">Create records</option>
            </select>
          )}
        </FormField>

        {grantAction !== "create" && (
          <FormField
            id="su-grant-fields"
            label="Fields"
            hint="Field names separated by commas."
            required
          >
            {(props) => (
              <input
                {...props}
                type="text"
                className={inputClass}
                value={grantFields}
                onChange={(e) => setGrantFields(e.target.value)}
                placeholder="status, note"
              />
            )}
          </FormField>
        )}

        <FormField
          id="su-grant-review"
          label="Review date"
          hint="The grant lapses automatically on this date."
          required
        >
          {(props) => (
            <input
              {...props}
              type="date"
              className={inputClass}
              value={grantReviewBy}
              onChange={(e) => setGrantReviewBy(e.target.value)}
            />
          )}
        </FormField>

        <FormField id="su-grant-reason" label="Reason" required>
          {(props) => (
            <textarea
              {...props}
              rows={2}
              maxLength={500}
              className={inputClass}
              value={grantReason}
              onChange={(e) => setGrantReason(e.target.value)}
              placeholder="Explain why this flow requires this dataset access."
            />
          )}
        </FormField>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={!canApprove}
            className="px-4 py-2 text-sm font-medium rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {approving ? "Approving..." : "Approve grant"}
          </button>
        </div>
      </form>
    </div>
  );
}
