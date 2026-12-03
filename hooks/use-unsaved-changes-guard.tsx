"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";

export interface UseUnsavedChangesGuardOptions {
  isDirty: boolean;
  onSave?: () => Promise<{ success: boolean; error?: string }>;
  onDiscard?: () => void;
  interceptLinks?: boolean;
  interceptBackForward?: boolean;
  modalTitle?: string;
  modalDescription?: string;
  saveButtonLabel?: string;
  discardButtonLabel?: string;
  cancelButtonLabel?: string;
}

type PendingNavigation =
  | { type: "url"; url: string }
  | { type: "custom"; action: () => void }
  | { type: "back" };

export function useUnsavedChangesGuard({
  isDirty,
  onSave,
  onDiscard,
  interceptLinks = false,
  interceptBackForward = false,
  modalTitle = "저장되지 않은 변경사항이 있습니다.",
  modalDescription = "저장되지 않은 변경사항이 있습니다. 저장한 후 이동하시겠습니까?",
  saveButtonLabel = "저장 후 이동",
  discardButtonLabel = "저장하지 않고 이동",
  cancelButtonLabel = "취소",
}: UseUnsavedChangesGuardOptions) {
  const router = useRouter();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSavingAndLeaving, setIsSavingAndLeaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [pendingNav, setPendingNav] = useState<PendingNavigation | null>(null);

  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const onDiscardRef = useRef(onDiscard);
  onDiscardRef.current = onDiscard;

  const hasPushedHistorySentinelRef = useRef(false);
  const bypassPopStateRef = useRef(false);

  // 1. Native beforeunload protection (Page refresh / Tab close / Window close only)
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirtyRef.current) {
        e.preventDefault();
        e.returnValue = "";
        return "";
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, []);

  // 1b. App-internal <a href> click interception (Sidebar links, header links, etc.)
  useEffect(() => {
    if (!interceptLinks) return;

    const handleDocumentClick = (e: MouseEvent) => {
      if (!isDirtyRef.current) return;
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      const targetEl = e.target as HTMLElement | null;
      const anchor = targetEl?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      if (anchor.target === "_blank" || anchor.hasAttribute("download")) return;

      const rawHref = anchor.getAttribute("href");
      if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("mailto:") || rawHref.startsWith("tel:")) {
        return;
      }

      try {
        const nextUrl = new URL(anchor.href, window.location.href);
        const currentUrl = new URL(window.location.href);
        if (nextUrl.href === currentUrl.href) return;

        e.preventDefault();
        e.stopPropagation();
        setPendingNav({ type: "url", url: nextUrl.href });
        setSaveError(null);
        setIsModalOpen(true);
      } catch {
        // Ignore malformed URLs
      }
    };

    document.addEventListener("click", handleDocumentClick, true);
    return () => {
      document.removeEventListener("click", handleDocumentClick, true);
    };
  }, [interceptLinks]);

  // 1c. Browser Back / Forward (popstate) interception
  useEffect(() => {
    if (!interceptBackForward) return;

    if (isDirty && !hasPushedHistorySentinelRef.current) {
      window.history.pushState({ __ksnUnsavedGuard: true }, "", window.location.href);
      hasPushedHistorySentinelRef.current = true;
    } else if (!isDirty) {
      hasPushedHistorySentinelRef.current = false;
    }

    const handlePopState = () => {
      if (bypassPopStateRef.current) {
        bypassPopStateRef.current = false;
        return;
      }
      if (!isDirtyRef.current) return;

      // Restore current URL and show confirmation modal
      window.history.pushState({ __ksnUnsavedGuard: true }, "", window.location.href);
      hasPushedHistorySentinelRef.current = true;
      setPendingNav({ type: "back" });
      setSaveError(null);
      setIsModalOpen(true);
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, [interceptBackForward, isDirty]);

  // 2. Explicit Navigation Helper (e.g., clicking "Back to List" button)
  const confirmNavigation = useCallback(
    (target: string | (() => void)) => {
      if (!isDirtyRef.current) {
        if (typeof target === "string") {
          try {
            const targetUrl = new URL(target, window.location.href);
            if (targetUrl.origin === window.location.origin) {
              router.push(targetUrl.pathname + targetUrl.search + targetUrl.hash);
            } else {
              window.location.href = target;
            }
          } catch {
            router.push(target);
          }
        } else {
          target();
        }
        return;
      }

      if (typeof target === "string") {
        setPendingNav({ type: "url", url: target });
      } else {
        setPendingNav({ type: "custom", action: target });
      }
      setSaveError(null);
      setIsModalOpen(true);
    },
    [router]
  );

  const executeNavigation = useCallback(
    (nav: PendingNavigation) => {
      setIsModalOpen(false);

      if (nav.type === "url") {
        try {
          const targetUrl = new URL(nav.url, window.location.href);
          if (targetUrl.origin === window.location.origin) {
            router.push(targetUrl.pathname + targetUrl.search + targetUrl.hash);
          } else {
            window.location.href = nav.url;
          }
        } catch {
          window.location.href = nav.url;
        }
      } else if (nav.type === "custom") {
        nav.action();
      } else if (nav.type === "back") {
        bypassPopStateRef.current = true;
        hasPushedHistorySentinelRef.current = false;
        window.history.go(-2);
      }
    },
    [router]
  );

  // Modal Action 1: 취소
  const handleContinueEditing = useCallback(() => {
    setIsModalOpen(false);
    setPendingNav(null);
    setSaveError(null);
  }, []);

  // Modal Action 2: 저장하지 않고 이동
  const handleDiscardAndLeave = useCallback(() => {
    onDiscardRef.current?.();
    if (!pendingNav) {
      setIsModalOpen(false);
      return;
    }
    executeNavigation(pendingNav);
  }, [pendingNav, executeNavigation]);

  // Modal Action 3: 저장 후 나가기
  const handleSaveAndLeave = useCallback(async () => {
    if (!onSaveRef.current) {
      if (pendingNav) executeNavigation(pendingNav);
      return;
    }

    setIsSavingAndLeaving(true);
    setSaveError(null);

    try {
      const result = await onSaveRef.current();
      setIsSavingAndLeaving(false);

      if (result.success) {
        if (pendingNav) {
          executeNavigation(pendingNav);
        } else {
          setIsModalOpen(false);
        }
      } else {
        setSaveError(result.error || "저장할 수 없는 항목이 있습니다. 입력 내용을 확인해주세요.");
      }
    } catch (err: any) {
      setIsSavingAndLeaving(false);
      setSaveError(err.message || "저장 중 오류가 발생했습니다.");
    }
  }, [pendingNav, executeNavigation]);

  const bypassGuardAndNavigate = useCallback(
    (url: string) => {
      try {
        const targetUrl = new URL(url, window.location.href);
        if (targetUrl.origin === window.location.origin) {
          router.push(targetUrl.pathname + targetUrl.search + targetUrl.hash);
        } else {
          window.location.href = url;
        }
      } catch {
        router.push(url);
      }
    },
    [router]
  );

  // Render modal component for explicit confirmNavigation actions
  const guardModalNode = isModalOpen ? (
    <div
      data-testid="unsaved-guard-modal"
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-fadeIn"
    >
      <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-6 shadow-2xl dark:border-zinc-800 dark:bg-zinc-900 space-y-5">
        <div className="flex items-start gap-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 text-lg font-bold">
            ⚠️
          </div>
          <div className="space-y-1">
            <h3 className="text-base font-bold text-zinc-900 dark:text-white">
              {modalTitle}
            </h3>
            <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
              {modalDescription}
            </p>
          </div>
        </div>

        {saveError && (
          <div
            data-testid="unsaved-guard-error"
            role="alert"
            className="rounded-lg bg-rose-50 p-3 text-xs font-semibold text-rose-700 dark:bg-rose-950/30 dark:text-rose-300 border border-rose-200 dark:border-rose-900/60"
          >
            ⚠️ {saveError}
          </div>
        )}

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-zinc-150 dark:border-zinc-800">
          <button
            type="button"
            onClick={handleContinueEditing}
            disabled={isSavingAndLeaving}
            data-testid="unsaved-guard-cancel-btn"
            className="rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-50"
          >
            {cancelButtonLabel}
          </button>
          <button
            type="button"
            onClick={handleDiscardAndLeave}
            disabled={isSavingAndLeaving}
            data-testid="unsaved-guard-discard-btn"
            className="rounded-xl border border-rose-200 bg-rose-50/70 hover:bg-rose-100 px-3.5 py-2.5 text-xs font-bold text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-400 dark:hover:bg-rose-950/60 transition-colors cursor-pointer disabled:opacity-50"
          >
            {discardButtonLabel}
          </button>
          <button
            type="button"
            onClick={handleSaveAndLeave}
            disabled={isSavingAndLeaving}
            data-testid="unsaved-guard-save-btn"
            className="rounded-xl bg-zinc-950 px-4 py-2.5 text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-100 transition-colors shadow-sm cursor-pointer flex items-center justify-center gap-1.5"
          >
            {isSavingAndLeaving ? (
              <>
                <svg className="animate-spin h-3.5 w-3.5 text-white dark:text-zinc-950" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                <span>저장 중...</span>
              </>
            ) : (
              saveButtonLabel
            )}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  return {
    isGuardModalOpen: isModalOpen,
    isSavingAndLeaving,
    guardModalNode,
    confirmNavigation,
    bypassGuardAndNavigate,
  };
}
