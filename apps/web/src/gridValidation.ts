import { getAuthToken, getBaseUrl } from "./api";
import { computeFieldValue } from "./computedFields";
import {
  normalizeSelectOption,
  type AppTable,
  type FieldSpec,
  type FieldType,
  type OrganizationNode,
} from "./types";

export type OrgUnitOption = OrganizationNode;

export type ValidationSeverity = "error" | "warning";

export type ValidationCode =
  | "required"
  | "email"
  | "url"
  | "number"
  | "min"
  | "max"
  | "date"
  | "select"
  | "pattern"
  | "unit_unknown"
  | "unit_required"
  | "duplicate_key";

export interface CellValidationIssue {
  code: ValidationCode;
  severity: ValidationSeverity;
  fieldName: string;
  fieldLabel: string;
  recordId?: string;
  message: string;
  suggestions?: OrgUnitOption[];
}

export interface ValidationContext {
  table?: Pick<AppTable, "unit_field" | "unit_required" | "default_unit_id" | "key">;
  orgUnits?: OrgUnitOption[];
  hierarchy?: string;
}

export type RecordItem = Record<string, unknown>;

export interface TableValidationReport {
  issuesByCell: Map<string, CellValidationIssue>;
  issues: CellValidationIssue[];
  duplicateKeyIssues: CellValidationIssue[];
  errorCount: number;
  warningCount: number;
  totalCount: number;
}

export interface ServerFormulaPreviewResult {
  valid: boolean;
  result: unknown;
  problems: Array<{ message: string; position: number }>;
  error?: string | null;
  error_pos?: number | null;
}

const MAX_NEAREST_UNITS = 3;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const COMPUTED_OR_SYSTEM_TYPES = new Set<FieldType>([
  "Formula",
  "Lookup",
  "Rollup",
  "Count",
  "Autonumber",
  "CreatedTime",
  "LastModifiedTime",
  "CreatedBy",
  "LastModifiedBy",
]);

const SKIP_TABLE_VALIDATION_TYPES = new Set<FieldType>([
  ...COMPUTED_OR_SYSTEM_TYPES,
  "Button",
  "Attachment",
]);

export function cellIssueKey(recordId: string, fieldName: string): string {
  return `${recordId}::${fieldName}`;
}

export function isUnitField(
  field: Pick<FieldSpec, "name" | "field_type">,
  table?: Pick<AppTable, "unit_field">
): boolean {
  return field.field_type === "Unit" || Boolean(table?.unit_field && table.unit_field === field.name);
}

export function isSensitiveField(field: FieldSpec): boolean {
  return Boolean(
    field.ferpa_sensitive ||
      (field.categories && field.categories.length > 0) ||
      field.sensitivity
  );
}

export function isAutoPopulatedField(field: FieldSpec): boolean {
  return COMPUTED_OR_SYSTEM_TYPES.has(field.field_type);
}

function isBlank(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function compileRegex(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern);
  } catch {
    return null;
  }
}

/** Levenshtein edit distance over Unicode characters, matching `scaffoldry_data::units::distance`. */
export function levenshteinDistance(aChars: string[], bStr: string): number {
  const bChars = Array.from(bStr).slice(0, 128);
  const row: number[] = Array.from({ length: bChars.length + 1 }, (_, idx) => idx);
  for (let i = 0; i < aChars.length; i++) {
    const ca = aChars[i];
    let diagonal = row[0];
    row[0] = i + 1;
    for (let j = 0; j < bChars.length; j++) {
      const up = row[j + 1];
      const cost = ca === bChars[j] ? 0 : 1;
      row[j + 1] = Math.min(diagonal + cost, up + 1, row[j] + 1);
      diagonal = up;
    }
  }
  return row[bChars.length];
}

export function filterUnitsByHierarchy(
  units: OrgUnitOption[],
  hierarchy?: string
): OrgUnitOption[] {
  if (!hierarchy) return units;
  return units.filter((u) => (u.hierarchy_key ?? "academic") === hierarchy);
}

function compareLex(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Ranks up to 3 nearest governed units by Levenshtein edit distance over name, code,
 * and (when 36 chars) UUID id, matching `scaffoldry_data::units::rank`.
 */
export function rankNearestUnits(
  value: string,
  units: OrgUnitOption[],
  hierarchy?: string
): OrgUnitOption[] {
  const pool = filterUnitsByHierarchy(units, hierarchy);
  if (pool.length === 0) return [];
  const want = Array.from(value.trim().toLowerCase()).slice(0, 128);
  const byId = want.length === 36;
  const scored = pool.map((unit) => {
    let d = Math.min(
      levenshteinDistance(want, unit.name.toLowerCase()),
      levenshteinDistance(want, unit.code.toLowerCase())
    );
    if (byId) {
      d = Math.min(d, levenshteinDistance(want, unit.id.toLowerCase()));
    }
    return { d, unit };
  });
  scored.sort(
    (a, b) =>
      a.d - b.d ||
      compareLex(a.unit.name, b.unit.name) ||
      compareLex(a.unit.id, b.unit.id)
  );
  return scored.slice(0, MAX_NEAREST_UNITS).map((item) => item.unit);
}

/** Resolves a stored unit value (id, code, or name) against the governed unit list. */
export function resolveOrgUnit(
  value: unknown,
  units: OrgUnitOption[],
  hierarchy?: string
): OrgUnitOption | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = String(value).trim().toLowerCase();
  if (!trimmed) return undefined;
  const pool = filterUnitsByHierarchy(units, hierarchy);
  return (
    pool.find((u) => u.id.toLowerCase() === trimmed) ??
    pool.find((u) => u.code.toLowerCase() === trimmed) ??
    pool.find((u) => u.name.toLowerCase() === trimmed)
  );
}

/** Builds a parent-to-child hierarchy breadcrumb such as `College of Science › Physics`. */
export function buildOrgUnitBreadcrumb(
  unit: OrgUnitOption,
  allUnits: OrgUnitOption[]
): string {
  const byId = new Map(allUnits.map((u) => [u.id, u]));
  const chain: string[] = [];
  const visited = new Set<string>();
  let current: OrgUnitOption | undefined = unit;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    chain.unshift(current.name);
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }
  return chain.join(" › ");
}

function isValidDateString(raw: string): boolean {
  const trimmed = raw.trim();
  const isoMatch = ISO_DATE_ONLY_RE.exec(trimmed);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const d = new Date(Date.UTC(year, month - 1, day));
    return (
      d.getUTCFullYear() === year &&
      d.getUTCMonth() === month - 1 &&
      d.getUTCDate() === day
    );
  }
  if (!/\d/.test(trimmed)) return false;
  return !Number.isNaN(Date.parse(trimmed));
}

function isValidHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export function validateCellValue(
  field: FieldSpec,
  value: unknown,
  ctx?: ValidationContext
): CellValidationIssue | null {
  const unitCol = isUnitField(field, ctx?.table);
  const unitRequired = Boolean(
    unitCol && ctx?.table?.unit_required && ctx.table.unit_field === field.name
  );

  // Required check (Boolean / Checkbox treat `false` as a real value, only null/undefined/"" as blank)
  if (field.field_type === "Boolean" || field.field_type === "Checkbox") {
    if (field.required && (value === null || value === undefined || value === "")) {
      return {
        code: "required",
        severity: "error",
        fieldName: field.name,
        fieldLabel: field.label,
        message: `${field.label} is required.`,
      };
    }
    return null;
  }

  if (isBlank(value)) {
    if (unitRequired) {
      return {
        code: "unit_required",
        severity: "error",
        fieldName: field.name,
        fieldLabel: field.label,
        message: `${field.label} requires a governed unit.`,
      };
    }
    if (field.required) {
      return {
        code: "required",
        severity: "error",
        fieldName: field.name,
        fieldLabel: field.label,
        message: `${field.label} is required.`,
      };
    }
    return null;
  }

  const rawText = String(value).trim();

  // Governed Unit validation
  if (unitCol && ctx?.orgUnits && ctx.orgUnits.length > 0) {
    const hierarchy = ctx.hierarchy ?? field.hierarchy;
    const match = resolveOrgUnit(rawText, ctx.orgUnits, hierarchy);
    if (!match) {
      const suggestions = rankNearestUnits(rawText, ctx.orgUnits, hierarchy);
      const shown = rawText.slice(0, 100);
      const message =
        suggestions.length > 0
          ? `'${shown}' is not on the governed list. Did you mean: ${suggestions
              .map((u) => `${u.name} (${u.code})`)
              .join(", ")}?`
          : `'${shown}' is not on the governed list.`;
      return {
        code: "unit_unknown",
        severity: "error",
        fieldName: field.name,
        fieldLabel: field.label,
        message,
        suggestions,
      };
    }
  }

  // Email validation
  if (field.field_type === "Email" && !EMAIL_RE.test(rawText)) {
    return {
      code: "email",
      severity: "error",
      fieldName: field.name,
      fieldLabel: field.label,
      message: `${field.label} must be a valid email address.`,
    };
  }

  // URL validation
  if (field.field_type === "Url" && !isValidHttpUrl(rawText)) {
    return {
      code: "url",
      severity: "error",
      fieldName: field.name,
      fieldLabel: field.label,
      message: `${field.label} must be a valid http:// or https:// URL.`,
    };
  }

  // Numeric & bounds validation
  if (
    field.field_type === "Number" ||
    field.field_type === "Currency" ||
    field.field_type === "Percent"
  ) {
    const num = typeof value === "number" ? value : Number(rawText);
    if (Number.isNaN(num) || !Number.isFinite(num)) {
      return {
        code: "number",
        severity: "error",
        fieldName: field.name,
        fieldLabel: field.label,
        message: `${field.label} must be a valid number.`,
      };
    }
    if (typeof field.min === "number" && num < field.min) {
      return {
        code: "min",
        severity: "error",
        fieldName: field.name,
        fieldLabel: field.label,
        message: `${field.label} must be at least ${field.min}.`,
      };
    }
    if (typeof field.max === "number" && num > field.max) {
      return {
        code: "max",
        severity: "error",
        fieldName: field.name,
        fieldLabel: field.label,
        message: `${field.label} must be at most ${field.max}.`,
      };
    }
  }

  // Date & DateTime validation
  if (field.field_type === "Date" || field.field_type === "DateTime") {
    if (!isValidDateString(rawText)) {
      return {
        code: "date",
        severity: "error",
        fieldName: field.name,
        fieldLabel: field.label,
        message: `${field.label} must be a valid date.`,
      };
    }
  }

  // Select / MultiSelect options validation
  if (
    (field.field_type === "Select" || field.field_type === "MultiSelect") &&
    field.select_options &&
    field.select_options.length > 0
  ) {
    const allowed = new Set<string>();
    field.select_options.forEach((rawOpt, idx) => {
      const opt = normalizeSelectOption(rawOpt, idx);
      allowed.add(opt.id);
      allowed.add(opt.label);
    });
    const valuesToCheck =
      field.field_type === "MultiSelect"
        ? Array.isArray(value)
          ? value.map((v) => String(v).trim()).filter(Boolean)
          : rawText
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
        : [rawText];

    const unrecognized = valuesToCheck.find((item) => !allowed.has(item));
    if (unrecognized) {
      return {
        code: "select",
        severity: "error",
        fieldName: field.name,
        fieldLabel: field.label,
        message: `${field.label} has an unrecognized option: '${unrecognized}'.`,
      };
    }
  }

  // Regex pattern validation
  if (field.pattern) {
    const regex = compileRegex(field.pattern);
    if (regex && !regex.test(rawText)) {
      return {
        code: "pattern",
        severity: "error",
        fieldName: field.name,
        fieldLabel: field.label,
        message: `${field.label} does not match the required format.`,
      };
    }
  }

  return null;
}

export function validateTableRecords(
  table: AppTable,
  records: RecordItem[],
  ctx?: ValidationContext
): TableValidationReport {
  const issuesByCell = new Map<string, CellValidationIssue>();
  const issues: CellValidationIssue[] = [];
  const duplicateKeyIssues: CellValidationIssue[] = [];
  const effectiveCtx: ValidationContext = {
    ...ctx,
    table: ctx?.table ?? table,
  };

  records.forEach((rec, rowIdx) => {
    const recordId = String(rec.id ?? rec.key ?? rowIdx + 1);
    for (const field of table.fields) {
      if (SKIP_TABLE_VALIDATION_TYPES.has(field.field_type)) continue;
      const issue = validateCellValue(field, rec[field.name], effectiveCtx);
      if (issue) {
        const withRow: CellValidationIssue = { ...issue, recordId };
        issuesByCell.set(cellIssueKey(recordId, field.name), withRow);
        issues.push(withRow);
      }
    }
  });

  // Declared business key duplicate detection across visible rows only
  if (table.key && table.key.fields.length > 0) {
    const keyFields = table.key.fields;
    const caseFold = Boolean(table.key.case_fold);
    const keyLabels = keyFields.map(
      (name) => table.fields.find((f) => f.name === name)?.label ?? name
    );
    const groups = new Map<string, { recordId: string; display: string }[]>();

    records.forEach((rec, rowIdx) => {
      const recordId = String(rec.id ?? rec.key ?? rowIdx + 1);
      const rawParts = keyFields.map((name) => {
        const v = rec[name];
        return v === null || v === undefined ? "" : String(v).trim();
      });
      if (rawParts.every((p) => p.length === 0)) return;
      const normalizedParts = caseFold ? rawParts.map((p) => p.toLowerCase()) : rawParts;
      const compositeKey = JSON.stringify(normalizedParts);
      const entry = { recordId, display: rawParts.join(" / ") };
      const existing = groups.get(compositeKey);
      if (existing) existing.push(entry);
      else groups.set(compositeKey, [entry]);
    });

    const primaryKeyField = keyFields[0];
    const primaryKeyLabel = keyLabels[0];
    for (const entries of groups.values()) {
      if (entries.length < 2) continue;
      for (const entry of entries) {
        const dupIssue: CellValidationIssue = {
          code: "duplicate_key",
          severity: "warning",
          recordId: entry.recordId,
          fieldName: primaryKeyField,
          fieldLabel: primaryKeyLabel,
          message: `Duplicate declared key (${keyLabels.join(" + ")}: "${entry.display}") across ${entries.length} visible rows.`,
        };
        duplicateKeyIssues.push(dupIssue);
        issues.push(dupIssue);
        const key = cellIssueKey(entry.recordId, primaryKeyField);
        if (!issuesByCell.has(key)) {
          issuesByCell.set(key, dupIssue);
        }
      }
    }
  }

  let errorCount = 0;
  let warningCount = 0;
  for (const issue of issues) {
    if (issue.severity === "error") errorCount++;
    else warningCount++;
  }

  return {
    issuesByCell,
    issues,
    duplicateKeyIssues,
    errorCount,
    warningCount,
    totalCount: issues.length,
  };
}

export function buildAutoPopulatedDefaults(
  table: AppTable,
  ctx?: { currentUser?: string; defaultUnitId?: string }
): { values: Record<string, unknown>; autoFields: Record<string, string> } {
  const values: Record<string, unknown> = {};
  const autoFields: Record<string, string> = {};
  const defaultUnitId = ctx?.defaultUnitId ?? table.default_unit_id;

  for (const field of table.fields) {
    const fieldDefault = field.default_value !== undefined ? field.default_value : field.default;
    if (fieldDefault !== undefined && fieldDefault !== null && fieldDefault !== "") {
      values[field.name] = fieldDefault;
      autoFields[field.name] = "Field default";
      continue;
    }

    if (
      table.unit_field === field.name &&
      !table.unit_required &&
      !field.required &&
      defaultUnitId
    ) {
      values[field.name] = defaultUnitId;
      autoFields[field.name] = "Dataset unit default";
      continue;
    }

    if (field.field_type === "CreatedBy" && ctx?.currentUser) {
      values[field.name] = ctx.currentUser;
      autoFields[field.name] = "System field";
      continue;
    }

    if (field.field_type === "CreatedTime") {
      values[field.name] = new Date().toISOString();
      autoFields[field.name] = "System field";
    }
  }

  return { values, autoFields };
}

// --- Safe pure recursive-descent formula evaluator (no eval / no Function) ---

type FormulaToken =
  | { type: "number"; value: number }
  | { type: "string"; value: string }
  | { type: "field"; name: string }
  | { type: "ident"; name: string }
  | { type: "op"; value: string }
  | { type: "punct"; value: string };

function tokenizeFormula(expr: string): FormulaToken[] | null {
  const tokens: FormulaToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "{") {
      const end = expr.indexOf("}", i + 1);
      if (end === -1) return null;
      tokens.push({ type: "field", name: expr.slice(i + 1, end).trim() });
      i = end + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let str = "";
      i++;
      while (i < expr.length && expr[i] !== quote) {
        if (expr[i] === "\\" && i + 1 < expr.length) {
          str += expr[i + 1];
          i += 2;
        } else {
          str += expr[i];
          i++;
        }
      }
      if (i >= expr.length) return null;
      i++;
      tokens.push({ type: "string", value: str });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && i + 1 < expr.length && /[0-9]/.test(expr[i + 1]))) {
      let start = i;
      while (i < expr.length && /[0-9.]/.test(expr[i])) i++;
      const num = Number(expr.slice(start, i));
      if (Number.isNaN(num)) return null;
      tokens.push({ type: "number", value: num });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let start = i;
      while (i < expr.length && /[A-Za-z0-9_]/.test(expr[i])) i++;
      tokens.push({ type: "ident", name: expr.slice(start, i) });
      continue;
    }
    const twoChar = expr.slice(i, i + 2);
    if (twoChar === "==" || twoChar === "!=" || twoChar === "<=" || twoChar === ">=") {
      tokens.push({ type: "op", value: twoChar });
      i += 2;
      continue;
    }
    if ("+-*/%&<>=".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    if ("(),".includes(ch)) {
      tokens.push({ type: "punct", value: ch });
      i++;
      continue;
    }
    return null;
  }
  return tokens;
}

function cleanFloat(n: number): number {
  if (!Number.isFinite(n)) return n;
  if (Number.isInteger(n)) return n;
  return Number(n.toPrecision(12));
}

function toFiniteNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  const n = Number(String(val).trim());
  return Number.isFinite(n) ? n : null;
}

export function evaluateSimpleFormula(
  expression: string,
  values: Record<string, unknown>
): unknown {
  const tokens = tokenizeFormula(expression);
  if (!tokens || tokens.length === 0) return null;
  let pos = 0;

  const peek = (): FormulaToken | undefined => tokens[pos];
  const consume = (): FormulaToken => tokens[pos++];

  const callFunction = (name: string, args: unknown[]): unknown => {
    const fn = name.toUpperCase();
    switch (fn) {
      case "UPPER":
        return args[0] == null || args[0] === "" ? null : String(args[0]).toUpperCase();
      case "LOWER":
        return args[0] == null || args[0] === "" ? null : String(args[0]).toLowerCase();
      case "TRIM":
        return args[0] == null ? null : String(args[0]).trim();
      case "LEN":
        return args[0] == null ? 0 : String(args[0]).length;
      case "CONCAT": {
        const parts = args.map((a) => (a == null ? "" : String(a)));
        const joined = parts.join("");
        return joined.length > 0 ? joined : null;
      }
      case "ROUND": {
        const num = toFiniteNumber(args[0]);
        if (num === null) return null;
        const digits = toFiniteNumber(args[1]) ?? 0;
        const factor = 10 ** digits;
        return cleanFloat(Math.round(num * factor) / factor);
      }
      case "ABS": {
        const num = toFiniteNumber(args[0]);
        return num === null ? null : Math.abs(num);
      }
      case "FLOOR": {
        const num = toFiniteNumber(args[0]);
        return num === null ? null : Math.floor(num);
      }
      case "CEIL": {
        const num = toFiniteNumber(args[0]);
        return num === null ? null : Math.ceil(num);
      }
      case "SUM": {
        const nums = args.map(toFiniteNumber).filter((n): n is number => n !== null);
        return nums.length > 0 ? cleanFloat(nums.reduce((a, b) => a + b, 0)) : null;
      }
      case "AVG": {
        const nums = args.map(toFiniteNumber).filter((n): n is number => n !== null);
        return nums.length > 0 ? cleanFloat(nums.reduce((a, b) => a + b, 0) / nums.length) : null;
      }
      case "MIN": {
        const nums = args.map(toFiniteNumber).filter((n): n is number => n !== null);
        return nums.length > 0 ? Math.min(...nums) : null;
      }
      case "MAX": {
        const nums = args.map(toFiniteNumber).filter((n): n is number => n !== null);
        return nums.length > 0 ? Math.max(...nums) : null;
      }
      case "IF":
        return args[0] ? (args[1] ?? null) : (args[2] ?? null);
      case "COALESCE":
        return args.find((a) => a !== null && a !== undefined && a !== "") ?? null;
      default:
        return null;
    }
  };

  const parseComparison = (): unknown => {
    let left = parseAddSub();
    while (peek()?.type === "op" && ["=", "==", "!=", "<", "<=", ">", ">="].includes((peek() as { type: "op"; value: string }).value)) {
      const op = (consume() as { type: "op"; value: string }).value;
      const right = parseAddSub();
      if (left === null || right === null) return false;
      const ln = toFiniteNumber(left);
      const rn = toFiniteNumber(right);
      switch (op) {
        case "=":
        case "==":
          left = ln !== null && rn !== null ? ln === rn : String(left) === String(right);
          break;
        case "!=":
          left = ln !== null && rn !== null ? ln !== rn : String(left) !== String(right);
          break;
        case "<":
          left = ln !== null && rn !== null ? ln < rn : String(left) < String(right);
          break;
        case "<=":
          left = ln !== null && rn !== null ? ln <= rn : String(left) <= String(right);
          break;
        case ">":
          left = ln !== null && rn !== null ? ln > rn : String(left) > String(right);
          break;
        case ">=":
          left = ln !== null && rn !== null ? ln >= rn : String(left) >= String(right);
          break;
      }
    }
    return left;
  };

  const parseAddSub = (): unknown => {
    let left = parseMulDiv();
    while (peek()?.type === "op" && ["+", "-", "&"].includes((peek() as { type: "op"; value: string }).value)) {
      const op = (consume() as { type: "op"; value: string }).value;
      const right = parseMulDiv();
      if (op === "&") {
        if (left === null && right === null) {
          left = null;
        } else {
          left = `${left ?? ""}${right ?? ""}`;
        }
        continue;
      }
      if (op === "+" && (typeof left === "string" || typeof right === "string")) {
        if (left === null || right === null) {
          left = null;
        } else {
          const ln = toFiniteNumber(left);
          const rn = toFiniteNumber(right);
          left = ln !== null && rn !== null ? cleanFloat(ln + rn) : `${left}${right}`;
        }
        continue;
      }
      const ln = toFiniteNumber(left);
      const rn = toFiniteNumber(right);
      if (ln === null || rn === null) {
        left = null;
      } else {
        left = op === "+" ? cleanFloat(ln + rn) : cleanFloat(ln - rn);
      }
    }
    return left;
  };

  const parseMulDiv = (): unknown => {
    let left = parseUnary();
    while (peek()?.type === "op" && ["*", "/", "%"].includes((peek() as { type: "op"; value: string }).value)) {
      const op = (consume() as { type: "op"; value: string }).value;
      const right = parseUnary();
      const ln = toFiniteNumber(left);
      const rn = toFiniteNumber(right);
      if (ln === null || rn === null) {
        left = null;
      } else if (op === "*") {
        left = cleanFloat(ln * rn);
      } else if (op === "/") {
        left = rn === 0 ? null : cleanFloat(ln / rn);
      } else {
        left = rn === 0 ? null : cleanFloat(ln % rn);
      }
    }
    return left;
  };

  const parseUnary = (): unknown => {
    const tok = peek();
    if (tok?.type === "op" && (tok.value === "-" || tok.value === "+")) {
      consume();
      const operand = toFiniteNumber(parseUnary());
      if (operand === null) return null;
      return tok.value === "-" ? cleanFloat(-operand) : operand;
    }
    return parsePrimary();
  };

  const parsePrimary = (): unknown => {
    const tok = peek();
    if (!tok) return null;
    if (tok.type === "number") {
      consume();
      return tok.value;
    }
    if (tok.type === "string") {
      consume();
      return tok.value;
    }
    if (tok.type === "field") {
      consume();
      const val = values[tok.name];
      return val === undefined || val === "" ? null : val;
    }
    if (tok.type === "ident") {
      consume();
      const lower = tok.name.toLowerCase();
      if (lower === "true") return true;
      if (lower === "false") return false;
      if (lower === "null") return null;
      if (peek()?.type === "punct" && (peek() as { type: "punct"; value: string }).value === "(") {
        consume();
        const args: unknown[] = [];
        if (!(peek()?.type === "punct" && (peek() as { type: "punct"; value: string }).value === ")")) {
          args.push(parseComparison());
          while (peek()?.type === "punct" && (peek() as { type: "punct"; value: string }).value === ",") {
            consume();
            args.push(parseComparison());
          }
        }
        if (peek()?.type === "punct" && (peek() as { type: "punct"; value: string }).value === ")") {
          consume();
        }
        return callFunction(tok.name, args);
      }
      const val = values[tok.name];
      return val === undefined || val === "" ? null : val;
    }
    if (tok.type === "punct" && tok.value === "(") {
      consume();
      const inner = parseComparison();
      if (peek()?.type === "punct" && (peek() as { type: "punct"; value: string }).value === ")") {
        consume();
      }
      return inner;
    }
    return null;
  };

  const result = parseComparison();
  if (pos !== tokens.length) return null;
  return result;
}

function findLinkFieldForLookup(table: AppTable, lookupField: FieldSpec): FieldSpec | undefined {
  if (lookupField.computed_via) {
    const byVia = table.fields.find((f) => f.name === lookupField.computed_via);
    if (byVia) return byVia;
  }
  if (lookupField.target_table_id) {
    return table.fields.find(
      (f) =>
        (f.field_type === "Relation" || f.field_type === "Link") &&
        (f.target_table_id === lookupField.target_table_id ||
          f.link_target_table === lookupField.target_table_id)
    );
  }
  return undefined;
}

export function computeLiveAutoPopulatedFields(
  table: AppTable,
  values: Record<string, unknown>,
  linkedRecordsMap?: Record<string, Record<string, unknown>>,
  allTables?: AppTable[]
): { computed: Record<string, unknown>; reasons: Record<string, string> } {
  const computed: Record<string, unknown> = {};
  const reasons: Record<string, string> = {};
  const workingValues: Record<string, unknown> = { ...values };

  // Pass 1: Lookup fields
  for (const field of table.fields) {
    if (field.field_type !== "Lookup") continue;
    const linkField = findLinkFieldForLookup(table, field);
    const displayProp = field.target_display_field || field.linked_field || "name";
    const targetTable = allTables?.find((t) => t.id === field.target_table_id);

    let resolved: unknown = null;
    if (linkField) {
      const rawLinkVal = workingValues[linkField.name];
      const ids = Array.isArray(rawLinkVal)
        ? rawLinkVal.map(String).filter(Boolean)
        : rawLinkVal !== null && rawLinkVal !== undefined && String(rawLinkVal).trim() !== ""
          ? [String(rawLinkVal).trim()]
          : [];

      if (ids.length > 0) {
        const picked = ids
          .map((id) => {
            const fromMap = linkedRecordsMap?.[id] ?? linkedRecordsMap?.[linkField.name];
            if (fromMap) return fromMap[displayProp];
            const fromTable = targetTable?.records?.find(
              (r) => String(r.id) === id || String(r.key) === id
            );
            return fromTable ? fromTable[displayProp] : undefined;
          })
          .filter((v) => v !== undefined && v !== null && v !== "");

        if (picked.length === 1) resolved = picked[0];
        else if (picked.length > 1) resolved = picked.join(", ");
      }
    }

    if (resolved === null && allTables && allTables.length > 0) {
      const fallback = computeFieldValue(field, workingValues, allTables);
      if (fallback !== null && fallback !== undefined && fallback !== "") {
        resolved = Array.isArray(fallback) ? fallback.join(", ") : fallback;
      }
    }

    if (resolved !== null && resolved !== undefined && resolved !== "") {
      computed[field.name] = resolved;
      workingValues[field.name] = resolved;
      const sourceLabel = targetTable?.name ?? linkField?.label ?? "linked record";
      reasons[field.name] = `Lookup from ${sourceLabel}`;
    }
  }

  // Pass 2: Formula fields
  for (const field of table.fields) {
    if (field.field_type !== "Formula" || !field.formula_expression) continue;
    const evalVal = evaluateSimpleFormula(field.formula_expression, workingValues);
    if (evalVal !== null && evalVal !== undefined && evalVal !== "") {
      computed[field.name] = evalVal;
      workingValues[field.name] = evalVal;
      reasons[field.name] = `Formula: ${field.formula_expression}`;
    }
  }

  return { computed, reasons };
}

/** Optional server-side formula preview calling `POST /api/v1/formula/preview`. */
export async function previewServerFormula(params: {
  expression: string;
  tableId: string;
  appSlug: string;
  record: Record<string, unknown>;
  signal?: AbortSignal;
}): Promise<ServerFormulaPreviewResult | null> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  try {
    const response = await fetch(`${getBaseUrl()}/formula/preview`, {
      method: "POST",
      headers,
      signal: params.signal,
      body: JSON.stringify({
        expression: params.expression,
        table_id: params.tableId,
        app_slug: params.appSlug,
        record: params.record,
      }),
    });
    if (!response.ok) return null;
    return (await response.json()) as ServerFormulaPreviewResult;
  } catch {
    return null;
  }
}

/** Lazily fetches governed organization units from `GET /api/v1/orgs`. */
export async function fetchOrgUnits(signal?: AbortSignal): Promise<OrgUnitOption[]> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  try {
    const response = await fetch(`${getBaseUrl()}/orgs`, {
      method: "GET",
      headers,
      signal,
    });
    if (!response.ok) return [];
    const data = await response.json();
    return Array.isArray(data) ? (data as OrgUnitOption[]) : [];
  } catch {
    return [];
  }
}
