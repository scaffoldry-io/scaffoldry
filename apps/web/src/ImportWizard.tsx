import React, { useState, useEffect, useRef } from "react";
import { Banner, Drawer, ErrorState } from "./ui";
import { ApiError } from "./api";
import {
  cancelImportJob,
  downloadRejectedRows,
  getImportRecord,
  pollImportJob,
  startImportDryRun,
  startImportRun,
  unwrapAnalyzeSample,
  uploadImportFile,
  type ImportAnalyzeResult,
  type ImportDryRunResult,
  type ImportJobState,
  type ImportJobStatus,
  type ImportMappingPayload,
  type ImportRunResult,
  type SelectUnknownStrategy,
} from "./importsApi";
import { AppTable } from "./types";

export interface ImportWizardProps {
  isOpen: boolean;
  onClose: () => void;
  activeTable: AppTable;
  /** Optional full list of workbook tables so the user can choose a target table. */
  tables?: AppTable[];
  appSlug?: string;
  initialText?: string;
  onImportComplete?: (recordsWritten: number, rejectedCount: number) => void;
  pollIntervalMs?: number;

  // Legacy/compatibility props
  csvRawText?: string;
  onParseCsvText?: (text: string) => void;
  csvParsedHeaders?: string[];
  csvParsedRows?: Record<string, string>[];
  csvFieldMapping?: Record<string, string>;
  setCsvFieldMapping?: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  onExecuteCsvImport?: () => void;
}

export type WizardStep = "file" | "map" | "check" | "import";

export function parseCsv(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };

  const parseLine = (line: string): string[] => {
    const result: string[] = [];
    let current = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === "," && !inQuotes) {
        result.push(current.trim());
        current = "";
      } else {
        current += char;
      }
    }
    result.push(current.trim());
    return result;
  };

  const headers = parseLine(lines[0]);
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const values = parseLine(lines[i]);
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      row[h] = values[idx] !== undefined ? values[idx] : "";
    });
    rows.push(row);
  }
  return { headers, rows };
}

export function inferColumnType(values: string[]): string {
  const nonNull = values.filter((v) => v !== "");
  if (nonNull.length === 0) return "text";

  const isNum = nonNull.every((v) => !isNaN(Number(v)));
  if (isNum) return "number";

  const isBool = nonNull.every((v) => /^(true|false|yes|no|1|0)$/i.test(v));
  if (isBool) return "boolean";

  const isEmail = nonNull.every((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v));
  if (isEmail) return "email";

  const isUrl = nonNull.every((v) => /^https?:\/\//i.test(v));
  if (isUrl) return "url";

  const unique = new Set(nonNull);
  if (unique.size <= 20 && nonNull.length >= 20) return "select";

  return "text";
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

function jobPercent(job: ImportJobStatus): number {
  if (job.state === "done") return 100;
  if (job.progress_total && job.progress_total > 0) {
    return Math.min(99, Math.max(5, Math.round((job.progress_done / job.progress_total) * 100)));
  }
  if (job.state === "running") return 35;
  return 10;
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export const ImportWizard: React.FC<ImportWizardProps> = ({
  isOpen,
  onClose,
  activeTable: initialActiveTable,
  tables,
  appSlug,
  initialText = "",
  onImportComplete,
  pollIntervalMs,
  csvRawText,
  onParseCsvText,
  csvParsedHeaders,
  csvParsedRows,
  csvFieldMapping,
  setCsvFieldMapping,
  onExecuteCsvImport,
}) => {
  const [selectedTableId, setSelectedTableId] = useState<string>(initialActiveTable.id);
  useEffect(() => {
    setSelectedTableId(initialActiveTable.id);
  }, [initialActiveTable.id, isOpen]);
  const activeTable = (tables && tables.find((t) => t.id === selectedTableId)) || initialActiveTable;
  const [step, setStep] = useState<WizardStep>("file");
  const [text, setText] = useState<string>(csvRawText ?? initialText);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  // Server import session state
  const [importId, setImportId] = useState<string | null>(null);
  const [uploading, setUploading] = useState<boolean>(false);
  const [headers, setHeaders] = useState<string[]>(csvParsedHeaders ?? []);
  const [sampleRows, setSampleRows] = useState<Record<string, string>[]>(csvParsedRows ?? []);
  const [inferredTypes, setInferredTypes] = useState<Record<string, string>>({});
  const [sheets, setSheets] = useState<string[]>([]);
  const [selectedSheet, setSelectedSheet] = useState<string>("");

  // Mapping configuration
  const [mapping, setMapping] = useState<Record<string, string>>(csvFieldMapping ?? {});
  const [upsertKey, setUpsertKey] = useState<string>("");
  const [selectStrategy, setSelectStrategy] = useState<SelectUnknownStrategy>("reject");
  const [useOtherToolPreset, setUseOtherToolPreset] = useState<boolean>(false);
  const [presetOff, setPresetOff] = useState<string[]>([]);
  const [acceptErrors, setAcceptErrors] = useState<boolean>(false);

  // Dry run state
  const [dryRunRunning, setDryRunRunning] = useState<boolean>(false);
  const [dryRunProgress, setDryRunProgress] = useState<number>(0);
  const [dryRunResult, setDryRunResult] = useState<ImportDryRunResult | null>(null);

  // Import execution state
  const [importRunning, setImportRunning] = useState<boolean>(false);
  const [importJobState, setImportJobState] = useState<ImportJobState>("queued");
  const [activeRunJobId, setActiveRunJobId] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<number>(0);
  const [progressCounts, setProgressCounts] = useState<{ done: number; total: number | null }>({
    done: 0,
    total: null,
  });
  const [runResult, setRunResult] = useState<ImportRunResult | null>(null);
  const [downloadingRejected, setDownloadingRejected] = useState<boolean>(false);

  // Shared error and ARIA live status
  const [stepError, setStepError] = useState<unknown>(null);
  const [downloadError, setDownloadError] = useState<unknown>(null);
  const [statusMessage, setStatusMessage] = useState<string>("Choose a file to start.");

  const abortRef = useRef<AbortController | null>(null);

  const resetActiveRequest = (): AbortSignal => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    return controller.signal;
  };

  useEffect(() => {
    if (!isOpen) {
      abortRef.current?.abort();
      abortRef.current = null;
    }
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [isOpen]);

  // Sync external CSV text when controlled by a parent
  useEffect(() => {
    if (csvRawText !== undefined && csvRawText !== text) {
      setText(csvRawText);
      setImportId(null);
      setDryRunResult(null);
      setRunResult(null);
    }
  }, [csvRawText]);

  const initMappingFromHeaders = (hdrs: string[]) => {
    const initialMap: Record<string, string> = {};
    hdrs.forEach((h) => {
      const norm = h.toLowerCase().trim().replace(/[^a-z0-9]/g, "");
      const match = activeTable.fields.find(
        (f) =>
          f.name.toLowerCase() === norm ||
          f.label.toLowerCase().replace(/[^a-z0-9]/g, "") === norm ||
          f.name.toLowerCase() === h.toLowerCase().trim()
      );
      if (match) {
        initialMap[h] = match.name;
      }
    });
    setMapping(initialMap);
    if (setCsvFieldMapping) setCsvFieldMapping(initialMap);
  };

  if (!isOpen) return null;

  const hasSourceInput = selectedFile !== null || text.trim().length > 0;

  const handleTextChange = (val: string) => {
    setText(val);
    setSelectedFile(null);
    setImportId(null);
    setDryRunResult(null);
    setRunResult(null);
    setStepError(null);
    if (onParseCsvText) onParseCsvText(val);
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    setSelectedFile(file);
    setImportId(null);
    setDryRunResult(null);
    setRunResult(null);
    setStepError(null);
    if (file) {
      setText("");
      setStatusMessage(`Selected ${file.name}.`);
    }
  };

  const buildMappingPayload = (offList: string[] = presetOff): ImportMappingPayload => {
    const column_mappings: Record<string, string> = {};
    for (const [col, target] of Object.entries(mapping)) {
      if (target) {
        column_mappings[col] = target;
      }
    }

    const select_strategies: Record<string, SelectUnknownStrategy> = {};
    for (const field of activeTable.fields) {
      const fType = String((field as { field_type?: string; type?: string }).field_type || (field as { type?: string }).type || "").toLowerCase();
      if (fType === "select") {
        select_strategies[field.name] = selectStrategy;
      }
    }

    const payload: ImportMappingPayload = {
      target_table: activeTable.id || activeTable.slug,
      column_mappings,
    };

    if (Object.keys(select_strategies).length > 0) {
      payload.select_strategies = select_strategies;
    }
    if (upsertKey) {
      payload.upsert_key = column_mappings[upsertKey] || upsertKey;
    }
    if (selectedSheet) {
      payload.sheet = selectedSheet;
    }
    if (useOtherToolPreset) {
      payload.preset = "other_tool";
      if (offList.length > 0) {
        payload.preset_off = offList;
      }
    }

    return payload;
  };

  const handleUploadAndAnalyze = async () => {
    if (!hasSourceInput) return;
    if (!appSlug) {
      const err = new Error("An app must be selected before uploading an import.");
      setStepError(err);
      setStatusMessage(err.message);
      return;
    }

    // Reuse existing analyzed import when returning from step 2 without changing input
    if (importId && headers.length > 0) {
      setStepError(null);
      setStep("map");
      return;
    }

    const signal = resetActiveRequest();
    setUploading(true);
    setStepError(null);
    setStatusMessage("Uploading and analyzing file...");

    try {
      const uploadBody: File | Blob =
        selectedFile ?? new Blob([text], { type: "text/csv;charset=utf-8" });
      const fileName =
        selectedFile?.name ?? `${activeTable.slug || activeTable.id || "import"}.csv`;

      const uploaded = await uploadImportFile(appSlug, uploadBody, fileName, signal);
      const createdImportId = uploaded.import_id || uploaded.id;

      let analyzeData: ImportAnalyzeResult | null = null;
      if (uploaded.job_id) {
        const job = await pollImportJob<ImportAnalyzeResult>(uploaded.job_id, {
          pollIntervalMs,
          signal,
          onProgress: (j) => {
            if (j.state === "running") {
              setStatusMessage("Analyzing columns on the server...");
            }
          },
        });
        if (job.state === "failed") {
          throw new ApiError(500, job.error || "File analysis failed.", {
            code: job.code || "job_failed",
          });
        }
        if (job.state === "cancelled") {
          throw new Error("File analysis was cancelled.");
        }
        analyzeData = job.result;
      }

      if (!analyzeData) {
        const rec = await getImportRecord(appSlug, createdImportId, signal);
        analyzeData = {
          delimiter: rec.delimiter,
          encoding: rec.encoding,
          columns: Array.isArray(rec.columns) ? rec.columns : [],
          sample: rec.sample,
          inferred_types: rec.inferred_types || {},
        };
      }

      const analyzedColumns = Array.isArray(analyzeData.columns) ? analyzeData.columns : [];
      const unwrapped = unwrapAnalyzeSample(analyzeData.sample);

      setImportId(createdImportId);
      setHeaders(analyzedColumns);
      setSampleRows(unwrapped.rows);
      setSheets(unwrapped.sheets);
      setSelectedSheet(unwrapped.sheets[0] ?? "");
      setInferredTypes(analyzeData.inferred_types ?? {});
      initMappingFromHeaders(analyzedColumns);
      setPresetOff([]);
      setAcceptErrors(false);
      setDryRunResult(null);
      setStep("map");
      setStatusMessage(`File analyzed: ${analyzedColumns.length} columns found.`);
    } catch (err) {
      if (isAbortError(err)) return;
      setStepError(err);
      setStatusMessage(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  };

  const executeDryRun = async (offOverride?: string[]) => {
    if (!appSlug || !importId) {
      const err = new Error("Upload a file before running a dry-run check.");
      setStepError(err);
      setStatusMessage(err.message);
      return;
    }

    const effectiveOff = offOverride ?? presetOff;
    const signal = resetActiveRequest();
    setStep("check");
    setDryRunRunning(true);
    setDryRunProgress(10);
    setDryRunResult(null);
    setStepError(null);
    setStatusMessage("Checking rows on the server...");

    try {
      const mappingPayload = buildMappingPayload(effectiveOff);
      const started = await startImportDryRun(appSlug, importId, mappingPayload, signal);
      const job = await pollImportJob<ImportDryRunResult>(started.job_id, {
        pollIntervalMs,
        signal,
        onProgress: (j) => {
          setDryRunProgress(jobPercent(j));
        },
      });

      if (job.state === "failed") {
        throw new ApiError(500, job.error || "Validation check failed.", {
          code: job.code || "job_failed",
        });
      }
      if (job.state === "cancelled") {
        throw new Error("Validation check was cancelled.");
      }

      let result = job.result;
      if (!result) {
        const rec = await getImportRecord(appSlug, importId, signal);
        result = rec.dry_run_result;
      }
      if (!result) {
        throw new Error("The server finished the check without returning a summary.");
      }

      setDryRunProgress(100);
      setDryRunResult(result);
      setStatusMessage(
        `Validation complete: ${result.valid_count} valid rows, ${result.invalid_count} invalid rows, ${result.create_count} creates, ${result.update_count} updates.`
      );
    } catch (err) {
      if (isAbortError(err)) return;
      setStepError(err);
      setStatusMessage(err instanceof Error ? err.message : "Validation check failed.");
    } finally {
      setDryRunRunning(false);
    }
  };

  const handleTogglePresetDecision = (decisionId: string, currentlyEnabled: boolean) => {
    const nextOff = currentlyEnabled
      ? Array.from(new Set([...presetOff, decisionId]))
      : presetOff.filter((id) => id !== decisionId);
    setPresetOff(nextOff);
    void executeDryRun(nextOff);
  };

  const executeImport = async () => {
    if (!appSlug || !importId) {
      const err = new Error("Upload and check a file before running the import.");
      setStepError(err);
      setStatusMessage(err.message);
      return;
    }

    const signal = resetActiveRequest();
    setStep("import");
    setImportRunning(true);
    setImportJobState("queued");
    setImportProgress(5);
    setProgressCounts({ done: 0, total: null });
    setRunResult(null);
    setStepError(null);
    setDownloadError(null);
    setStatusMessage("Starting import job...");

    try {
      const mappingPayload = buildMappingPayload(presetOff);
      const started = await startImportRun(appSlug, importId, acceptErrors, mappingPayload, signal);
      setActiveRunJobId(started.job_id);

      const job = await pollImportJob<ImportRunResult>(started.job_id, {
        pollIntervalMs,
        signal,
        onProgress: (j) => {
          setImportJobState(j.state);
          setImportProgress(jobPercent(j));
          setProgressCounts({ done: j.progress_done, total: j.progress_total });
          if (j.state === "running") {
            setStatusMessage(
              j.progress_total
                ? `Importing records: ${j.progress_done} of ${j.progress_total}...`
                : "Importing records..."
            );
          }
        },
      });

      setImportJobState(job.state);
      if (job.state === "failed") {
        throw new ApiError(500, job.error || "The import failed.", {
          code: job.code || "job_failed",
        });
      }
      if (job.state === "cancelled") {
        setStatusMessage("Import cancelled.");
        return;
      }

      let result = job.result;
      if (!result) {
        const rec = await getImportRecord(appSlug, importId, signal);
        result = rec.run_result;
      }
      const finalResult: ImportRunResult = result ?? {
        created_count: 0,
        updated_count: 0,
        rejected_count: 0,
        rejected_file_ref_id: null,
      };

      const totalWritten = finalResult.created_count + finalResult.updated_count;
      setImportProgress(100);
      setRunResult(finalResult);
      setStatusMessage(
        `Import complete: ${totalWritten} records written, ${finalResult.rejected_count} rejected.`
      );

      if (onExecuteCsvImport) {
        onExecuteCsvImport();
      }
      if (onImportComplete) {
        onImportComplete(totalWritten, finalResult.rejected_count);
      }
    } catch (err) {
      if (isAbortError(err)) return;
      setStepError(err);
      setStatusMessage(err instanceof Error ? err.message : "The import failed.");
    } finally {
      setImportRunning(false);
    }
  };

  const handleCancelActiveJob = async () => {
    if (!activeRunJobId) return;
    try {
      await cancelImportJob(activeRunJobId);
      setStatusMessage("Cancellation requested...");
    } catch (err) {
      setStepError(err);
    }
  };

  const handleDownloadRejected = async () => {
    if (!appSlug || !importId) return;
    setDownloadingRejected(true);
    setDownloadError(null);
    try {
      const blob = await downloadRejectedRows(appSlug, importId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `rejected_rows_${activeTable.slug || activeTable.id || importId}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setDownloadError(err);
    } finally {
      setDownloadingRejected(false);
    }
  };

  const validCount = dryRunResult?.valid_count ?? 0;
  const invalidCount = dryRunResult?.invalid_count ?? 0;
  const createsCount = dryRunResult?.create_count ?? 0;
  const updatesCount = dryRunResult?.update_count ?? 0;
  const dryRunErrors = dryRunResult?.errors ?? [];
  const writtenCount = (runResult?.created_count ?? 0) + (runResult?.updated_count ?? 0);
  const rejectedCount = runResult?.rejected_count ?? 0;

  return (
    <Drawer
      open={isOpen}
      onClose={onClose}
      title={`Import data into ${activeTable.name}`}
      variant="modal"
      size="xl"
      testId="csv-import-modal"
      closeTestId="csv-modal-close-btn"
    >
      <div className="space-y-4">
        {/* ARIA Live Region for screen-reader progress announcements */}
        <div role="status" aria-live="polite" className="sr-only">
          {statusMessage}
        </div>

        {/* Steps Indicator */}
        <div className="flex items-center gap-3 text-xs font-medium pb-3 border-b border-slate-100 dark:border-slate-800">
          <span
            className={`flex items-center gap-1 ${
              step === "file" ? "text-blue-600 dark:text-blue-400 font-bold" : "text-slate-400"
            }`}
          >
            1. Choose a file
          </span>
          <span className="text-slate-300">→</span>
          <span
            className={`flex items-center gap-1 ${
              step === "map" ? "text-blue-600 dark:text-blue-400 font-bold" : "text-slate-400"
            }`}
          >
            2. Match columns
          </span>
          <span className="text-slate-300">→</span>
          <span
            className={`flex items-center gap-1 ${
              step === "check" ? "text-blue-600 dark:text-blue-400 font-bold" : "text-slate-400"
            }`}
          >
            3. Check
          </span>
          <span className="text-slate-300">→</span>
          <span
            className={`flex items-center gap-1 ${
              step === "import" ? "text-blue-600 dark:text-blue-400 font-bold" : "text-slate-400"
            }`}
          >
            4. Import
          </span>
        </div>

        {/* STEP 1: CHOOSE A FILE */}
        {step === "file" && (
          <div className="space-y-4">
            {stepError !== null && (
              <ErrorState error={stepError} onRetry={() => void handleUploadAndAnalyze()} />
            )}

            {tables && tables.length > 1 && (
              <div>
                <label
                  htmlFor="import-target-table-select"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Target table:
                </label>
                <select
                  id="import-target-table-select"
                  data-testid="import-target-table-select"
                  value={activeTable.id}
                  onChange={(e) => setSelectedTableId(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                >
                  {tables.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label
                htmlFor="import-file-input"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
              >
                Upload CSV, TSV, or spreadsheet (.xlsx):
              </label>
              <input
                id="import-file-input"
                type="file"
                accept=".csv,.tsv,.txt,.xlsx,.json,.jsonl"
                onChange={handleFileSelect}
                aria-label="Choose file to import"
                className="block w-full text-xs text-slate-500 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100 dark:file:bg-slate-800 dark:file:text-slate-200"
              />
              {selectedFile && (
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                  Selected: <strong>{selectedFile.name}</strong> ({formatBytes(selectedFile.size)})
                </p>
              )}
            </div>

            <div className="space-y-1">
              <label
                htmlFor="import-csv-textarea"
                className="text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Or paste CSV or TSV text:
              </label>
              <textarea
                id="import-csv-textarea"
                data-testid="csv-textarea-input"
                rows={5}
                value={text}
                onChange={(e) => handleTextChange(e.target.value)}
                placeholder={`title,budget,status\n"Advanced Nanomaterials",600000,Approved\n"Deep Sea Robotic Swarm",450000,Under Review`}
                className="w-full p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono text-xs text-slate-800 dark:text-white focus:outline-blue-500"
              />
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!hasSourceInput || uploading}
                onClick={() => void handleUploadAndAnalyze()}
                className="px-4 py-1.5 rounded-lg text-xs font-bold bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {uploading ? "Analyzing file..." : "Match columns →"}
              </button>
            </div>
          </div>
        )}

        {/* STEP 2: MATCH COLUMNS */}
        {step === "map" && (
          <div className="space-y-4">
            {stepError !== null && <ErrorState error={stepError} />}

            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                Match columns ({headers.length} columns found)
              </span>
            </div>

            {sheets.length > 0 && (
              <div className="p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg text-xs">
                <label
                  htmlFor="import-sheet-select"
                  className="block font-semibold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Spreadsheet sheet
                </label>
                <select
                  id="import-sheet-select"
                  value={selectedSheet}
                  onChange={(e) => setSelectedSheet(e.target.value)}
                  className="w-full px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                >
                  {sheets.map((sheetName) => (
                    <option key={sheetName} value={sheetName}>
                      {sheetName}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="p-3 bg-blue-50/60 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900 rounded-lg text-xs space-y-1">
              <label className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useOtherToolPreset}
                  onChange={(e) => {
                    setUseOtherToolPreset(e.target.checked);
                    setPresetOff([]);
                  }}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span>This file came from another tool</span>
              </label>
              <p className="text-slate-600 dark:text-slate-400 pl-6">
                Matches column names loosely, splits multi-select lists, and parses checkboxes and currency amounts. File links are listed in a report and never fetched.
              </p>
            </div>

            <div className="max-h-48 overflow-y-auto space-y-2 border border-slate-100 dark:border-slate-800 rounded-lg p-3">
              {headers.map((header) => {
                const sampleVals = sampleRows.slice(0, 5).map((r) => r[header] || "");
                const inferred = inferredTypes[header] || inferColumnType(sampleVals);
                return (
                  <div
                    key={header}
                    className="flex items-center justify-between text-xs gap-3 py-1 border-b border-slate-50 dark:border-slate-800/40 last:border-0"
                  >
                    <div className="w-1/2">
                      <span className="font-mono font-medium text-slate-700 dark:text-slate-300 block truncate">
                        {header}
                      </span>
                      <span className="text-[10px] text-slate-400">
                        Inferred: {inferred} {sampleVals[0] ? `(e.g. "${sampleVals[0]}")` : ""}
                      </span>
                    </div>
                    <select
                      data-testid={`csv-map-select-${header}`}
                      aria-label={`Map column ${header}`}
                      value={mapping[header] || ""}
                      onChange={(e) => {
                        const val = e.target.value;
                        setMapping((prev) => ({ ...prev, [header]: val }));
                        if (setCsvFieldMapping) {
                          setCsvFieldMapping((prev) => ({ ...prev, [header]: val }));
                        }
                      }}
                      className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs w-1/2"
                    >
                      <option value="">(Ignore / Skip)</option>
                      {activeTable.fields.map((f) => (
                        <option key={f.name} value={f.name}>
                          {f.label} ({f.name}) [{(f as { field_type?: string; type?: string }).field_type || (f as { type?: string }).type || "Text"}]
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>

            {/* Mapping options: Upsert key & Select Option strategy */}
            <div className="grid grid-cols-2 gap-3 p-3 bg-slate-50 dark:bg-slate-800/40 rounded-lg text-xs">
              <div>
                <label
                  htmlFor="upsert-key-select"
                  className="block font-semibold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Upsert key
                </label>
                <select
                  id="upsert-key-select"
                  aria-label="Upsert key"
                  value={upsertKey}
                  onChange={(e) => setUpsertKey(e.target.value)}
                  className="w-full px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                >
                  <option value="">None (Create new records for every row)</option>
                  {headers.map((h) => (
                    <option key={h} value={h}>
                      Match by {h}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="select-strategy-select"
                  className="block font-semibold text-slate-700 dark:text-slate-300 mb-1"
                >
                  Unknown select option strategy
                </label>
                <select
                  id="select-strategy-select"
                  aria-label="Unknown select option strategy"
                  value={selectStrategy}
                  onChange={(e) => setSelectStrategy(e.target.value as SelectUnknownStrategy)}
                  className="w-full px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                >
                  <option value="reject">Reject rows with unknown options (Default)</option>
                  <option value="blank">Leave blank</option>
                  <option value="propose_option">Propose adding new option to schema</option>
                </select>
              </div>
            </div>

            <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setStepError(null);
                  setStep("file");
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                ← Back
              </button>
              <button
                type="button"
                onClick={() => void executeDryRun()}
                className="px-4 py-1.5 rounded-lg text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white cursor-pointer shadow-xs"
              >
                Check data →
              </button>
            </div>
          </div>
        )}

        {/* STEP 3: CHECK (SERVER DRY RUN) */}
        {step === "check" && (
          <div className="space-y-4">
            <div>
              <div className="flex justify-between text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                <span>{dryRunRunning ? "Checking rows on the server..." : "Validation check"}</span>
                <span>{dryRunProgress}%</span>
              </div>
              <div
                role="progressbar"
                aria-valuenow={dryRunProgress}
                aria-valuemin={0}
                aria-valuemax={100}
                className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-2 overflow-hidden"
              >
                <div
                  className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                  style={{ width: `${dryRunProgress}%` }}
                />
              </div>
            </div>

            {stepError !== null && (
              <ErrorState error={stepError} onRetry={() => void executeDryRun(presetOff)} />
            )}

            {!dryRunRunning && dryRunResult && (
              <>
                <div className="grid grid-cols-4 gap-2 text-center text-xs">
                  <div className="p-2 rounded bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-900">
                    <span className="block font-bold text-green-700 dark:text-green-300 text-sm">
                      {validCount}
                    </span>
                    <span className="text-slate-500 text-[10px]">Valid rows</span>
                  </div>
                  <div className="p-2 rounded bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900">
                    <span className="block font-bold text-red-700 dark:text-red-300 text-sm">
                      {invalidCount}
                    </span>
                    <span className="text-slate-500 text-[10px]">Rejected rows</span>
                  </div>
                  <div className="p-2 rounded bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900">
                    <span className="block font-bold text-blue-700 dark:text-blue-300 text-sm">
                      {createsCount}
                    </span>
                    <span className="text-slate-500 text-[10px]">Creates</span>
                  </div>
                  <div className="p-2 rounded bg-purple-50 dark:bg-purple-950/30 border border-purple-200 dark:border-purple-900">
                    <span className="block font-bold text-purple-700 dark:text-purple-300 text-sm">
                      {updatesCount}
                    </span>
                    <span className="text-slate-500 text-[10px]">Updates</span>
                  </div>
                </div>

                {dryRunResult.unit_default && (
                  <Banner kind="info" label="Default unit notice">
                    {dryRunResult.unit_default.message}
                  </Banner>
                )}

                {dryRunResult.sensitive_content && dryRunResult.sensitive_content.length > 0 && (
                  <Banner kind="warning" label="Sensitive content findings">
                    <p className="font-semibold">Sensitive content detectors matched rows in this file.</p>
                    <ul className="mt-1 list-disc pl-4 space-y-0.5 text-xs">
                      {dryRunResult.sensitive_content.map((finding, idx) => (
                        <li key={idx}>
                          Column &quot;{finding.column}&quot;: {finding.rows} rows matched {finding.category} ({finding.action}).
                        </li>
                      ))}
                    </ul>
                  </Banner>
                )}

                {dryRunResult.decisions && dryRunResult.decisions.length > 0 && (
                  <div className="space-y-2 p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 text-xs">
                    <h4 className="font-bold text-slate-800 dark:text-slate-200">
                      Automatic conversion decisions
                    </h4>
                    <div className="space-y-1.5">
                      {dryRunResult.decisions.map((decision) => (
                        <label
                          key={decision.id}
                          className="flex items-start gap-2 text-slate-700 dark:text-slate-300 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={decision.enabled}
                            onChange={() => handleTogglePresetDecision(decision.id, decision.enabled)}
                            className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                          />
                          <span>{decision.sentence}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                {dryRunResult.attachment_report && dryRunResult.attachment_report.length > 0 && (
                  <div className="space-y-1.5 p-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs">
                    <h4 className="font-bold text-slate-800 dark:text-slate-200">
                      File links not fetched ({dryRunResult.attachment_report.length})
                    </h4>
                    <p className="text-slate-600 dark:text-slate-400">
                      Scaffoldry does not download files from links during import. Attach these files manually after importing.
                    </p>
                    <ul className="max-h-28 overflow-y-auto space-y-1 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                      {dryRunResult.attachment_report.map((item, idx) => (
                        <li key={idx}>
                          Row {item.row} ({item.column}): {item.name} ({item.url})
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {dryRunErrors.length > 0 || invalidCount > 0 ? (
                  <div className="space-y-2">
                    <h4 className="text-xs font-bold text-slate-800 dark:text-slate-200">
                      Rejected rows ({invalidCount})
                    </h4>
                    {dryRunErrors.length > 0 && (
                      <div className="max-h-40 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-lg">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400 font-semibold border-b border-slate-200 dark:border-slate-700">
                            <tr>
                              <th className="p-2">Row</th>
                              <th className="p-2">Column</th>
                              <th className="p-2">Reason</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                            {dryRunErrors.map((err, i) => (
                              <tr key={i} className="hover:bg-red-50/50 dark:hover:bg-red-950/20">
                                <td className="p-2 font-mono text-slate-500">{err.row}</td>
                                <td className="p-2 font-mono text-slate-600 dark:text-slate-400">
                                  {err.column}
                                </td>
                                <td className="p-2 text-red-600 dark:text-red-400">{err.message}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {invalidCount > dryRunErrors.length && (
                      <p className="text-xs text-slate-500">
                        Showing the first {dryRunErrors.length} of {invalidCount} rejected rows.
                      </p>
                    )}

                    <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 pt-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={acceptErrors}
                        onChange={(e) => setAcceptErrors(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span>Skip invalid rows and proceed with valid records</span>
                    </label>
                  </div>
                ) : (
                  <p className="text-xs text-green-600 dark:text-green-400 font-medium">
                    All rows passed validation checks without errors.
                  </p>
                )}
              </>
            )}

            <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  abortRef.current?.abort();
                  setStepError(null);
                  setStep("map");
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                ← Back
              </button>
              <button
                type="button"
                disabled={
                  dryRunRunning ||
                  stepError !== null ||
                  !dryRunResult ||
                  (invalidCount > 0 && !acceptErrors) ||
                  validCount === 0
                }
                onClick={() => void executeImport()}
                className="px-4 py-1.5 rounded-lg text-xs font-bold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white cursor-pointer shadow-xs"
              >
                Import {validCount} Record{validCount === 1 ? "" : "s"}
              </button>
            </div>
          </div>
        )}

        {/* STEP 4: IMPORT EXECUTION */}
        {step === "import" && (
          <div className="space-y-4">
            <div>
              <div className="flex justify-between text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                <span>
                  {importJobState === "done"
                    ? "Import complete"
                    : importJobState === "failed"
                    ? "Import failed"
                    : importJobState === "cancelled"
                    ? "Import cancelled"
                    : progressCounts.total
                    ? `Importing records (${progressCounts.done} of ${progressCounts.total})...`
                    : "Importing records..."}
                </span>
                <span>{importProgress}%</span>
              </div>
              <div
                role="progressbar"
                aria-valuenow={importProgress}
                aria-valuemin={0}
                aria-valuemax={100}
                className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-2 overflow-hidden"
              >
                <div
                  className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                  style={{ width: `${importProgress}%` }}
                />
              </div>
            </div>

            {stepError !== null && (
              <ErrorState error={stepError} onRetry={() => void executeImport()} />
            )}

            {importJobState === "cancelled" && stepError === null && (
              <Banner kind="warning" label="Import cancelled">
                This import was cancelled before it finished.
              </Banner>
            )}

            {importJobState === "done" && runResult && (
              <div className="space-y-3 pt-2">
                <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-lg text-xs space-y-1">
                  <p className="font-semibold text-slate-800 dark:text-slate-200">
                    Import complete.
                  </p>
                  <p className="text-slate-600 dark:text-slate-400">
                    Written: <strong className="text-slate-900 dark:text-white">{writtenCount}</strong>{" "}
                    records ({runResult.created_count} created, {runResult.updated_count} updated).
                  </p>
                  {rejectedCount > 0 && (
                    <p className="text-amber-600 dark:text-amber-400">
                      Rejected: <strong>{rejectedCount}</strong> rows.
                    </p>
                  )}
                </div>

                {(rejectedCount > 0 || runResult.rejected_file_ref_id) && (
                  <div className="space-y-2">
                    <button
                      type="button"
                      data-testid="download-rejected-rows-btn"
                      disabled={downloadingRejected}
                      onClick={() => void handleDownloadRejected()}
                      className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50 cursor-pointer flex items-center gap-1"
                    >
                      <span>{downloadingRejected ? "Downloading rejected rows..." : "Download the rejected rows"}</span>
                    </button>
                    {downloadError !== null && <ErrorState error={downloadError} />}
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
              {importRunning && activeRunJobId && (
                <button
                  type="button"
                  onClick={() => void handleCancelActiveJob()}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                >
                  Cancel import
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 rounded-lg text-xs font-bold bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900 hover:opacity-90 cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </Drawer>
  );
};
