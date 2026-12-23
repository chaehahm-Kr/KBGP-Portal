"use client";

import React, { useEffect, useMemo, useState } from "react";
import { updateSourcingCompanyOverviewAction } from "@/lib/brand-sourcing/actions";
import {
  normalizeAndValidateWebsiteUrl,
  validateBusinessRegistrationNumber,
  validateContactEmail,
  type ExplicitWebsiteOperationsInput,
  type SourcingWebsiteLabel,
} from "@/lib/brand-sourcing/candidate-overview-edit";

interface EditableWebsiteRow {
  localKey: string;
  id?: string | null;
  url: string;
  label: SourcingWebsiteLabel;
  isPrimary: boolean;
  source?: "SOURCE_EXHIBITION" | "OFFICIAL_WEBSITE" | "MANUAL";
}

interface CandidateOverviewCardProps {
  candidate: any;
  activeContacts: any[];
  canEdit: boolean;
  renderStatusBadge: (status: string) => React.ReactNode;
  onGradeChange: (companyId: string, grade: "A" | "B" | "C" | "UNRATED") => void;
  onSaved: (freshCandidate: any, message: string) => void;
  onReloadCandidate: () => void;
  onJumpToContacts: () => void;
  onDirtyChange: (isDirty: boolean) => void;
}

const WEBSITE_LABELS: Array<{ value: SourcingWebsiteLabel; label: string }> = [
  { value: "OFFICIAL", label: "Official (공식)" },
  { value: "BRAND", label: "Brand (브랜드)" },
  { value: "SHOP", label: "Shop (스토어)" },
  { value: "OTHER", label: "Other (기타)" },
];

function buildWebsiteRows(candidate: any): EditableWebsiteRow[] {
  const raw = Array.isArray(candidate?.sourcing_websites) ? candidate.sourcing_websites : [];
  if (raw.length === 0) return [];
  const hasPrimary = raw.some((w: any) => Boolean(w.is_primary));
  return raw.map((w: any, idx: number) => ({
    localKey: w.id || `ws-${idx}-${w.url}`,
    id: w.id || null,
    url: w.url || "",
    label: (w.label || "OFFICIAL") as SourcingWebsiteLabel,
    isPrimary: hasPrimary ? Boolean(w.is_primary) : idx === 0,
    source: w.source || "MANUAL",
  }));
}

export function CandidateOverviewCard({
  candidate,
  activeContacts,
  canEdit,
  renderStatusBadge,
  onGradeChange,
  onSaved,
  onReloadCandidate,
  onJumpToContacts,
  onDirtyChange,
}: CandidateOverviewCardProps) {
  const primaryContact = useMemo(
    () =>
      activeContacts.find((ct: any) => Boolean(ct.is_primary ?? ct.isPrimary)) ||
      activeContacts[0] ||
      null,
    [activeContacts]
  );

  const primaryWebObj = useMemo(() => {
    const list = candidate?.sourcing_websites || [];
    return list.find((ws: any) => ws.is_primary) || list[0] || null;
  }, [candidate]);

  const otherWebsites = useMemo(() => {
    const list = candidate?.sourcing_websites || [];
    return list.filter((ws: any) => ws !== primaryWebObj);
  }, [candidate, primaryWebObj]);

  // Edit mode state
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isConflict, setIsConflict] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Form fields
  const [nameKr, setNameKr] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [repName, setRepName] = useState("");
  const [bizRegNo, setBizRegNo] = useState("");
  const [legalAddress, setLegalAddress] = useState("");
  const [companyPhone, setCompanyPhone] = useState("");
  const [descKr, setDescKr] = useState("");
  const [descEn, setDescEn] = useState("");
  const [websites, setWebsites] = useState<EditableWebsiteRow[]>([]);
  const [initialWebsitesSnapshot, setInitialWebsitesSnapshot] = useState<EditableWebsiteRow[]>([]);
  const [explicitDeletedWebsiteIds, setExplicitDeletedWebsiteIds] = useState<string[]>([]);

  // Primary contact quick edit fields
  const [editPrimaryContact, setEditPrimaryContact] = useState(false);
  const [pcName, setPcName] = useState("");
  const [pcJobTitle, setPcJobTitle] = useState("");
  const [pcDepartment, setPcDepartment] = useState("");
  const [pcEmail, setPcEmail] = useState("");
  const [pcPhone, setPcPhone] = useState("");

  // Reset edit mode when switching candidate
  useEffect(() => {
    setIsEditing(false);
    setErrorMsg(null);
    setIsConflict(false);
    setSuccessMsg(null);
    onDirtyChange(false);
  }, [candidate?.id]);

  const populateFromCandidate = () => {
    setNameKr(candidate?.company_name_kr || "");
    setNameEn(candidate?.company_name_en || "");
    setRepName(candidate?.representative_name || "");
    setBizRegNo(candidate?.business_registration_number || "");
    setLegalAddress(candidate?.address_formatted_kr || candidate?.address_line1 || "");
    setCompanyPhone(candidate?.company_phone || "");
    setDescKr(candidate?.description_kr || "");
    setDescEn(candidate?.description_en || "");
    const initialRows = buildWebsiteRows(candidate);
    setWebsites(initialRows);
    setInitialWebsitesSnapshot(initialRows);
    setExplicitDeletedWebsiteIds([]);

    setEditPrimaryContact(false);
    setPcName(primaryContact?.name || "");
    setPcJobTitle(primaryContact?.job_title || primaryContact?.jobTitle || "");
    setPcDepartment(primaryContact?.department || "");
    setPcEmail(primaryContact?.email || "");
    setPcPhone(primaryContact?.phone || primaryContact?.mobile || "");
  };

  const isDirty = useMemo(() => {
    if (!isEditing) return false;
    const origNameKr = candidate?.company_name_kr || "";
    const origNameEn = candidate?.company_name_en || "";
    const origRep = candidate?.representative_name || "";
    const origBiz = candidate?.business_registration_number || "";
    const origAddr = candidate?.address_formatted_kr || candidate?.address_line1 || "";
    const origPhone = candidate?.company_phone || "";
    const origDescKr = candidate?.description_kr || "";
    const origDescEn = candidate?.description_en || "";
    const origWebs = buildWebsiteRows(candidate);

    if (
      nameKr !== origNameKr ||
      nameEn !== origNameEn ||
      repName !== origRep ||
      bizRegNo !== origBiz ||
      legalAddress !== origAddr ||
      companyPhone !== origPhone ||
      descKr !== origDescKr ||
      descEn !== origDescEn
    ) {
      return true;
    }

    if (websites.length !== origWebs.length) return true;
    for (let i = 0; i < websites.length; i++) {
      if (
        websites[i].id !== origWebs[i].id ||
        websites[i].url !== origWebs[i].url ||
        websites[i].label !== origWebs[i].label ||
        websites[i].isPrimary !== origWebs[i].isPrimary
      ) {
        return true;
      }
    }

    if (editPrimaryContact) {
      if (
        pcName !== (primaryContact?.name || "") ||
        pcJobTitle !== (primaryContact?.job_title || primaryContact?.jobTitle || "") ||
        pcDepartment !== (primaryContact?.department || "") ||
        pcEmail !== (primaryContact?.email || "") ||
        pcPhone !== (primaryContact?.phone || primaryContact?.mobile || "")
      ) {
        return true;
      }
    }

    return false;
  }, [
    isEditing,
    candidate,
    primaryContact,
    nameKr,
    nameEn,
    repName,
    bizRegNo,
    legalAddress,
    companyPhone,
    descKr,
    descEn,
    websites,
    editPrimaryContact,
    pcName,
    pcJobTitle,
    pcDepartment,
    pcEmail,
    pcPhone,
  ]);

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  const handleStartEdit = () => {
    populateFromCandidate();
    setErrorMsg(null);
    setIsConflict(false);
    setSuccessMsg(null);
    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    if (isDirty) {
      const ok = window.confirm("저장되지 않은 회사 정보 변경사항이 있습니다. 편집을 취소하시겠습니까?");
      if (!ok) return;
    }
    setIsEditing(false);
    setErrorMsg(null);
    setIsConflict(false);
    onDirtyChange(false);
  };

  const handleAddWebsite = () => {
    setWebsites((prev) => [
      ...prev,
      {
        localKey: `new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        id: null,
        url: "",
        label: prev.length === 0 ? "OFFICIAL" : "OTHER",
        isPrimary: prev.length === 0,
        source: "MANUAL",
      },
    ]);
  };

  const handleSetPrimaryWebsite = (localKey: string) => {
    setWebsites((prev) => prev.map((w) => ({ ...w, isPrimary: w.localKey === localKey })));
  };

  const handleRemoveWebsite = (localKey: string) => {
    setWebsites((prev) => {
      const target = prev.find((w) => w.localKey === localKey);
      if (target?.id) {
        setExplicitDeletedWebsiteIds((delPrev) =>
          delPrev.includes(target.id!) ? delPrev : [...delPrev, target.id!]
        );
      }
      const remaining = prev.filter((w) => w.localKey !== localKey);
      if (remaining.length > 0 && !remaining.some((w) => w.isPrimary)) {
        remaining[0] = { ...remaining[0], isPrimary: true };
      }
      return remaining;
    });
  };

  const handleSave = async () => {
    if (isSaving) return;
    setErrorMsg(null);
    setIsConflict(false);

    // Client-side validation matching server rules
    if (!nameKr.trim()) {
      setErrorMsg("회사명(국문)은 필수 입력 항목입니다.");
      return;
    }

    const bizCheck = validateBusinessRegistrationNumber(bizRegNo);
    if (!bizCheck.valid) {
      setErrorMsg(bizCheck.error);
      return;
    }

    // Build EXPLICIT website delta operations only:
    // - Unchanged legacy websites are NEVER submitted or re-validated during unrelated edits.
    // - Deletions are ONLY included when the user explicitly clicked Remove on that website ID.
    const origById = new Map(
      initialWebsitesSnapshot.filter((w) => Boolean(w.id)).map((w) => [w.id!, w])
    );

    const updateRows: NonNullable<ExplicitWebsiteOperationsInput["updateRows"]> = [];
    const insertRows: NonNullable<ExplicitWebsiteOperationsInput["insertRows"]> = [];
    let primaryWebsiteId: string | null = null;
    let primaryInsertIndex: number | null = null;
    let primaryChanged = false;

    const origPrimaryId = initialWebsitesSnapshot.find((w) => w.isPrimary)?.id || null;

    for (const row of websites) {
      if (row.id && origById.has(row.id)) {
        const orig = origById.get(row.id)!;
        const urlOrLabelChanged = row.url.trim() !== orig.url.trim() || row.label !== orig.label;
        const rowPrimaryChanged = Boolean(row.isPrimary) !== Boolean(orig.isPrimary);

        if (row.isPrimary) {
          primaryWebsiteId = row.id;
          if (origPrimaryId !== row.id) primaryChanged = true;
        }

        if (urlOrLabelChanged) {
          const urlCheck = normalizeAndValidateWebsiteUrl(row.url);
          if (!urlCheck.valid) {
            setErrorMsg(urlCheck.error);
            return;
          }
          updateRows.push({
            id: row.id,
            url: urlCheck.normalizedUrl,
            label: row.label,
            isPrimary: row.isPrimary,
          });
        } else if (rowPrimaryChanged) {
          primaryChanged = true;
        }
      } else {
        const urlCheck = normalizeAndValidateWebsiteUrl(row.url);
        if (!urlCheck.valid) {
          setErrorMsg(urlCheck.error);
          return;
        }
        const nextInsertIdx = insertRows.length;
        insertRows.push({
          url: urlCheck.normalizedUrl,
          label: row.label,
          isPrimary: row.isPrimary,
          source: row.source || "MANUAL",
        });
        if (row.isPrimary) {
          primaryInsertIndex = nextInsertIdx;
          primaryWebsiteId = null;
          primaryChanged = true;
        }
      }
    }

    const hasWebsiteChanges =
      explicitDeletedWebsiteIds.length > 0 ||
      updateRows.length > 0 ||
      insertRows.length > 0 ||
      primaryChanged;

    const websiteOps: ExplicitWebsiteOperationsInput | undefined = hasWebsiteChanges
      ? {
          expectedWebsiteIds: initialWebsitesSnapshot
            .map((w) => w.id)
            .filter((id): id is string => Boolean(id)),
          deleteIds: explicitDeletedWebsiteIds,
          updateRows,
          insertRows,
          primaryWebsiteId,
          primaryInsertIndex,
        }
      : undefined;

    let primaryContactPayload:
      | {
          id?: string | null;
          name?: string | null;
          department?: string | null;
          jobTitle?: string | null;
          email: string;
          phone?: string | null;
          expectedContactId?: string | null;
          expectedContactUpdatedAt?: string | null;
        }
      | undefined = undefined;

    if (editPrimaryContact) {
      const emailCheck = validateContactEmail(pcEmail);
      if (!emailCheck.valid) {
        setErrorMsg(emailCheck.error);
        return;
      }
      primaryContactPayload = {
        id: primaryContact?.id || null,
        name: pcName.trim() || null,
        jobTitle: pcJobTitle.trim() || null,
        department: pcDepartment.trim() || null,
        email: emailCheck.normalized,
        phone: pcPhone.trim() || null,
        expectedContactId: primaryContact?.id || null,
        expectedContactUpdatedAt: primaryContact?.updated_at || null,
      };
    }

    setIsSaving(true);
    try {
      const res = await updateSourcingCompanyOverviewAction(candidate.id, {
        companyNameKr: nameKr.trim(),
        companyNameEn: nameEn.trim() || null,
        representativeName: repName.trim() || null,
        businessRegistrationNumber: bizCheck.normalized,
        legalAddress: legalAddress.trim() || null,
        companyPhone: companyPhone.trim() || null,
        descriptionKr: descKr.trim() || null,
        descriptionEn: descEn.trim() || null,
        ...(websiteOps ? { websiteOps } : {}),
        ...(primaryContactPayload ? { primaryContact: primaryContactPayload } : {}),
        expectedUpdatedAt: candidate?.updated_at || null,
      });

      if (!res.success || !res.candidate) {
        setErrorMsg(res.error || "회사 정보 저장에 실패했습니다.");
        setIsConflict(Boolean(res.conflict));
        return;
      }

      setIsEditing(false);
      setErrorMsg(null);
      setIsConflict(false);
      setSuccessMsg("회사 정보가 성공적으로 저장되었습니다.");
      onDirtyChange(false);
      onSaved(res.candidate, "회사 정보가 성공적으로 저장되었습니다.");
    } catch (err: any) {
      setErrorMsg(err?.message || "저장 중 예기치 않은 오류가 발생했습니다.");
    } finally {
      setIsSaving(false);
    }
  };

  const primaryWebUrl = primaryWebObj?.url?.trim() || "";

  return (
    <div
      className="p-4 rounded-lg bg-zinc-50 dark:bg-zinc-850/60 border border-zinc-200 dark:border-zinc-800 space-y-4"
      data-testid="candidate-overview-card"
    >
      {/* Feedback Banners */}
      {errorMsg && (
        <div
          className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800 text-xs font-semibold flex flex-wrap items-center justify-between gap-2"
          data-testid="overview-error-banner"
        >
          <span>⚠️ {errorMsg}</span>
          <div className="flex items-center gap-2">
            {isConflict && (
              <button
                type="button"
                onClick={() => {
                  setIsEditing(false);
                  setErrorMsg(null);
                  setIsConflict(false);
                  onDirtyChange(false);
                  onReloadCandidate();
                }}
                className="px-2 py-1 text-[11px] font-bold rounded bg-red-600 text-white hover:bg-red-700 cursor-pointer"
              >
                최신 데이터 불러오기
              </button>
            )}
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-red-500 hover:text-red-700 font-bold cursor-pointer"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {successMsg && !isEditing && (
        <div
          className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold flex items-center justify-between"
          data-testid="overview-success-banner"
        >
          <span>✓ {successMsg}</span>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="text-emerald-600 hover:text-emerald-800 font-bold cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Top Row: Company Name, Edit CTA & Badges */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
            Company Overview
          </span>
          {!isEditing && (
            <>
              <h3 className="text-base font-bold text-zinc-900 dark:text-zinc-100 mt-0.5 break-words">
                {candidate.company_name_kr}
              </h3>
              {candidate.company_name_en && (
                <p className="text-xs text-zinc-500 font-medium break-words">
                  {candidate.company_name_en}
                </p>
              )}
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {canEdit && !isEditing && (
            <button
              type="button"
              data-testid="overview-edit-button"
              onClick={handleStartEdit}
              className="px-2.5 py-1 text-xs font-bold rounded bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:bg-zinc-800 dark:hover:bg-zinc-200 transition-colors cursor-pointer"
            >
              ✏️ Edit Company Info
            </button>
          )}
          <div className="flex items-center gap-1 bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 rounded px-2 py-0.5 shadow-2xs">
            <span className="text-[10px] text-zinc-400 font-semibold">Grade:</span>
            <select
              aria-label="Candidate Grade"
              disabled={!canEdit}
              value={candidate.grade || "UNRATED"}
              onChange={(e) => onGradeChange(candidate.id, e.target.value as any)}
              className="text-xs font-bold bg-transparent text-zinc-900 dark:text-zinc-100 cursor-pointer disabled:cursor-not-allowed focus:outline-none"
            >
              <option value="A">Grade A</option>
              <option value="B">Grade B</option>
              <option value="C">Grade C</option>
              <option value="UNRATED">UNRATED</option>
            </select>
          </div>
          {renderStatusBadge(candidate.status)}
        </div>
      </div>

      {/* VIEW MODE */}
      {!isEditing ? (
        <>
          {/* Prominent Website Card */}
          <div className="p-3 rounded-md bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <span className="text-[10px] uppercase font-bold text-zinc-400 block mb-0.5">
                Official Website (공식 웹사이트)
              </span>
              {primaryWebUrl ? (
                <a
                  href={primaryWebUrl.startsWith("http") ? primaryWebUrl : `https://${primaryWebUrl}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="overview-official-website-link"
                  className="text-xs text-blue-600 dark:text-blue-400 font-mono font-medium underline break-all hover:text-blue-800"
                >
                  {primaryWebUrl}
                </a>
              ) : (
                <span className="text-zinc-400 text-xs">-</span>
              )}
            </div>
            {primaryWebUrl && (
              <a
                href={primaryWebUrl.startsWith("http") ? primaryWebUrl : `https://${primaryWebUrl}`}
                target="_blank"
                rel="noopener noreferrer"
                className="px-3 py-1.5 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded transition-colors inline-flex items-center gap-1 shrink-0"
              >
                <span>Open Website</span>
                <span>↗</span>
              </a>
            )}
          </div>

          {/* Read-only Summary Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-zinc-200/80 dark:border-zinc-800 text-xs">
            <div className="md:col-span-2">
              <span className="text-zinc-400 font-semibold block text-[11px]">
                Legal Address (법인/사업장 주소)
              </span>
              <span
                className="text-zinc-800 dark:text-zinc-200 font-medium"
                data-testid="overview-legal-address-value"
              >
                {candidate.address_formatted_kr || candidate.address_line1 || "-"}
              </span>
            </div>

            <div>
              <span className="text-zinc-400 font-semibold block text-[11px]">
                Representative (대표자)
              </span>
              <span
                className="text-zinc-800 dark:text-zinc-200 font-medium"
                data-testid="overview-representative-value"
              >
                {candidate.representative_name || "-"}
              </span>
            </div>

            <div>
              <span className="text-zinc-400 font-semibold block text-[11px]">
                Business Registration # (사업자등록번호)
              </span>
              <span
                className="text-zinc-800 dark:text-zinc-200 font-medium font-mono"
                data-testid="overview-bizreg-value"
              >
                {candidate.business_registration_number || "-"}
              </span>
            </div>

            <div>
              <span className="text-zinc-400 font-semibold block text-[11px]">
                Company Phone (대표 전화번호)
              </span>
              <span
                className="text-zinc-800 dark:text-zinc-200 font-medium font-mono"
                data-testid="overview-company-phone-value"
              >
                {candidate.company_phone || "-"}
              </span>
            </div>

            <div>
              <div className="flex items-center justify-between">
                <span className="text-zinc-400 font-semibold block text-[11px]">
                  Primary Contact Person (대표 담당자)
                </span>
                <button
                  type="button"
                  onClick={onJumpToContacts}
                  className="text-[10px] font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  담당자 관리 ↓
                </button>
              </div>
              <span
                className="text-zinc-800 dark:text-zinc-200 font-medium"
                data-testid="overview-primary-contact-name"
              >
                {primaryContact?.name || "-"}
                {(primaryContact?.job_title || primaryContact?.jobTitle) && (
                  <span className="text-zinc-400 font-normal ml-1">
                    ({primaryContact.job_title || primaryContact.jobTitle})
                  </span>
                )}
                {primaryContact?.department && (
                  <span className="text-zinc-400 font-normal ml-1">/ {primaryContact.department}</span>
                )}
              </span>
            </div>

            <div>
              <span className="text-zinc-400 font-semibold block text-[11px]">
                Primary Contact Email (담당자 이메일)
              </span>
              {primaryContact?.email ? (
                <a
                  href={`mailto:${primaryContact.email}`}
                  data-testid="overview-primary-contact-email"
                  className="text-blue-600 dark:text-blue-400 underline font-medium font-mono text-xs break-all"
                >
                  {primaryContact.email}
                </a>
              ) : (
                <span className="text-zinc-400">-</span>
              )}
            </div>

            <div>
              <span className="text-zinc-400 font-semibold block text-[11px]">
                Primary Contact Phone (담당자 전화번호)
              </span>
              {primaryContact?.phone || primaryContact?.mobile ? (
                <a
                  href={`tel:${primaryContact.phone || primaryContact.mobile}`}
                  data-testid="overview-primary-contact-phone"
                  className="text-zinc-800 dark:text-zinc-200 font-medium font-mono text-xs hover:underline"
                >
                  {primaryContact.phone || primaryContact.mobile}
                </a>
              ) : (
                <span className="text-zinc-400">-</span>
              )}
            </div>

            {otherWebsites.length > 0 && (
              <div className="md:col-span-2 pt-1 border-t border-zinc-200/60 dark:border-zinc-800/80">
                <span className="text-zinc-400 font-semibold block text-[11px] mb-1">
                  Additional Websites ({otherWebsites.length})
                </span>
                <div className="flex flex-wrap gap-2">
                  {otherWebsites.map((ws: any, wsIdx: number) => {
                    const rawUrl = ws.url?.trim() || "";
                    const displayUrl = rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`;
                    return (
                      <a
                        key={ws.id || wsIdx}
                        href={displayUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-white dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        <span>
                          🌐 {ws.label || "Website"}: {rawUrl}
                        </span>
                        <span className="text-zinc-400 text-[10px]">↗</span>
                      </a>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </>
      ) : (
        /* EDIT MODE */
        <div className="space-y-4 pt-2 border-t border-zinc-200 dark:border-zinc-800" data-testid="overview-edit-form">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="text-zinc-600 dark:text-zinc-300 font-semibold block text-[11px] mb-1">
                Company Name (Korean) <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                data-testid="overview-input-name-kr"
                value={nameKr}
                onChange={(e) => setNameKr(e.target.value)}
                placeholder="예: 주식회사 케이셀렉트"
                className="w-full px-2.5 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="text-zinc-600 dark:text-zinc-300 font-semibold block text-[11px] mb-1">
                Company Name (English)
              </label>
              <input
                type="text"
                data-testid="overview-input-name-en"
                value={nameEn}
                onChange={(e) => setNameEn(e.target.value)}
                placeholder="e.g. K SELECT Co., Ltd."
                className="w-full px-2.5 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="text-zinc-600 dark:text-zinc-300 font-semibold block text-[11px] mb-1">
                Representative Name (대표자명)
              </label>
              <input
                type="text"
                data-testid="overview-input-representative"
                value={repName}
                onChange={(e) => setRepName(e.target.value)}
                placeholder="예: 홍길동"
                className="w-full px-2.5 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="text-zinc-600 dark:text-zinc-300 font-semibold block text-[11px] mb-1">
                Business Registration # (사업자등록번호)
              </label>
              <input
                type="text"
                data-testid="overview-input-bizreg"
                value={bizRegNo}
                onChange={(e) => setBizRegNo(e.target.value)}
                placeholder="예: 012-34-56789"
                className="w-full px-2.5 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 font-mono focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div className="md:col-span-2">
              <label className="text-zinc-600 dark:text-zinc-300 font-semibold block text-[11px] mb-1">
                Legal Address (법인/사업장 주소)
              </label>
              <input
                type="text"
                data-testid="overview-input-address"
                value={legalAddress}
                onChange={(e) => setLegalAddress(e.target.value)}
                placeholder="예: 서울특별시 강남구 도산대로 123"
                className="w-full px-2.5 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div className="md:col-span-2">
              <label className="text-zinc-600 dark:text-zinc-300 font-semibold block text-[11px] mb-1">
                Company Phone (대표 전화번호)
              </label>
              <input
                type="text"
                data-testid="overview-input-company-phone"
                value={companyPhone}
                onChange={(e) => setCompanyPhone(e.target.value)}
                placeholder="예: 02-1234-5678, 1588-0000"
                className="w-full px-2.5 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="text-zinc-600 dark:text-zinc-300 font-semibold block text-[11px] mb-1">
                Company Description (Korean)
              </label>
              <textarea
                rows={3}
                data-testid="overview-input-desc-kr"
                value={descKr}
                onChange={(e) => setDescKr(e.target.value)}
                placeholder="국문 회사 소개 (선택)"
                className="w-full px-2.5 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="text-zinc-600 dark:text-zinc-300 font-semibold block text-[11px] mb-1">
                Company Description (English)
              </label>
              <textarea
                rows={3}
                data-testid="overview-input-desc-en"
                value={descEn}
                onChange={(e) => setDescEn(e.target.value)}
                placeholder="English company description (optional)"
                className="w-full px-2.5 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:ring-1 focus:ring-blue-500"
              />
            </div>
          </div>

          {/* Website Management Section */}
          <div className="p-3 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 space-y-2.5">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-xs font-bold text-zinc-800 dark:text-zinc-200">
                  Websites (공식 및 추가 웹사이트)
                </span>
                <p className="text-[10px] text-zinc-400">
                  http:// 또는 https:// URL을 입력하세요. 변경되지 않은 웹사이트의 기존 ID와 이력은 보존됩니다.
                </p>
              </div>
              <button
                type="button"
                data-testid="overview-add-website-button"
                onClick={handleAddWebsite}
                className="px-2.5 py-1 text-[11px] font-bold rounded bg-blue-600 hover:bg-blue-700 text-white cursor-pointer"
              >
                + Add Website
              </button>
            </div>

            {websites.length === 0 ? (
              <div className="text-[11px] text-zinc-400 italic py-2">
                등록된 웹사이트가 없습니다. &apos;+ Add Website&apos; 버튼으로 공식 웹사이트를 추가할 수 있습니다.
              </div>
            ) : (
              <div className="space-y-2">
                {websites.map((ws, idx) => (
                  <div
                    key={ws.localKey}
                    className="flex flex-wrap items-center gap-2 p-2 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60"
                  >
                    <label className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-700 dark:text-zinc-300 cursor-pointer shrink-0">
                      <input
                        type="radio"
                        name="primary-website-selector"
                        checked={ws.isPrimary}
                        onChange={() => handleSetPrimaryWebsite(ws.localKey)}
                        className="cursor-pointer"
                      />
                      <span>대표</span>
                    </label>
                    <select
                      value={ws.label}
                      onChange={(e) =>
                        setWebsites((prev) =>
                          prev.map((item) =>
                            item.localKey === ws.localKey
                              ? { ...item, label: e.target.value as SourcingWebsiteLabel }
                              : item
                          )
                        )
                      }
                      className="px-2 py-1 text-[11px] rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                    >
                      {WEBSITE_LABELS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      data-testid={`overview-website-url-${idx}`}
                      value={ws.url}
                      onChange={(e) =>
                        setWebsites((prev) =>
                          prev.map((item) =>
                            item.localKey === ws.localKey ? { ...item, url: e.target.value } : item
                          )
                        )
                      }
                      placeholder="https://example.com"
                      className="flex-1 min-w-[180px] px-2.5 py-1 text-xs font-mono rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                    />
                    <button
                      type="button"
                      data-testid={`overview-remove-website-${idx}`}
                      onClick={() => handleRemoveWebsite(ws.localKey)}
                      className="px-2 py-1 text-[11px] font-semibold text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 rounded cursor-pointer"
                    >
                      삭제
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Primary Contact Quick Edit Section */}
          <div className="p-3 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-xs font-bold text-zinc-800 dark:text-zinc-200 cursor-pointer">
                <input
                  type="checkbox"
                  data-testid="overview-toggle-primary-contact"
                  checked={editPrimaryContact}
                  onChange={(e) => setEditPrimaryContact(e.target.checked)}
                  className="rounded cursor-pointer"
                />
                <span>
                  {primaryContact
                    ? "대표 담당자 정보 함께 수정 (Primary Contact)"
                    : "새 대표 담당자 등록 (Add Primary Contact)"}
                </span>
              </label>
              <button
                type="button"
                onClick={onJumpToContacts}
                className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                전체 담당자 편집기로 이동 ↓
              </button>
            </div>

            {editPrimaryContact && (
              <div className="space-y-2.5 pt-1">
                <p className="text-[10px] text-zinc-500">
                  기존 담당자 ID, 캠페인 발송 이력 및 보조 담당자는 그대로 보존되며, 이메일 수정 시 자동 발송되지 않습니다.
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-zinc-500 font-semibold block text-[11px] mb-1">
                      Primary Contact Name
                    </label>
                    <input
                      type="text"
                      data-testid="overview-input-pc-name"
                      value={pcName}
                      onChange={(e) => setPcName(e.target.value)}
                      placeholder="담당자 이름"
                      className="w-full px-2.5 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                  <div>
                    <label className="text-zinc-500 font-semibold block text-[11px] mb-1">
                      Job Title (직책)
                    </label>
                    <input
                      type="text"
                      data-testid="overview-input-pc-title"
                      value={pcJobTitle}
                      onChange={(e) => setPcJobTitle(e.target.value)}
                      placeholder="예: 해외영업 팀장"
                      className="w-full px-2.5 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                  <div>
                    <label className="text-zinc-500 font-semibold block text-[11px] mb-1">
                      Department (부서)
                    </label>
                    <input
                      type="text"
                      data-testid="overview-input-pc-dept"
                      value={pcDepartment}
                      onChange={(e) => setPcDepartment(e.target.value)}
                      placeholder="예: 글로벌사업부"
                      className="w-full px-2.5 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                  <div>
                    <label className="text-zinc-500 font-semibold block text-[11px] mb-1">
                      Email <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="email"
                      data-testid="overview-input-pc-email"
                      value={pcEmail}
                      onChange={(e) => setPcEmail(e.target.value)}
                      placeholder="contact@example.com"
                      className="w-full px-2.5 py-1.5 text-xs font-mono rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="text-zinc-500 font-semibold block text-[11px] mb-1">
                      Phone (담당자 연락처)
                    </label>
                    <input
                      type="text"
                      data-testid="overview-input-pc-phone"
                      value={pcPhone}
                      onChange={(e) => setPcPhone(e.target.value)}
                      placeholder="예: 010-1234-5678"
                      className="w-full px-2.5 py-1.5 text-xs font-mono rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Save / Cancel Footer */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
            <button
              type="button"
              data-testid="overview-cancel-button"
              disabled={isSaving}
              onClick={handleCancelEdit}
              className="px-3.5 py-1.5 text-xs font-semibold rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="overview-save-button"
              disabled={isSaving}
              onClick={handleSave}
              className="px-4 py-1.5 text-xs font-bold rounded bg-blue-600 hover:bg-blue-700 text-white cursor-pointer disabled:opacity-50 shadow-2xs"
            >
              {isSaving ? "Saving..." : "Save Company Info"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
