import { NextResponse } from "next/server";
import { requireBrandStaffPermission } from "@/lib/brand-sourcing/actions";
import { generateBrandMarketingTemplateBuffer } from "@/lib/brand-sourcing/bulk-import-template";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/brand-marketing/bulk-template
 * Streams the official 5-sheet Brand Marketing Excel Bulk Import Template (.xlsx).
 * Enforces Brand Marketing Admin authorization server-side.
 */
export async function GET() {
  try {
    await requireBrandStaffPermission("view");

    const buffer = await generateBrandMarketingTemplateBuffer();

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="KSelect_Brand_Marketing_Bulk_Import_Template.xlsx"',
        "Cache-Control": "no-store",
      },
    });
  } catch (err: any) {
    if (err?.digest && String(err.digest).startsWith("NEXT_REDIRECT")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const message = err?.message || "Unauthorized";
    const status = message.includes("Unauthorized") || message.includes("SECURITY") ? 403 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
