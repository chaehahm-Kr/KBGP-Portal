"use client";

import React, { useState, useRef, useEffect, useCallback, useId } from "react";
import {
  EVALUATION_GRADES,
  type EvaluationCriterionDefinition,
  type EvaluationGrade,
} from "@/lib/evaluation/types";
import { calculateCriterionScore, formatEvaluationScore } from "@/lib/evaluation/scoring";

interface EvaluationCriterionInfoProps {
  criterion: EvaluationCriterionDefinition;
}

const GRADE_BADGE_STYLE: Record<EvaluationGrade, string> = {
  A: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  B: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  C: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  D: "bg-orange-500/15 text-orange-300 border-orange-500/30",
  F: "bg-rose-500/15 text-rose-300 border-rose-500/30",
};

type PopoverPlacement = {
  vertical: "bottom" | "top";
  horizontal: "left" | "right";
};

/**
 * Criterion Info Popover / Mobile Sheet
 * Consumes `criterion` directly from `lib/evaluation/rubric.ts` (zero hardcoded rubric text).
 */
export function EvaluationCriterionInfo({ criterion }: EvaluationCriterionInfoProps) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<PopoverPlacement>({
    vertical: "bottom",
    horizontal: "left",
  });
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const dialogId = useId();

  const computePlacement = useCallback(() => {
    if (typeof window === "undefined" || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const popoverWidth = Math.min(440, viewportW - 32);
    const estimatedHeight = 420;

    const horizontal: "left" | "right" =
      rect.left + popoverWidth > viewportW - 16 ? "right" : "left";
    const vertical: "bottom" | "top" =
      rect.bottom + estimatedHeight > viewportH - 16 && rect.top > estimatedHeight * 0.6
        ? "top"
        : "bottom";

    setPlacement({ vertical, horizontal });
  }, []);

  const handleToggle = useCallback(() => {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        computePlacement();
      }
      return next;
    });
  }, [computePlacement]);

  const handleClose = useCallback((returnFocus = false) => {
    setOpen(false);
    if (returnFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleClose(true);
      }
    };

    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (containerRef.current && target && !containerRef.current.contains(target)) {
        handleClose(false);
      }
    };

    const onResizeOrScroll = () => computePlacement();

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    window.addEventListener("resize", onResizeOrScroll);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
      window.removeEventListener("resize", onResizeOrScroll);
    };
  }, [open, handleClose, computePlacement]);

  const popoverPositionClasses = [
    placement.vertical === "top" ? "sm:bottom-full sm:mb-2" : "sm:top-full sm:mt-2",
    placement.horizontal === "right" ? "sm:right-0" : "sm:left-0",
  ].join(" ");

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <button
        ref={triggerRef}
        type="button"
        onClick={handleToggle}
        aria-label={`${criterion.labelKo} 평가 기준 안내`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? dialogId : undefined}
        data-testid={`criterion-info-btn-${criterion.id}`}
        className={`inline-flex h-5 w-5 items-center justify-center rounded-full border text-[11px] font-bold transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-sky-500/60 ${
          open
            ? "border-sky-500/60 bg-sky-500/20 text-sky-300"
            : "border-zinc-300 bg-zinc-100 text-zinc-600 hover:border-zinc-400 hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400 dark:hover:border-zinc-500 dark:hover:text-zinc-200"
        }`}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="currentColor"
          className="h-3.5 w-3.5"
          aria-hidden="true"
        >
          <path
            fillRule="evenodd"
            d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a.75.75 0 000 1.5h.253a.25.25 0 01.244.304l-.459 2.066A1.75 1.75 0 0010.747 15H11a.75.75 0 000-1.5h-.253a.25.25 0 01-.244-.304l.459-2.066A1.75 1.75 0 009.253 9H9z"
            clipRule="evenodd"
          />
        </svg>
      </button>

      {open && (
        <>
          {/* Mobile backdrop for clean tap-to-close without viewport clipping */}
          <div
            className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[1px] sm:hidden"
            onClick={() => handleClose(false)}
            aria-hidden="true"
          />

          <div
            id={dialogId}
            role="dialog"
            aria-label={`${criterion.labelKo} 평가 기준 상세`}
            data-testid={`criterion-info-popover-${criterion.id}`}
            className={`fixed inset-x-4 bottom-4 z-50 max-h-[80vh] overflow-y-auto rounded-xl border border-zinc-200 bg-white p-4 text-left shadow-2xl dark:border-zinc-700 dark:bg-zinc-900 sm:absolute sm:inset-auto sm:w-[430px] sm:max-w-[calc(100vw-2rem)] sm:max-h-[75vh] ${popoverPositionClasses}`}
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 border-b border-zinc-200 pb-2.5 dark:border-zinc-800">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                    {criterion.id}
                  </span>
                  <span className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                    최대 {formatEvaluationScore(criterion.maxScore)}점
                  </span>
                </div>
                <h4 className="mt-1 text-xs font-bold text-zinc-900 dark:text-white">
                  {criterion.labelKo}
                  <span className="ml-1.5 font-normal text-zinc-500 dark:text-zinc-400">
                    ({criterion.labelEn})
                  </span>
                </h4>
              </div>
              <button
                type="button"
                onClick={() => handleClose(true)}
                aria-label="평가 기준 안내 닫기"
                className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  className="h-4 w-4"
                  aria-hidden="true"
                >
                  <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
                </svg>
              </button>
            </div>

            {/* 1. 평가 목적 */}
            <div className="mt-3 space-y-1">
              <div className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                평가 목적
              </div>
              <p className="text-xs leading-relaxed text-zinc-800 dark:text-zinc-200">
                {criterion.purposeKo}
              </p>
              <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                {criterion.purposeEn}
              </p>
            </div>

            {/* 2. A/B/C/D/F별 판단 기준 */}
            <div className="mt-3.5 space-y-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                등급별 판단 기준 (A ~ F)
              </div>
              <div className="space-y-1.5">
                {EVALUATION_GRADES.map((grade) => {
                  const pts = formatEvaluationScore(calculateCriterionScore(criterion.id, grade));
                  return (
                    <div
                      key={grade}
                      className="flex items-start gap-2 rounded-lg border border-zinc-100 bg-zinc-50/70 p-2 dark:border-zinc-800 dark:bg-zinc-950/60"
                    >
                      <div className="flex shrink-0 flex-col items-center gap-0.5 pt-0.5">
                        <span
                          className={`inline-flex h-5 w-6 items-center justify-center rounded border text-[11px] font-bold ${GRADE_BADGE_STYLE[grade]}`}
                        >
                          {grade}
                        </span>
                        <span className="font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                          {pts}점
                        </span>
                      </div>
                      <p className="text-[11px] leading-relaxed text-zinc-700 dark:text-zinc-300">
                        {criterion.gradeGuidance[grade]}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 3. 참고할 평가 근거 */}
            <div className="mt-3.5 space-y-1.5 border-t border-zinc-200 pt-3 dark:border-zinc-800">
              <div className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                참고할 평가 근거
              </div>
              <ul className="space-y-1 text-[11px] text-zinc-700 dark:text-zinc-300">
                {criterion.suggestedEvidence.map((ev, idx) => (
                  <li key={idx} className="flex items-start gap-1.5">
                    <span className="mt-1 h-1 w-1 shrink-0 rounded-full bg-sky-400" />
                    <span className="leading-relaxed">{ev}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
