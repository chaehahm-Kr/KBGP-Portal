import React, { Suspense } from "react";
import { redirect } from "next/navigation";
import { verifyAdminSession, getAdminStaffContext } from "@/lib/auth/dal";
import { getActiveStaffMembersAction, listSourcingCandidatesAction } from "@/lib/brand-sourcing/actions";
import BrandMarketingView from "@/components/admin/brand-marketing/brand-marketing-view";

export const dynamic = "force-dynamic";

interface BrandMarketingPageProps {
  searchParams: Promise<{
    tab?: string;
    view?: string;
    subtab?: string;
    companyId?: string;
  }>;
}

export default async function BrandMarketingPage({ searchParams }: BrandMarketingPageProps) {
  // 1. Enforce Admin Session & Brand Staff Authorization
  await verifyAdminSession();
  const staff = await getAdminStaffContext();

  const canAccessBrand =
    staff.isSuperAdmin ||
    staff.hasPermission("applications", "view") ||
    staff.hasPermission("products", "view");

  const canEditBrand =
    staff.isSuperAdmin ||
    staff.hasPermission("applications", "edit") ||
    staff.hasPermission("products", "edit");

  if (!canAccessBrand) {
    redirect("/admin?error=unauthorized");
  }

  // 2. Resolve query parameters
  const params = await searchParams;
  const initialCompanyId = params.companyId || null;
  const initialTab =
    initialCompanyId
      ? "list"
      : params.tab === "list" || params.tab === "brands"
      ? "list"
      : params.tab === "campaigns"
      ? "campaigns"
      : params.tab === "results"
      ? "results"
      : params.tab === "resources"
      ? "resources"
      : "import";

  const initialView =
    params.view === "footer"
      ? "footer"
      : params.view === "templates" || params.view === "library" || params.subtab === "library"
      ? "library"
      : params.view === "suppression"
      ? "suppression"
      : "campaigns";

  // 3. Pre-fetch initial staff and initial candidates
  const [staffRes, candidatesRes] = await Promise.all([
    getActiveStaffMembersAction(),
    listSourcingCandidatesAction({ limit: 20, offset: 0 }),
  ]);

  const activeStaff = staffRes.success ? staffRes.staff || [] : [];
  const candidates = candidatesRes.success ? candidatesRes.candidates || [] : [];
  const total = candidatesRes.success ? candidatesRes.total || 0 : 0;

  // 4. Render within Global 1800px Shell (Rule 27 compliant: w-full, left-aligned)
  return (
    <div className="w-full p-6 md:p-8">
      <Suspense fallback={<div className="p-8 text-xs text-zinc-500">Loading Brand Marketing...</div>}>
        <BrandMarketingView
          initialStaff={activeStaff}
          initialCandidates={candidates}
          initialTotal={total}
          initialTab={initialTab}
          initialCompanyId={initialCompanyId}
          initialView={initialView}
          canEditBrand={canEditBrand}
        />
      </Suspense>
    </div>
  );
}
