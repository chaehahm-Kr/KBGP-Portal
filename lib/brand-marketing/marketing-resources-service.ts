import crypto from "crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  BRAND_COMMS_STORAGE_BUCKET,
  validateBrandCommsUpload,
  sanitizeFileName,
} from "@/lib/brand-comms/file-validation";
import {
  MARKETING_RESOURCE_CATEGORIES,
  MARKETING_RESOURCE_LANGUAGES,
  MARKETING_RESOURCE_STORAGE_PREFIX,
  buildMarketingResourcePublicUrl,
  isValidMarketingResourceStoragePath,
  isValidResourceSlug,
  normalizeResourceSlug,
  type MarketingResourceAuditLogItem,
  type MarketingResourceCategory,
  type MarketingResourceDetailResponse,
  type MarketingResourceItem,
  type MarketingResourceLanguage,
  type MarketingResourceStatus,
  type MarketingResourceVersionItem,
  type PublishedMarketingResourceOption,
} from "./marketing-resources-types";

export function buildMarketingResourceStoragePath(resourceId: string, sha256: string): string {
  const nonce = crypto.randomBytes(6).toString("hex");
  return `${MARKETING_RESOURCE_STORAGE_PREFIX}${resourceId}/${sha256.slice(0, 12)}_${nonce}.pdf`;
}

export function buildInlineOrAttachmentDisposition(
  fileName: string,
  mode: "inline" | "attachment"
): string {
  const safe = sanitizeFileName(fileName);
  const asciiFallback = safe.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "'") || "document.pdf";
  const encoded = encodeURIComponent(safe);
  return `${mode}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function isValidCategory(val: unknown): val is MarketingResourceCategory {
  return typeof val === "string" && (MARKETING_RESOURCE_CATEGORIES as readonly string[]).includes(val);
}

export function isValidLanguage(val: unknown): val is MarketingResourceLanguage {
  return typeof val === "string" && (MARKETING_RESOURCE_LANGUAGES as readonly string[]).includes(val);
}

export async function validateMarketingPdfUpload(
  buf: Buffer,
  originalFileName: string,
  declaredMimeType?: string | null
) {
  const res = await validateBrandCommsUpload(buf, originalFileName, declaredMimeType);
  if (!res.ok) return res;
  if (res.meta.fileType !== "PDF") {
    return {
      ok: false as const,
      error: "Marketing Resources에는 PDF 파일(.pdf)만 업로드할 수 있습니다.",
    };
  }
  return res;
}

export async function recordMarketingResourceAudit(params: {
  resourceId: string;
  versionId?: string | null;
  action: string;
  actorId: string | null;
  actorEmail: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
}) {
  try {
    const db = createAdminClient();
    await db.from("marketing_resource_audit_logs").insert({
      resource_id: params.resourceId,
      version_id: params.versionId ?? null,
      action: params.action,
      actor_id: params.actorId,
      actor_email: params.actorEmail,
      summary: params.summary,
      metadata: params.metadata ?? {},
    });
  } catch (err) {
    console.warn("[MarketingResources] Failed to write audit log:", err);
  }
}

function hydrateResourceItem(
  row: Record<string, any>,
  versions: MarketingResourceVersionItem[]
): MarketingResourceItem {
  const sorted = [...versions].sort((a, b) => b.version_number - a.version_number);
  const currentPublished =
    sorted.find((v) => v.id === row.current_published_version_id) ?? null;
  const latestVersion = sorted[0] ?? null;
  const hasPendingDraft = sorted.some((v) => v.status === "DRAFT");

  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    category: row.category as MarketingResourceCategory,
    description: row.description ?? null,
    language: row.language as MarketingResourceLanguage,
    status: row.status as MarketingResourceStatus,
    is_public_approved: Boolean(row.is_public_approved),
    current_published_version_id: row.current_published_version_id ?? null,
    published_at: row.published_at ?? null,
    unpublished_at: row.unpublished_at ?? null,
    created_by: row.created_by ?? null,
    updated_by: row.updated_by ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    public_url: buildMarketingResourcePublicUrl(String(row.slug)),
    current_published_version: currentPublished,
    latest_version: latestVersion,
    version_count: sorted.length,
    has_pending_draft_version: hasPendingDraft,
  };
}

export async function listMarketingResources(filters?: {
  search?: string;
  category?: string;
  status?: string;
}): Promise<{ ok: true; resources: MarketingResourceItem[] } | { ok: false; error: string }> {
  const db = createAdminClient();
  let query = db
    .from("marketing_resources")
    .select("*")
    .order("updated_at", { ascending: false });

  if (filters?.category && filters.category !== "ALL" && isValidCategory(filters.category)) {
    query = query.eq("category", filters.category);
  }
  if (
    filters?.status &&
    filters.status !== "ALL" &&
    ["DRAFT", "PUBLISHED", "UNPUBLISHED"].includes(filters.status)
  ) {
    query = query.eq("status", filters.status);
  }

  const { data: rows, error } = await query;
  if (error) {
    return { ok: false, error: error.message };
  }

  const ids = (rows ?? []).map((r: any) => String(r.id));
  const versionsByResource = new Map<string, MarketingResourceVersionItem[]>();

  if (ids.length > 0) {
    const { data: versionRows, error: vErr } = await db
      .from("marketing_resource_versions")
      .select("*")
      .in("resource_id", ids)
      .order("version_number", { ascending: false });

    if (vErr) {
      return { ok: false, error: vErr.message };
    }

    for (const v of versionRows ?? []) {
      const rId = String(v.resource_id);
      const list = versionsByResource.get(rId) ?? [];
      list.push(v as MarketingResourceVersionItem);
      versionsByResource.set(rId, list);
    }
  }

  let items = (rows ?? []).map((row: any) =>
    hydrateResourceItem(row, versionsByResource.get(String(row.id)) ?? [])
  );

  if (filters?.search && filters.search.trim()) {
    const q = filters.search.trim().toLowerCase();
    items = items.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.slug.toLowerCase().includes(q) ||
        (item.description && item.description.toLowerCase().includes(q)) ||
        (item.current_published_version?.file_name.toLowerCase().includes(q) ?? false)
    );
  }

  return { ok: true, resources: items };
}

export async function listPublishedMarketingResourceOptions(): Promise<
  PublishedMarketingResourceOption[]
> {
  const res = await listMarketingResources({ status: "PUBLISHED" });
  if (!res.ok) return [];
  return res.resources
    .filter((r) => r.status === "PUBLISHED" && r.is_public_approved && r.current_published_version)
    .map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      category: r.category,
      language: r.language,
      version_label: r.current_published_version!.version_label,
      public_url: r.public_url,
      file_name: r.current_published_version!.file_name,
    }));
}

export async function getMarketingResourceDetail(
  resourceId: string
): Promise<{ ok: true; data: MarketingResourceDetailResponse } | { ok: false; error: string; status: number }> {
  const db = createAdminClient();
  const [resRow, verRows, auditRows] = await Promise.all([
    db.from("marketing_resources").select("*").eq("id", resourceId).maybeSingle(),
    db
      .from("marketing_resource_versions")
      .select("*")
      .eq("resource_id", resourceId)
      .order("version_number", { ascending: false }),
    db
      .from("marketing_resource_audit_logs")
      .select("*")
      .eq("resource_id", resourceId)
      .order("created_at", { ascending: false })
      .limit(50),
  ]);

  if (resRow.error) return { ok: false, error: resRow.error.message, status: 500 };
  if (!resRow.data) return { ok: false, error: "마케팅 자료를 찾을 수 없습니다.", status: 404 };
  if (verRows.error) return { ok: false, error: verRows.error.message, status: 500 };

  const versions = (verRows.data ?? []) as MarketingResourceVersionItem[];
  const auditLogs = (auditRows.data ?? []) as MarketingResourceAuditLogItem[];
  const resource = hydrateResourceItem(resRow.data, versions);

  return {
    ok: true,
    data: {
      resource,
      versions,
      audit_logs: auditLogs,
    },
  };
}

export async function createMarketingResource(input: {
  name: string;
  slug: string;
  category: MarketingResourceCategory;
  description?: string | null;
  language: MarketingResourceLanguage;
  actorId: string;
  actorEmail: string;
}): Promise<{ ok: true; resource: MarketingResourceItem } | { ok: false; error: string; status: number }> {
  const name = input.name.trim();
  if (!name) {
    return { ok: false, error: "자료명(Resource Name)을 입력해 주세요.", status: 400 };
  }
  const slug = normalizeResourceSlug(input.slug);
  if (!isValidResourceSlug(slug)) {
    return {
      ok: false,
      error: "공개 URL 슬러그는 영문 소문자, 숫자, 하이픈(-)으로 2~120자 이내여야 합니다. (예: partnership-kr)",
      status: 400,
    };
  }
  if (!isValidCategory(input.category)) {
    return { ok: false, error: "유효하지 않은 자료 분류입니다.", status: 400 };
  }
  if (!isValidLanguage(input.language)) {
    return { ok: false, error: "유효하지 않은 언어 코드입니다.", status: 400 };
  }

  const db = createAdminClient();
  const { data: dup } = await db
    .from("marketing_resources")
    .select("id")
    .eq("slug", slug)
    .maybeSingle();

  if (dup) {
    return {
      ok: false,
      error: `이미 사용 중인 공개 URL 슬러그입니다: "${slug}". 다른 슬러그를 입력해 주세요.`,
      status: 409,
    };
  }

  const nowIso = new Date().toISOString();
  const { data: inserted, error } = await db
    .from("marketing_resources")
    .insert({
      name,
      slug,
      category: input.category,
      description: input.description?.trim() || null,
      language: input.language,
      status: "DRAFT",
      is_public_approved: false,
      created_by: input.actorId,
      updated_by: input.actorId,
      created_at: nowIso,
      updated_at: nowIso,
    })
    .select("*")
    .single();

  if (error || !inserted) {
    return { ok: false, error: error?.message || "자료 등록 실패", status: 500 };
  }

  await recordMarketingResourceAudit({
    resourceId: inserted.id,
    action: "CREATE",
    actorId: input.actorId,
    actorEmail: input.actorEmail,
    summary: `Created marketing resource "${name}" (slug: ${slug}, category: ${input.category})`,
    metadata: { slug, category: input.category, language: input.language },
  });

  return { ok: true, resource: hydrateResourceItem(inserted, []) };
}

export async function updateMarketingResourceMeta(input: {
  resourceId: string;
  name?: string;
  slug?: string;
  category?: MarketingResourceCategory;
  description?: string | null;
  language?: MarketingResourceLanguage;
  actorId: string;
  actorEmail: string;
}): Promise<{ ok: true; resource: MarketingResourceItem } | { ok: false; error: string; status: number }> {
  const db = createAdminClient();
  const { data: existing, error: fetchErr } = await db
    .from("marketing_resources")
    .select("*")
    .eq("id", input.resourceId)
    .maybeSingle();

  if (fetchErr) return { ok: false, error: fetchErr.message, status: 500 };
  if (!existing) return { ok: false, error: "마케팅 자료를 찾을 수 없습니다.", status: 404 };

  const patch: Record<string, any> = {
    updated_by: input.actorId,
    updated_at: new Date().toISOString(),
  };

  if (input.name !== undefined) {
    const trimmed = input.name.trim();
    if (!trimmed) return { ok: false, error: "자료명은 비워둘 수 없습니다.", status: 400 };
    patch.name = trimmed;
  }
  if (input.slug !== undefined) {
    const normalized = normalizeResourceSlug(input.slug);
    if (!isValidResourceSlug(normalized)) {
      return {
        ok: false,
        error: "공개 URL 슬러그는 영문 소문자, 숫자, 하이픈(-)으로 2~120자 이내여야 합니다.",
        status: 400,
      };
    }
    if (normalized !== existing.slug) {
      const { data: dup } = await db
        .from("marketing_resources")
        .select("id")
        .eq("slug", normalized)
        .neq("id", input.resourceId)
        .maybeSingle();
      if (dup) {
        return { ok: false, error: `이미 사용 중인 슬러그입니다: "${normalized}"`, status: 409 };
      }
      patch.slug = normalized;
    }
  }
  if (input.category !== undefined) {
    if (!isValidCategory(input.category)) {
      return { ok: false, error: "유효하지 않은 자료 분류입니다.", status: 400 };
    }
    patch.category = input.category;
  }
  if (input.language !== undefined) {
    if (!isValidLanguage(input.language)) {
      return { ok: false, error: "유효하지 않은 언어 코드입니다.", status: 400 };
    }
    patch.language = input.language;
  }
  if (input.description !== undefined) {
    patch.description = input.description?.trim() || null;
  }

  const { data: updated, error: updErr } = await db
    .from("marketing_resources")
    .update(patch)
    .eq("id", input.resourceId)
    .select("*")
    .single();

  if (updErr || !updated) {
    return { ok: false, error: updErr?.message || "자료 수정 실패", status: 500 };
  }

  await recordMarketingResourceAudit({
    resourceId: input.resourceId,
    action: "UPDATE_META",
    actorId: input.actorId,
    actorEmail: input.actorEmail,
    summary: `Updated metadata for "${updated.name}"`,
    metadata: { patch },
  });

  const detail = await getMarketingResourceDetail(input.resourceId);
  if (!detail.ok) return detail;
  return { ok: true, resource: detail.data.resource };
}

/**
 * Uploads a new PDF version strictly in DRAFT status.
 * Never mutates `current_published_version_id`; if upload or DB insert fails,
 * the live published version remains 100% intact.
 */
export async function uploadMarketingResourceDraftVersion(input: {
  resourceId: string;
  fileBuffer: Buffer;
  fileName: string;
  mimeType?: string | null;
  versionLabel?: string | null;
  changeNotes?: string | null;
  actorId: string;
  actorEmail: string;
}): Promise<
  | { ok: true; version: MarketingResourceVersionItem; resource: MarketingResourceItem }
  | { ok: false; error: string; status: number }
> {
  const db = createAdminClient();
  const { data: existing, error: fetchErr } = await db
    .from("marketing_resources")
    .select("*")
    .eq("id", input.resourceId)
    .maybeSingle();

  if (fetchErr) return { ok: false, error: fetchErr.message, status: 500 };
  if (!existing) return { ok: false, error: "마케팅 자료를 찾을 수 없습니다.", status: 404 };

  const validation = await validateMarketingPdfUpload(
    input.fileBuffer,
    input.fileName,
    input.mimeType
  );
  if (!validation.ok) {
    return { ok: false, error: validation.error, status: 400 };
  }

  const { data: latestVersions } = await db
    .from("marketing_resource_versions")
    .select("version_number")
    .eq("resource_id", input.resourceId)
    .order("version_number", { ascending: false })
    .limit(1);

  const nextVersionNumber = (latestVersions?.[0]?.version_number ?? 0) + 1;
  const versionLabel =
    input.versionLabel?.trim() || `v${nextVersionNumber}.0`;

  const storagePath = buildMarketingResourceStoragePath(
    input.resourceId,
    validation.meta.sha256
  );

  const { error: uploadErr } = await db.storage
    .from(BRAND_COMMS_STORAGE_BUCKET)
    .upload(storagePath, input.fileBuffer, {
      contentType: "application/pdf",
      upsert: false,
    });

  if (uploadErr) {
    return {
      ok: false,
      error: `Storage 업로드 실패 (기존 게시 버전 유지됨): ${uploadErr.message}`,
      status: 500,
    };
  }

  const { data: versionRow, error: insertErr } = await db
    .from("marketing_resource_versions")
    .insert({
      resource_id: input.resourceId,
      version_number: nextVersionNumber,
      version_label: versionLabel,
      status: "DRAFT",
      file_name: validation.meta.fileName,
      storage_path: storagePath,
      mime_type: "application/pdf",
      file_size: validation.meta.fileSize,
      file_sha256: validation.meta.sha256,
      page_count: validation.meta.pageCount,
      change_notes: input.changeNotes?.trim() || null,
      uploaded_by: input.actorId,
      uploaded_by_email: input.actorEmail,
    })
    .select("*")
    .single();

  if (insertErr || !versionRow) {
    // Cleanup orphaned uploaded file on DB failure; live published version untouched
    await db.storage.from(BRAND_COMMS_STORAGE_BUCKET).remove([storagePath]);
    return {
      ok: false,
      error: `버전 DB 저장 실패 (기존 게시 버전 유지됨): ${insertErr?.message || "Unknown error"}`,
      status: 500,
    };
  }

  await db
    .from("marketing_resources")
    .update({
      updated_by: input.actorId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", input.resourceId);

  await recordMarketingResourceAudit({
    resourceId: input.resourceId,
    versionId: versionRow.id,
    action: "UPLOAD_VERSION",
    actorId: input.actorId,
    actorEmail: input.actorEmail,
    summary: `Uploaded Draft ${versionLabel} (#${nextVersionNumber}): "${validation.meta.fileName}"`,
    metadata: {
      version_number: nextVersionNumber,
      version_label: versionLabel,
      file_name: validation.meta.fileName,
      file_size: validation.meta.fileSize,
      page_count: validation.meta.pageCount,
      sha256: validation.meta.sha256,
    },
  });

  const detail = await getMarketingResourceDetail(input.resourceId);
  if (!detail.ok) return detail;

  return {
    ok: true,
    version: versionRow as MarketingResourceVersionItem,
    resource: detail.data.resource,
  };
}

/**
 * Publishes or restores a specific version as the live public version for the resource.
 * Archives any previously PUBLISHED version and sets `is_public_approved = true` & `status = 'PUBLISHED'`.
 */
export async function publishMarketingResourceVersion(input: {
  resourceId: string;
  versionId: string;
  isRestore?: boolean;
  actorId: string;
  actorEmail: string;
}): Promise<{ ok: true; data: MarketingResourceDetailResponse } | { ok: false; error: string; status: number }> {
  const db = createAdminClient();
  const [resRow, verRow] = await Promise.all([
    db.from("marketing_resources").select("*").eq("id", input.resourceId).maybeSingle(),
    db
      .from("marketing_resource_versions")
      .select("*")
      .eq("id", input.versionId)
      .eq("resource_id", input.resourceId)
      .maybeSingle(),
  ]);

  if (resRow.error || !resRow.data) {
    return { ok: false, error: "마케팅 자료를 찾을 수 없습니다.", status: 404 };
  }
  if (verRow.error || !verRow.data) {
    return { ok: false, error: "선택한 PDF 버전을 찾을 수 없습니다.", status: 404 };
  }

  const nowIso = new Date().toISOString();
  const prevPublishedId = resRow.data.current_published_version_id as string | null;

  // 1. Archive previous PUBLISHED versions of this resource (excluding target)
  await db
    .from("marketing_resource_versions")
    .update({ status: "ARCHIVED" })
    .eq("resource_id", input.resourceId)
    .eq("status", "PUBLISHED")
    .neq("id", input.versionId);

  // 2. Mark target version PUBLISHED
  const { error: verUpdErr } = await db
    .from("marketing_resource_versions")
    .update({
      status: "PUBLISHED",
      published_by: input.actorId,
      published_by_email: input.actorEmail,
      published_at: nowIso,
    })
    .eq("id", input.versionId);

  if (verUpdErr) {
    return { ok: false, error: verUpdErr.message, status: 500 };
  }

  // 3. Switch live pointer & explicitly approve public access
  const { error: resUpdErr } = await db
    .from("marketing_resources")
    .update({
      status: "PUBLISHED",
      is_public_approved: true,
      current_published_version_id: input.versionId,
      published_at: nowIso,
      unpublished_at: null,
      updated_by: input.actorId,
      updated_at: nowIso,
    })
    .eq("id", input.resourceId);

  if (resUpdErr) {
    return { ok: false, error: resUpdErr.message, status: 500 };
  }

  await recordMarketingResourceAudit({
    resourceId: input.resourceId,
    versionId: input.versionId,
    action: input.isRestore ? "RESTORE_VERSION" : "PUBLISH_VERSION",
    actorId: input.actorId,
    actorEmail: input.actorEmail,
    summary: `${input.isRestore ? "Restored" : "Published"} ${verRow.data.version_label} (#${verRow.data.version_number}) as active public PDF`,
    metadata: {
      previous_published_version_id: prevPublishedId,
      new_published_version_id: input.versionId,
      version_label: verRow.data.version_label,
      file_name: verRow.data.file_name,
    },
  });

  return await getMarketingResourceDetail(input.resourceId);
}

/**
 * Unpublishes a marketing resource, immediately blocking external /resources/[slug] downloads.
 */
export async function unpublishMarketingResource(input: {
  resourceId: string;
  actorId: string;
  actorEmail: string;
}): Promise<{ ok: true; data: MarketingResourceDetailResponse } | { ok: false; error: string; status: number }> {
  const db = createAdminClient();
  const { data: existing } = await db
    .from("marketing_resources")
    .select("*")
    .eq("id", input.resourceId)
    .maybeSingle();

  if (!existing) {
    return { ok: false, error: "마케팅 자료를 찾을 수 없습니다.", status: 404 };
  }

  const nowIso = new Date().toISOString();
  const { error } = await db
    .from("marketing_resources")
    .update({
      status: "UNPUBLISHED",
      is_public_approved: false,
      unpublished_at: nowIso,
      updated_by: input.actorId,
      updated_at: nowIso,
    })
    .eq("id", input.resourceId);

  if (error) {
    return { ok: false, error: error.message, status: 500 };
  }

  await recordMarketingResourceAudit({
    resourceId: input.resourceId,
    versionId: existing.current_published_version_id ?? null,
    action: "UNPUBLISH",
    actorId: input.actorId,
    actorEmail: input.actorEmail,
    summary: `Unpublished marketing resource "${existing.name}" (public download disabled)`,
    metadata: { slug: existing.slug },
  });

  return await getMarketingResourceDetail(input.resourceId);
}

/**
 * Resolves a publicly approved, PUBLISHED marketing resource PDF by slug.
 * Strictly blocks DRAFT, UNPUBLISHED, unapproved, or non-existent resources.
 * Never accesses Brand Portal `brand_resources`.
 */
export async function resolvePublicMarketingResourcePdf(slugRaw: string): Promise<
  | {
      ok: true;
      bytes: Buffer;
      fileName: string;
      sha256: string;
      versionLabel: string;
      resourceName: string;
    }
  | {
      ok: false;
      reason: "NOT_FOUND" | "UNPUBLISHED" | "FILE_MISSING" | "INTEGRITY_ERROR";
      status: number;
      messageKo: string;
      messageEn: string;
    }
> {
  const slug = slugRaw.trim().toLowerCase();
  if (!isValidResourceSlug(slug)) {
    return {
      ok: false,
      reason: "NOT_FOUND",
      status: 404,
      messageKo: "요청하신 자료를 찾을 수 없습니다.",
      messageEn: "The requested marketing resource could not be found.",
    };
  }

  const db = createAdminClient();
  const { data: resource, error } = await db
    .from("marketing_resources")
    .select("id, name, slug, status, is_public_approved, current_published_version_id")
    .eq("slug", slug)
    .maybeSingle();

  if (error || !resource) {
    return {
      ok: false,
      reason: "NOT_FOUND",
      status: 404,
      messageKo: "요청하신 자료를 찾을 수 없습니다.",
      messageEn: "The requested marketing resource could not be found.",
    };
  }

  if (
    resource.status !== "PUBLISHED" ||
    !resource.is_public_approved ||
    !resource.current_published_version_id
  ) {
    return {
      ok: false,
      reason: "UNPUBLISHED",
      status: 410,
      messageKo: "이 자료는 현재 공개되지 않았거나 게시가 중지되었습니다.",
      messageEn: "This document is no longer publicly available or has been unpublished.",
    };
  }

  const { data: version, error: vErr } = await db
    .from("marketing_resource_versions")
    .select("*")
    .eq("id", resource.current_published_version_id)
    .eq("resource_id", resource.id)
    .eq("status", "PUBLISHED")
    .maybeSingle();

  if (vErr || !version || !isValidMarketingResourceStoragePath(version.storage_path)) {
    return {
      ok: false,
      reason: "FILE_MISSING",
      status: 404,
      messageKo: "게시된 PDF 파일을 찾을 수 없습니다.",
      messageEn: "The published PDF file is currently unavailable.",
    };
  }

  const { data: blob, error: dlErr } = await db.storage
    .from(BRAND_COMMS_STORAGE_BUCKET)
    .download(version.storage_path);

  if (dlErr || !blob) {
    return {
      ok: false,
      reason: "FILE_MISSING",
      status: 404,
      messageKo: "스토리지에서 PDF 파일을 불러오지 못했습니다.",
      messageEn: "Failed to retrieve the PDF file from storage.",
    };
  }

  const bytes = Buffer.from(await blob.arrayBuffer());
  const actualSha = crypto.createHash("sha256").update(bytes).digest("hex");
  if (version.file_sha256 && actualSha !== version.file_sha256) {
    console.error(
      `[MarketingResources Integrity Error] slug=${slug} expected=${version.file_sha256} actual=${actualSha}`
    );
    return {
      ok: false,
      reason: "INTEGRITY_ERROR",
      status: 500,
      messageKo: "PDF 파일 무결성 검증에 실패했습니다.",
      messageEn: "PDF file integrity verification failed.",
    };
  }

  return {
    ok: true,
    bytes,
    fileName: String(version.file_name || `${slug}.pdf`),
    sha256: actualSha,
    versionLabel: String(version.version_label || "v1.0"),
    resourceName: String(resource.name),
  };
}
