import { NextRequest, NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/insights/admin-auth";
import {
  getMarketingResourceDetail,
  updateMarketingResourceMeta,
} from "@/lib/brand-marketing/marketing-resources-service";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const res = await getMarketingResourceDetail(id);
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  return NextResponse.json(res.data);
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  try {
    const body = await req.json();
    const res = await updateMarketingResourceMeta({
      resourceId: id,
      name: body?.name,
      slug: body?.slug,
      category: body?.category,
      description: body?.description,
      language: body?.language,
      actorId: auth.userId,
      actorEmail: auth.email,
    });

    if (!res.ok) {
      return NextResponse.json({ error: res.error }, { status: res.status });
    }
    return NextResponse.json({ resource: res.resource });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "요청 처리 중 오류가 발생했습니다." },
      { status: 400 }
    );
  }
}
