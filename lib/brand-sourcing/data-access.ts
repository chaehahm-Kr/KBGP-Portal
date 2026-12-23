import { createClient, SupabaseClient } from "@supabase/supabase-js";
import {
  NormalizedCompanyDraft,
  SourcingEvaluationInput,
  DuplicateMatchResult,
  DuplicateMatchItem,
  DuplicateCheckCriteria,
  AdminDuplicateExceptionInput,
  LinkSourceResult,
  DuplicateAuditReport,
  SaveSourcingOptions,
  SourceConflictInfo,
} from "./types";
import {
  normalizeSourceUrl,
  extractExhibitorIdentifier,
  normalizeKoreanCompanyName,
  normalizeEnglishCompanyName,
  normalizeBrandName,
  normalizeWebsiteDomain,
  areCompanyNamesSimilar,
} from "./duplicate-detector";
import {
  planPrimaryContactUpdate,
  planWebsiteDiff,
  validateBusinessRegistrationNumber,
  type UpdateSourcingCompanyOverviewInput,
} from "./candidate-overview-edit";

export type {
  SourcingEvaluationInput,
  DuplicateMatchResult,
  DuplicateMatchItem,
  DuplicateCheckCriteria,
  AdminDuplicateExceptionInput,
  LinkSourceResult,
  DuplicateAuditReport,
};

export interface SourcingListParams {
  search?: string;
  grade?: string;
  category?: string;
  primaryCategories?: string[];
  status?: string;
  businessTypes?: string[];
  businessTypeMatchMode?: "ANY" | "ALL";
  assignedTo?: string;
  marketingConsentStatus?: string;
  emailStatus?: string;
  limit?: number;
  offset?: number;
  sortBy?: "company_name" | "brand_name" | "grade" | "category" | "email" | "consent" | "created_at" | null;
  sortOrder?: "asc" | "desc" | null;
}

/**
 * Resolves the Supabase client to use.
 * In production/staging runtime, server actions pass their authorized client.
 * In isolated QA / unit tests, resolves QA service client safely via environment variables.
 */
export function getClient(client?: SupabaseClient): SupabaseClient {
  if (client) return client;

  // 1. Check QA configuration if QA is active
  if (process.env.ENABLE_QA_ENVIRONMENT === "true" && process.env.QA_SUPABASE_URL) {
    const qaKey =
      process.env.QA_SUPABASE_SERVICE_ROLE_KEY ||
      process.env.QA_SUPABASE_ANON_KEY ||
      process.env.QA_SUPABASE_SECRET_KEY;
    if (qaKey) {
      return createClient(process.env.QA_SUPABASE_URL, qaKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    }
  }

  // 2. Production / Preview runtime credentials
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || "";
  const key =
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    "";

  return createClient(url, key);
}

/**
 * Checks for potential duplicate candidates across existing sourcing records
 * and authoritative registered partner companies.
 */
export async function findDuplicateCandidates(
  criteria: DuplicateCheckCriteria,
  customClient?: SupabaseClient
): Promise<DuplicateMatchResult> {
  const supabase = getClient(customClient);
  const matches: DuplicateMatchItem[] = [];

  const rawSourceUrl = criteria.sourceUrl || criteria.canonicalSourceUrl || "";
  const canonicalUrl = rawSourceUrl ? normalizeSourceUrl(rawSourceUrl) : "";
  const exhibitorId = criteria.sourceIdentifier || (rawSourceUrl ? extractExhibitorIdentifier(rawSourceUrl) : null);

  const normKr = criteria.companyNameKr ? normalizeKoreanCompanyName(criteria.companyNameKr) : "";
  const normEn = criteria.companyNameEn ? normalizeEnglishCompanyName(criteria.companyNameEn) : "";


  // -------------------------------------------------------------
  // CRITERIA 0. BUSINESS REGISTRATION NUMBER (PRIMARY MATCHING KEY)
  // Korean 10-digit tax registration number is globally authoritative for legal entities.
  // -------------------------------------------------------------
  const rawBrn = criteria.businessRegistrationNumber ? criteria.businessRegistrationNumber.replace(/\D/g, "") : "";
  if (rawBrn && rawBrn.length === 10) {
    const { data: brnMatches } = await supabase
      .from("sourcing_companies")
      .select("id, company_name_kr, company_name_en, business_registration_number, status, grade, updated_at, primary_product_categories, primary_categories_confirmed")
      .not("business_registration_number", "is", null)
      .limit(300);

    if (brnMatches) {
      for (const c of brnMatches) {
        const exBrn = c.business_registration_number ? c.business_registration_number.replace(/\D/g, "") : "";
        if (exBrn && exBrn === rawBrn) {
          if (!matches.some((m) => m.entityId === c.id && m.matchedField === "사업자등록번호")) {
            matches.push({
              matchType: "BUSINESS_REGISTRATION_NUMBER",
              severity: "STRONG",
              matchedField: "사업자등록번호",
              matchedValue: c.business_registration_number || rawBrn,
              entityType: "SOURCING_CANDIDATE",
              entityId: c.id,
              entityName: c.company_name_kr,
              entityNameEn: c.company_name_en,
              reason: `기존 등록 사업자등록번호 일치 (${c.business_registration_number})`,
              status: c.status,
              grade: c.grade,
              lastActivityDate: c.updated_at,
              primaryProductCategories: c.primary_product_categories,
              primaryCategoriesConfirmed: c.primary_categories_confirmed,
            });
          }
        }
      }
    }
  }

  // -------------------------------------------------------------
  // CRITERIA 1. COMPANY NAME (Korean OR English Normalized Exact Match)
  // -------------------------------------------------------------
  if (normKr) {
    const { data: compMatches } = await supabase
      .from("sourcing_companies")
      .select("id, company_name_kr, company_name_en, normalized_name_kr, status, grade, updated_at, primary_product_categories, primary_categories_confirmed")
      .limit(300);

    if (compMatches) {
      for (const c of compMatches) {
        const existingNorm = c.normalized_name_kr || normalizeKoreanCompanyName(c.company_name_kr);
        if (existingNorm && existingNorm === normKr) {
          if (!matches.some((m) => m.entityId === c.id && m.matchedField === "회사명")) {
            matches.push({
              matchType: "COMPANY_NAME_KR",
              severity: "POSSIBLE",
              matchedField: "회사명",
              matchedValue: c.company_name_kr,
              entityType: "SOURCING_CANDIDATE",
              entityId: c.id,
              entityName: c.company_name_kr,
              entityNameEn: c.company_name_en,
              reason: `기존 등록 회사명 일치 (${c.company_name_kr})`,
              status: c.status,
              grade: c.grade,
              lastActivityDate: c.updated_at,
              primaryProductCategories: c.primary_product_categories,
              primaryCategoriesConfirmed: c.primary_categories_confirmed,
            });
          }
        }
      }
    }

    // Check core companies table for existing registered partners
    const { data: partnerNameMatches } = await supabase
      .from("companies")
      .select("id, name")
      .ilike("name", `%${(criteria.companyNameKr || "").trim()}%`)
      .limit(10);

    if (partnerNameMatches) {
      for (const pm of partnerNameMatches) {
        const pNorm = normalizeKoreanCompanyName(pm.name);
        if (pNorm === normKr) {
          if (!matches.some((m) => m.entityId === pm.id && m.matchedField === "회사명")) {
            matches.push({
              matchType: "COMPANY_NAME_KR",
              severity: "POSSIBLE",
              matchedField: "회사명",
              matchedValue: pm.name,
              entityType: "PARTNER_COMPANY",
              entityId: pm.id,
              entityName: pm.name,
              reason: `기존 파트너사 등록 회사명 일치 (${pm.name})`,
            });
          }
        }
      }
    }
  }

  if (normEn) {
    const { data: compEnMatches } = await supabase
      .from("sourcing_companies")
      .select("id, company_name_kr, company_name_en, normalized_name_en, status, grade, updated_at")
      .not("company_name_en", "is", null)
      .limit(300);

    if (compEnMatches) {
      for (const c of compEnMatches) {
        if (!c.company_name_en) continue;
        const existingNormEn = c.normalized_name_en || normalizeEnglishCompanyName(c.company_name_en);
        if (existingNormEn && existingNormEn === normEn) {
          if (!matches.some((m) => m.entityId === c.id && m.matchedField === "회사명")) {
            matches.push({
              matchType: "COMPANY_NAME_EN",
              severity: "POSSIBLE",
              matchedField: "회사명",
              matchedValue: c.company_name_en,
              entityType: "SOURCING_CANDIDATE",
              entityId: c.id,
              entityName: c.company_name_kr,
              entityNameEn: c.company_name_en,
              reason: `기존 등록 영문 회사명 일치 (${c.company_name_en})`,
              status: c.status,
              grade: c.grade,
              lastActivityDate: c.updated_at,
            });
          }
        }
      }
    }
  }

  // -------------------------------------------------------------
  // CRITERIA 2. BRAND NAME (Normalized Brand Name Exact Match)
  // -------------------------------------------------------------
  if (criteria.brands && criteria.brands.length > 0) {
    for (const b of criteria.brands) {
      const draftBrandKr = b.nameKr ? normalizeBrandName(b.nameKr) : "";
      const draftBrandEn = b.nameEn ? normalizeBrandName(b.nameEn) : "";

      if (!draftBrandKr && !draftBrandEn) continue;

      const { data: brandMatches } = await supabase
        .from("sourcing_brands")
        .select("company_id, brand_name_kr, brand_name_en, sourcing_companies(id, company_name_kr, company_name_en, status, grade, updated_at)")
        .limit(300);

      if (brandMatches) {
        for (const bm of brandMatches) {
          const comp = bm.sourcing_companies as any;
          if (!comp) continue;

          const exBrandKr = bm.brand_name_kr ? normalizeBrandName(bm.brand_name_kr) : "";
          const exBrandEn = bm.brand_name_en ? normalizeBrandName(bm.brand_name_en) : "";

          const isKrMatch = draftBrandKr && exBrandKr && draftBrandKr === exBrandKr;
          const isEnMatch = draftBrandEn && exBrandEn && draftBrandEn === exBrandEn;

          if (isKrMatch || isEnMatch) {
            const matchedBrandVal = isKrMatch ? bm.brand_name_kr : bm.brand_name_en;
            if (!matches.some((m) => m.entityId === bm.company_id && m.matchedField === "브랜드명" && m.matchedValue === matchedBrandVal)) {
              matches.push({
                matchType: "BRAND_NAME",
                severity: "POSSIBLE",
                matchedField: "브랜드명",
                matchedValue: matchedBrandVal || "",
                entityType: "SOURCING_CANDIDATE",
                entityId: bm.company_id,
                entityName: comp.company_name_kr,
                entityNameEn: comp.company_name_en,
                reason: `기존 등록 브랜드명 일치 (${matchedBrandVal})`,
                status: comp.status,
                grade: comp.grade,
                lastActivityDate: comp.updated_at,
              });
            }
          }
        }
      }
    }
  }

  // -------------------------------------------------------------
  // CRITERIA 3. CONTACT EMAIL (Case-insensitive trimmed exact match)
  // Ignore blank, invalid and placeholder emails
  // -------------------------------------------------------------
  if (criteria.emails && criteria.emails.length > 0) {
    const validEmails = criteria.emails
      .map((e) => (typeof e === "string" ? e.trim().toLowerCase() : ""))
      .filter((e) => e.length > 3 && e.includes("@") && !["none", "n/a", "null", "undefined"].includes(e));

    for (const cleanEmail of validEmails) {
      const { data: contactMatches } = await supabase
        .from("sourcing_contacts")
        .select("company_id, email, sourcing_companies(id, company_name_kr, company_name_en, status, grade, updated_at)")
        .ilike("email", cleanEmail)
        .limit(10);

      if (contactMatches) {
        for (const cm of contactMatches) {
          const comp = cm.sourcing_companies as any;
          if (!comp) continue;
          if (!matches.some((m) => m.entityId === cm.company_id && m.matchedField === "담당자 이메일" && m.matchedValue === cleanEmail)) {
            matches.push({
              matchType: "EMAIL",
              severity: "POSSIBLE",
              matchedField: "담당자 이메일",
              matchedValue: cleanEmail,
              entityType: "SOURCING_CANDIDATE",
              entityId: cm.company_id,
              entityName: comp.company_name_kr,
              entityNameEn: comp.company_name_en,
              reason: `기존 등록 담당자 이메일 일치 (${cleanEmail})`,
              status: comp.status,
              grade: comp.grade,
              lastActivityDate: comp.updated_at,
            });
          }
        }
      }
    }
  }


  // -------------------------------------------------------------
  // CRITERIA 4. COMPANY TELEPHONE & CONTACT PHONE
  // -------------------------------------------------------------
  const cleanPhoneDigits = criteria.phone ? criteria.phone.replace(/\D/g, "") : "";
  if (cleanPhoneDigits && cleanPhoneDigits.length >= 8) {
    const { data: phoneMatches } = await supabase
      .from("sourcing_companies")
      .select("id, company_name_kr, company_name_en, company_phone, status, grade, updated_at")
      .not("company_phone", "is", null)
      .limit(300);

    if (phoneMatches) {
      for (const c of phoneMatches) {
        const exPhoneDigits = c.company_phone ? c.company_phone.replace(/\D/g, "") : "";
        if (exPhoneDigits && exPhoneDigits === cleanPhoneDigits) {
          if (!matches.some((m) => m.entityId === c.id && m.matchedField === "전화번호")) {
            matches.push({
              matchType: "PHONE",
              severity: "POSSIBLE",
              matchedField: "전화번호",
              matchedValue: c.company_phone,
              entityType: "SOURCING_CANDIDATE",
              entityId: c.id,
              entityName: c.company_name_kr,
              entityNameEn: c.company_name_en,
              reason: `기존 등록 대표/고객센터 전화번호 일치 (${c.company_phone})`,
              status: c.status,
              grade: c.grade,
              lastActivityDate: c.updated_at,
            });
          }
        }
      }
    }
  }

  // -------------------------------------------------------------
  // CRITERIA 5. STORE URL / WEBSITE DOMAIN MATCH
  // -------------------------------------------------------------
  if (rawSourceUrl && (rawSourceUrl.includes("smartstore.naver.com") || rawSourceUrl.includes("brand.naver.com"))) {
    const cleanStoreUrl = rawSourceUrl.split("?")[0].replace(/\/+$/, "");
    const { data: urlMatches } = await supabase
      .from("sourcing_sources")
      .select("company_id, source_url, sourcing_companies(id, company_name_kr, company_name_en, status, grade, updated_at)")
      .ilike("source_url", `%${cleanStoreUrl}%`)
      .limit(10);

    if (urlMatches) {
      for (const um of urlMatches) {
        const comp = um.sourcing_companies as any;
        if (!comp) continue;
        if (!matches.some((m) => m.entityId === um.company_id && m.matchedField === "스토어/웹사이트 URL")) {
          matches.push({
            matchType: "SOURCE_URL",
            severity: "STRONG",
            matchedField: "스토어/웹사이트 URL",
            matchedValue: um.source_url,
            entityType: "SOURCING_CANDIDATE",
            entityId: um.company_id,
            entityName: comp.company_name_kr,
            entityNameEn: comp.company_name_en,
            reason: `기존 등록 네이버 스토어 URL 일치 (${um.source_url})`,
            status: comp.status,
            grade: comp.grade,
            lastActivityDate: comp.updated_at,
          });
        }
      }
    }
  }

  // -------------------------------------------------------------
  // SOURCE URL COLLISION (Handled independently as data-integrity check)
  // NOT a company duplicate match!
  // -------------------------------------------------------------
  let sourceConflict: SourceConflictInfo | null = null;
  if (canonicalUrl || exhibitorId) {
    let query = supabase
      .from("sourcing_sources")
      .select("company_id, source_url, canonical_source_url, source_identifier, sourcing_companies(id, company_name_kr, company_name_en)");

    if (canonicalUrl && exhibitorId) {
      query = query.or(`canonical_source_url.eq.${canonicalUrl},source_identifier.eq.${exhibitorId}`);
    } else if (canonicalUrl) {
      query = query.or(`canonical_source_url.eq.${canonicalUrl},source_url.ilike.%${canonicalUrl.replace(/^https?:\/\//, "")}%`);
    } else if (exhibitorId) {
      query = query.eq("source_identifier", exhibitorId);
    }

    const { data: sourceMatches } = await query.limit(1);
    if (sourceMatches && sourceMatches.length > 0) {
      const sm = sourceMatches[0];
      const comp = sm.sourcing_companies as any;
      sourceConflict = {
        hasConflict: true,
        existingCompanyId: sm.company_id,
        existingCompanyName: comp?.company_name_kr || "기존 등록 회사",
        sourceUrl: sm.source_url,
        canonicalSourceUrl: sm.canonical_source_url || canonicalUrl,
        reason: "동일한 전시회/소스 URL이 이미 기존 회사에 등록되어 있습니다.",
      };
    }
  }

  // Enrich matched candidate records with counts
  for (const m of matches) {
    if (m.entityType === "SOURCING_CANDIDATE") {
      const [contactsRes, brandsRes] = await Promise.all([
        supabase.from("sourcing_contacts").select("id", { count: "exact", head: true }).eq("company_id", m.entityId),
        supabase.from("sourcing_brands").select("id", { count: "exact", head: true }).eq("company_id", m.entityId),
      ]);
      m.contactsCount = contactsRes.count || 0;
      m.brandsCount = brandsRes.count || 0;
    }
  }

  return {
    isDuplicate: matches.length > 0,
    hasStrongDuplicate: matches.some((m) => m.severity === "STRONG"),
    hasPossibleDuplicate: matches.length > 0,
    isExistingPartner: matches.some((m) => m.entityType === "PARTNER_COMPANY"),
    matches,
    sourceConflict,
  };
}

/**
 * Saves a NormalizedCompanyDraft into dedicated sourcing tables with
 * server-side duplicate detection, non-blocking admin confirmation auditing,
 * and safe source collision handling without violating unique constraints.
 */
export async function saveSourcingDraft(
  draft: NormalizedCompanyDraft,
  evaluation?: SourcingEvaluationInput,
  options?: SaveSourcingOptions,
  customClient?: SupabaseClient
): Promise<{ success: boolean; companyId: string }> {
  const supabase = getClient(customClient);

  const isManual = draft.source?.provider === "MANUAL" || !draft.source?.sourceUrl?.trim();
  const canonicalSourceUrl = isManual ? null : normalizeSourceUrl(draft.source.sourceUrl);
  const normalizedNameKr = normalizeKoreanCompanyName(draft.company.nameKr);
  const normalizedNameEn = draft.company.nameEn ? normalizeEnglishCompanyName(draft.company.nameEn) : null;

  // 1. Source URL Collision Check (Data Integrity Check) - Skipped for manual entries
  let hasSourceConflict = false;
  let conflictingSourceCompanyId: string | null = null;
  let conflictingSourceCompanyName: string | null = null;

  const sourceIdentifier = draft.source?.sourceIdentifier?.trim() || null;

  if (!isManual && (canonicalSourceUrl || sourceIdentifier)) {
    let query = supabase
      .from("sourcing_sources")
      .select("company_id, source_url, canonical_source_url, source_identifier, sourcing_companies(id, company_name_kr)");

    if (canonicalSourceUrl && sourceIdentifier) {
      query = query.or(`canonical_source_url.eq.${canonicalSourceUrl},source_identifier.eq.${sourceIdentifier}`);
    } else if (canonicalSourceUrl) {
      query = query.eq("canonical_source_url", canonicalSourceUrl);
    } else if (sourceIdentifier) {
      query = query.eq("source_identifier", sourceIdentifier);
    }

    const { data: existingSources } = await query.limit(1);

    if (existingSources && existingSources.length > 0) {
      hasSourceConflict = true;
      conflictingSourceCompanyId = existingSources[0].company_id;
      conflictingSourceCompanyName = (existingSources[0].sourcing_companies as any)?.company_name_kr || "기존 회사";
    }
  }

  // 2. Company Duplicate Pre-Save Guard (Strict 3 criteria: Name, Brand, Email)
  // If not explicitly confirmed and duplicate exists, block and require confirmation.
  if (!options?.allowDuplicateConfirmed && !options?.exception) {
    const dupCheck = await findDuplicateCandidates(
      {
        companyNameKr: draft.company.nameKr,
        companyNameEn: draft.company.nameEn,
        businessRegistrationNumber: draft.company.businessRegistrationNumber,
        phone: draft.company.companyPhone || draft.company.telephone,
        sourceUrl: draft.source?.sourceUrl,
        brands: draft.brands.map((b) => ({ nameKr: b.nameKr, nameEn: b.nameEn })),
        emails: draft.contacts.map((c) => c.email),
      },
      supabase
    );

    if (dupCheck.isDuplicate) {
      const matchedNames = Array.from(new Set(dupCheck.matches.map((m) => m.entityName))).join(", ");
      const matchedFields = Array.from(new Set(dupCheck.matches.map((m) => m.matchedField || "일치 정보"))).join(", ");
      throw new Error(
        `[DUPLICATE_COMPANY_CONFIRMATION_REQUIRED] 중복 가능성이 있는 회사입니다. (일치 회사: "${matchedNames}", 일치 항목: ${matchedFields}). 신규 회사로 등록하려면 확인을 진행해 주세요.`
      );
    }
  }

  // 3. Prepare notes and disputed source metadata if source URL collision occurred
  const baseNotes = evaluation?.internalNotes || draft.company.descriptionKr || "";
  const sourceCollisionNote = hasSourceConflict
    ? `\n\n[SOURCE_URL_COLLISION]: 전시회 소스 URL/식별자(${canonicalSourceUrl || sourceIdentifier})가 기존 회사 "${conflictingSourceCompanyName}"(ID: ${conflictingSourceCompanyId})에 이미 등록되어 있어, 독립된 신규 법인으로 등록하고 소스 원천은 unlinked reference로 안전하게 보존되었습니다.`
    : "";
  const combinedInternalNotes = (baseNotes + sourceCollisionNote).trim() || null;

  // 4. Insert Sourcing Company Master
  let { data: company, error: companyErr } = await supabase
    .from("sourcing_companies")
    .insert({
      company_name_kr: draft.company.nameKr,
      company_name_en: draft.company.nameEn,
      normalized_name_kr: normalizedNameKr,
      normalized_name_en: normalizedNameEn,
      description_kr: draft.company.descriptionKr,
      description_en: draft.company.descriptionEn,
      business_types: evaluation?.businessTypes || draft.company.businessTypes || [],
      business_type_evidence: evaluation?.businessTypeEvidence || draft.company.businessTypeEvidence || [],
      primary_product_categories: evaluation?.primaryProductCategories || draft.company.primaryProductCategories || [],
      primary_categories_confirmed: evaluation?.primaryCategoriesConfirmed ?? draft.company.primaryCategoriesConfirmed ?? false,
      representative_name: draft.company.representativeName,
      business_registration_number: draft.company.businessRegistrationNumber,
      address_line1: draft.company.address?.line1,
      address_line2: draft.company.address?.line2,
      address_city: draft.company.address?.city,
      address_state_province: draft.company.address?.stateProvince,
      address_postcode: draft.company.address?.postcode,
      address_country: draft.company.address?.country || "한국",
      address_country_code: draft.company.address?.countryCode || "KR",
      address_formatted_kr: draft.company.address?.formattedKr,
      address_formatted_en: draft.company.address?.formattedEn,
      company_phone: (draft.company.companyPhone || draft.company.telephone || "").trim() || null,
      grade: evaluation?.grade || "UNRATED",
      status: evaluation?.status || "DRAFT",
      assigned_to: evaluation?.assignedTo || null,
      internal_notes: combinedInternalNotes,
      marketing_consent_status: evaluation?.marketingConsentStatus || "UNCONFIRMED",
      raw_payload_snapshot: {
        ...(draft.source?.rawPayloadSnapshot || {}),
        categories: draft.categories || [],
        companyProducts: draft.companyProducts || [],
        documents: evaluation?.documents || draft.companyDocuments || [],
        companyTypeOtherExplanation: evaluation?.companyTypeOtherExplanation || null,
        disputedSource: hasSourceConflict
          ? {
              provider: draft.source.provider,
              sourceUrl: draft.source.sourceUrl,
              canonicalSourceUrl: canonicalSourceUrl,
              sourceIdentifier: draft.source.sourceIdentifier,
              eventEditionId: draft.source.eventEditionId,
              standLocation: draft.source.standLocation,
              conflictingCompanyId: conflictingSourceCompanyId,
              conflictingCompanyName: conflictingSourceCompanyName,
              notedAt: new Date().toISOString(),
            }
          : null,
      },
      audit_summary: draft.audit,
    })
    .select("id")
    .single();

  if (companyErr && companyErr.message?.includes("company_phone")) {
    const { data: retryComp, error: retryErr } = await supabase
      .from("sourcing_companies")
      .insert({
        company_name_kr: draft.company.nameKr,
        company_name_en: draft.company.nameEn,
        description_kr: draft.company.descriptionKr,
        description_en: draft.company.descriptionEn,
        business_types: evaluation?.businessTypes || draft.company.businessTypes || [],
        business_type_evidence: evaluation?.businessTypeEvidence || draft.company.businessTypeEvidence,
        primary_product_categories: evaluation?.primaryProductCategories || draft.company.primaryProductCategories || [],
        primary_categories_confirmed: evaluation?.primaryCategoriesConfirmed ?? draft.company.primaryCategoriesConfirmed ?? false,
        representative_name: draft.company.representativeName,
        business_registration_number: draft.company.businessRegistrationNumber,
        address_line1: draft.company.address?.line1,
        address_line2: draft.company.address?.line2,
        address_city: draft.company.address?.city,
        address_state_province: draft.company.address?.stateProvince,
        address_postcode: draft.company.address?.postcode,
        address_country: draft.company.address?.country || "한국",
        address_country_code: draft.company.address?.countryCode || "KR",
        address_formatted_kr: draft.company.address?.formattedKr,
        address_formatted_en: draft.company.address?.formattedEn,
        grade: evaluation?.grade || "UNRATED",
        status: evaluation?.status || "DRAFT",
        assigned_to: evaluation?.assignedTo || null,
        internal_notes: combinedInternalNotes,
        marketing_consent_status: evaluation?.marketingConsentStatus || "UNCONFIRMED",
        raw_payload_snapshot: {
          ...(draft.source?.rawPayloadSnapshot || {}),
          categories: draft.categories || [],
          companyProducts: draft.companyProducts || [],
          documents: evaluation?.documents || draft.companyDocuments || [],
          companyTypeOtherExplanation: evaluation?.companyTypeOtherExplanation || null,
          disputedSource: hasSourceConflict
            ? {
                provider: draft.source.provider,
                sourceUrl: draft.source.sourceUrl,
                canonicalSourceUrl: canonicalSourceUrl,
                sourceIdentifier: draft.source.sourceIdentifier,
                eventEditionId: draft.source.eventEditionId,
                standLocation: draft.source.standLocation,
                conflictingCompanyId: conflictingSourceCompanyId,
                conflictingCompanyName: conflictingSourceCompanyName,
                notedAt: new Date().toISOString(),
              }
            : null,
        },
        audit_summary: draft.audit,
      })
      .select("id")
      .single();
    company = retryComp;
    companyErr = retryErr;
  }

  if (companyErr || !company) {
    throw new Error(`Failed to insert sourcing company: ${companyErr?.message || "Unknown error"}`);
  }

  const companyId = company.id;

  // 5. Record Admin Duplicate Exception Audit
  const matchedCompId = options?.matchedCompanyIds?.[0] || options?.exception?.matchedCompanyId;
  if ((options?.allowDuplicateConfirmed || options?.exception) && matchedCompId) {
    let matchedRule: "SAME_NAME_KR" | "SAME_NAME_EN" | "SAME_DOMAIN" | "SIMILAR_NAME" | "OTHER" = "OTHER";
    if (options?.exception?.matchedRule) {
      matchedRule = options.exception.matchedRule;
    } else if (options?.matchedFields?.includes("회사명")) {
      matchedRule = normalizedNameKr ? "SAME_NAME_KR" : "SAME_NAME_EN";
    }

    const excReason =
      options?.exception?.reason ||
      `Admin confirmed duplicate registration despite matching fields: ${(options?.matchedFields || ["확인 완료"]).join(", ")}`;

    const { error: excErr } = await supabase
      .from("sourcing_duplicate_exceptions")
      .insert({
        company_id: companyId,
        matched_company_id: matchedCompId,
        matched_rule: matchedRule,
        reason: excReason,
        evidence: {
          matchedCompanyIds: options?.matchedCompanyIds || [matchedCompId],
          matchedFields: options?.matchedFields || [],
          ...(options?.exception?.evidence || {}),
        },
        approved_by: options?.adminUserId || null,
      });

    if (excErr) {
      if (excErr.code === "23503" && excErr.message.includes("approved_by")) {
        const { error: retryErr } = await supabase
          .from("sourcing_duplicate_exceptions")
          .insert({
            company_id: companyId,
            matched_company_id: matchedCompId,
            matched_rule: matchedRule,
            reason: excReason,
            evidence: {
              matchedCompanyIds: options?.matchedCompanyIds || [matchedCompId],
              matchedFields: options?.matchedFields || [],
              ...(options?.exception?.evidence || {}),
            },
            approved_by: null,
          });
        if (retryErr) {
          console.warn("Failed to insert duplicate exception record after null approved_by fallback:", retryErr.message);
        }
      } else {
        console.warn("Failed to insert duplicate exception record:", excErr.message);
      }
    }
  }

  // 6. Insert Brands
  if (draft.brands && draft.brands.length > 0) {
    const brandRows = draft.brands.map((b, idx) => ({
      company_id: companyId,
      brand_name_kr: b.nameKr,
      brand_name_en: b.nameEn,
      description: b.description,
      categories: b.categories?.length > 0 ? b.categories : (draft.categories || []),
      key_products: b.keyProducts || [],
      source: b.source,
      display_order: idx,
    }));

    const { error: brandErr } = await supabase.from("sourcing_brands").insert(brandRows);
    if (brandErr) {
      console.warn("Failed to insert sourcing brands:", brandErr.message);
    }
  }

  // 7. Insert Contacts
  if (draft.contacts && draft.contacts.length > 0) {
    const contactRows = draft.contacts.map((c, idx) => ({
      company_id: companyId,
      name: c.name,
      department: c.department,
      job_title: c.jobTitle,
      email: c.email,
      phone: c.phone,
      is_primary: c.isPrimary,
      source: c.source,
      source_url: c.sourceUrl,
      display_order: idx,
    }));

    const { error: contactErr } = await supabase.from("sourcing_contacts").insert(contactRows);
    if (contactErr) {
      console.warn("Failed to insert sourcing contacts:", contactErr.message);
    }
  }

  // 8. Insert Websites
  if (draft.websites && draft.websites.length > 0) {
    const websiteRows = draft.websites.map((w, idx) => ({
      company_id: companyId,
      url: w.url,
      label: w.label,
      is_primary: idx === 0,
      source: w.source,
    }));

    const { error: webErr } = await supabase.from("sourcing_websites").insert(websiteRows);
    if (webErr) {
      console.warn("Failed to insert sourcing websites:", webErr.message);
    }
  }

  // 9. Insert Source Provenance (ONLY if no conflict on canonical source URL)
  // If source conflict exists, provenance is safely recorded in raw_payload_snapshot.disputedSource
  // and internal_notes without violating uq_sourcing_sources_canonical_url.
  // 9. Insert Source Provenance (ONLY if sourceUrl is provided and no conflict)
  // If Manual Entry or no exhibition source URL, skip sourcing_sources insertion safely.
  if (!isManual && !hasSourceConflict && draft.source?.sourceUrl?.trim()) {
    let providerToInsert = draft.source.provider;
    let rawPayload = draft.source.rawPayloadSnapshot || null;

    let { error: sourceErr } = await supabase.from("sourcing_sources").insert({
      company_id: companyId,
      provider: providerToInsert,
      source_url: draft.source.sourceUrl,
      canonical_source_url: canonicalSourceUrl,
      source_identifier: draft.source.sourceIdentifier,
      event_edition_id: draft.source.eventEditionId,
      stand_location: draft.source.standLocation,
      raw_payload: rawPayload,
      collected_at: draft.source.collectedAt,
    });

    if (sourceErr && (sourceErr.code === "23514" || sourceErr.message.includes("sourcing_sources_provider_check"))) {
      console.warn("sourcing_sources_provider_check fallback triggered, inserting provider: 'OTHER'");
      const fallbackPayload = {
        ...(typeof rawPayload === "object" && rawPayload !== null ? rawPayload : {}),
        originalProvider: draft.source.provider,
        specificProvider: "NAVER_SMARTSTORE",
      };
      const retryRes = await supabase.from("sourcing_sources").insert({
        company_id: companyId,
        provider: "OTHER",
        source_url: draft.source.sourceUrl,
        canonical_source_url: canonicalSourceUrl,
        source_identifier: draft.source.sourceIdentifier,
        event_edition_id: draft.source.eventEditionId,
        stand_location: draft.source.standLocation,
        raw_payload: fallbackPayload,
        collected_at: draft.source.collectedAt,
      });
      sourceErr = retryRes.error;
    }

    if (sourceErr) {
      await supabase.from("sourcing_companies").delete().eq("id", companyId);
      if (sourceErr.code === "23505" || sourceErr.message.includes("unique")) {
        throw new Error(
          `[DUPLICATE_SOURCE_URL] 이미 등록된 동일한 소스 URL 또는 식별자가 존재합니다. (${sourceErr.message})`
        );
      }
      throw new Error(`Failed to insert sourcing source provenance: ${sourceErr.message}`);
    }
  }

  return { success: true, companyId };
}

export async function linkSourcingSource(
  input: {
    targetCompanyId: string;
    draft: NormalizedCompanyDraft;
    overrideReason?: string;
    adminUserId?: string | null;
    adminUserEmail?: string | null;
  },
  customClient?: SupabaseClient
): Promise<LinkSourceResult> {
  const supabase = getClient(customClient);
  const { targetCompanyId, draft, overrideReason, adminUserId, adminUserEmail } = input;

  // 1. Fetch existing company to verify existence and preserve verified fields
  const { data: existingCompany, error: compErr } = await supabase
    .from("sourcing_companies")
    .select(`
      id, company_name_kr, company_name_en, status, grade, internal_notes,
      sourcing_sources(id, canonical_source_url, source_identifier),
      sourcing_contacts(id, email),
      sourcing_websites(id, url),
      sourcing_brands(id, brand_name_kr)
    `)
    .eq("id", targetCompanyId)
    .single();

  if (compErr || !existingCompany) {
    throw new Error(`Target company not found: ${targetCompanyId}`);
  }

  const canonicalUrl = normalizeSourceUrl(draft.source.sourceUrl);

  // 2. Insert new source into sourcing_sources
  const alreadyHasSource = (existingCompany.sourcing_sources || []).some(
    (s: any) =>
      (canonicalUrl && s.canonical_source_url === canonicalUrl) ||
      (draft.source.sourceIdentifier && s.source_identifier === draft.source.sourceIdentifier)
  );

  let sourcesAdded = 0;
  if (!alreadyHasSource) {
    let providerToInsert = draft.source.provider;
    let rawPayload = draft.source.rawPayloadSnapshot || null;

    let { error: srcErr } = await supabase.from("sourcing_sources").insert({
      company_id: targetCompanyId,
      provider: providerToInsert,
      source_url: draft.source.sourceUrl,
      canonical_source_url: canonicalUrl,
      source_identifier: draft.source.sourceIdentifier,
      event_edition_id: draft.source.eventEditionId,
      stand_location: draft.source.standLocation,
      raw_payload: rawPayload,
      collected_at: draft.source.collectedAt,
    });

    if (srcErr && (srcErr.code === "23514" || srcErr.message.includes("sourcing_sources_provider_check"))) {
      console.warn("linkSourcingSource fallback triggered, inserting provider: 'OTHER'");
      const fallbackPayload = {
        ...(typeof rawPayload === "object" && rawPayload !== null ? rawPayload : {}),
        originalProvider: draft.source.provider,
        specificProvider: "NAVER_SMARTSTORE",
      };
      const retryRes = await supabase.from("sourcing_sources").insert({
        company_id: targetCompanyId,
        provider: "OTHER",
        source_url: draft.source.sourceUrl,
        canonical_source_url: canonicalUrl,
        source_identifier: draft.source.sourceIdentifier,
        event_edition_id: draft.source.eventEditionId,
        stand_location: draft.source.standLocation,
        raw_payload: fallbackPayload,
        collected_at: draft.source.collectedAt,
      });
      srcErr = retryRes.error;
    }
    if (srcErr) {
      console.warn("Failed to link sourcing source:", srcErr.message);
    } else {
      sourcesAdded++;
    }
  }

  // 3. Additive contacts (deduplicate by lowercase email)
  const existingEmails = new Set(
    (existingCompany.sourcing_contacts || []).map((c: any) => c.email.toLowerCase().trim())
  );
  let contactsAdded = 0;
  for (const c of draft.contacts || []) {
    const cleanEmail = c.email?.toLowerCase().trim();
    if (cleanEmail && !existingEmails.has(cleanEmail)) {
      const { error: cErr } = await supabase.from("sourcing_contacts").insert({
        company_id: targetCompanyId,
        name: c.name,
        department: c.department,
        job_title: c.jobTitle,
        email: cleanEmail,
        phone: c.phone,
        is_primary: false, // Never overwrite existing primary contact
        source: c.source,
        source_url: c.sourceUrl,
      });
      if (!cErr) {
        contactsAdded++;
        existingEmails.add(cleanEmail);
      }
    }
  }

  // 4. Additive websites (deduplicate by normalized domain)
  const existingDomains = new Set(
    (existingCompany.sourcing_websites || []).map((w: any) => normalizeWebsiteDomain(w.url))
  );
  let websitesAdded = 0;
  for (const w of draft.websites || []) {
    const normDom = normalizeWebsiteDomain(w.url);
    if (normDom && !existingDomains.has(normDom)) {
      const { error: wErr } = await supabase.from("sourcing_websites").insert({
        company_id: targetCompanyId,
        url: w.url,
        label: w.label,
        is_primary: false, // Never overwrite existing primary website
        source: w.source,
      });
      if (!wErr) {
        websitesAdded++;
        existingDomains.add(normDom);
      }
    }
  }

  // 5. Additive brands (deduplicate by normalized brand name)
  const existingBrandNames = new Set(
    (existingCompany.sourcing_brands || []).map((b: any) => normalizeKoreanCompanyName(b.brand_name_kr))
  );
  let brandsAdded = 0;
  for (const b of draft.brands || []) {
    const normBrand = normalizeKoreanCompanyName(b.nameKr);
    if (normBrand && !existingBrandNames.has(normBrand)) {
      const { error: bErr } = await supabase.from("sourcing_brands").insert({
        company_id: targetCompanyId,
        brand_name_kr: b.nameKr,
        brand_name_en: b.nameEn,
        description: b.description,
        categories: b.categories || [],
        key_products: b.keyProducts || [],
        source: b.source,
      });
      if (!bErr) {
        brandsAdded++;
        existingBrandNames.add(normBrand);
      }
    }
  }

  // 6. Record audit trail in internal_notes without overwriting verified fields
  const linkNote =
    `[SOURCE LINKED - ${new Date().toISOString()} by ${adminUserEmail || adminUserId || "Admin"}]: ` +
    `Linked source ${draft.source.sourceUrl} (${draft.source.provider}). ` +
    `Added: ${sourcesAdded} source(s), ${brandsAdded} brand(s), ${contactsAdded} contact(s), ${websitesAdded} website(s).` +
    (overrideReason ? ` Reason: ${overrideReason}` : "");

  const updatedNotes = existingCompany.internal_notes
    ? `${existingCompany.internal_notes}\n\n${linkNote}`
    : linkNote;

  await supabase
    .from("sourcing_companies")
    .update({
      internal_notes: updatedNotes,
      updated_at: new Date().toISOString(),
    })
    .eq("id", targetCompanyId);

  return {
    success: true,
    companyId: targetCompanyId,
    companyNameKr: existingCompany.company_name_kr,
    sourcesAdded,
    brandsAdded,
    contactsAdded,
    websitesAdded,
    message: `기존 회사 "${existingCompany.company_name_kr}"에 새 소스가 성공적으로 연결되었습니다.`,
  };
}

/**
 * Generates a comprehensive read-only audit report of existing sourcing duplicates.
 * Scans canonical source URLs, normalized company names, and domains across the entire database.
 */
export async function getSourcingDuplicateAuditReport(
  customClient?: SupabaseClient
): Promise<DuplicateAuditReport> {
  const supabase = getClient(customClient);

  // 1. Fetch all companies with related counts
  const { data: companies } = await supabase
    .from("sourcing_companies")
    .select(`
      id, company_name_kr, company_name_en, status, grade, created_at,
      sourcing_sources(id, source_url, canonical_source_url),
      sourcing_contacts(id),
      sourcing_brands(id),
      marketing_campaign_recipients(id),
      sourcing_company_activities(id)
    `);

  // 2. Fetch all sources
  const { data: sources } = await supabase
    .from("sourcing_sources")
    .select("id, company_id, source_url, canonical_source_url, sourcing_companies(id, company_name_kr)");

  // 3. Fetch all websites
  const { data: websites } = await supabase
    .from("sourcing_websites")
    .select("id, company_id, url, sourcing_companies(id, company_name_kr)");

  // Audit A: Duplicate Canonical Source URLs
  const urlMap = new Map<string, Array<{ id: string; name: string }>>();
  for (const s of sources || []) {
    const rawUrl = s.canonical_source_url || normalizeSourceUrl(s.source_url);
    if (rawUrl) {
      const list = urlMap.get(rawUrl) || [];
      const comp = s.sourcing_companies as any;
      list.push({ id: s.company_id, name: comp?.company_name_kr || "Unknown" });
      urlMap.set(rawUrl, list);
    }
  }

  const confirmedDuplicateUrlGroups = Array.from(urlMap.entries())
    .filter(([_, comps]) => comps.length > 1)
    .map(([url, comps]) => ({
      canonicalUrl: url,
      companyIds: comps.map((c) => c.id),
      companyNames: comps.map((c) => c.name),
    }));

  // Audit B: Potential Duplicate Company Name Groups
  const nameMap = new Map<string, Array<any>>();
  for (const c of companies || []) {
    const norm = normalizeKoreanCompanyName(c.company_name_kr);
    if (norm) {
      const list = nameMap.get(norm) || [];
      list.push({
        id: c.id,
        nameKr: c.company_name_kr,
        nameEn: c.company_name_en,
        status: c.status,
        grade: c.grade,
        createdAt: c.created_at,
        sourcesCount: (c.sourcing_sources as any[])?.length || 0,
        contactsCount: (c.sourcing_contacts as any[])?.length || 0,
        brandsCount: (c.sourcing_brands as any[])?.length || 0,
        campaignsCount: (c.marketing_campaign_recipients as any[])?.length || 0,
        activitiesCount: (c.sourcing_company_activities as any[])?.length || 0,
      });
      nameMap.set(norm, list);
    }
  }

  const potentialDuplicateCompanyGroups = Array.from(nameMap.entries())
    .filter(([_, comps]) => comps.length > 1)
    .map(([norm, comps]) => ({
      normalizedName: norm,
      companies: comps,
    }));

  // Audit C: Duplicate Domain Groups
  const domainMap = new Map<string, Array<{ id: string; nameKr: string }>>();
  for (const w of websites || []) {
    const dom = normalizeWebsiteDomain(w.url);
    if (dom) {
      const list = domainMap.get(dom) || [];
      const comp = w.sourcing_companies as any;
      if (!list.some((item) => item.id === w.company_id)) {
        list.push({ id: w.company_id, nameKr: comp?.company_name_kr || "Unknown" });
      }
      domainMap.set(dom, list);
    }
  }

  const duplicateDomainGroups = Array.from(domainMap.entries())
    .filter(([_, comps]) => comps.length > 1)
    .map(([domain, comps]) => ({
      domain,
      companies: comps,
    }));

  return {
    generatedAt: new Date().toISOString(),
    totalCompanies: companies?.length || 0,
    totalSources: sources?.length || 0,
    totalWebsites: websites?.length || 0,
    confirmedDuplicateUrlGroups,
    potentialDuplicateCompanyGroups,
    duplicateDomainGroups,
    remediationRecommendation:
      potentialDuplicateCompanyGroups.length > 0
        ? `감사 결과 ${potentialDuplicateCompanyGroups.length}개의 잠재적 중복 법인 그룹이 발견되었습니다. ` +
          `기존 데이터 무결성을 보호하기 위해 자동 삭제/병합하지 마시고, 관리자 검토 후 필요시 소스 연결(Link New Source) 또는 레코드 정리를 안전하게 진행하세요.`
        : "감사 결과 확인된 중복 URL 및 중복 법인이 없습니다.",
  };
}

/**
 * Retrieves a sourcing candidate company by ID with all relational details.
 */
export async function getSourcingCompanyById(id: string, customClient?: SupabaseClient) {
  const supabase = getClient(customClient);

  const { data: company, error: compErr } = await supabase
    .from("sourcing_companies")
    .select(`
      *,
      sourcing_brands(*),
      sourcing_contacts(*),
      sourcing_websites(*),
      sourcing_sources(*)
    `)
    .eq("id", id)
    .single();

  if (compErr) {
    throw new Error(`Failed to fetch sourcing company: ${compErr.message}`);
  }

  const rawSnapshot = (company.raw_payload_snapshot as any) || {};
  const companyCategories: string[] = Array.from(
    new Set([
      ...(Array.isArray(rawSnapshot.categories) ? rawSnapshot.categories : []),
      ...(company.sourcing_brands?.flatMap((b: any) => (Array.isArray(b.categories) ? b.categories : [])) || []),
    ])
  );
  const companyProducts: any[] = Array.isArray(rawSnapshot.companyProducts) && rawSnapshot.companyProducts.length > 0
    ? rawSnapshot.companyProducts
    : company.sourcing_brands?.flatMap((b: any) => (Array.isArray(b.key_products) ? b.key_products : [])) || [];

  const companyDocuments: any[] = Array.isArray(rawSnapshot.documents) ? rawSnapshot.documents : [];

    // Enrich contacts with email delivery status and suppression state
  const contactEmails = (company.sourcing_contacts || [])
    .map((c: any) => (c.email || "").toLowerCase().trim())
    .filter(Boolean);

  const contactEmailDeliveryMap = new Map<string, { status: string; errorMessage?: string; sentAt?: string; deliveredAt?: string }>();
  const suppressedSet = new Set<string>();

  if (contactEmails.length > 0) {
    try {
      const [recRes, supRes] = await Promise.all([
        supabase
          .from("marketing_campaign_recipients")
          .select("recipient_email, status, error_message, sent_at, delivered_at")
          .in("recipient_email", contactEmails)
          .order("sent_at", { ascending: false }),
        supabase
          .from("marketing_suppression_list")
          .select("email, status, reason")
          .in("email", contactEmails),
      ]);

      if (supRes.data) {
        supRes.data.forEach((s: any) => {
          if (s.status === "ACTIVE" || !s.status) {
            suppressedSet.add(s.email.toLowerCase().trim());
          }
        });
      }

      if (recRes.data) {
        recRes.data.forEach((r: any) => {
          const em = (r.recipient_email || "").toLowerCase().trim();
          if (!contactEmailDeliveryMap.has(em)) {
            contactEmailDeliveryMap.set(em, {
              status: r.status,
              errorMessage: r.error_message,
              sentAt: r.sent_at,
              deliveredAt: r.delivered_at,
            });
          }
        });
      }
    } catch (e) {
      console.warn("[getSourcingCompanyById] Could not fetch contact email statuses:", e);
    }
  }

  const enrichedContacts = (company.sourcing_contacts || []).map((c: any) => {
    const email = (c.email || "").toLowerCase().trim();
    const isSuppressed = suppressedSet.has(email);
    const rec = contactEmailDeliveryMap.get(email);

    let emailStatus: "NOT_CONTACTED" | "DELIVERED" | "BOUNCED" | "SUPPRESSED" | "FAILED" | "PENDING" = "NOT_CONTACTED";
    if (isSuppressed) {
      emailStatus = "SUPPRESSED";
    } else if (rec) {
      if (rec.status === "DELIVERED") emailStatus = "DELIVERED";
      else if (rec.status === "BOUNCED") emailStatus = "BOUNCED";
      else if (rec.status === "FAILED") emailStatus = "FAILED";
      else if (rec.status === "SENT" || rec.status === "PENDING") emailStatus = "PENDING";
    }

    return {
      ...c,
      emailStatus,
      isSuppressed,
      deliveryResult: rec?.status || null,
      errorMessage: rec?.errorMessage || null,
      sentAt: rec?.sentAt || null,
      deliveredAt: rec?.deliveredAt || null,
    };
  });

  return {
    ...company,
    sourcing_contacts: enrichedContacts,
    categories: companyCategories,
    companyCategories,
    companyProducts,
    companyDocuments,
    documents: companyDocuments,
    companyTypeOtherExplanation: rawSnapshot.companyTypeOtherExplanation || null,
  };
}

/**
 * Fully updates an existing sourcing candidate and its related child entities.
 */
export async function updateSourcingCandidateComplete(
  id: string,
  draft: NormalizedCompanyDraft,
  evaluation?: SourcingEvaluationInput,
  customClient?: SupabaseClient
) {
  const supabase = getClient(customClient);

  // 1. Update master record
  const companyUpdates: Record<string, any> = {
    company_name_kr: draft.company.nameKr,
    company_name_en: draft.company.nameEn,
    description_kr: draft.company.descriptionKr,
    description_en: draft.company.descriptionEn,
    business_types: evaluation?.businessTypes || draft.company.businessTypes || [],
    business_type_evidence: evaluation?.businessTypeEvidence || draft.company.businessTypeEvidence,
    representative_name: draft.company.representativeName,
    business_registration_number: draft.company.businessRegistrationNumber,
    address_line1: draft.company.address.line1,
    address_line2: draft.company.address.line2,
    address_city: draft.company.address.city,
    address_state_province: draft.company.address.stateProvince,
    address_postcode: draft.company.address.postcode,
    address_country: draft.company.address.country || "한국",
    address_country_code: draft.company.address.countryCode || "KR",
    address_formatted_kr: draft.company.address.formattedKr,
    address_formatted_en: draft.company.address.formattedEn,
    ...(draft.company.companyPhone !== undefined || draft.company.telephone !== undefined
      ? { company_phone: (draft.company.companyPhone || draft.company.telephone || "").trim() || null }
      : {}),
    raw_payload_snapshot: {
      ...(draft.source.rawPayloadSnapshot || {}),
      categories: draft.categories || [],
      companyProducts: draft.companyProducts || [],
      documents: evaluation?.documents || draft.companyDocuments || [],
      companyTypeOtherExplanation: evaluation?.companyTypeOtherExplanation || null,
    },
    audit_summary: draft.audit,
    updated_at: new Date().toISOString(),
  };

  if (evaluation?.grade) companyUpdates.grade = evaluation.grade;
  if (evaluation?.status) companyUpdates.status = evaluation.status;
  if (evaluation?.assignedTo !== undefined) companyUpdates.assigned_to = evaluation.assignedTo;
  if (evaluation?.internalNotes !== undefined) companyUpdates.internal_notes = evaluation.internalNotes;
  if (evaluation?.primaryProductCategories !== undefined) {
    companyUpdates.primary_product_categories = evaluation.primaryProductCategories;
    companyUpdates.primary_categories_confirmed = evaluation.primaryCategoriesConfirmed ?? true;
  }
  if (evaluation?.marketingConsentStatus) {
    companyUpdates.marketing_consent_status = evaluation.marketingConsentStatus;
  }

  let { error: compErr } = await supabase
    .from("sourcing_companies")
    .update(companyUpdates)
    .eq("id", id);

  if (compErr && compErr.message?.includes("company_phone") && "company_phone" in companyUpdates) {
    delete companyUpdates.company_phone;
    const retryRes = await supabase
      .from("sourcing_companies")
      .update(companyUpdates)
      .eq("id", id);
    compErr = retryRes.error;
  }

  if (compErr) {
    throw new Error(`Failed to update sourcing company: ${compErr.message}`);
  }

  // 2. Differential update for brands (Preserves existing IDs & historical relationships)
  const { data: existingBrands } = await supabase
    .from("sourcing_brands")
    .select("id, brand_name_kr, brand_name_en")
    .eq("company_id", id);

  const existingBrandMap = new Map((existingBrands || []).map((b) => [b.id, b]));
  const incomingBrandIds = new Set<string>();

  for (let idx = 0; idx < (draft.brands || []).length; idx++) {
    const b = draft.brands[idx];
    const bId = (b as any).id;
    if (bId && existingBrandMap.has(bId)) {
      incomingBrandIds.add(bId);
      await supabase
        .from("sourcing_brands")
        .update({
          brand_name_kr: b.nameKr,
          brand_name_en: b.nameEn,
          description: b.description,
          categories: b.categories?.length > 0 ? b.categories : (draft.categories || []),
          key_products: b.keyProducts,
          source: b.source,
          display_order: idx,
        })
        .eq("id", bId);
    } else {
      const { data: insertedBrand } = await supabase
        .from("sourcing_brands")
        .insert({
          company_id: id,
          brand_name_kr: b.nameKr,
          brand_name_en: b.nameEn,
          description: b.description,
          categories: b.categories?.length > 0 ? b.categories : (draft.categories || []),
          key_products: b.keyProducts,
          source: b.source,
          display_order: idx,
        })
        .select("id")
        .single();
      if (insertedBrand) incomingBrandIds.add(insertedBrand.id);
    }
  }

  // Remove brands that were unlinked/removed
  const brandsToDelete = (existingBrands || [])
    .filter((b) => !incomingBrandIds.has(b.id))
    .map((b) => b.id);
  if (brandsToDelete.length > 0) {
    await supabase.from("sourcing_brands").delete().in("id", brandsToDelete);
  }

  // 3. Differential update for contacts (Preserves contact IDs & campaign history)
  const { data: existingContacts } = await supabase
    .from("sourcing_contacts")
    .select("id, email, phone, name, is_primary")
    .eq("company_id", id);

  const existingContactMap = new Map((existingContacts || []).map((c) => [c.id, c]));
  const incomingContactIds = new Set<string>();

  for (let idx = 0; idx < (draft.contacts || []).length; idx++) {
    const c = draft.contacts[idx];
    const cId = (c as any).id;
    if (cId && existingContactMap.has(cId)) {
      incomingContactIds.add(cId);
      await supabase
        .from("sourcing_contacts")
        .update({
          name: c.name,
          department: c.department,
          job_title: c.jobTitle,
          email: c.email,
          phone: c.phone,
          is_primary: c.isPrimary,
          source: c.source,
          source_url: c.sourceUrl,
          display_order: idx,
          updated_at: new Date().toISOString(),
        })
        .eq("id", cId);
    } else {
      const { data: insertedContact } = await supabase
        .from("sourcing_contacts")
        .insert({
          company_id: id,
          name: c.name,
          department: c.department,
          job_title: c.jobTitle,
          email: c.email,
          phone: c.phone,
          is_primary: c.isPrimary,
          source: c.source,
          source_url: c.sourceUrl,
          display_order: idx,
        })
        .select("id")
        .single();
      if (insertedContact) incomingContactIds.add(insertedContact.id);
    }
  }

  // Remove contacts that were explicitly deleted
  const contactsToDelete = (existingContacts || [])
    .filter((c) => !incomingContactIds.has(c.id))
    .map((c) => c.id);
  if (contactsToDelete.length > 0) {
    await supabase.from("sourcing_contacts").delete().in("id", contactsToDelete);
  }

  // 4. Targeted differential update for websites (Preserves unchanged IDs & created_at metadata)
  const { data: existingWebsites, error: existingWebErr } = await supabase
    .from("sourcing_websites")
    .select("id, company_id, url, label, is_primary, source, created_at")
    .eq("company_id", id);

  if (existingWebErr) {
    throw new Error(`Failed to fetch existing websites: ${existingWebErr.message}`);
  }

  const incomingWebsites = (draft.websites || []).map((w: any, idx: number) => ({
    id:
      w.id ||
      (existingWebsites || []).find(
        (ew: any) => ew.url.toLowerCase() === String(w.url || "").trim().toLowerCase()
      )?.id ||
      null,
    url: w.url,
    label: w.label,
    isPrimary:
      w.isPrimary !== undefined
        ? Boolean(w.isPrimary)
        : w.is_primary !== undefined
        ? Boolean(w.is_primary)
        : idx === 0,
    source: w.source || "MANUAL",
  }));

  const webPlanRes = planWebsiteDiff(existingWebsites || [], incomingWebsites);
  if (!webPlanRes.valid) {
    throw new Error(webPlanRes.error);
  }

  for (const upd of webPlanRes.plan.toUpdate) {
    const { error: wUpdErr } = await supabase
      .from("sourcing_websites")
      .update({ url: upd.url, label: upd.label, is_primary: upd.is_primary })
      .eq("id", upd.id)
      .eq("company_id", id);
    if (wUpdErr) {
      throw new Error(`Failed to update website: ${wUpdErr.message}`);
    }
  }

  if (webPlanRes.plan.toInsert.length > 0) {
    const { error: wInsErr } = await supabase.from("sourcing_websites").insert(
      webPlanRes.plan.toInsert.map((ins) => ({
        company_id: id,
        url: ins.url,
        label: ins.label,
        is_primary: ins.is_primary,
        source: ins.source,
      }))
    );
    if (wInsErr) {
      throw new Error(`Failed to insert websites: ${wInsErr.message}`);
    }
  }

  if (webPlanRes.plan.toDeleteIds.length > 0) {
    const { error: wDelErr } = await supabase
      .from("sourcing_websites")
      .delete()
      .eq("company_id", id)
      .in("id", webPlanRes.plan.toDeleteIds);
    if (wDelErr) {
      throw new Error(`Failed to remove websites: ${wDelErr.message}`);
    }
  }

  return { success: true };
}

/**
 * ADM-BSRC-013-R2: Safe, targeted update for Candidate Company Overview, Websites, and Primary Contact.
 * - Never touches unrelated brands, secondary contacts, documents, grade, status, or marketing consent.
 * - Enforces optimistic concurrency check when expectedUpdatedAt is supplied.
 * - Validates URLs, business registration number, email, and child record ownership before writing.
 * - Throws explicitly on any DB failure (no silent partial success).
 */
export async function updateSourcingCompanyOverview(
  companyId: string,
  input: UpdateSourcingCompanyOverviewInput,
  options?: { updatedBy?: string | null; customClient?: SupabaseClient }
) {
  const supabase = getClient(options?.customClient);

  // 1. Fetch existing company record & verify existence + concurrency
  const { data: existingCompany, error: fetchCompErr } = await supabase
    .from("sourcing_companies")
    .select("id, company_name_kr, updated_at")
    .eq("id", companyId)
    .maybeSingle();

  if (fetchCompErr) {
    throw new Error(`Failed to load sourcing company: ${fetchCompErr.message}`);
  }
  if (!existingCompany) {
    throw new Error("해당 후보 회사를 찾을 수 없습니다.");
  }

  if (
    input.expectedUpdatedAt &&
    existingCompany.updated_at &&
    new Date(input.expectedUpdatedAt).getTime() !== new Date(existingCompany.updated_at).getTime()
  ) {
    const conflictErr = new Error(
      "다른 관리자가 이 회사 정보를 먼저 수정했습니다. 최신 데이터를 불러온 후 다시 시도해 주세요."
    ) as Error & { code?: string };
    conflictErr.code = "CONCURRENT_EDIT_CONFLICT";
    throw conflictErr;
  }

  // 2. Validate ALL inputs before performing any DB mutation
  const companyUpdates: Record<string, any> = {};

  if (input.companyNameKr !== undefined) {
    const trimmedKr = String(input.companyNameKr ?? "").trim();
    if (!trimmedKr) {
      throw new Error("회사명(국문)은 필수 항목입니다.");
    }
    companyUpdates.company_name_kr = trimmedKr;
  }

  if (input.companyNameEn !== undefined) {
    companyUpdates.company_name_en = String(input.companyNameEn ?? "").trim() || null;
  }

  if (input.representativeName !== undefined) {
    companyUpdates.representative_name = String(input.representativeName ?? "").trim() || null;
  }

  if (input.businessRegistrationNumber !== undefined) {
    const bizCheck = validateBusinessRegistrationNumber(input.businessRegistrationNumber);
    if (!bizCheck.valid) {
      throw new Error(bizCheck.error);
    }
    companyUpdates.business_registration_number = bizCheck.normalized;
  }

  if (input.legalAddress !== undefined) {
    const addr = String(input.legalAddress ?? "").trim() || null;
    companyUpdates.address_line1 = addr;
    companyUpdates.address_formatted_kr = addr;
  }

  if (input.companyPhone !== undefined) {
    companyUpdates.company_phone = String(input.companyPhone ?? "").trim() || null;
  }

  if (input.descriptionKr !== undefined) {
    companyUpdates.description_kr = String(input.descriptionKr ?? "").trim() || null;
  }

  if (input.descriptionEn !== undefined) {
    companyUpdates.description_en = String(input.descriptionEn ?? "").trim() || null;
  }

  // Pre-validate website diff plan
  let websitePlan: ReturnType<typeof planWebsiteDiff> | null = null;
  if (input.websites !== undefined) {
    const { data: existingWebsites, error: webFetchErr } = await supabase
      .from("sourcing_websites")
      .select("id, company_id, url, label, is_primary, source, created_at")
      .eq("company_id", companyId);
    if (webFetchErr) {
      throw new Error(`웹사이트 조회 실패: ${webFetchErr.message}`);
    }
    websitePlan = planWebsiteDiff(existingWebsites || [], input.websites);
    if (!websitePlan.valid) {
      throw new Error(websitePlan.error);
    }
  }

  // Pre-validate primary contact plan
  let contactPlan: ReturnType<typeof planPrimaryContactUpdate> | null = null;
  if (input.primaryContact !== undefined && input.primaryContact !== null) {
    const { data: existingContacts, error: ctFetchErr } = await supabase
      .from("sourcing_contacts")
      .select("id, company_id, name, department, job_title, email, phone, is_primary, source, source_url")
      .eq("company_id", companyId);
    if (ctFetchErr) {
      throw new Error(`담당자 조회 실패: ${ctFetchErr.message}`);
    }
    contactPlan = planPrimaryContactUpdate(existingContacts || [], input.primaryContact);
    if (!contactPlan.valid) {
      throw new Error(contactPlan.error);
    }
  }

  // 3. Apply guarded update on sourcing_companies
  const nowIso = new Date().toISOString();
  companyUpdates.updated_at = nowIso;
  if (options?.updatedBy) {
    companyUpdates.updated_by = options.updatedBy;
  }

  const runCompanyUpdate = async (payload: Record<string, any>) => {
    let query = supabase
      .from("sourcing_companies")
      .update(payload)
      .eq("id", companyId);
    if (input.expectedUpdatedAt) {
      query = query.eq("updated_at", existingCompany.updated_at);
    }
    return query.select("id, updated_at");
  };

  let { data: updatedCompRows, error: compUpdErr } = await runCompanyUpdate(companyUpdates);
  if (compUpdErr && compUpdErr.message?.includes("company_phone") && "company_phone" in companyUpdates) {
    delete companyUpdates.company_phone;
    const retry = await runCompanyUpdate(companyUpdates);
    updatedCompRows = retry.data;
    compUpdErr = retry.error;
  }

  if (compUpdErr) {
    throw new Error(`회사 정보 저장 실패: ${compUpdErr.message}`);
  }
  if (!updatedCompRows || updatedCompRows.length === 0) {
    const conflictErr = new Error(
      "동시 수정 충돌이 발생했습니다. 페이지를 새로고침 후 다시 시도해 주세요."
    ) as Error & { code?: string };
    conflictErr.code = "CONCURRENT_EDIT_CONFLICT";
    throw conflictErr;
  }

  // 4. Apply targeted differential website updates (preserving unchanged IDs & metadata)
  if (websitePlan && websitePlan.valid) {
    for (const upd of websitePlan.plan.toUpdate) {
      const { error: wUpdErr } = await supabase
        .from("sourcing_websites")
        .update({ url: upd.url, label: upd.label, is_primary: upd.is_primary })
        .eq("id", upd.id)
        .eq("company_id", companyId);
      if (wUpdErr) {
        throw new Error(`웹사이트 수정 실패: ${wUpdErr.message}`);
      }
    }

    if (websitePlan.plan.toInsert.length > 0) {
      const { error: wInsErr } = await supabase.from("sourcing_websites").insert(
        websitePlan.plan.toInsert.map((ins) => ({
          company_id: companyId,
          url: ins.url,
          label: ins.label,
          is_primary: ins.is_primary,
          source: ins.source,
        }))
      );
      if (wInsErr) {
        throw new Error(`웹사이트 추가 실패: ${wInsErr.message}`);
      }
    }

    if (websitePlan.plan.toDeleteIds.length > 0) {
      const { error: wDelErr } = await supabase
        .from("sourcing_websites")
        .delete()
        .eq("company_id", companyId)
        .in("id", websitePlan.plan.toDeleteIds);
      if (wDelErr) {
        throw new Error(`웹사이트 삭제 실패: ${wDelErr.message}`);
      }
    }
  }

  // 5. Apply targeted primary contact update/creation (preserving IDs & all secondary contacts)
  if (contactPlan && contactPlan.valid) {
    const plan = contactPlan.plan;
    if (plan.demoteIds.length > 0) {
      const { error: demoteErr } = await supabase
        .from("sourcing_contacts")
        .update({ is_primary: false, updated_at: nowIso })
        .eq("company_id", companyId)
        .in("id", plan.demoteIds);
      if (demoteErr) {
        throw new Error(`기존 대표 담당자 상태 갱신 실패: ${demoteErr.message}`);
      }
    }

    if (plan.action === "update" && plan.targetId) {
      const { error: ctUpdErr } = await supabase
        .from("sourcing_contacts")
        .update({
          name: plan.values.name,
          department: plan.values.department,
          job_title: plan.values.job_title,
          email: plan.values.email,
          phone: plan.values.phone,
          is_primary: true,
          updated_at: nowIso,
        })
        .eq("id", plan.targetId)
        .eq("company_id", companyId);
      if (ctUpdErr) {
        throw new Error(`대표 담당자 수정 실패: ${ctUpdErr.message}`);
      }
    } else if (plan.action === "insert") {
      const { error: ctInsErr } = await supabase.from("sourcing_contacts").insert({
        company_id: companyId,
        name: plan.values.name,
        department: plan.values.department,
        job_title: plan.values.job_title,
        email: plan.values.email,
        phone: plan.values.phone,
        is_primary: true,
        source: "MANUAL",
        display_order: 0,
      });
      if (ctInsErr) {
        throw new Error(`대표 담당자 추가 실패: ${ctInsErr.message}`);
      }
    }
  }

  // 6. Return freshly loaded authoritative candidate record
  const freshCandidate = await getSourcingCompanyById(companyId, supabase);
  return { success: true, candidate: freshCandidate };
}

/**
 * Deletes a sourcing candidate company by ID (cascades to child records).
 */
export async function deleteSourcingCandidate(id: string, customClient?: SupabaseClient) {
  const supabase = getClient(customClient);
  const { error } = await supabase.from("sourcing_companies").delete().eq("id", id);
  if (error) {
    throw new Error(`Failed to delete sourcing company: ${error.message}`);
  }
  return { success: true };
}

/**
 * Reversibly archives multiple sourcing companies by ID (soft delete).
 * Preserves all related brands, contacts, activities, and audit exceptions.
 */
export async function bulkArchiveSourcingCompanies(
  ids: string[],
  customClient?: SupabaseClient
): Promise<{ success: boolean; count: number }> {
  if (!ids || ids.length === 0) return { success: true, count: 0 };
  const supabase = getClient(customClient);

  const { error } = await supabase
    .from("sourcing_companies")
    .update({
      status: "ARCHIVED",
      updated_at: new Date().toISOString(),
    })
    .in("id", ids);

  if (error) {
    throw new Error(`Failed to archive companies: ${error.message}`);
  }

  return { success: true, count: ids.length };
}

/**
 * Reversibly archives a single sourcing company by ID (soft delete).
 */
export async function archiveSourcingCandidate(
  id: string,
  customClient?: SupabaseClient
): Promise<{ success: boolean }> {
  return bulkArchiveSourcingCompanies([id], customClient).then(() => ({ success: true }));
}

/**
 * Reversibly restores multiple archived sourcing companies by setting status to 'SAVED'.
 */
export async function bulkRestoreSourcingCompanies(
  ids: string[],
  customClient?: SupabaseClient
): Promise<{ success: boolean; count: number }> {
  if (!ids || ids.length === 0) return { success: true, count: 0 };
  const supabase = getClient(customClient);

  const { error } = await supabase
    .from("sourcing_companies")
    .update({
      status: "SAVED",
      updated_at: new Date().toISOString(),
    })
    .in("id", ids);

  if (error) {
    throw new Error(`Failed to restore companies: ${error.message}`);
  }

  return { success: true, count: ids.length };
}

/**
 * Reversibly restores a single archived sourcing company by ID.
 */
export async function restoreSourcingCandidate(
  id: string,
  customClient?: SupabaseClient
): Promise<{ success: boolean }> {
  return bulkRestoreSourcingCompanies([id], customClient).then(() => ({ success: true }));
}

/**
 * Lists sourcing companies with search and filtering for the Brand List UI.
 */
export async function listSourcingCompanies(
  params?: SourcingListParams,
  customClient?: SupabaseClient
) {
  const supabase = getClient(customClient);

  let query = supabase
    .from("sourcing_companies")
    .select(
      `
      id,
      company_name_kr,
      company_name_en,
      description_kr,
      description_en,
      business_types,
      business_type_evidence,
      primary_product_categories,
      primary_categories_confirmed,
      representative_name,
      business_registration_number,
      address_formatted_kr,
      address_formatted_en,
      grade,
      status,
      assigned_to,
      internal_notes,
      marketing_consent_status,
      raw_payload_snapshot,
      created_at,
      updated_at,
      sourcing_brands(id, brand_name_kr, brand_name_en, categories, key_products),
      sourcing_contacts(id, name, department, job_title, email, phone, is_primary),
      sourcing_websites(id, url, label, is_primary),
      sourcing_sources(id, provider, source_url, source_identifier)
    `,
      { count: "exact" }
    )
    .order("created_at", { ascending: false });

  if (params?.grade && params.grade !== "ALL") {
    query = query.eq("grade", params.grade);
  }
  if (params?.status && params.status !== "ALL") {
    query = query.eq("status", params.status);
  } else {
    // Default: exclude archived companies unless 'ARCHIVED' is explicitly selected
    query = query.neq("status", "ARCHIVED");
  }
  if (params?.assignedTo && params.assignedTo !== "ALL") {
    query = query.eq("assigned_to", params.assignedTo);
  }
  if (params?.marketingConsentStatus && params.marketingConsentStatus !== "ALL") {
    query = query.eq("marketing_consent_status", params.marketingConsentStatus);
  }

  // Company Type filter (multi-value)
  if (params?.businessTypes && params.businessTypes.length > 0) {
    if (params.businessTypeMatchMode === "ALL") {
      query = query.contains("business_types", params.businessTypes);
    } else {
      query = query.overlaps("business_types", params.businessTypes);
    }
  }

  // Category filter
  if (params?.category && params.category !== "ALL") {
    const { data: brandCatMatches } = await supabase
      .from("sourcing_brands")
      .select("company_id")
      .contains("categories", [params.category])
      .limit(200);

    const catCompanyIds = (brandCatMatches || []).map((r) => r.company_id);
    if (catCompanyIds.length > 0) {
      query = query.in("id", catCompanyIds);
    } else {
      return { data: [], total: 0 };
    }
  }

  // Primary Product Category filter (multi-value, ADM-BSRC-011)
  if (params?.primaryCategories && params.primaryCategories.length > 0) {
    const hasUnclassified = params.primaryCategories.includes("UNCLASSIFIED");
    const realCats = params.primaryCategories.filter((c) => c !== "UNCLASSIFIED");

    if (hasUnclassified && realCats.length > 0) {
      query = query.or(
        `primary_product_categories.ov.{${realCats.join(",")}},primary_product_categories.eq.{}`
      );
    } else if (hasUnclassified) {
      query = query.eq("primary_product_categories", "{}");
    } else {
      query = query.overlaps("primary_product_categories", realCats);
    }
  }

  // Extended multi-vector search (ADM-BSRC-013):
  // 1. Korean company name
  // 2. English company name
  // 3. Represented brand names (Korean & English)
  // 4. Contact email addresses (primary & secondary)
  // 5. Website / domain
  // 6. Contact telephone & mobile numbers (direct format matching)
  // 7. Contact telephone & mobile numbers (normalized without hyphens, spaces, parens)
  // 8. Internal Notes (case-insensitive partial-text matching, e.g. 'Amazon', '샘플', 'AAA')
  if (params?.search) {
    const s = params.search.trim();
    const sanitized = s.replace(/[,()]/g, " ").trim();
    const cleanDigits = s.replace(/[^0-9]/g, "");

    const [brandMatches, contactEmailMatches, contactPhoneMatches, webMatches] = await Promise.all([
      supabase
        .from("sourcing_brands")
        .select("company_id")
        .or(`brand_name_kr.ilike.%${sanitized}%,brand_name_en.ilike.%${sanitized}%`)
        .limit(1000),
      supabase
        .from("sourcing_contacts")
        .select("company_id")
        .ilike("email", `%${sanitized}%`)
        .limit(1000),
      supabase
        .from("sourcing_contacts")
        .select("company_id, phone")
        .ilike("phone", `%${sanitized}%`)
        .limit(1000),
      supabase
        .from("sourcing_websites")
        .select("company_id")
        .ilike("url", `%${sanitized}%`)
        .limit(1000),
    ]);

    const matchingCompanyIds = new Set<string>();
    brandMatches.data?.forEach((r) => matchingCompanyIds.add(r.company_id));
    contactEmailMatches.data?.forEach((r) => matchingCompanyIds.add(r.company_id));
    contactPhoneMatches.data?.forEach((r) => matchingCompanyIds.add(r.company_id));
    webMatches.data?.forEach((r) => matchingCompanyIds.add(r.company_id));

    // Normalized phone search: ignore hyphens, spaces, and parentheses
    // Matches e.g. stored '031-632-6600' against query '0316326600' or vice-versa
    if (cleanDigits.length >= 3) {
      const { data: allPhoneContacts } = await supabase
        .from("sourcing_contacts")
        .select("company_id, phone")
        .limit(2000);

      if (allPhoneContacts) {
        for (const cp of allPhoneContacts) {
          const pDigits = (cp.phone || "").replace(/[^0-9]/g, "");
          if (pDigits && (pDigits.includes(cleanDigits) || cleanDigits.includes(pDigits))) {
            matchingCompanyIds.add(cp.company_id);
          }
        }
      }
    }

    if (matchingCompanyIds.size > 0) {
      const idList = Array.from(matchingCompanyIds).join(",");
      query = query.or(
        `company_name_kr.ilike.%${sanitized}%,company_name_en.ilike.%${sanitized}%,internal_notes.ilike.%${sanitized}%,id.in.(${idList})`
      );
    } else {
      query = query.or(
        `company_name_kr.ilike.%${sanitized}%,company_name_en.ilike.%${sanitized}%,internal_notes.ilike.%${sanitized}%`
      );
    }
  }

  const limit = params?.limit;
  const offset = params?.offset || 0;
  const sortBy = params?.sortBy;
  const sortOrder = params?.sortOrder || "asc";

  // When sorting is requested or "ALL" mode (limit <= 0 or limit === -1),
  // retrieve full matching dataset up to 5,000 records so we can sort before pagination
  const needsFullFetch = !!sortBy || (Boolean(params?.emailStatus) && params?.emailStatus !== "ALL") || limit === 0 || limit === -1 || (limit !== undefined && limit >= 5000);

  if (needsFullFetch) {
    query = query.range(0, 4999);
  } else {
    const pageLimit = limit !== undefined && limit > 0 ? limit : 25;
    query = query.range(offset, offset + pageLimit - 1);
  }

  const { data, error, count } = await query;
  if (error) {
    throw new Error(`Failed to list sourcing companies: ${error.message}`);
  }

  let results = data || [];

  if (sortBy && results.length > 0) {
    results = [...results].sort((a: any, b: any) => {
      if (sortBy === "company_name") {
        const nameA = (a.company_name_kr || a.company_name_en || "").toLowerCase();
        const nameB = (b.company_name_kr || b.company_name_en || "").toLowerCase();
        return sortOrder === "desc" ? nameB.localeCompare(nameA, "ko") : nameA.localeCompare(nameB, "ko");
      }
      if (sortBy === "brand_name") {
        const brandA = (a.sourcing_brands?.[0]?.brand_name_kr || a.sourcing_brands?.[0]?.brand_name_en || a.company_name_kr || "").toLowerCase();
        const brandB = (b.sourcing_brands?.[0]?.brand_name_kr || b.sourcing_brands?.[0]?.brand_name_en || b.company_name_kr || "").toLowerCase();
        return sortOrder === "desc" ? brandB.localeCompare(brandA, "ko") : brandA.localeCompare(brandB, "ko");
      }
      if (sortBy === "grade") {
        // Business order: A, B, C, UNRATED
        const gradeRank: Record<string, number> = { A: 1, B: 2, C: 3, UNRATED: 4 };
        const rankA = gradeRank[a.grade || "UNRATED"] ?? 4;
        const rankB = gradeRank[b.grade || "UNRATED"] ?? 4;
        if (rankA !== rankB) {
          return sortOrder === "desc" ? rankB - rankA : rankA - rankB;
        }
        return (a.company_name_kr || "").localeCompare(b.company_name_kr || "", "ko");
      }
      if (sortBy === "category") {
        const catA = ((a.primary_product_categories && a.primary_product_categories[0]) || (a.business_types && a.business_types[0]) || "").toLowerCase();
        const catB = ((b.primary_product_categories && b.primary_product_categories[0]) || (b.business_types && b.business_types[0]) || "").toLowerCase();
        return sortOrder === "desc" ? catB.localeCompare(catA, "ko") : catA.localeCompare(catB, "ko");
      }
      if (sortBy === "email") {
        const getEmail = (c: any) => {
          const primary = (c.sourcing_contacts || []).find((ct: any) => ct.is_primary)?.email;
          return (primary || c.sourcing_contacts?.[0]?.email || "").toLowerCase();
        };
        const emailA = getEmail(a);
        const emailB = getEmail(b);
        if (!emailA && emailB) return 1;
        if (emailA && !emailB) return -1;
        return sortOrder === "desc" ? emailB.localeCompare(emailA) : emailA.localeCompare(emailB);
      }
      if (sortBy === "consent") {
        // Business order: CONSENTED (1), UNCONFIRMED (2), REFUSED (3)
        const consentRank: Record<string, number> = { CONSENTED: 1, UNCONFIRMED: 2, REFUSED: 3 };
        const rankA = consentRank[a.marketing_consent_status || "UNCONFIRMED"] ?? 2;
        const rankB = consentRank[b.marketing_consent_status || "UNCONFIRMED"] ?? 2;
        if (rankA !== rankB) {
          return sortOrder === "desc" ? rankB - rankA : rankA - rankB;
        }
        return (a.company_name_kr || "").localeCompare(b.company_name_kr || "", "ko");
      }
      return 0;
    });
  }

  // Attach email delivery summary to each company (ADM-EMAIL-ANALYTICS-001)
  if (results.length > 0) {
    try {
      const companyIds = results.map((c: any) => c.id);
      const allContactEmails: string[] = [];
      results.forEach((c: any) => {
        (c.sourcing_contacts || []).forEach((ct: any) => {
          if (ct.email) allContactEmails.push(ct.email.toLowerCase().trim());
        });
      });

      const CHUNK_SIZE = 100;
      let recipientRows: any[] = [];
      for (let i = 0; i < companyIds.length; i += CHUNK_SIZE) {
        const chunk = companyIds.slice(i, i + CHUNK_SIZE);
        const { data: recData } = await supabase
          .from("marketing_campaign_recipients")
          .select("id, company_id, recipient_email, recipient_name, status, sent_at, delivered_at, error_message, provider_message_id")
          .in("company_id", chunk);
        if (recData) {
          recipientRows.push(...recData);
        }
      }

      const suppressedEmails = new Set<string>();
      if (allContactEmails.length > 0) {
        for (let i = 0; i < allContactEmails.length; i += CHUNK_SIZE) {
          const chunk = allContactEmails.slice(i, i + CHUNK_SIZE);
          const { data: suppData } = await supabase
            .from("marketing_suppression_list")
            .select("email, status")
            .in("email", chunk)
            .eq("status", "ACTIVE");
          if (suppData) {
            suppData.forEach((s: any) => suppressedEmails.add(s.email.toLowerCase().trim()));
          }
        }
      }

      const recByCompany = new Map<string, any[]>();
      recipientRows.forEach((r) => {
        if (!r.company_id) return;
        const list = recByCompany.get(r.company_id) || [];
        list.push(r);
        recByCompany.set(r.company_id, list);
      });

      results.forEach((c: any) => {
        const companyRecs = (recByCompany.get(c.id) || []).filter(
          (r) => !r.provider_message_id?.startsWith("sim_")
        );

        const contactEmails = (c.sourcing_contacts || [])
          .map((ct: any) => (ct.email || "").toLowerCase().trim())
          .filter(Boolean);

        const hasSuppressedContact = contactEmails.some((e: string) => suppressedEmails.has(e));

        const totalSent = companyRecs.filter(
          (r) => r.status === "SENT" || r.status === "DELIVERED" || r.status === "BOUNCED" || r.status === "FAILED"
        ).length;

        const deliveredCount = companyRecs.filter((r) => r.status === "DELIVERED").length;
        const bouncedCount = companyRecs.filter((r) => r.status === "BOUNCED").length;
        const suppressedCount = companyRecs.filter(
          (r) =>
            r.status === "FAILED" ||
            (r.error_message && r.error_message.toLowerCase().includes("suppress")) ||
            (r.recipient_email && suppressedEmails.has(r.recipient_email.toLowerCase().trim()))
        ).length;
        const failedCount = companyRecs.filter(
          (r) => r.status === "FAILED" && !r.error_message?.toLowerCase().includes("suppress")
        ).length;

                let overallStatus: "NOT_CONTACTED" | "DELIVERED" | "BOUNCED" | "SUPPRESSED" | "FAILED" | "PENDING" | "MIXED" = "NOT_CONTACTED";
        if (deliveredCount > 0 && (bouncedCount > 0 || suppressedCount > 0 || hasSuppressedContact)) {
          overallStatus = "MIXED";
        } else if (deliveredCount > 0) {
          overallStatus = "DELIVERED";
        } else if (bouncedCount > 0) {
          overallStatus = "BOUNCED";
        } else if (suppressedCount > 0 || hasSuppressedContact) {
          overallStatus = "SUPPRESSED";
        } else if (failedCount > 0) {
          overallStatus = "FAILED";
        } else if (companyRecs.some((r) => r.status === "PENDING")) {
          overallStatus = "PENDING";
        } else {
          overallStatus = "NOT_CONTACTED";
        }

        const sortedRecs = [...companyRecs].sort(
          (a, b) => new Date(b.sent_at || 0).getTime() - new Date(a.sent_at || 0).getTime()
        );

        const contactsSummary = companyRecs.map((r) => ({
          email: r.recipient_email,
          contactName: r.recipient_name,
          status: r.status,
          sentAt: r.sent_at,
          deliveredAt: r.delivered_at,
          errorMessage: r.error_message,
        }));

        if (contactsSummary.length === 0 && hasSuppressedContact) {
          contactEmails.forEach((email: string) => {
            if (suppressedEmails.has(email)) {
              contactsSummary.push({
                email,
                contactName: null,
                status: "SUPPRESSED",
                sentAt: null,
                deliveredAt: null,
                errorMessage: "Registered in suppression list",
              });
            }
          });
        }

        c.email_delivery_summary = {
          overallStatus,
          totalSent,
          deliveredCount,
          bouncedCount,
          suppressedCount,
          lastSentAt: sortedRecs[0]?.sent_at || null,
          contacts: contactsSummary,
        };
      });
    } catch (deliveryErr) {
      console.warn("[listSourcingCompanies] Failed to attach delivery summary:", deliveryErr);
    }
  }

  // Filter by emailStatus if requested
  if (params?.emailStatus && params.emailStatus !== "ALL") {
    const filtered = results.filter((c: any) => c.email_delivery_summary?.overallStatus === params.emailStatus);
    const filteredTotal = filtered.length;
    const paged = limit !== undefined && limit > 0 ? filtered.slice(offset, offset + limit) : filtered;
    return { data: paged, total: filteredTotal };
  }

  // If we fetched the full dataset for sorting and a specific page limit was requested
  if (needsFullFetch && limit !== undefined && limit > 0) {
    results = results.slice(offset, offset + limit);
  }

  return { data: results, total: count || 0 };
}

/**
 * Updates evaluation fields on a sourcing candidate.
 */
export async function updateSourcingEvaluation(
  id: string,
  evaluation: SourcingEvaluationInput,
  customClient?: SupabaseClient
) {
  const supabase = getClient(customClient);

  const updates: Record<string, any> = {
    updated_at: new Date().toISOString(),
  };

  if (evaluation.grade !== undefined) updates.grade = evaluation.grade;
  if (evaluation.status !== undefined) updates.status = evaluation.status;
  if (evaluation.assignedTo !== undefined) updates.assigned_to = evaluation.assignedTo;
  if (evaluation.internalNotes !== undefined) updates.internal_notes = evaluation.internalNotes;
  if (evaluation.businessTypes !== undefined) updates.business_types = evaluation.businessTypes;
  if (evaluation.businessTypeEvidence !== undefined) updates.business_type_evidence = evaluation.businessTypeEvidence;
  if (evaluation.primaryProductCategories !== undefined) {
    updates.primary_product_categories = evaluation.primaryProductCategories;
    updates.primary_categories_confirmed = evaluation.primaryCategoriesConfirmed ?? true;
  }
  if (evaluation.marketingConsentStatus !== undefined) {
    updates.marketing_consent_status = evaluation.marketingConsentStatus;
  }

  if (
    evaluation.categories !== undefined ||
    evaluation.companyTypeOtherExplanation !== undefined ||
    evaluation.documents !== undefined
  ) {
    const { data: curr } = await supabase
      .from("sourcing_companies")
      .select("raw_payload_snapshot")
      .eq("id", id)
      .single();
    const currSnapshot = (curr?.raw_payload_snapshot as any) || {};
    updates.raw_payload_snapshot = {
      ...currSnapshot,
      ...(evaluation.categories !== undefined ? { categories: evaluation.categories } : {}),
      ...(evaluation.companyTypeOtherExplanation !== undefined ? { companyTypeOtherExplanation: evaluation.companyTypeOtherExplanation } : {}),
      ...(evaluation.documents !== undefined ? { documents: evaluation.documents } : {}),
    };
  }

  if (evaluation.categories !== undefined) {
    await supabase.from("sourcing_brands").update({ categories: evaluation.categories }).eq("company_id", id);
  }

  const { data, error } = await supabase
    .from("sourcing_companies")
    .update(updates)
    .eq("id", id)
    .select()
    .single();

  if (error) {
    throw new Error(`Failed to update sourcing evaluation: ${error.message}`);
  }

  return data;
}


/**
 * Retrieves sourcing companies by a list of IDs.
 */
export async function getSourcingCompaniesByIds(
  ids: string[],
  customClient?: SupabaseClient
) {
  if (!ids || ids.length === 0) return [];
  const supabase = getClient(customClient);
  const { data, error } = await supabase
    .from("sourcing_companies")
    .select(`
      id,
      company_name_kr,
      company_name_en,
      description_kr,
      description_en,
      business_types,
      primary_product_categories,
      grade,
      status,
      marketing_consent_status,
      internal_notes,
      sourcing_brands(id, brand_name_kr, brand_name_en, categories, key_products),
      sourcing_contacts(id, name, department, job_title, email, phone, is_primary),
      sourcing_websites(id, url, label, is_primary)
    `)
    .in("id", ids);

  if (error) {
    console.error("[getSourcingCompaniesByIds] Error:", error);
    return [];
  }
  return data || [];
}
