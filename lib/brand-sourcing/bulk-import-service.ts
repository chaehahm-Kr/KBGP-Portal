/**
 * Brand Marketing Excel Bulk Import — Live DB Snapshot, Compensated Registration Engine & Import History
 * Task ID: KSN-BM-BULK-001
 *
 * Reuses existing canonical tables:
 * - sourcing_companies, sourcing_contacts, sourcing_brands, sourcing_websites, sourcing_sources
 * - sourcing_duplicate_exceptions (for confirmed separate-company decisions)
 * - staff_audit_logs (for persistent Admin Import History & idempotency tracking)
 *
 * ZERO new database tables or migrations required.
 * ZERO emails sent as a side effect.
 */

import crypto from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import {
  normalizeBrandName,
  normalizeEnglishCompanyName,
  normalizeKoreanCompanyName,
  normalizeSourceUrl,
  normalizeWebsiteDomain,
} from "./duplicate-detector";
import {
  BM_BULK_MAX_COMPANIES,
  type BmBulkImportHistoryItem,
  type BmBulkRegistrationResult,
  type BmBulkRowExecutionOutcome,
  type BmExistingCompanySnapshot,
  type BmStagedCompanyRow,
} from "./bulk-import-types";
import {
  buildExistingDbLookupIndex,
  normalizeEmail,
  normalizeWebsiteUrl,
  validateAndMatchStagedRows,
  type ExistingDbLookupIndex,
} from "./bulk-import-validator";

export const BM_BULK_AUDIT_ACTION_TYPE = "BRAND_MARKETING_EXCEL_BULK_IMPORT";

// Server-side in-flight duplicate-submit lock (prevents concurrent double-click execution)
const inFlightIdempotencyKeys = new Set<string>();
const completedIdempotencyCache = new Map<string, BmBulkRegistrationResult>();
const IDEMPOTENCY_CACHE_MAX = 50;

export function clearInFlightImportLocksForTest(): void {
  inFlightIdempotencyKeys.clear();
  completedIdempotencyCache.clear();
}

/**
 * Loads ALL existing sourcing companies, contacts, brands, websites, and global email suppressions
 * using paginated fetchAllRows (bypasses PostgREST 1,000-row cap).
 */
export async function loadExistingSourcingDbIndex(
  supabase: SupabaseClient
): Promise<ExistingDbLookupIndex> {
  const [compRes, contactRes, brandRes, webRes] = await Promise.all([
    fetchAllRows<any>((from, to) =>
      supabase
        .from("sourcing_companies")
        .select(
          "id, company_name_kr, company_name_en, business_registration_number, representative_name, address_formatted_kr, address_line1, company_phone, description_kr, grade, status, business_types, primary_product_categories, raw_payload_snapshot, internal_notes, updated_at"
        )
        .order("id", { ascending: true })
        .range(from, to)
    ),
    fetchAllRows<any>((from, to) =>
      supabase
        .from("sourcing_contacts")
        .select("id, company_id, email, name, job_title, phone, department, is_primary")
        .order("id", { ascending: true })
        .range(from, to)
    ),
    fetchAllRows<any>((from, to) =>
      supabase
        .from("sourcing_brands")
        .select("id, company_id, brand_name_kr, brand_name_en")
        .order("id", { ascending: true })
        .range(from, to)
    ),
    fetchAllRows<any>((from, to) =>
      supabase
        .from("sourcing_websites")
        .select("id, company_id, url, is_primary")
        .order("id", { ascending: true })
        .range(from, to)
    ),
  ]);

  if (compRes.error) {
    throw new Error(`기존 회사 목록 조회 실패: ${compRes.error.message}`);
  }

  // Load active global email suppressions (read-only; never mutates suppression table)
  const suppressedEmails = new Set<string>();
  try {
    const supRes = await fetchAllRows<any>((from, to) =>
      supabase
        .from("marketing_suppressions")
        .select("email, status")
        .eq("status", "ACTIVE")
        .order("email", { ascending: true })
        .range(from, to)
    );
    if (!supRes.error) {
      for (const s of supRes.data) {
        if (s.email) suppressedEmails.add(normalizeEmail(s.email));
      }
    }
  } catch {
    // Graceful fallback if suppression table is absent in isolated test environments
  }

  const contactsByComp = new Map<string, BmExistingCompanySnapshot["contacts"]>();
  for (const c of contactRes.data || []) {
    const arr = contactsByComp.get(c.company_id) || [];
    arr.push({
      id: c.id,
      email: c.email,
      name: c.name ?? null,
      jobTitle: c.job_title ?? null,
      phone: c.phone ?? null,
      department: c.department ?? null,
      isPrimary: Boolean(c.is_primary),
    });
    contactsByComp.set(c.company_id, arr);
  }

  const brandsByComp = new Map<string, BmExistingCompanySnapshot["brands"]>();
  for (const b of brandRes.data || []) {
    const arr = brandsByComp.get(b.company_id) || [];
    arr.push({
      id: b.id,
      nameKr: b.brand_name_kr,
      nameEn: b.brand_name_en ?? null,
    });
    brandsByComp.set(b.company_id, arr);
  }

  const websitesByComp = new Map<string, { official: string | null; all: string[] }>();
  for (const w of webRes.data || []) {
    const entry = websitesByComp.get(w.company_id) || { official: null, all: [] };
    if (w.url) {
      entry.all.push(w.url);
      if (w.is_primary || !entry.official) {
        entry.official = w.url;
      }
    }
    websitesByComp.set(w.company_id, entry);
  }

  const snapshots: BmExistingCompanySnapshot[] = (compRes.data || []).map((c: any) => {
    const webs = websitesByComp.get(c.id) || { official: null, all: [] };
    const snapCats = Array.isArray(c.raw_payload_snapshot?.categories)
      ? c.raw_payload_snapshot.categories.filter((x: unknown) => typeof x === "string")
      : [];
    return {
      id: c.id,
      companyNameKr: c.company_name_kr,
      companyNameEn: c.company_name_en ?? null,
      businessRegistrationNumber: c.business_registration_number ?? null,
      representativeName: c.representative_name ?? null,
      legalAddress: c.address_formatted_kr || c.address_line1 || null,
      companyPhone: c.company_phone ?? null,
      corporateDescription: c.description_kr ?? null,
      officialWebsite: webs.official,
      websites: webs.all,
      grade: (c.grade || "UNRATED") as BmExistingCompanySnapshot["grade"],
      status: (c.status || "DRAFT") as BmExistingCompanySnapshot["status"],
      businessTypes: Array.isArray(c.business_types) ? c.business_types : [],
      primaryProductCategories: Array.isArray(c.primary_product_categories) ? c.primary_product_categories : [],
      companyCategories: snapCats,
      internalNotes: c.internal_notes ?? null,
      contacts: contactsByComp.get(c.id) || [],
      brands: brandsByComp.get(c.id) || [],
      updatedAt: c.updated_at || "",
    };
  });

  return buildExistingDbLookupIndex(snapshots, suppressedEmails);
}

export interface BulkRegistrationActor {
  userId: string;
  email: string;
  name: string;
}

export interface ExecuteBulkRegistrationOptions {
  fileName: string;
  idempotencyKey: string;
  chunkSize?: number;
  /** Internal test hook for verifying compensating rollback on forced persistence failure */
  forceFailRowNumber?: number;
}

async function createCompanyWithCompensation(
  supabase: SupabaseClient,
  row: BmStagedCompanyRow,
  importId: string,
  fileName: string,
  actor: BulkRegistrationActor,
  forceFail?: boolean
): Promise<{ companyId: string; contactsAdded: number; brandsAdded: number }> {
  const normKr = normalizeKoreanCompanyName(row.companyName);
  const normEn = row.companyNameEn ? normalizeEnglishCompanyName(row.companyNameEn) : null;

  const insertPayload: Record<string, any> = {
    company_name_kr: row.companyName,
    company_name_en: row.companyNameEn || null,
    normalized_name_kr: normKr || null,
    normalized_name_en: normEn || null,
    description_kr: row.corporateDescription || null,
    business_types: row.companyTypes,
    business_type_evidence: [],
    primary_product_categories: row.primaryProductCategories,
    primary_categories_confirmed: row.primaryProductCategories.length > 0,
    representative_name: row.representative || null,
    business_registration_number: row.businessRegistrationNo || null,
    company_phone: row.companyPhone || null,
    address_line1: row.legalAddress || null,
    address_formatted_kr: row.legalAddress || null,
    address_country: "한국",
    address_country_code: "KR",
    grade: row.grade || "UNRATED",
    status: row.workflowStatus || "DRAFT",
    internal_notes: row.internalNotes || null,
    marketing_consent_status: "UNCONFIRMED",
    raw_payload_snapshot: {
      categories: row.companyCategories,
      excelImport: {
        importId,
        fileName,
        excelRowNumber: row.excelRowNumber,
        companyReference: row.companyReference || null,
        discoverySource: row.discoverySource || "EXCEL_BULK_IMPORT",
        importedAt: new Date().toISOString(),
        importedBy: actor.email,
      },
    },
    audit_summary: {
      status: "SUCCESS",
      missingKeyFields: [],
      notes: [`Excel Bulk Import (${importId}, row ${row.excelRowNumber})`],
    },
    created_by: actor.userId,
    updated_by: actor.userId,
  };

  let { data: created, error: compErr } = await supabase
    .from("sourcing_companies")
    .insert(insertPayload)
    .select("id")
    .single();

  // Compatibility fallback if normalized_name_kr or company_phone triggers a legacy column error
  if (compErr && (compErr.message?.includes("normalized_name") || compErr.message?.includes("company_phone"))) {
    const fallbackPayload = { ...insertPayload };
    if (compErr.message.includes("normalized_name")) {
      delete fallbackPayload.normalized_name_kr;
      delete fallbackPayload.normalized_name_en;
    }
    if (compErr.message.includes("company_phone")) {
      delete fallbackPayload.company_phone;
    }
    const retry = await supabase.from("sourcing_companies").insert(fallbackPayload).select("id").single();
    created = retry.data;
    compErr = retry.error;
  }

  if (compErr || !created?.id) {
    throw new Error(`회사 생성 실패: ${compErr?.message || "Unknown DB error"}`);
  }

  const companyId = created.id as string;

  try {
    if (forceFail) {
      throw new Error("Simulated child persistence failure for rollback verification");
    }

    // 1. Insert contacts (strictly 1 primary contact)
    const explicitAdditionalPrimary = row.additionalContacts.some((c) => c.isPrimary);
    const contactRows: any[] = [
      {
        company_id: companyId,
        name: row.contactName || null,
        department: row.department || null,
        job_title: row.contactPosition || null,
        email: normalizeEmail(row.contactEmail),
        phone: row.contactPhone || null,
        is_primary: !explicitAdditionalPrimary,
        source: "MANUAL",
        source_url: row.sourceUrl || null,
        display_order: 0,
      },
      ...row.additionalContacts.map((ac, idx) => ({
        company_id: companyId,
        name: ac.name || null,
        department: ac.department || null,
        job_title: ac.position || null,
        email: normalizeEmail(ac.email),
        phone: ac.phone || null,
        is_primary: Boolean(ac.isPrimary),
        source: ac.source || "MANUAL",
        source_url: null,
        display_order: idx + 1,
      })),
    ];

    const { error: contactErr } = await supabase.from("sourcing_contacts").insert(contactRows);
    if (contactErr) {
      throw new Error(`담당자 등록 실패: ${contactErr.message}`);
    }

    // 2. Insert brands (ONLY if explicitly present; NEVER fabricate from company name)
    let brandsAdded = 0;
    if (row.brands.length > 0) {
      const brandRows = row.brands.map((b, idx) => ({
        company_id: companyId,
        brand_name_kr: b.nameKr,
        brand_name_en: b.nameEn || null,
        description: null,
        categories: row.companyCategories,
        key_products: [],
        source: "MANUAL",
        display_order: idx,
      }));
      const { error: brandErr } = await supabase.from("sourcing_brands").insert(brandRows);
      if (brandErr) {
        throw new Error(`브랜드 등록 실패: ${brandErr.message}`);
      }
      brandsAdded = brandRows.length;
    }

    // 3. Insert official website if provided
    if (row.officialWebsite) {
      const { error: webErr } = await supabase.from("sourcing_websites").insert({
        company_id: companyId,
        url: normalizeWebsiteUrl(row.officialWebsite),
        label: "OFFICIAL",
        is_primary: true,
        source: "MANUAL",
      });
      if (webErr) {
        throw new Error(`웹사이트 등록 실패: ${webErr.message}`);
      }
    }

    // 4. Insert source provenance if sourceUrl is provided (non-blocking on unique conflict)
    if (row.sourceUrl) {
      const canonical = normalizeSourceUrl(row.sourceUrl);
      const sourceIdentifier = `excel-${importId.slice(0, 8)}-r${row.excelRowNumber}-${crypto
        .createHash("sha1")
        .update(canonical || row.sourceUrl)
        .digest("hex")
        .slice(0, 12)}`;
      const { error: srcErr } = await supabase.from("sourcing_sources").insert({
        company_id: companyId,
        provider: row.resolvedProvider || "MANUAL",
        source_url: row.sourceUrl,
        canonical_source_url: canonical || null,
        source_identifier: sourceIdentifier,
        raw_payload: {
          excelImportId: importId,
          discoverySource: row.discoverySource || null,
        },
        collected_at: new Date().toISOString(),
      });
      if (srcErr && srcErr.code !== "23505") {
        throw new Error(`발굴 출처 등록 실패: ${srcErr.message}`);
      }
    }

    // 5. Record duplicate exception audit if admin explicitly confirmed separate company
    if (row.resolutionAction === "CREATE_SEPARATE" && row.existingMatches.length > 0) {
      const matched = row.existingMatches[0];
      await supabase.from("sourcing_duplicate_exceptions").insert({
        company_id: companyId,
        matched_company_id: matched.existingCompanyId,
        matched_rule: matched.matchBasis.includes("NAME_KR")
          ? "SAME_NAME_KR"
          : matched.matchBasis.includes("NAME_EN")
          ? "SAME_NAME_EN"
          : matched.matchBasis.includes("WEBSITE")
          ? "SAME_DOMAIN"
          : "OTHER",
        reason: row.separateCompanyReason || `Excel Bulk Import (${importId}): Admin confirmed distinct legal entity.`,
        evidence: {
          importId,
          excelRowNumber: row.excelRowNumber,
          matchBasis: matched.matchBasis,
        },
        approved_by: actor.userId,
      });
    }

    return {
      companyId,
      contactsAdded: contactRows.length,
      brandsAdded,
    };
  } catch (childErr) {
    // Compensating rollback: delete the newly created company row (cascades children) so ZERO orphan records remain
    await supabase.from("sourcing_companies").delete().eq("id", companyId);
    throw childErr;
  }
}

async function updateExistingCompanySafely(
  supabase: SupabaseClient,
  row: BmStagedCompanyRow,
  existing: BmExistingCompanySnapshot,
  importId: string,
  actor: BulkRegistrationActor
): Promise<{ companyId: string; contactsAdded: number; brandsAdded: number }> {
  const isExplicit = row.resolutionAction === "EXPLICIT_FIELD_UPDATE";
  const approved = new Set(row.approvedUpdateFields || []);
  const allowOverwrite = (field: string) => isExplicit && approved.has(field);

  const updates: Record<string, any> = {};

  if (row.companyNameEn && (!existing.companyNameEn || allowOverwrite("companyNameEn"))) {
    updates.company_name_en = row.companyNameEn;
  }
  if (row.businessRegistrationNo && (!existing.businessRegistrationNumber || allowOverwrite("businessRegistrationNo"))) {
    updates.business_registration_number = row.businessRegistrationNo;
  }
  if (row.representative && (!existing.representativeName || allowOverwrite("representative"))) {
    updates.representative_name = row.representative;
  }
  if (row.legalAddress && (!existing.legalAddress || allowOverwrite("legalAddress"))) {
    updates.address_formatted_kr = row.legalAddress;
    updates.address_line1 = row.legalAddress;
  }
  if (row.companyPhone && (!existing.companyPhone || allowOverwrite("companyPhone"))) {
    updates.company_phone = row.companyPhone;
  }
  if (row.corporateDescription && (!existing.corporateDescription || allowOverwrite("corporateDescription"))) {
    updates.description_kr = row.corporateDescription;
  }

  // Grade protection:
  // - Blank incoming grade preserves existing grade
  // - Incoming Unrated NEVER silently resets an existing evaluated grade
  // - Only update when existing is UNRATED and incoming is A/B/C, OR admin explicitly approved 'grade'
  if (row.gradeExplicitlyProvided) {
    if (existing.grade === "UNRATED" && row.grade !== "UNRATED") {
      updates.grade = row.grade;
    } else if (allowOverwrite("grade") && row.grade !== existing.grade) {
      updates.grade = row.grade;
    }
  }

  // Workflow Status protection: preserve existing status unless explicitly approved
  if (row.workflowStatusExplicitlyProvided && allowOverwrite("workflowStatus") && row.workflowStatus !== existing.status) {
    updates.status = row.workflowStatus;
  }

  // Company Types: merge unique if empty or explicitly approved
  if (row.companyTypes.length > 0) {
    if (existing.businessTypes.length === 0) {
      updates.business_types = row.companyTypes;
    } else if (allowOverwrite("companyTypes")) {
      updates.business_types = Array.from(new Set([...existing.businessTypes, ...row.companyTypes]));
    }
  }

  // Primary Product Categories: fill if empty or explicitly approved
  if (row.primaryProductCategories.length > 0) {
    if (existing.primaryProductCategories.length === 0) {
      updates.primary_product_categories = row.primaryProductCategories;
      updates.primary_categories_confirmed = true;
    } else if (allowOverwrite("primaryProductCategories")) {
      updates.primary_product_categories = Array.from(
        new Set([...existing.primaryProductCategories, ...row.primaryProductCategories])
      );
      updates.primary_categories_confirmed = true;
    }
  }

  // Internal notes: append safely if empty or explicitly approved (never silently destroy existing notes)
  if (row.internalNotes) {
    if (!existing.internalNotes) {
      updates.internal_notes = row.internalNotes;
    } else if (allowOverwrite("internalNotes") && !existing.internalNotes.includes(row.internalNotes)) {
      updates.internal_notes = `${existing.internalNotes}\n\n[Excel Import ${importId}]: ${row.internalNotes}`;
    }
  }

  // Company Categories: merge into raw_payload_snapshot.categories if incoming categories present
  if (row.companyCategories.length > 0) {
    const mergedCats = Array.from(new Set([...existing.companyCategories, ...row.companyCategories]));
    if (mergedCats.length > existing.companyCategories.length) {
      const { data: curRow } = await supabase
        .from("sourcing_companies")
        .select("raw_payload_snapshot")
        .eq("id", existing.id)
        .single();
      const prevSnap = (curRow?.raw_payload_snapshot && typeof curRow.raw_payload_snapshot === "object")
        ? curRow.raw_payload_snapshot
        : {};
      updates.raw_payload_snapshot = {
        ...prevSnap,
        categories: mergedCats,
      };
    }
  }

  if (Object.keys(updates).length > 0) {
    updates.updated_by = actor.userId;
    updates.updated_at = new Date().toISOString();
    const { error: updErr } = await supabase.from("sourcing_companies").update(updates).eq("id", existing.id);
    if (updErr) {
      throw new Error(`기존 회사 업데이트 실패: ${updErr.message}`);
    }
  }

  // Additive unique contacts ONLY (NEVER alter existing contact IDs or existing primary contact!)
  const existingEmails = new Set(existing.contacts.map((c) => normalizeEmail(c.email)));
  const hasExistingPrimary = existing.contacts.some((c) => c.isPrimary);
  const incomingContacts = [
    {
      email: normalizeEmail(row.contactEmail),
      name: row.contactName || null,
      job_title: row.contactPosition || null,
      phone: row.contactPhone || null,
      department: row.department || null,
      source: "MANUAL" as const,
      source_url: row.sourceUrl || null,
    },
    ...row.additionalContacts.map((ac) => ({
      email: normalizeEmail(ac.email),
      name: ac.name || null,
      job_title: ac.position || null,
      phone: ac.phone || null,
      department: ac.department || null,
      source: ac.source || ("MANUAL" as const),
      source_url: null,
    })),
  ];

  const contactsToInsert: any[] = [];
  for (const c of incomingContacts) {
    if (!c.email || existingEmails.has(c.email)) continue;
    existingEmails.add(c.email);
    contactsToInsert.push({
      company_id: existing.id,
      name: c.name,
      department: c.department,
      job_title: c.job_title,
      email: c.email,
      phone: c.phone,
      // Preserve existing primary contact unconditionally
      is_primary: !hasExistingPrimary && contactsToInsert.length === 0,
      source: c.source,
      source_url: c.source_url,
      display_order: existing.contacts.length + contactsToInsert.length,
    });
  }

  let contactsAdded = 0;
  if (contactsToInsert.length > 0) {
    const { error: cErr } = await supabase.from("sourcing_contacts").insert(contactsToInsert);
    if (cErr) {
      throw new Error(`신규 담당자 추가 실패: ${cErr.message}`);
    }
    contactsAdded = contactsToInsert.length;
  }

  // Additive unique brands ONLY (preserve existing brands)
  const existingBrandKeys = new Set(existing.brands.map((b) => normalizeBrandName(b.nameKr)));
  const brandsToInsert: any[] = [];
  for (const b of row.brands) {
    const key = normalizeBrandName(b.nameKr);
    if (!key || existingBrandKeys.has(key)) continue;
    existingBrandKeys.add(key);
    brandsToInsert.push({
      company_id: existing.id,
      brand_name_kr: b.nameKr,
      brand_name_en: b.nameEn || null,
      description: null,
      categories: row.companyCategories,
      key_products: [],
      source: "MANUAL",
      display_order: existing.brands.length + brandsToInsert.length,
    });
  }

  let brandsAdded = 0;
  if (brandsToInsert.length > 0) {
    const { error: bErr } = await supabase.from("sourcing_brands").insert(brandsToInsert);
    if (bErr) {
      throw new Error(`신규 브랜드 추가 실패: ${bErr.message}`);
    }
    brandsAdded = brandsToInsert.length;
  }

  // Additive official website if missing
  if (row.officialWebsite) {
    const normDom = normalizeWebsiteDomain(row.officialWebsite);
    const existingDoms = new Set(existing.websites.map((w) => normalizeWebsiteDomain(w)));
    if (normDom && !existingDoms.has(normDom)) {
      await supabase.from("sourcing_websites").insert({
        company_id: existing.id,
        url: normalizeWebsiteUrl(row.officialWebsite),
        label: "OFFICIAL",
        is_primary: existing.websites.length === 0,
        source: "MANUAL",
      });
    }
  }

  return {
    companyId: existing.id,
    contactsAdded,
    brandsAdded,
  };
}

/**
 * Executes final confirmed bulk registration into existing sourcing_* tables.
 * Enforces idempotency, live DB conflict re-check, bounded chunked execution,
 * compensating per-company rollback, and persistent Import History logging.
 */
export async function executeBulkRegistration(
  stagedRows: BmStagedCompanyRow[],
  options: ExecuteBulkRegistrationOptions,
  actor: BulkRegistrationActor,
  supabase: SupabaseClient
): Promise<BmBulkRegistrationResult> {
  const idempotencyKey = (options.idempotencyKey || "").trim();
  if (!idempotencyKey) {
    throw new Error("유효한 실행 식별자(idempotencyKey)가 필요합니다.");
  }
  if (stagedRows.length > BM_BULK_MAX_COMPANIES) {
    throw new Error(`최대 ${BM_BULK_MAX_COMPANIES}개 회사를 초과하여 등록할 수 없습니다.`);
  }

  // 1. Duplicate submission & concurrent execution guard
  if (inFlightIdempotencyKeys.has(idempotencyKey)) {
    throw new Error("동일한 엑셀 등록 요청이 이미 처리 중입니다. 잠시 후 결과를 확인해 주세요.");
  }
  const cached = completedIdempotencyCache.get(idempotencyKey);
  if (cached) {
    return cached;
  }

  // Also check persistent staff_audit_logs for already-executed idempotencyKey
  try {
    const { data: prevLogs } = await supabase
      .from("staff_audit_logs")
      .select("new_values")
      .eq("action_type", BM_BULK_AUDIT_ACTION_TYPE)
      .order("created_at", { ascending: false })
      .limit(30);
    const dupLog = (prevLogs || []).find((l: any) => l.new_values?.idempotencyKey === idempotencyKey);
    if (dupLog?.new_values?.importId) {
      throw new Error(
        `이미 처리 완료된 등록 요청입니다 (Import ID: ${dupLog.new_values.importId}). 중복 등록을 방지하기 위해 중단되었습니다.`
      );
    }
  } catch (err: any) {
    if (err.message?.includes("이미 처리 완료된 등록 요청")) throw err;
  }

  inFlightIdempotencyKeys.add(idempotencyKey);

  const importId = `BM-IMP-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const importedAt = new Date().toISOString();

  try {
    // 2. Live DB snapshot & full server-side revalidation BEFORE persistence
    const liveIndex = await loadExistingSourcingDbIndex(supabase);
    const existingById = new Map(liveIndex.companies.map((c) => [c.id, c]));

    const { rows: revalidated } = validateAndMatchStagedRows(stagedRows, liveIndex, {
      preserveSelection: true,
    });

    const counts: BmBulkRegistrationResult["counts"] = {
      uploadedCompanies: revalidated.length,
      newCompaniesCreated: 0,
      existingCompaniesUpdated: 0,
      newContactsAdded: 0,
      newBrandsAdded: 0,
      duplicatesSkipped: 0,
      excludedRows: 0,
      validationErrors: 0,
      persistenceFailures: 0,
      finalSuccessfulCompanies: 0,
    };

    const outcomes: BmBulkRowExecutionOutcome[] = [];
    const toProcess: BmStagedCompanyRow[] = [];

    for (const row of revalidated) {
      if (row.excluded || row.classification === "EXCLUDED") {
        counts.excludedRows++;
        outcomes.push({
          rowId: row.rowId,
          excelRowNumber: row.excelRowNumber,
          companyName: row.companyName,
          contactEmail: row.contactEmail,
          action: "EXCLUDE",
          status: "EXCLUDED",
          contactsAdded: 0,
          brandsAdded: 0,
          reason: "관리자에 의해 등록 대상에서 제외됨",
          originalRow: row,
        });
        continue;
      }

      if (row.classification === "ERROR") {
        counts.validationErrors++;
        outcomes.push({
          rowId: row.rowId,
          excelRowNumber: row.excelRowNumber,
          companyName: row.companyName,
          contactEmail: row.contactEmail,
          action: row.resolutionAction,
          status: "SKIPPED",
          contactsAdded: 0,
          brandsAdded: 0,
          reason: row.issues.map((i) => i.message).join("; ") || "입력 검증 오류",
          originalRow: row,
        });
        continue;
      }

      if (!row.eligible || !row.selected) {
        counts.duplicatesSkipped++;
        outcomes.push({
          rowId: row.rowId,
          excelRowNumber: row.excelRowNumber,
          companyName: row.companyName,
          contactEmail: row.contactEmail,
          action: row.resolutionAction,
          status: "SKIPPED",
          contactsAdded: 0,
          brandsAdded: 0,
          reason:
            row.duplicateSummary ||
            (row.classification === "DUPLICATE" || row.classification === "REVIEW_REQUIRED"
              ? "중복 또는 관리자 확인 미완료로 건너뜀"
              : "최종 등록 대상에서 선택 해제됨"),
          originalRow: row,
        });
        continue;
      }

      toProcess.push(row);
    }

    // 3. Process eligible selected rows in bounded chunks
    const chunkSize = Math.max(1, Math.min(options.chunkSize || 25, 50));
    for (let i = 0; i < toProcess.length; i += chunkSize) {
      const batch = toProcess.slice(i, i + chunkSize);
      for (const row of batch) {
        try {
          if (
            (row.resolutionAction === "ENRICH_EXISTING" || row.resolutionAction === "EXPLICIT_FIELD_UPDATE") &&
            row.targetExistingCompanyId
          ) {
            const targetSnap = existingById.get(row.targetExistingCompanyId);
            if (!targetSnap) {
              throw new Error(`대상 기존 회사를 찾을 수 없습니다 (ID: ${row.targetExistingCompanyId})`);
            }
            const res = await updateExistingCompanySafely(supabase, row, targetSnap, importId, actor);
            counts.existingCompaniesUpdated++;
            counts.newContactsAdded += res.contactsAdded;
            counts.newBrandsAdded += res.brandsAdded;
            counts.finalSuccessfulCompanies++;
            outcomes.push({
              rowId: row.rowId,
              excelRowNumber: row.excelRowNumber,
              companyName: row.companyName,
              contactEmail: row.contactEmail,
              action: row.resolutionAction,
              status: "UPDATED",
              companyId: res.companyId,
              contactsAdded: res.contactsAdded,
              brandsAdded: res.brandsAdded,
              reason: `기존 회사(${targetSnap.companyNameKr}) 보완/업데이트 완료`,
            });
          } else {
            const forceFail = options.forceFailRowNumber === row.excelRowNumber;
            const res = await createCompanyWithCompensation(supabase, row, importId, options.fileName, actor, forceFail);
            counts.newCompaniesCreated++;
            counts.newContactsAdded += res.contactsAdded;
            counts.newBrandsAdded += res.brandsAdded;
            counts.finalSuccessfulCompanies++;
            outcomes.push({
              rowId: row.rowId,
              excelRowNumber: row.excelRowNumber,
              companyName: row.companyName,
              contactEmail: row.contactEmail,
              action: row.resolutionAction,
              status: "CREATED",
              companyId: res.companyId,
              contactsAdded: res.contactsAdded,
              brandsAdded: res.brandsAdded,
              reason: "신규 회사 등록 완료",
            });
          }
        } catch (err: any) {
          counts.persistenceFailures++;
          outcomes.push({
            rowId: row.rowId,
            excelRowNumber: row.excelRowNumber,
            companyName: row.companyName,
            contactEmail: row.contactEmail,
            action: row.resolutionAction,
            status: "FAILED",
            contactsAdded: 0,
            brandsAdded: 0,
            reason: err?.message || "저장 중 오류 발생 (롤백 처리됨)",
            originalRow: row,
          });
        }
      }
    }

    const batchStatus: "COMPLETED" | "PARTIAL" | "FAILED" =
      counts.persistenceFailures === 0
        ? "COMPLETED"
        : counts.finalSuccessfulCompanies > 0
        ? "PARTIAL"
        : "FAILED";

    const result: BmBulkRegistrationResult = {
      success: counts.persistenceFailures === 0 || counts.finalSuccessfulCompanies > 0,
      importId,
      idempotencyKey,
      fileName: options.fileName,
      importedAt,
      importedBy: actor.email,
      counts,
      outcomes,
    };

    // 4. Persist Import History to existing staff_audit_logs (Admin-only RLS)
    try {
      await supabase.from("staff_audit_logs").insert({
        actor_id: actor.userId,
        target_id: null,
        action_type: BM_BULK_AUDIT_ACTION_TYPE,
        old_values: null,
        new_values: {
          importId,
          idempotencyKey,
          fileName: options.fileName,
          importedBy: actor.email,
          importedByName: actor.name,
          importedAt,
          status: batchStatus,
          counts,
        },
        reason: `Brand Marketing Excel Bulk Import: ${options.fileName} (Created: ${counts.newCompaniesCreated}, Updated: ${counts.existingCompaniesUpdated}, Failed: ${counts.persistenceFailures})`,
      });
    } catch (logErr) {
      console.warn("[executeBulkRegistration] Failed to persist import history log:", logErr);
    }

    if (completedIdempotencyCache.size >= IDEMPOTENCY_CACHE_MAX) {
      const oldestKey = completedIdempotencyCache.keys().next().value;
      if (oldestKey) completedIdempotencyCache.delete(oldestKey);
    }
    completedIdempotencyCache.set(idempotencyKey, result);

    return result;
  } finally {
    inFlightIdempotencyKeys.delete(idempotencyKey);
  }
}

/**
 * Retrieves recent Brand Marketing Excel Bulk Import history from staff_audit_logs.
 */
export async function listBulkImportHistory(
  supabase: SupabaseClient,
  limit = 25
): Promise<BmBulkImportHistoryItem[]> {
  const { data, error } = await supabase
    .from("staff_audit_logs")
    .select("id, actor_id, new_values, created_at")
    .eq("action_type", BM_BULK_AUDIT_ACTION_TYPE)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error || !data) {
    return [];
  }

  return data
    .filter((row: any) => row.new_values?.importId)
    .map((row: any) => ({
      importId: row.new_values.importId,
      idempotencyKey: row.new_values.idempotencyKey || "",
      fileName: row.new_values.fileName || "Unknown.xlsx",
      importedBy: row.new_values.importedBy || "",
      importedByName: row.new_values.importedByName || row.new_values.importedBy || "Admin",
      importedAt: row.new_values.importedAt || row.created_at,
      status: row.new_values.status || "COMPLETED",
      counts: row.new_values.counts || {
        uploadedCompanies: 0,
        newCompaniesCreated: 0,
        existingCompaniesUpdated: 0,
        newContactsAdded: 0,
        newBrandsAdded: 0,
        duplicatesSkipped: 0,
        excludedRows: 0,
        validationErrors: 0,
        persistenceFailures: 0,
        finalSuccessfulCompanies: 0,
      },
    }));
}
