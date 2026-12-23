import { validateSafeExternalUrl } from "./security";

export type SourcingWebsiteLabel = "OFFICIAL" | "BRAND" | "SHOP" | "OTHER";

export interface ExistingWebsiteRecord {
  id: string;
  company_id?: string;
  url: string;
  label: SourcingWebsiteLabel;
  is_primary: boolean;
  source?: string;
  created_at?: string;
}

export interface IncomingWebsiteInput {
  id?: string | null;
  url: string;
  label?: SourcingWebsiteLabel;
  isPrimary?: boolean;
  source?: "SOURCE_EXHIBITION" | "OFFICIAL_WEBSITE" | "MANUAL";
}

export interface ExistingContactRecord {
  id: string;
  company_id?: string;
  name?: string | null;
  department?: string | null;
  job_title?: string | null;
  email: string;
  phone?: string | null;
  is_primary: boolean;
  source?: string;
  source_url?: string | null;
}

export interface PrimaryContactOverviewInput {
  /** Existing contact ID if editing an existing primary contact; null/undefined when creating a new primary contact */
  id?: string | null;
  name?: string | null;
  department?: string | null;
  jobTitle?: string | null;
  email: string;
  phone?: string | null;
  /** Concurrency guards for primary contact */
  expectedContactId?: string | null;
  expectedContactUpdatedAt?: string | null;
}

export interface ExplicitWebsiteUpdateRow {
  id: string;
  url: string;
  label?: SourcingWebsiteLabel;
  isPrimary?: boolean;
}

export interface ExplicitWebsiteInsertRow {
  url: string;
  label?: SourcingWebsiteLabel;
  isPrimary?: boolean;
  source?: "SOURCE_EXHIBITION" | "OFFICIAL_WEBSITE" | "MANUAL";
}

export interface ExplicitWebsiteOperationsInput {
  /** Snapshot of website IDs when the form loaded — prevents stale forms from deleting or colliding with concurrently added websites */
  expectedWebsiteIds?: string[];
  /** ONLY website IDs explicitly removed by the user */
  deleteIds?: string[];
  /** ONLY existing websites whose url, label, or primary flag changed */
  updateRows?: ExplicitWebsiteUpdateRow[];
  /** Newly added websites */
  insertRows?: ExplicitWebsiteInsertRow[];
  /** Explicit primary website ID among existing websites */
  primaryWebsiteId?: string | null;
  /** Explicit 0-based index among insertRows to mark as primary */
  primaryInsertIndex?: number | null;
}

export interface UpdateSourcingCompanyOverviewInput {
  companyNameKr?: string;
  companyNameEn?: string | null;
  representativeName?: string | null;
  businessRegistrationNumber?: string | null;
  legalAddress?: string | null;
  companyPhone?: string | null;
  descriptionKr?: string | null;
  descriptionEn?: string | null;
  /** Explicit website delta operations. Omitted during unrelated edits so unchanged legacy websites are untouched. */
  websiteOps?: ExplicitWebsiteOperationsInput | null;
  /** When provided, updates the existing primary contact (preserving ID & secondary contacts) or creates a new primary contact. Omitting preserves contacts untouched. */
  primaryContact?: PrimaryContactOverviewInput | null;
  /** Optimistic concurrency guard: must match current sourcing_companies.updated_at if provided. */
  expectedUpdatedAt?: string | null;
}

const VALID_WEBSITE_LABELS = new Set<SourcingWebsiteLabel>([
  "OFFICIAL",
  "BRAND",
  "SHOP",
  "OTHER",
]);

const UNSAFE_SCHEME_REGEX = /^\s*(javascript|data|vbscript|file|blob|about|ftp):/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BIZ_REG_ALLOWED_REGEX = /^[0-9A-Za-z\-.\s/()]{3,32}$/;

/**
 * Validates and normalizes an external HTTP/HTTPS website URL.
 * Blocks unsafe schemes (javascript:, data:, file:, etc.) and private/SSRF hosts.
 */
export function normalizeAndValidateWebsiteUrl(
  rawUrl: string
): { valid: true; normalizedUrl: string } | { valid: false; error: string } {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) {
    return { valid: false, error: "웹사이트 URL을 입력해 주세요." };
  }

  if (UNSAFE_SCHEME_REGEX.test(trimmed)) {
    return {
      valid: false,
      error: `허용되지 않는 URL 스킴입니다. http:// 또는 https://만 입력할 수 있습니다: ${trimmed}`,
    };
  }

  // Reject any explicit non-http(s) scheme like mailto:, tel:, custom:
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
    return {
      valid: false,
      error: `http:// 또는 https:// 형식의 URL만 지원합니다: ${trimmed}`,
    };
  }

  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  try {
    const parsed = validateSafeExternalUrl(candidate);
    if (!parsed.hostname.includes(".")) {
      return {
        valid: false,
        error: `올바른 도메인 형식이 아닙니다: ${trimmed}`,
      };
    }
    return { valid: true, normalizedUrl: parsed.href.replace(/\/$/, "") };
  } catch (err: any) {
    return {
      valid: false,
      error: err?.message || `올바르지 않은 웹사이트 URL입니다: ${trimmed}`,
    };
  }
}

/**
 * Validates optional Business Registration Number while preserving leading zeros and meaningful separators (e.g. 012-34-56789).
 */
export function validateBusinessRegistrationNumber(
  raw: string | null | undefined
): { valid: true; normalized: string | null } | { valid: false; error: string } {
  if (raw === null || raw === undefined) {
    return { valid: true, normalized: null };
  }
  const trimmed = String(raw).trim();
  if (!trimmed) {
    return { valid: true, normalized: null };
  }
  if (!BIZ_REG_ALLOWED_REGEX.test(trimmed)) {
    return {
      valid: false,
      error:
        "사업자등록번호는 영문/숫자 및 하이픈(-) 등 3~32자 형식으로 입력해 주세요. (예: 012-34-56789)",
    };
  }
  return { valid: true, normalized: trimmed };
}

/**
 * Validates contact email format.
 */
export function validateContactEmail(
  raw: string | null | undefined
): { valid: true; normalized: string } | { valid: false; error: string } {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed || !EMAIL_REGEX.test(trimmed)) {
    return {
      valid: false,
      error: `올바른 이메일 형식을 입력해 주세요: ${trimmed || "(비어 있음)"}`,
    };
  }
  return { valid: true, normalized: trimmed };
}

export function sanitizeWebsiteLabel(label?: string | null): SourcingWebsiteLabel {
  const upper = String(label ?? "OFFICIAL").trim().toUpperCase() as SourcingWebsiteLabel;
  return VALID_WEBSITE_LABELS.has(upper) ? upper : "OFFICIAL";
}

export interface WebsiteDiffPlan {
  toUpdate: Array<{
    id: string;
    url: string;
    label: SourcingWebsiteLabel;
    is_primary: boolean;
  }>;
  toInsert: Array<{
    url: string;
    label: SourcingWebsiteLabel;
    is_primary: boolean;
    source: "SOURCE_EXHIBITION" | "OFFICIAL_WEBSITE" | "MANUAL";
  }>;
  toDeleteIds: string[];
  unchangedIds: string[];
}

/**
 * Computes a targeted differential plan for sourcing_websites.
 * - Preserves existing record IDs & metadata when unchanged.
 * - Updates only rows whose url, label, or is_primary changed.
 * - Inserts newly added rows.
 * - Deletes only rows explicitly removed from incomingWebsites.
 * - Rejects foreign IDs not belonging to existingWebsites (ownership validation).
 */
export function planWebsiteDiff(
  existingWebsites: ExistingWebsiteRecord[],
  incomingWebsites: IncomingWebsiteInput[]
): { valid: true; plan: WebsiteDiffPlan } | { valid: false; error: string } {
  const existingById = new Map(existingWebsites.map((w) => [w.id, w]));
  const normalizedItems: Array<{
    id: string | null;
    url: string;
    label: SourcingWebsiteLabel;
    isPrimary: boolean;
    source: "SOURCE_EXHIBITION" | "OFFICIAL_WEBSITE" | "MANUAL";
  }> = [];

  const seenUrls = new Set<string>();

  for (const item of incomingWebsites) {
    const urlCheck = normalizeAndValidateWebsiteUrl(item.url);
    if (!urlCheck.valid) {
      return { valid: false, error: urlCheck.error };
    }

    const dedupeKey = urlCheck.normalizedUrl.toLowerCase();
    if (seenUrls.has(dedupeKey)) {
      return {
        valid: false,
        error: `중복된 웹사이트 URL입니다: ${urlCheck.normalizedUrl}`,
      };
    }
    seenUrls.add(dedupeKey);

    if (item.id && !existingById.has(item.id)) {
      return {
        valid: false,
        error: `소유권이 확인되지 않은 웹사이트 ID입니다: ${item.id}`,
      };
    }

    normalizedItems.push({
      id: item.id || null,
      url: urlCheck.normalizedUrl,
      label: sanitizeWebsiteLabel(item.label),
      isPrimary: Boolean(item.isPrimary),
      source: item.source || "MANUAL",
    });
  }

  // Ensure exactly one primary when at least one website exists
  if (normalizedItems.length > 0) {
    const firstPrimaryIdx = normalizedItems.findIndex((i) => i.isPrimary);
    const chosenPrimaryIdx = firstPrimaryIdx >= 0 ? firstPrimaryIdx : 0;
    normalizedItems.forEach((item, idx) => {
      item.isPrimary = idx === chosenPrimaryIdx;
    });
  }

  const keptIds = new Set<string>();
  const toUpdate: WebsiteDiffPlan["toUpdate"] = [];
  const toInsert: WebsiteDiffPlan["toInsert"] = [];
  const unchangedIds: string[] = [];

  for (const item of normalizedItems) {
    if (item.id && existingById.has(item.id)) {
      keptIds.add(item.id);
      const prev = existingById.get(item.id)!;
      const changed =
        prev.url !== item.url ||
        prev.label !== item.label ||
        Boolean(prev.is_primary) !== item.isPrimary;

      if (changed) {
        toUpdate.push({
          id: item.id,
          url: item.url,
          label: item.label,
          is_primary: item.isPrimary,
        });
      } else {
        unchangedIds.push(item.id);
      }
    } else {
      toInsert.push({
        url: item.url,
        label: item.label,
        is_primary: item.isPrimary,
        source: item.source,
      });
    }
  }

  const toDeleteIds = existingWebsites
    .filter((w) => !keptIds.has(w.id))
    .map((w) => w.id);

  return {
    valid: true,
    plan: {
      toUpdate,
      toInsert,
      toDeleteIds,
      unchangedIds,
    },
  };
}

export interface PrimaryContactPlan {
  action: "update" | "insert";
  targetId?: string;
  demoteIds: string[];
  values: {
    name: string | null;
    department: string | null;
    job_title: string | null;
    email: string;
    phone: string | null;
    is_primary: true;
  };
}

/**
 * Plans a safe targeted primary contact update/creation.
 * - Never deletes any existing contacts.
 * - Preserves existing contact IDs & secondary contacts.
 * - Enforces single primary contact per company.
 */
export function planPrimaryContactUpdate(
  existingContacts: ExistingContactRecord[],
  incoming: PrimaryContactOverviewInput
): { valid: true; plan: PrimaryContactPlan } | { valid: false; error: string } {
  const emailCheck = validateContactEmail(incoming.email);
  if (!emailCheck.valid) {
    return { valid: false, error: emailCheck.error };
  }

  const values = {
    name: incoming.name !== undefined ? (String(incoming.name ?? "").trim() || null) : null,
    department:
      incoming.department !== undefined ? (String(incoming.department ?? "").trim() || null) : null,
    job_title:
      incoming.jobTitle !== undefined ? (String(incoming.jobTitle ?? "").trim() || null) : null,
    email: emailCheck.normalized,
    phone: incoming.phone !== undefined ? (String(incoming.phone ?? "").trim() || null) : null,
    is_primary: true as const,
  };

  if (incoming.id) {
    const owned = existingContacts.find((c) => c.id === incoming.id);
    if (!owned) {
      return {
        valid: false,
        error: `소유권이 확인되지 않은 담당자 ID입니다: ${incoming.id}`,
      };
    }

    const demoteIds = existingContacts
      .filter((c) => c.id !== owned.id && c.is_primary)
      .map((c) => c.id);

    return {
      valid: true,
      plan: {
        action: "update",
        targetId: owned.id,
        demoteIds,
        values,
      },
    };
  }

  // Creating a new primary contact: demote any existing primary contact without deleting it
  const demoteIds = existingContacts.filter((c) => c.is_primary).map((c) => c.id);
  return {
    valid: true,
    plan: {
      action: "insert",
      demoteIds,
      values,
    },
  };
}

export interface NormalizedRpcWebsiteOps {
  expected_website_ids?: string[];
  delete_ids: string[];
  update_rows: Array<{
    id: string;
    url: string;
    label: SourcingWebsiteLabel;
    is_primary?: boolean;
  }>;
  insert_rows: Array<{
    url: string;
    label: SourcingWebsiteLabel;
    is_primary: boolean;
    source: "SOURCE_EXHIBITION" | "OFFICIAL_WEBSITE" | "MANUAL";
  }>;
  primary_website_id: string | null;
  primary_insert_index: number | null;
}

/**
 * Validates and normalizes explicit website delta operations for the atomic RPC.
 * - ONLY validates URLs on newly inserted or explicitly updated rows (never rejects unchanged legacy URLs!).
 * - Never infers deletions from omitted website rows.
 * - Rejects duplicate URLs within the submitted operations.
 */
export function validateAndNormalizeWebsiteOps(
  ops: ExplicitWebsiteOperationsInput
): { valid: true; normalized: NormalizedRpcWebsiteOps } | { valid: false; error: string } {
  const deleteIds = Array.from(new Set((ops.deleteIds || []).filter(Boolean)));
  const deleteIdSet = new Set(deleteIds);
  const seenUrls = new Set<string>();

  const updateRows: NormalizedRpcWebsiteOps["update_rows"] = [];
  for (const row of ops.updateRows || []) {
    if (!row.id) {
      return { valid: false, error: "수정할 웹사이트 ID가 누락되었습니다." };
    }
    if (deleteIdSet.has(row.id)) {
      return { valid: false, error: `삭제와 수정이 동시에 요청된 웹사이트 ID입니다: ${row.id}` };
    }
    const urlCheck = normalizeAndValidateWebsiteUrl(row.url);
    if (!urlCheck.valid) {
      return { valid: false, error: urlCheck.error };
    }
    const key = urlCheck.normalizedUrl.toLowerCase();
    if (seenUrls.has(key)) {
      return { valid: false, error: `중복된 웹사이트 URL입니다: ${urlCheck.normalizedUrl}` };
    }
    seenUrls.add(key);

    updateRows.push({
      id: row.id,
      url: urlCheck.normalizedUrl,
      label: sanitizeWebsiteLabel(row.label),
      ...(row.isPrimary !== undefined ? { is_primary: Boolean(row.isPrimary) } : {}),
    });
  }

  const insertRows: NormalizedRpcWebsiteOps["insert_rows"] = [];
  for (const row of ops.insertRows || []) {
    const urlCheck = normalizeAndValidateWebsiteUrl(row.url);
    if (!urlCheck.valid) {
      return { valid: false, error: urlCheck.error };
    }
    const key = urlCheck.normalizedUrl.toLowerCase();
    if (seenUrls.has(key)) {
      return { valid: false, error: `중복된 웹사이트 URL입니다: ${urlCheck.normalizedUrl}` };
    }
    seenUrls.add(key);

    insertRows.push({
      url: urlCheck.normalizedUrl,
      label: sanitizeWebsiteLabel(row.label),
      is_primary: Boolean(row.isPrimary),
      source: row.source || "MANUAL",
    });
  }

  const primaryWebsiteId = ops.primaryWebsiteId || null;
  if (primaryWebsiteId && deleteIdSet.has(primaryWebsiteId)) {
    return { valid: false, error: "삭제 예정인 웹사이트를 대표 웹사이트로 지정할 수 없습니다." };
  }

  const primaryInsertIndex =
    typeof ops.primaryInsertIndex === "number" &&
    ops.primaryInsertIndex >= 0 &&
    ops.primaryInsertIndex < insertRows.length
      ? ops.primaryInsertIndex
      : null;

  return {
    valid: true,
    normalized: {
      ...(ops.expectedWebsiteIds !== undefined
        ? { expected_website_ids: Array.from(new Set(ops.expectedWebsiteIds.filter(Boolean))) }
        : {}),
      delete_ids: deleteIds,
      update_rows: updateRows,
      insert_rows: insertRows,
      primary_website_id: primaryWebsiteId,
      primary_insert_index: primaryInsertIndex,
    },
  };
}
