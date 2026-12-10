"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  MARKETING_RESOURCE_CATEGORIES,
  MARKETING_RESOURCE_CATEGORY_LABELS,
  MARKETING_RESOURCE_LANGUAGES,
  MARKETING_RESOURCE_LANGUAGE_LABELS,
  buildMarketingResourcePublicUrl,
  formatMarketingResourceFileSize,
  normalizeResourceSlug,
  type MarketingResourceCategory,
  type MarketingResourceDetailResponse,
  type MarketingResourceItem,
  type MarketingResourceLanguage,
  type MarketingResourceStatus,
  type MarketingResourceVersionItem,
} from "@/lib/brand-marketing/marketing-resources-types";
import { formatEasternDateTime } from "@/lib/utils/timezone";
import { stageLargeFiles } from "@/lib/files/stage-form-files";

const STATUS_BADGE: Record<MarketingResourceStatus, { label: string; className: string }> = {
  PUBLISHED: {
    label: "게시 중 (Published)",
    className:
      "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/70",
  },
  DRAFT: {
    label: "초안 (Draft)",
    className:
      "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/70",
  },
  UNPUBLISHED: {
    label: "게시 해제 (Unpublished)",
    className:
      "bg-zinc-100 text-zinc-600 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:border-zinc-700",
  },
};

const VERSION_BADGE: Record<string, string> = {
  PUBLISHED:
    "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/70",
  DRAFT:
    "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/70",
  ARCHIVED:
    "bg-zinc-100 text-zinc-600 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700",
};

export function MarketingResourcesView() {
  const [resources, setResources] = useState<MarketingResourceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>("ALL");
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Create Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createSlug, setCreateSlug] = useState("");
  const [createSlugTouched, setCreateSlugTouched] = useState(false);
  const [createCategory, setCreateCategory] =
    useState<MarketingResourceCategory>("PARTNERSHIP_INTRODUCTION");
  const [createLanguage, setCreateLanguage] = useState<MarketingResourceLanguage>("KO");
  const [createDescription, setCreateDescription] = useState("");
  const [createInitialFile, setCreateInitialFile] = useState<File | null>(null);
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Detail Drawer / Modal
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MarketingResourceDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailNotice, setDetailNotice] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Edit Meta state
  const [editName, setEditName] = useState("");
  const [editSlug, setEditSlug] = useState("");
  const [editCategory, setEditCategory] =
    useState<MarketingResourceCategory>("PARTNERSHIP_INTRODUCTION");
  const [editLanguage, setEditLanguage] = useState<MarketingResourceLanguage>("KO");
  const [editDescription, setEditDescription] = useState("");
  const [savingMeta, setSavingMeta] = useState(false);

  // Upload New Version state
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadVersionLabel, setUploadVersionLabel] = useState("");
  const [uploadChangeNotes, setUploadChangeNotes] = useState("");
  const [uploadingVersion, setUploadingVersion] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);

  // Inline PDF Preview Modal
  const [previewVersion, setPreviewVersion] = useState<{
    resourceId: string;
    version: MarketingResourceVersionItem;
  } | null>(null);

  const loadResources = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (categoryFilter !== "ALL") params.set("category", categoryFilter);
      if (statusFilter !== "ALL") params.set("status", statusFilter);
      if (search.trim()) params.set("search", search.trim());

      const res = await fetch(`/api/admin/brand-marketing/resources?${params.toString()}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data?.error || "마케팅 자료 목록을 불러오지 못했습니다.");
      } else {
        setResources(data.resources || []);
      }
    } catch {
      setError("네트워크 오류로 마케팅 자료 목록을 불러오지 못했습니다.");
    } finally {
      setLoading(false);
    }
  }, [categoryFilter, statusFilter, search]);

  useEffect(() => {
    loadResources();
  }, [loadResources]);

  const loadDetail = useCallback(async (resourceId: string) => {
    setSelectedId(resourceId);
    setDetailLoading(true);
    setDetailNotice(null);
    try {
      const res = await fetch(`/api/admin/brand-marketing/resources/${resourceId}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        setDetailNotice({ type: "error", text: data?.error || "상세 정보를 불러오지 못했습니다." });
      } else {
        setDetail(data);
        setEditName(data.resource.name);
        setEditSlug(data.resource.slug);
        setEditCategory(data.resource.category);
        setEditLanguage(data.resource.language);
        setEditDescription(data.resource.description || "");
        const nextNum = (data.versions?.[0]?.version_number ?? 0) + 1;
        setUploadVersionLabel(`v${nextNum}.0`);
        setUploadChangeNotes("");
        setUploadFile(null);
      }
    } catch {
      setDetailNotice({ type: "error", text: "네트워크 오류로 상세 정보를 불러오지 못했습니다." });
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const kpi = useMemo(() => {
    const total = resources.length;
    const published = resources.filter((r) => r.status === "PUBLISHED").length;
    const draft = resources.filter((r) => r.status === "DRAFT" || r.has_pending_draft_version).length;
    const unpublished = resources.filter((r) => r.status === "UNPUBLISHED").length;
    return { total, published, draft, unpublished };
  }, [resources]);

  const handleCopyUrl = async (id: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopiedId(id);
    setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 2000);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    setCreateSubmitting(true);
    try {
      const res = await fetch("/api/admin/brand-marketing/resources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: createName,
          slug: createSlug,
          category: createCategory,
          language: createLanguage,
          description: createDescription || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setCreateError(data?.error || "자료 등록에 실패했습니다.");
        setCreateSubmitting(false);
        return;
      }

      const createdId = data.resource.id as string;

      // Optional initial PDF upload (as v1.0 Draft)
      if (createInitialFile) {
        const fd = new FormData();
        fd.append("file", createInitialFile);
        fd.append("version_label", "v1.0");
        fd.append("change_notes", "Initial PDF upload");
        const stagedFd = await stageLargeFiles(fd);
        const upRes = await fetch(`/api/admin/brand-marketing/resources/${createdId}/versions`, {
          method: "POST",
          body: stagedFd,
        });
        if (!upRes.ok) {
          const upData = await upRes.json().catch(() => ({}));
          setCreateError(
            `자료 메타데이터는 생성되었으나 PDF 업로드에 실패했습니다: ${upData?.error || "Unknown error"}`
          );
          await loadResources();
          setCreateSubmitting(false);
          return;
        }
      }

      setShowCreateModal(false);
      setCreateName("");
      setCreateSlug("");
      setCreateSlugTouched(false);
      setCreateDescription("");
      setCreateInitialFile(null);
      await loadResources();
      await loadDetail(createdId);
    } catch {
      setCreateError("요청 처리 중 오류가 발생했습니다.");
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId) return;
    setSavingMeta(true);
    setDetailNotice(null);
    try {
      const res = await fetch(`/api/admin/brand-marketing/resources/${selectedId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editName,
          slug: editSlug,
          category: editCategory,
          language: editLanguage,
          description: editDescription,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setDetailNotice({ type: "error", text: data?.error || "자료 정보 수정에 실패했습니다." });
      } else {
        setDetailNotice({ type: "success", text: "자료 정보가 저장되었습니다." });
        await loadDetail(selectedId);
        await loadResources();
      }
    } catch {
      setDetailNotice({ type: "error", text: "네트워크 오류로 수정에 실패했습니다." });
    } finally {
      setSavingMeta(false);
    }
  };

  const handleUploadNewVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !uploadFile) return;
    setUploadingVersion(true);
    setDetailNotice(null);
    try {
      const fd = new FormData();
      fd.append("file", uploadFile);
      if (uploadVersionLabel.trim()) fd.append("version_label", uploadVersionLabel.trim());
      if (uploadChangeNotes.trim()) fd.append("change_notes", uploadChangeNotes.trim());
      const stagedFd = await stageLargeFiles(fd);

      const res = await fetch(`/api/admin/brand-marketing/resources/${selectedId}/versions`, {
        method: "POST",
        body: stagedFd,
      });
      const data = await res.json();
      if (!res.ok) {
        setDetailNotice({
          type: "error",
          text: data?.error || "신규 PDF 버전 업로드에 실패했습니다. (기존 게시 버전은 유지됩니다.)",
        });
      } else {
        setDetailNotice({
          type: "success",
          text: `신규 버전(${data.version.version_label})이 Draft 상태로 등록되었습니다. 미리보기 검토 후 '이 버전 게시'를 눌러 공개 전환하세요.`,
        });
        await loadDetail(selectedId);
        await loadResources();
      }
    } catch {
      setDetailNotice({
        type: "error",
        text: "업로드 중 오류가 발생했습니다. 기존 게시 버전은 안전하게 유지됩니다.",
      });
    } finally {
      setUploadingVersion(false);
    }
  };

  const handlePublishOrRestore = async (versionId: string, isRestore: boolean) => {
    if (!selectedId) return;
    setActionBusyId(versionId);
    setDetailNotice(null);
    try {
      const res = await fetch(`/api/admin/brand-marketing/resources/${selectedId}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: isRestore ? "restore" : "publish",
          version_id: versionId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setDetailNotice({ type: "error", text: data?.error || "버전 게시 처리에 실패했습니다." });
      } else {
        setDetail(data);
        setDetailNotice({
          type: "success",
          text: isRestore
            ? "선택한 이전 버전으로 복원되어 공개 URL에 즉시 반영되었습니다."
            : "선택한 버전이 공개 게시되었습니다. 이제 고정 URL에서 최신 PDF가 제공됩니다.",
        });
        await loadResources();
      }
    } catch {
      setDetailNotice({ type: "error", text: "게시 처리 중 네트워크 오류가 발생했습니다." });
    } finally {
      setActionBusyId(null);
    }
  };

  const handleUnpublish = async () => {
    if (!selectedId) return;
    if (
      !confirm(
        "이 마케팅 자료의 게시를 해제하시겠습니까? 해제 즉시 외부 이메일의 공개 다운로드 URL 접근이 차단됩니다."
      )
    ) {
      return;
    }
    setActionBusyId("unpublish");
    setDetailNotice(null);
    try {
      const res = await fetch(`/api/admin/brand-marketing/resources/${selectedId}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unpublish" }),
      });
      const data = await res.json();
      if (!res.ok) {
        setDetailNotice({ type: "error", text: data?.error || "게시 해제에 실패했습니다." });
      } else {
        setDetail(data);
        setDetailNotice({
          type: "success",
          text: "게시가 해제되었습니다. 외부 다운로드 URL 접근이 즉시 차단됩니다.",
        });
        await loadResources();
      }
    } catch {
      setDetailNotice({ type: "error", text: "게시 해제 중 네트워크 오류가 발생했습니다." });
    } finally {
      setActionBusyId(null);
    }
  };

  return (
    <div className="space-y-6" data-testid="marketing-resources-view">
      {/* Header & KPI Strip */}
      <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-zinc-900 dark:text-zinc-100">
                Marketing Resources (마케팅 PDF 자료실)
              </h2>
              <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300">
                공개 다운로드 · 버전 관리
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              이메일 캠페인 CTA에 연결되는 외부 공개용 마케팅 PDF를 중앙 관리합니다. Brand Portal 비공개 자료와 완전히 분리되어 운영됩니다.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              setCreateError(null);
              setShowCreateModal(true);
            }}
            data-testid="marketing-resource-create-btn"
            className="rounded-lg bg-zinc-950 px-4 py-2 text-xs font-bold text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200 transition-colors cursor-pointer"
          >
            + 신규 마케팅 자료 등록
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
            <div className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">전체 자료</div>
            <div className="mt-1 text-xl font-extrabold tabular-nums text-zinc-900 dark:text-zinc-100">
              {kpi.total}
            </div>
          </div>
          <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/40 p-3 dark:border-emerald-900/60 dark:bg-emerald-950/20">
            <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
              공개 게시 중
            </div>
            <div className="mt-1 text-xl font-extrabold tabular-nums text-emerald-700 dark:text-emerald-300">
              {kpi.published}
            </div>
          </div>
          <div className="rounded-lg border border-amber-200/80 bg-amber-50/40 p-3 dark:border-amber-900/60 dark:bg-amber-950/20">
            <div className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
              초안 / 검토 대기
            </div>
            <div className="mt-1 text-xl font-extrabold tabular-nums text-amber-700 dark:text-amber-300">
              {kpi.draft}
            </div>
          </div>
          <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
            <div className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">게시 해제됨</div>
            <div className="mt-1 text-xl font-extrabold tabular-nums text-zinc-700 dark:text-zinc-300">
              {kpi.unpublished}
            </div>
          </div>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-zinc-200 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="자료명, 슬러그, 설명, 파일명 검색..."
          className="min-w-[220px] flex-1 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
        />

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          aria-label="자료 분류 필터"
          className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
        >
          <option value="ALL">전체 분류 (All Categories)</option>
          {MARKETING_RESOURCE_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {MARKETING_RESOURCE_CATEGORY_LABELS[cat].en} ({MARKETING_RESOURCE_CATEGORY_LABELS[cat].ko})
            </option>
          ))}
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="게시 상태 필터"
          className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
        >
          <option value="ALL">전체 상태 (All Status)</option>
          <option value="PUBLISHED">게시 중 (Published)</option>
          <option value="DRAFT">초안 (Draft)</option>
          <option value="UNPUBLISHED">게시 해제 (Unpublished)</option>
        </select>

        <button
          type="button"
          onClick={loadResources}
          className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800 cursor-pointer"
        >
          새로고침
        </button>
      </div>

      {/* Error Notice */}
      {error && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 p-4 text-xs font-semibold text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">
          ⚠️ {error}
        </div>
      )}

      {/* Resources Table */}
      <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[960px] text-left text-xs">
            <thead className="border-b border-zinc-200 bg-zinc-50 text-[11px] font-bold uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950/70 dark:text-zinc-400">
              <tr>
                <th className="px-4 py-3">Resource Name</th>
                <th className="px-4 py-3">Category</th>
                <th className="px-4 py-3">Language</th>
                <th className="px-4 py-3">Version / PDF</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Public Download URL</th>
                <th className="px-4 py-3">Updated (ET)</th>
                <th className="px-4 py-3 text-right">Manage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-zinc-500 dark:text-zinc-400">
                    마케팅 자료 목록을 불러오는 중입니다...
                  </td>
                </tr>
              ) : resources.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-zinc-500 dark:text-zinc-400">
                    등록된 마케팅 자료가 없습니다. 상단의 &quot;+ 신규 마케팅 자료 등록&quot; 버튼을 눌러 첫 PDF 자료를 등록해 주세요.
                  </td>
                </tr>
              ) : (
                resources.map((item) => {
                  const statusMeta = STATUS_BADGE[item.status];
                  const activeVer = item.current_published_version ?? item.latest_version;
                  return (
                    <tr
                      key={item.id}
                      className="hover:bg-zinc-50/70 dark:hover:bg-zinc-800/40 transition-colors"
                    >
                      <td className="px-4 py-3.5 max-w-[260px]">
                        <div className="font-bold text-zinc-900 dark:text-zinc-100 truncate">
                          {item.name}
                        </div>
                        {item.description && (
                          <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-1">
                            {item.description}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <span className="rounded bg-zinc-100 px-2 py-0.5 text-[11px] font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                          {MARKETING_RESOURCE_CATEGORY_LABELS[item.category]?.en || item.category}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap font-mono text-[11px] text-zinc-700 dark:text-zinc-300">
                        {item.language}
                      </td>
                      <td className="px-4 py-3.5">
                        {activeVer ? (
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono font-bold text-zinc-900 dark:text-zinc-100">
                                {activeVer.version_label}
                              </span>
                              <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                                ({formatMarketingResourceFileSize(activeVer.file_size)}
                                {activeVer.page_count ? ` · ${activeVer.page_count}p` : ""})
                              </span>
                            </div>
                            <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate max-w-[200px]">
                              {activeVer.file_name}
                            </div>
                            {item.has_pending_draft_version && item.status === "PUBLISHED" && (
                              <span className="inline-block rounded bg-amber-100 px-1.5 py-0.2 text-[10px] font-bold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                                새 Draft 버전 대기 중
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-zinc-400">PDF 미등록</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold ${statusMeta.className}`}
                        >
                          {statusMeta.label}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-1.5">
                          <code className="max-w-[220px] truncate rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
                            /resources/{item.slug}
                          </code>
                          <button
                            type="button"
                            onClick={() => handleCopyUrl(item.id, item.public_url)}
                            className="rounded border border-zinc-200 bg-white px-2 py-0.5 text-[10px] font-bold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 cursor-pointer"
                          >
                            {copiedId === item.id ? "✓ 복사됨" : "URL 복사"}
                          </button>
                        </div>
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                        {formatEasternDateTime(item.updated_at)}
                      </td>
                      <td className="px-4 py-3.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => loadDetail(item.id)}
                          className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-[11px] font-bold text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700 cursor-pointer"
                        >
                          상세 · 버전 관리
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Resource Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-xl rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900 overflow-hidden">
            <div className="flex items-center justify-between border-b border-zinc-200 px-6 py-4 dark:border-zinc-800">
              <h3 className="text-sm font-bold text-zinc-900 dark:text-white">
                신규 마케팅 자료 등록 (New Marketing Resource)
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="space-y-4 p-6">
              {createError && (
                <div className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
                  {createError}
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-bold text-zinc-800 dark:text-zinc-200">
                  자료명 (Resource Name) *
                </label>
                <input
                  type="text"
                  required
                  value={createName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCreateName(val);
                    if (!createSlugTouched) {
                      setCreateSlug(normalizeResourceSlug(val));
                    }
                  }}
                  placeholder="예: K SELECT 2026 Partnership Introduction (KR)"
                  className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-zinc-800 dark:text-zinc-200">
                  고정 공개 URL 슬러그 (Public Slug) *
                </label>
                <input
                  type="text"
                  required
                  value={createSlug}
                  onChange={(e) => {
                    setCreateSlugTouched(true);
                    setCreateSlug(normalizeResourceSlug(e.target.value));
                  }}
                  placeholder="예: partnership-kr"
                  className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
                <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                  공개 URL:{" "}
                  <code className="font-mono text-sky-600 dark:text-sky-400">
                    {buildMarketingResourcePublicUrl(createSlug || "your-slug")}
                  </code>
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-bold text-zinc-800 dark:text-zinc-200">
                    분류 (Category) *
                  </label>
                  <select
                    value={createCategory}
                    onChange={(e) => setCreateCategory(e.target.value as MarketingResourceCategory)}
                    className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  >
                    {MARKETING_RESOURCE_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {MARKETING_RESOURCE_CATEGORY_LABELS[cat].en} (
                        {MARKETING_RESOURCE_CATEGORY_LABELS[cat].ko})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-zinc-800 dark:text-zinc-200">
                    언어 (Language) *
                  </label>
                  <select
                    value={createLanguage}
                    onChange={(e) => setCreateLanguage(e.target.value as MarketingResourceLanguage)}
                    className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  >
                    {MARKETING_RESOURCE_LANGUAGES.map((lang) => (
                      <option key={lang} value={lang}>
                        {MARKETING_RESOURCE_LANGUAGE_LABELS[lang].ko}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-zinc-800 dark:text-zinc-200">
                  설명 (Description)
                </label>
                <textarea
                  rows={2}
                  value={createDescription}
                  onChange={(e) => setCreateDescription(e.target.value)}
                  placeholder="이 자료의 용도 및 대상 수신자를 간략히 기록하세요."
                  className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-zinc-800 dark:text-zinc-200">
                  초기 PDF 파일 (선택 · 최대 25MB, Draft v1.0으로 안전 등록)
                </label>
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  onChange={(e) => setCreateInitialFile(e.target.files?.[0] || null)}
                  className="w-full rounded-lg border border-dashed border-zinc-300 bg-zinc-50 px-3 py-2 text-xs text-zinc-700 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300"
                />
              </div>

              <div className="flex justify-end gap-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="rounded-lg border border-zinc-300 px-4 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  취소
                </button>
                <button
                  type="submit"
                  disabled={createSubmitting}
                  className="rounded-lg bg-zinc-950 px-5 py-2 text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200 cursor-pointer"
                >
                  {createSubmitting ? "등록 중..." : "Draft로 등록"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Detail & Version Management Modal */}
      {selectedId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-5 backdrop-blur-xs">
          <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
            <div className="flex items-center justify-between border-b border-zinc-200 px-6 py-4 dark:border-zinc-800">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="truncate text-sm font-bold text-zinc-900 dark:text-white">
                    {detail?.resource.name || "마케팅 자료 상세 및 버전 관리"}
                  </h3>
                  {detail && (
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${STATUS_BADGE[detail.resource.status].className}`}
                    >
                      {STATUS_BADGE[detail.resource.status].label}
                    </span>
                  )}
                </div>
                {detail && (
                  <p className="mt-0.5 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                    {detail.resource.public_url}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedId(null);
                  setDetail(null);
                }}
                className="rounded p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto p-6">
              {detailLoading && !detail ? (
                <div className="py-10 text-center text-xs text-zinc-500">불러오는 중...</div>
              ) : (
                detail && (
                  <>
                    {detailNotice && (
                      <div
                        className={`rounded-lg border p-3 text-xs font-semibold ${
                          detailNotice.type === "success"
                            ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                            : "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300"
                        }`}
                      >
                        {detailNotice.text}
                      </div>
                    )}

                    {/* Public URL & Live Controls */}
                    <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs font-bold text-zinc-900 dark:text-zinc-100">
                          고정 공개 다운로드 URL (Fixed Public HTTPS URL)
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleCopyUrl(detail.resource.id, detail.resource.public_url)}
                            className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-[11px] font-bold text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
                          >
                            {copiedId === detail.resource.id ? "✓ URL 복사 완료" : "공개 URL 복사"}
                          </button>
                          {detail.resource.status === "PUBLISHED" && (
                            <>
                              <a
                                href={`/resources/${detail.resource.slug}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-500"
                              >
                                공개 PDF 열기 ↗
                              </a>
                              <button
                                type="button"
                                disabled={actionBusyId === "unpublish"}
                                onClick={handleUnpublish}
                                className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 text-[11px] font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300 cursor-pointer"
                              >
                                {actionBusyId === "unpublish" ? "해제 중..." : "게시 해제 (Unpublish)"}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      <code className="block rounded-lg border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-sky-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-sky-400">
                        {detail.resource.public_url}
                      </code>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {detail.resource.status === "PUBLISHED"
                          ? `현재 공개 버전: ${detail.resource.current_published_version?.version_label || "-"} (${detail.resource.current_published_version?.file_name || "-"}). 신규 버전을 게시하면 동일한 URL에서 자동으로 최신 PDF가 제공됩니다.`
                          : "현재 비공개(Draft/Unpublished) 상태입니다. 외부 수신자 접근이 차단되어 있으며, 아래에서 PDF 버전을 검토 후 '이 버전 게시'를 눌러야 공개됩니다."}
                      </p>
                    </div>

                    {/* Upload New Draft PDF Version */}
                    <form
                      onSubmit={handleUploadNewVersion}
                      className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900 space-y-3"
                    >
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold text-zinc-900 dark:text-zinc-100">
                          신규 PDF 버전 업로드 (Upload New Draft Version)
                        </h4>
                        <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                          Draft로 먼저 등록되며 기존 공개 버전은 유지됩니다
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div className="sm:col-span-2">
                          <input
                            type="file"
                            required
                            accept="application/pdf,.pdf"
                            onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                            className="w-full rounded-lg border border-dashed border-zinc-300 bg-zinc-50 px-3 py-2 text-xs text-zinc-700 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300"
                          />
                        </div>
                        <div>
                          <input
                            type="text"
                            value={uploadVersionLabel}
                            onChange={(e) => setUploadVersionLabel(e.target.value)}
                            placeholder="예: v2.0"
                            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                          />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={uploadChangeNotes}
                          onChange={(e) => setUploadChangeNotes(e.target.value)}
                          placeholder="변경 사유 / 버전 메모 (예: 2026 Q2 리테일 네트워크 커버리지 업데이트)"
                          className="min-w-[200px] flex-1 rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                        />
                        <button
                          type="submit"
                          disabled={uploadingVersion || !uploadFile}
                          className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-500 disabled:opacity-50 cursor-pointer"
                        >
                          {uploadingVersion ? "업로드 중..." : "신규 Draft 버전 등록"}
                        </button>
                      </div>
                    </form>

                    {/* Version History Table */}
                    <div className="space-y-2.5">
                      <h4 className="text-xs font-bold text-zinc-900 dark:text-zinc-100">
                        PDF 버전 이력 ({detail.versions.length}건)
                      </h4>
                      {detail.versions.length === 0 ? (
                        <div className="rounded-lg border border-zinc-200 p-4 text-center text-xs text-zinc-500 dark:border-zinc-800">
                          아직 업로드된 PDF 버전이 없습니다. 위에서 첫 번째 PDF를 업로드해 주세요.
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {detail.versions.map((ver) => {
                            const isCurrentLive =
                              detail.resource.status === "PUBLISHED" &&
                              detail.resource.current_published_version_id === ver.id;
                            return (
                              <div
                                key={ver.id}
                                className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 ${
                                  isCurrentLive
                                    ? "border-emerald-300 bg-emerald-50/40 dark:border-emerald-800/80 dark:bg-emerald-950/20"
                                    : "border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950/50"
                                }`}
                              >
                                <div className="min-w-0 space-y-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono text-xs font-bold text-zinc-900 dark:text-white">
                                      {ver.version_label} (#{ver.version_number})
                                    </span>
                                    <span
                                      className={`rounded-full border px-2 py-0.2 text-[10px] font-bold ${VERSION_BADGE[ver.status] || ""}`}
                                    >
                                      {isCurrentLive ? "현재 공개 버전 (LIVE)" : ver.status}
                                    </span>
                                    <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                      {formatMarketingResourceFileSize(ver.file_size)}
                                      {ver.page_count ? ` · ${ver.page_count} pages` : ""}
                                    </span>
                                  </div>
                                  <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300 truncate">
                                    {ver.file_name}
                                  </div>
                                  {ver.change_notes && (
                                    <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                      메모: {ver.change_notes}
                                    </div>
                                  )}
                                  <div className="text-[10px] text-zinc-400 dark:text-zinc-500">
                                    업로드: {ver.uploaded_by_email || "-"} ·{" "}
                                    {formatEasternDateTime(ver.created_at)} ET
                                    {ver.published_at && (
                                      <>
                                        {" "}
                                        | 게시: {ver.published_by_email || "-"} ·{" "}
                                        {formatEasternDateTime(ver.published_at)} ET
                                      </>
                                    )}
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setPreviewVersion({
                                        resourceId: detail.resource.id,
                                        version: ver,
                                      })
                                    }
                                    className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
                                  >
                                    미리보기
                                  </button>
                                  <a
                                    href={`/api/admin/brand-marketing/resources/${detail.resource.id}/versions/${ver.id}/file?disposition=attachment`}
                                    className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                                  >
                                    다운로드
                                  </a>
                                  {!isCurrentLive && (
                                    <button
                                      type="button"
                                      disabled={actionBusyId === ver.id}
                                      onClick={() =>
                                        handlePublishOrRestore(ver.id, ver.status === "ARCHIVED")
                                      }
                                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
                                    >
                                      {actionBusyId === ver.id
                                        ? "처리 중..."
                                        : ver.status === "ARCHIVED"
                                          ? "이 버전으로 복원"
                                          : "이 버전 게시"}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Edit Metadata Form */}
                    <form
                      onSubmit={handleSaveMeta}
                      className="rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 dark:border-zinc-800 dark:bg-zinc-950/40 space-y-3"
                    >
                      <h4 className="text-xs font-bold text-zinc-900 dark:text-zinc-100">
                        자료 기본 정보 수정
                      </h4>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
                            자료명
                          </label>
                          <input
                            type="text"
                            required
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
                            공개 슬러그
                          </label>
                          <input
                            type="text"
                            required
                            value={editSlug}
                            onChange={(e) => setEditSlug(normalizeResourceSlug(e.target.value))}
                            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
                            분류
                          </label>
                          <select
                            value={editCategory}
                            onChange={(e) =>
                              setEditCategory(e.target.value as MarketingResourceCategory)
                            }
                            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                          >
                            {MARKETING_RESOURCE_CATEGORIES.map((cat) => (
                              <option key={cat} value={cat}>
                                {MARKETING_RESOURCE_CATEGORY_LABELS[cat].en} (
                                {MARKETING_RESOURCE_CATEGORY_LABELS[cat].ko})
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
                            언어
                          </label>
                          <select
                            value={editLanguage}
                            onChange={(e) =>
                              setEditLanguage(e.target.value as MarketingResourceLanguage)
                            }
                            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                          >
                            {MARKETING_RESOURCE_LANGUAGES.map((lang) => (
                              <option key={lang} value={lang}>
                                {MARKETING_RESOURCE_LANGUAGE_LABELS[lang].ko}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="sm:col-span-2">
                          <label className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
                            설명
                          </label>
                          <textarea
                            rows={2}
                            value={editDescription}
                            onChange={(e) => setEditDescription(e.target.value)}
                            className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                          />
                        </div>
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={savingMeta}
                          className="rounded-lg bg-zinc-900 px-4 py-1.5 text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200 cursor-pointer"
                        >
                          {savingMeta ? "저장 중..." : "기본 정보 저장"}
                        </button>
                      </div>
                    </form>

                    {/* Audit History */}
                    {detail.audit_logs.length > 0 && (
                      <div className="space-y-2">
                        <h4 className="text-xs font-bold text-zinc-900 dark:text-zinc-100">
                          변경 및 게시 이력 (Audit Log)
                        </h4>
                        <div className="max-h-48 overflow-y-auto rounded-lg border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-100 dark:divide-zinc-800 text-[11px]">
                          {detail.audit_logs.map((log) => (
                            <div
                              key={log.id}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                            >
                              <div className="flex items-center gap-2">
                                <span className="rounded bg-zinc-100 px-1.5 py-0.2 font-mono text-[10px] font-bold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                                  {log.action}
                                </span>
                                <span className="text-zinc-700 dark:text-zinc-300">
                                  {log.summary}
                                </span>
                              </div>
                              <span className="font-mono text-[10px] text-zinc-400">
                                {log.actor_email || "-"} · {formatEasternDateTime(log.created_at)} ET
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )
              )}
            </div>
          </div>
        </div>
      )}

      {/* Inline PDF Preview Modal */}
      {previewVersion && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-zinc-900">
            <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3 dark:border-zinc-800">
              <div className="flex items-center gap-2 text-xs font-bold text-zinc-900 dark:text-white">
                <span>PDF 미리보기:</span>
                <span className="font-mono">{previewVersion.version.version_label}</span>
                <span className="text-zinc-500 dark:text-zinc-400">
                  ({previewVersion.version.file_name})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPreviewVersion(null)}
                className="rounded px-2 py-1 text-xs font-bold text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                닫기 ✕
              </button>
            </div>
            <iframe
              title={`PDF Preview ${previewVersion.version.file_name}`}
              src={`/api/admin/brand-marketing/resources/${previewVersion.resourceId}/versions/${previewVersion.version.id}/file?disposition=inline`}
              className="h-full w-full flex-1 bg-zinc-950"
            />
          </div>
        </div>
      )}
    </div>
  );
}
