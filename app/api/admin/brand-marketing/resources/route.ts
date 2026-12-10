import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/insights/admin-auth";
import {
  createMarketingResource,
  listMarketingResources,
  listPublishedMarketingResourceOptions,
} from "@/lib/brand-marketing/marketing-resources-service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("mode");

  if (mode === "published-options") {
    const options = await listPublishedMarketingResourceOptions();
    return NextResponse.json({ options });
  }

  const search = searchParams.get("search") || undefined;
  const category = searchParams.get("category") || undefined;
  const status = searchParams.get("status") || undefined;

  const result = await listMarketingResources({ search, category, status });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 500 });
  }

  return NextResponse.json({ resources: result.resources });
}

export async function POST(req: NextRequest) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const body = await req.json();
    const res = await createMarketingResource({
      name: String(body?.name ?? ""),
      slug: String(body?.slug ?? ""),
      category: body?.category,
      description: body?.description ?? null,
      language: body?.language ?? "KO",
      actorId: auth.userId,
      actorEmail: auth.email,
    });

    if (!res.ok) {
      return NextResponse.json({ error: res.error }, { status: res.status });
    }

    return NextResponse.json({ resource: res.resource }, { status: 201 });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "잘못된 요청 형식입니다." },
      { status: 400 }
    );
  }
}
