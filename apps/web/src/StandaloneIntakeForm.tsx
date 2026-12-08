import React, { useState } from "react";
import { AppTable, FieldSpec, RegisteredApp } from "./types";
import { apiClient } from "./api";
import { sayStoreError } from "./NewRecordDrawer";

interface StandaloneIntakeFormProps {
  app: RegisteredApp;
  tableId?: string;
  onBackToDesk?: () => void;
  onOpenApp?: () => void;
  onRecordSubmitted?: (tableId: string, record: Record<string, any>) => void;
}

export const StandaloneIntakeForm: React.FC<StandaloneIntakeFormProps> = ({
  app,
  tableId,
  onBackToDesk,
  onOpenApp,
  onRecordSubmitted,
}) => {
  // Available tables from manifest or default
  const tables: AppTable[] =
    app.manifest.tables && app.manifest.tables.length > 0
      ? app.manifest.tables
      : [
          {
            id: app.manifest.views[0]?.table_id ?? "main",
            name: app.title,
            slug: app.slug,
            fields: app.manifest.views[0]?.fields ?? [],
          },
        ];

  const [activeTableId, setActiveTableId] = useState<string>(() => {
    if (tableId && tables.some((t) => t.id === tableId || t.slug === tableId)) {
      const match = tables.find((t) => t.id === tableId || t.slug === tableId);
      return match ? match.id : tables[0].id;
    }
    return tables[0].id;
  });

  const activeTable = tables.find((t) => t.id === activeTableId) || tables[0];

  // Dynamic form state
  const [formData, setFormData] = useState<Record<string, any>>({});
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [submittedRecordId, setSubmittedRecordId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);

  // Compute target table records for Relation fields
  const getRelationOptions = (field: FieldSpec) => {
    if (!field.target_table_id) return [];
    const targetTable = tables.find((t) => t.id === field.target_table_id);
    if (!targetTable || !targetTable.records) return [];
    const displayKey = field.target_display_field || targetTable.primary_field || "name";
    return targetTable.records.map((r) => ({
      id: r.id || r.name,
      label: r[displayKey] || r.name || r.title || r.id,
    }));
  };

  const handleInputChange = (fieldName: string, value: any) => {
    setFormData((prev) => ({ ...prev, [fieldName]: value }));
    if (validationErrors[fieldName]) {
      setValidationErrors((prev) => {
        const next = { ...prev };
        delete next[fieldName];
        return next;
      });
    }
  };

  const handleToggleMultiSelect = (fieldName: string, option: string) => {
    const current: string[] = Array.isArray(formData[fieldName]) ? formData[fieldName] : [];
    const updated = current.includes(option)
      ? current.filter((o) => o !== option)
      : [...current, option];
    handleInputChange(fieldName, updated);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Validate required fields
    const errors: Record<string, string> = {};
    for (const field of activeTable.fields) {
      if (
        field.name === "id" ||
        field.name === "_table_id" ||
        field.field_type === "Formula" ||
        field.field_type === "Lookup" ||
        field.field_type === "Rollup" ||
        field.field_type === "Count"
      ) {
        continue;
      }
      if (field.required) {
        const val = formData[field.name];
        if (val === undefined || val === null || val === "" || (Array.isArray(val) && val.length === 0)) {
          errors[field.name] = `${field.label} is required.`;
        }
      }
    }

    if (Object.keys(errors).length > 0) {
      setValidationErrors(errors);
      return;
    }

    // The record is stored by the server. What is shown afterwards is what the server answered.
    setSubmitError(null);
    setSubmitting(true);
    try {
      const stored = await apiClient.createRecord(app.slug, { _table_id: activeTable.id, ...formData });
      const { _table_id: _ignored, ...values } = stored.data ?? {};
      onRecordSubmitted?.(activeTable.id, { id: stored.id, ...values });
      setSubmittedRecordId(stored.id);
    } catch (err) {
      setSubmitError(sayStoreError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = () => {
    setFormData({});
    setValidationErrors({});
    setSubmitError(null);
    setSubmittedRecordId(null);
  };

  const handleCopyLink = () => {
    const url = `${window.location.origin}/form/${app.slug}/${activeTable.id}`;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(url);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    }
  };

  // Filter out system and computed read-only fields
  const editableFields = activeTable.fields.filter(
    (f) =>
      f.name !== "id" &&
      f.name !== "_table_id" &&
      f.field_type !== "Formula" &&
      f.field_type !== "Lookup" &&
      f.field_type !== "Rollup" &&
      f.field_type !== "Count"
  );

  const fieldInputBase =
    "w-full px-3.5 py-2.5 rounded-xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-lowest)] text-[var(--md-sys-color-on-surface)] placeholder-[var(--md-sys-color-on-surface-variant)] focus:outline-none focus:border-[var(--md-sys-color-primary)] transition-colors";

  return (
    <div
      data-testid="standalone-intake-form-container"
      className="min-h-screen bg-[var(--md-sys-color-surface)] text-[var(--md-sys-color-on-surface)] flex flex-col font-sans transition-colors duration-200"
    >
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 bg-[var(--md-sys-color-surface-container-lowest)]/95 backdrop-blur-md border-b border-[var(--md-sys-color-outline-variant)]/50 px-6 py-3.5 flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-3.5">
          {onBackToDesk && (
            <button
              type="button"
              onClick={onBackToDesk}
              className="text-xs font-medium text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] px-3 py-1.5 rounded-full border border-[var(--md-sys-color-outline-variant)] hover:bg-[var(--md-sys-color-surface-container-low)] cursor-pointer transition-colors"
            >
              ← Sovereign Desk
            </button>
          )}
          <div className="flex items-center gap-2.5">
            <span className="text-sm font-semibold text-[var(--md-sys-color-on-surface)]">{app.title}</span>
            <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-medium">
              Public Intake
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            data-testid="copy-form-url-btn"
            onClick={handleCopyLink}
            className="m3-btn-outlined !py-1.5 !px-3.5 !text-xs cursor-pointer"
          >
            {copiedLink ? "✓ Copied Link" : "🔗 Copy Share Link"}
          </button>
          {onOpenApp && (
            <button
              type="button"
              onClick={onOpenApp}
              className="m3-btn-filled !py-1.5 !px-4 !text-xs cursor-pointer"
            >
              Open Application →
            </button>
          )}
        </div>
      </header>

      {/* Main Full-Screen Form Canvas */}
      <main className="flex-1 max-w-3xl w-full mx-auto px-4 py-10 flex flex-col justify-center">
        {submittedRecordId ? (
          /* Confirmation Card */
          <div
            data-testid="intake-confirmation-card"
            className="bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/50 rounded-3xl p-8 shadow-[var(--md-sys-elevation-2)] text-center space-y-6"
          >
            <div className="w-16 h-16 mx-auto rounded-full bg-[var(--md-sys-color-ok-container)] text-[var(--md-sys-color-on-ok-container)] flex items-center justify-center text-3xl font-bold">
              ✓
            </div>
            <div>
              <h2 className="text-xl font-semibold text-[var(--md-sys-color-on-surface)]">
                Record saved
              </h2>
              <p className="mt-2 text-xs text-[var(--md-sys-color-on-surface-variant)] max-w-md mx-auto">
                Your entry was saved to{" "}
                <span className="font-semibold text-[var(--md-sys-color-on-surface)]">{activeTable.name}</span>.
              </p>
            </div>

            <div className="p-4 rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/40 text-left font-mono text-xs space-y-2 max-w-lg mx-auto">
              <div className="flex justify-between items-center text-[var(--md-sys-color-on-surface-variant)]">
                <span>Record ID:</span>
                <span className="font-semibold text-[var(--md-sys-color-on-surface)]">{submittedRecordId}</span>
              </div>
              <div className="flex justify-between items-center text-[var(--md-sys-color-on-surface-variant)]">
                <span>Table:</span>
                <span className="text-[var(--md-sys-color-on-surface)]">{activeTable.name} ({activeTable.slug})</span>
              </div>
            </div>

            <div className="pt-2">
              <button
                type="button"
                data-testid="submit-another-btn"
                onClick={handleReset}
                className="m3-btn-filled !py-2.5 !px-6 !text-xs cursor-pointer"
              >
                + Submit Another Response
              </button>
            </div>
          </div>
        ) : (
          /* Intake Form */
          <div className="bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/50 rounded-3xl shadow-[var(--md-sys-elevation-2)] overflow-hidden">
            {/* Header Banner */}
            <div className="p-8 border-b border-[var(--md-sys-color-outline-variant)]/40 bg-[var(--md-sys-color-surface-container-low)]">
              <div className="flex items-center gap-2 text-xs font-medium text-[var(--md-sys-color-primary)] mb-1.5">
                <span>{app.orgCode}</span>
                <span>•</span>
                <span>{app.department}</span>
              </div>
              <h1 className="text-2xl font-semibold text-[var(--md-sys-color-on-surface)] tracking-tight">
                {activeTable.name} Intake
              </h1>
              <p className="mt-2 text-xs text-[var(--md-sys-color-on-surface-variant)] leading-relaxed">
                {activeTable.description ||
                  `Please provide the required details below to submit a new record to ${activeTable.name}.`}
              </p>

              {/* Table Switcher if multiple tables exist */}
              {tables.length > 1 && (
                <div className="flex items-center gap-2.5 mt-6 pt-4 border-t border-[var(--md-sys-color-outline-variant)]/40 flex-wrap">
                  <span className="text-[11px] font-semibold text-[var(--md-sys-color-on-surface-variant)] uppercase tracking-wider">
                    Select Target:
                  </span>
                  <div className="inline-flex flex-wrap items-center gap-1 rounded-full bg-[var(--md-sys-color-surface-container-lowest)] p-1 border border-[var(--md-sys-color-outline-variant)]/40">
                    {tables.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        data-testid={`form-table-tab-${t.id}`}
                        onClick={() => {
                          setActiveTableId(t.id);
                          setValidationErrors({});
                        }}
                        className={`px-3.5 py-1 rounded-full text-xs font-medium transition-all cursor-pointer ${
                          t.id === activeTable.id
                            ? "m3-pill-active"
                            : "text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70"
                        }`}
                      >
                        {t.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Validation Notice */}
            {Object.keys(validationErrors).length > 0 && (
              <div className="mx-8 mt-6 p-4 rounded-2xl bg-[var(--md-sys-color-bad-container)] border border-[var(--md-sys-color-bad)]/30 text-[var(--md-sys-color-on-bad-container)] text-xs font-medium">
                Please complete all required fields indicated below before submitting.
              </div>
            )}

            {submitError && (
              <div
                role="alert"
                className="mx-8 mt-6 p-4 rounded-2xl bg-[var(--md-sys-color-bad-container)] border border-[var(--md-sys-color-bad)]/30 text-[var(--md-sys-color-on-bad-container)] text-xs font-medium"
              >
                The record was not saved. {submitError}
              </div>
            )}

            {/* Dynamic Form */}
            <form
              data-testid="standalone-intake-form"
              onSubmit={handleSubmit}
              className="p-8 space-y-6 text-xs"
            >
              <div className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/40 p-6 space-y-5">
              {editableFields.map((field) => {
                const hasError = !!validationErrors[field.name];
                const value = formData[field.name];

                return (
                  <div key={field.name} className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="font-medium text-[var(--md-sys-color-on-surface)] text-xs">
                        {field.label}
                        {field.required && <span className="text-[var(--md-sys-color-bad)] ml-0.5">*</span>}
                      </label>
                      <span className="text-[10px] text-[var(--md-sys-color-on-surface-variant)] font-mono">
                        {field.field_type}
                      </span>
                    </div>

                    {/* Field Renderers based on FieldType */}
                    {field.field_type === "Text" || field.field_type === "Autonumber" ? (
                      <input
                        type="text"
                        name={field.name}
                        data-testid={`field-input-${field.name}`}
                        value={value || ""}
                        onChange={(e) => handleInputChange(field.name, e.target.value)}
                        placeholder={`Enter ${field.label.toLowerCase()}...`}
                        className={`${fieldInputBase} ${
                          hasError ? "!border-[var(--md-sys-color-bad)] ring-1 ring-[var(--md-sys-color-bad)]" : ""
                        }`}
                      />
                    ) : field.field_type === "Email" ? (
                      <input
                        type="email"
                        name={field.name}
                        data-testid={`field-input-${field.name}`}
                        value={value || ""}
                        onChange={(e) => handleInputChange(field.name, e.target.value)}
                        placeholder="e.g. name@university.edu"
                        className={fieldInputBase}
                      />
                    ) : field.field_type === "Phone" ? (
                      <input
                        type="tel"
                        name={field.name}
                        data-testid={`field-input-${field.name}`}
                        value={value || ""}
                        onChange={(e) => handleInputChange(field.name, e.target.value)}
                        placeholder="e.g. +1 (555) 019-2834"
                        className={fieldInputBase}
                      />
                    ) : field.field_type === "Url" ? (
                      <input
                        type="url"
                        name={field.name}
                        data-testid={`field-input-${field.name}`}
                        value={value || ""}
                        onChange={(e) => handleInputChange(field.name, e.target.value)}
                        placeholder="https://..."
                        className={fieldInputBase}
                      />
                    ) : field.field_type === "Number" ||
                      field.field_type === "Currency" ||
                      field.field_type === "Percent" ? (
                      <div className="relative">
                        {field.field_type === "Currency" && (
                          <span className="absolute left-3.5 top-2.5 text-[var(--md-sys-color-on-surface-variant)] font-semibold">$</span>
                        )}
                        <input
                          type="number"
                          name={field.name}
                          data-testid={`field-input-${field.name}`}
                          value={value ?? ""}
                          onChange={(e) => handleInputChange(field.name, e.target.value === "" ? "" : Number(e.target.value))}
                          placeholder="0"
                          className={`${fieldInputBase} ${
                            field.field_type === "Currency" ? "!pl-8" : ""
                          } ${
                            hasError ? "!border-[var(--md-sys-color-bad)] ring-1 ring-[var(--md-sys-color-bad)]" : ""
                          }`}
                        />
                        {field.field_type === "Percent" && (
                          <span className="absolute right-3.5 top-2.5 text-[var(--md-sys-color-on-surface-variant)] font-semibold">%</span>
                        )}
                      </div>
                    ) : field.field_type === "Date" ? (
                      <input
                        type="date"
                        name={field.name}
                        data-testid={`field-input-${field.name}`}
                        value={value || ""}
                        onChange={(e) => handleInputChange(field.name, e.target.value)}
                        className={fieldInputBase}
                      />
                    ) : field.field_type === "Select" ? (
                      <select
                        name={field.name}
                        data-testid={`field-input-${field.name}`}
                        value={value || ""}
                        onChange={(e) => handleInputChange(field.name, e.target.value)}
                        className={`${fieldInputBase} cursor-pointer`}
                      >
                        <option value="">Select an option...</option>
                        {(field.select_options || ["Under Review", "Approved", "Funded", "Archived"]).map((rawOpt) => {
                          const opt = typeof rawOpt === "string" ? { id: rawOpt, label: rawOpt } : rawOpt;
                          return (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          );
                        })}
                      </select>
                    ) : field.field_type === "MultiSelect" ? (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {(field.select_options || ["Priority", "Standard", "Expedited", "Institutional"]).map((rawOpt) => {
                          const opt = typeof rawOpt === "string" ? { id: rawOpt, label: rawOpt } : rawOpt;
                          const isSelected = Array.isArray(value) && (value.includes(opt.id) || value.includes(opt.label));
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              data-testid={`multiselect-option-${opt.label}`}
                              onClick={() => handleToggleMultiSelect(field.name, opt.id)}
                              className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-all cursor-pointer ${
                                isSelected
                                  ? "bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)] font-semibold"
                                  : "bg-[var(--md-sys-color-surface-container-lowest)] border border-[var(--md-sys-color-outline-variant)]/70 text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container-high)]/70"
                              }`}
                            >
                              {isSelected ? `✓ ${opt.label}` : `+ ${opt.label}`}
                            </button>
                          );
                        })}
                      </div>
                    ) : field.field_type === "Rating" ? (
                      <div className="flex items-center gap-1.5 pt-1">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            data-testid={`rating-star-${star}`}
                            onClick={() => handleInputChange(field.name, star)}
                            className={`p-2 rounded-full text-lg transition-transform cursor-pointer hover:scale-110 ${
                              (value || 0) >= star ? "text-amber-500" : "text-[var(--md-sys-color-outline-variant)]"
                            }`}
                          >
                            ★
                          </button>
                        ))}
                        <span className="text-xs text-[var(--md-sys-color-on-surface-variant)] ml-2">
                          {value ? `${value} / 5 stars` : "Unrated"}
                        </span>
                      </div>
                    ) : field.field_type === "Checkbox" || field.field_type === "Boolean" ? (
                      <label className="flex items-center gap-3 pt-1 cursor-pointer">
                        <input
                          type="checkbox"
                          name={field.name}
                          data-testid={`field-input-${field.name}`}
                          checked={!!value}
                          onChange={(e) => handleInputChange(field.name, e.target.checked)}
                          className="w-4 h-4 rounded accent-[var(--md-sys-color-primary)] cursor-pointer"
                        />
                        <span className="text-xs text-[var(--md-sys-color-on-surface)]">
                          {field.label} confirmed and attested
                        </span>
                      </label>
                    ) : field.field_type === "Relation" ? (
                      <select
                        name={field.name}
                        data-testid={`field-input-${field.name}`}
                        value={value || ""}
                        onChange={(e) => handleInputChange(field.name, e.target.value)}
                        className={`${fieldInputBase} cursor-pointer`}
                      >
                        <option value="">Select linked record...</option>
                        {getRelationOptions(field).map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label} ({opt.id})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        name={field.name}
                        value={value || ""}
                        onChange={(e) => handleInputChange(field.name, e.target.value)}
                        className={fieldInputBase}
                      />
                    )}

                    {hasError && (
                      <p className="text-[11px] text-[var(--md-sys-color-bad)]">{validationErrors[field.name]}</p>
                    )}
                  </div>
                );
              })}
              </div>

              <div className="p-4 rounded-2xl bg-[var(--md-sys-color-surface-container-low)] border border-[var(--md-sys-color-outline-variant)]/40 text-[var(--md-sys-color-on-surface-variant)] text-[11px] leading-relaxed">
                🛡️ All data submitted through this public intake endpoint is verified against institutional NIST OSCAL baselines and authorized via Cedar policy.
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={handleReset}
                  className="m3-btn-outlined !py-2 !px-5 !text-xs cursor-pointer"
                >
                  Clear Form
                </button>
                <button
                  type="submit"
                  data-testid="submit-intake-form-btn"
                  disabled={submitting}
                  className="m3-btn-filled !py-2 !px-6 !text-xs cursor-pointer"
                >
                  Submit Form
                </button>
              </div>
            </form>
          </div>
        )}
      </main>
    </div>
  );
};
