import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyPortalSession } from "@/lib/auth/dal";
import { isRegulatoryAttributeRelocated } from "@/lib/compliance/v1-feature-gate";
import { fetchAllRows, chunk } from "@/lib/supabase/fetch-all";

async function getEffectiveClient(customClient?: any) {
  if (customClient) return customClient;
  try {
    const session = await verifyPortalSession();
    return session.isImpersonating ? createAdminClient() : await createClient();
  } catch {
    return await createClient();
  }
}

export const RELOCATED_REGULATORY_ATTRIBUTE_CODES = [
  "FDA_STATUS",
  "MOCRA_STATUS",
  "OTC_STATUS",
  "DRUG_FACTS_STATUS",
] as const;

export interface CategoryCompletionResult {
  categoryComplete: boolean;
  requiredAttributesComplete: boolean;
  missingRequiredAttributes: { code: string; nameKo: string }[];
  missingCount: number;
  status: "COMPLETE" | "CATEGORY_INCOMPLETE" | "ATTRIBUTE_INCOMPLETE" | "BOTH_INCOMPLETE";
  warningLabel: string | null;
  warningType: "none" | "category" | "attribute" | "both";
  totalRequiredCount: number;
  filledRequiredCount: number;
  completionPercent: number;
}

/**
 * Checks if a dynamic attribute value is considered filled.
 */
export function isAttributeValueFilled(inputType: string, val: any): boolean {
  if (val === null || val === undefined) return false;
  if (val === "NA" || val === "NOT_APPLICABLE" || val === "UNKNOWN") return true;
  if (typeof val === "string") return val.trim() !== "";
  if (typeof val === "number") return !isNaN(val);
  if (typeof val === "boolean") return true;
  if (Array.isArray(val)) {
    if (val.length === 0) return false;
    return val.some((v) => v !== "" && v !== null && v !== undefined);
  }
  if (typeof val === "object") {
    const values = Object.values(val);
    if (values.length === 0) return false;
    return values.some((v) => v !== "" && v !== null && v !== undefined);
  }
  return false;
}

/**
 * Unified Source of Truth for Product Category & Required Attribute Completion.
 * Used identically across Product List, Product Detail Header, and Category & Attributes Tab.
 */
export async function getProductCategoryCompletion(
  productId: string,
  categoryCode: string | null,
  customClient?: any
): Promise<CategoryCompletionResult> {
  const supabase = await getEffectiveClient(customClient);

  // 1. Verify Category Completeness (must exist, be active, and be a leaf/is_final category)
  let categoryComplete = false;
  if (categoryCode && categoryCode.trim() !== "") {
    const { data: cat } = await supabase
      .from("categories")
      .select("code, is_final, is_active")
      .eq("code", categoryCode.trim())
      .eq("is_active", true)
      .maybeSingle();

    if (cat) {
      categoryComplete = Boolean(cat.is_final);
    }
  }

  // 2. Fetch Common Active Brand-Editable Attributes
  const { data: commonAttrsData } = await supabase
    .from("attributes")
    .select("code, name_ko, input_type, is_required, brand_editable, admin_only, is_active")
    .eq("scope", "COMMON")
    .eq("is_active", true)
    .eq("brand_editable", true)
    .eq("admin_only", false);

  const commonAttrs = (commonAttrsData || []).map((a: any) => ({
    code: a.code,
    nameKo: a.name_ko,
    inputType: a.input_type,
    isRequired: Boolean(a.is_required),
  }));

  // 3. Fetch Category Profile Attributes (if category is set)
  let profileAttrs: { code: string; nameKo: string; inputType: string; isRequired: boolean }[] = [];
  if (categoryCode) {
    const { data: mapping } = await supabase
      .from("category_profile_mappings")
      .select("profile_code")
      .eq("category_code", categoryCode)
      .eq("is_active", true)
      .maybeSingle();

    if (mapping?.profile_code) {
      const { data: pAttrs } = await supabase
        .from("profile_attributes")
        .select("attribute_code, is_required_override, attributes(code, name_ko, input_type, is_required, brand_editable, admin_only, is_active)")
        .eq("profile_code", mapping.profile_code)
        .eq("is_active", true);

      (pAttrs || []).forEach((pa: any) => {
        if (pa.attributes && pa.attributes.is_active && pa.attributes.brand_editable && !pa.attributes.admin_only) {
          profileAttrs.push({
            code: pa.attributes.code,
            nameKo: pa.attributes.name_ko,
            inputType: pa.attributes.input_type,
            isRequired: Boolean(pa.is_required_override || pa.attributes.is_required),
          });
        }
      });
    }
  }

  // Combine unique category attributes (prevent common duplication), excluding relocated regulatory attributes if active
  const commonCodes = new Set(commonAttrs.map((a: any) => a.code));
  const uniqueProfileAttrs = profileAttrs.filter((a) => !commonCodes.has(a.code));
  const allCategoryAttrs = isRegulatoryAttributeRelocated()
    ? [...commonAttrs, ...uniqueProfileAttrs].filter(
        (a) => !RELOCATED_REGULATORY_ATTRIBUTE_CODES.includes(a.code as any)
      )
    : [...commonAttrs, ...uniqueProfileAttrs];

  // 4. Fetch Product's Saved Attribute Values
  const { data: savedValues } = await supabase
    .from("product_attribute_values")
    .select("attribute_code, value_json")
    .eq("product_id", productId);

  const savedMap = new Map<string, any>();
  (savedValues || []).forEach((row: any) => {
    savedMap.set(row.attribute_code, row.value_json);
  });

  // 5. Calculate Filled Count and Missing Required Attributes
  const missingRequiredAttributes: { code: string; nameKo: string }[] = [];
  let filledCount = 0;

  allCategoryAttrs.forEach((attr) => {
    const val = savedMap.get(attr.code);
    const filled = isAttributeValueFilled(attr.inputType, val);
    if (filled) {
      filledCount++;
    }
    if (attr.isRequired && !filled) {
      missingRequiredAttributes.push({
        code: attr.code,
        nameKo: attr.nameKo,
      });
    }
  });

  const requiredAttributesComplete = missingRequiredAttributes.length === 0;
  const totalAttrCount = allCategoryAttrs.length;

  // NO FALLBACK TO 100%! Safe fallback to 0% if totalAttrCount === 0 or categoryCode missing
  const completionPercent = (totalAttrCount === 0 || !categoryCode)
    ? 0
    : Math.round((filledCount / totalAttrCount) * 100);

  // 6. Determine Unified Status and Warning Label
  let status: CategoryCompletionResult["status"] = "COMPLETE";
  let warningLabel: string | null = null;
  let warningType: CategoryCompletionResult["warningType"] = "none";

  if (!categoryComplete && !requiredAttributesComplete) {
    status = "BOTH_INCOMPLETE";
    warningLabel = "카테고리/속성 입력 필요";
    warningType = "both";
  } else if (!categoryComplete) {
    status = "CATEGORY_INCOMPLETE";
    warningLabel = "카테고리 설정 필요";
    warningType = "category";
  } else if (!requiredAttributesComplete) {
    status = "ATTRIBUTE_INCOMPLETE";
    warningLabel = missingRequiredAttributes.length === 1
      ? "제품 속성 입력 필요"
      : `필수 속성 ${missingRequiredAttributes.length}개 미입력`;
    warningType = "attribute";
  } else {
    status = "COMPLETE";
    warningLabel = null;
    warningType = "none";
  }

  return {
    categoryComplete,
    requiredAttributesComplete,
    missingRequiredAttributes,
    missingCount: missingRequiredAttributes.length,
    status,
    warningLabel,
    warningType,
    totalRequiredCount: totalAttrCount,
    filledRequiredCount: filledCount,
    completionPercent,
  };
}

/**
 * Batch version to evaluate multiple products efficiently for Product List without N+1 queries.
 */
export async function getBatchProductCategoryCompletions(
  products: { id: string; category_code: string | null }[],
  customClient?: any
): Promise<Map<string, CategoryCompletionResult>> {
  const supabase = customClient || (await createClient());
  const results = new Map<string, CategoryCompletionResult>();
  if (products.length === 0) return results;

  const productIds = products.map((p) => p.id);
  const categoryCodes = Array.from(new Set(products.map((p) => p.category_code).filter(Boolean))) as string[];

  // 1. Fetch categories
  const { data: catData } = categoryCodes.length > 0
    ? await supabase
        .from("categories")
        .select("code, is_final, is_active")
        .in("code", categoryCodes)
        .eq("is_active", true)
    : { data: [] };

  const finalCats = new Set((catData || []).filter((c: any) => c.is_final).map((c: any) => c.code));

  // 2. Fetch Common Active Brand-Editable Attributes
  const { data: commonAttrsData } = await supabase
    .from("attributes")
    .select("code, name_ko, input_type, is_required, brand_editable, admin_only, is_active")
    .eq("scope", "COMMON")
    .eq("is_active", true)
    .eq("brand_editable", true)
    .eq("admin_only", false);

  const commonAttrs = (commonAttrsData || []).map((a: any) => ({
    code: a.code,
    nameKo: a.name_ko,
    inputType: a.input_type,
    isRequired: Boolean(a.is_required),
  }));
  const commonCodes = new Set(commonAttrs.map((a: any) => a.code));

  // 3. Fetch Category -> Profile -> Attributes mappings
  const { data: mappings } = categoryCodes.length > 0
    ? await supabase
        .from("category_profile_mappings")
        .select("category_code, profile_code")
        .in("category_code", categoryCodes)
        .eq("is_active", true)
    : { data: [] };

  const profileCodes = Array.from(new Set((mappings || []).map((m: any) => m.profile_code)));
  const catToProfile = new Map<string, string>();
  (mappings || []).forEach((m: any) => catToProfile.set(m.category_code, m.profile_code));

  const { data: pAttrs } = profileCodes.length > 0
    ? await supabase
        .from("profile_attributes")
        .select("profile_code, attribute_code, is_required_override, attributes(code, name_ko, input_type, is_required, brand_editable, admin_only, is_active)")
        .in("profile_code", profileCodes)
        .eq("is_active", true)
    : { data: [] };

  const profileAttrsMap = new Map<string, { code: string; nameKo: string; inputType: string; isRequired: boolean }[]>();
  (pAttrs || []).forEach((pa: any) => {
    if (pa.attributes && pa.attributes.is_active && pa.attributes.brand_editable && !pa.attributes.admin_only) {
      const list = profileAttrsMap.get(pa.profile_code) || [];
      list.push({
        code: pa.attributes.code,
        nameKo: pa.attributes.name_ko,
        inputType: pa.attributes.input_type,
        isRequired: Boolean(pa.is_required_override || pa.attributes.is_required),
      });
      profileAttrsMap.set(pa.profile_code, list);
    }
  });

  // 4. Fetch all saved attribute values for these products
  // PROD-DATA-SYNC-001: 1,000행 제한에 잘리지 않도록 제품 묶음별로 나눠 끝까지 가져온다
  // (예전에는 전체 회사 제품을 보는 Admin 목록에서 값이 잘려 완성도가 낮게 나왔다).
  const allSavedValues: any[] = [];
  for (const idChunk of chunk(productIds)) {
    const { data, error } = await fetchAllRows<any>((from, to) =>
      supabase
        .from("product_attribute_values")
        .select("product_id, attribute_code, value_json")
        .in("product_id", idChunk)
        .order("product_id", { ascending: true })
        .order("attribute_code", { ascending: true })
        .range(from, to)
    );
    if (error) console.warn("[attribute-completion] attribute values load failed:", error.message);
    allSavedValues.push(...data);
  }

  const productValuesMap = new Map<string, Map<string, any>>();
  (allSavedValues || []).forEach((row: any) => {
    let map = productValuesMap.get(row.product_id);
    if (!map) {
      map = new Map<string, any>();
      productValuesMap.set(row.product_id, map);
    }
    map.set(row.attribute_code, row.value_json);
  });

  // 5. Evaluate each product
  products.forEach((p) => {
    const categoryComplete = Boolean(p.category_code && finalCats.has(p.category_code));
    const profileCode = p.category_code ? catToProfile.get(p.category_code) : null;
    const profileAttrs = profileCode ? profileAttrsMap.get(profileCode) || [] : [];
    const uniqueProfileAttrs = profileAttrs.filter((a) => !commonCodes.has(a.code));
    const allCategoryAttrs = [...commonAttrs, ...uniqueProfileAttrs];

    const savedMap = productValuesMap.get(p.id) || new Map<string, any>();
    const missing: { code: string; nameKo: string }[] = [];
    let filledCount = 0;

    allCategoryAttrs.forEach((attr) => {
      const val = savedMap.get(attr.code);
      const filled = isAttributeValueFilled(attr.inputType, val);
      if (filled) {
        filledCount++;
      }
      if (attr.isRequired && !filled) {
        missing.push({ code: attr.code, nameKo: attr.nameKo });
      }
    });

    const requiredAttributesComplete = missing.length === 0;
    const totalAttrCount = allCategoryAttrs.length;

    // NO FALLBACK TO 100%! Safe fallback to 0% if totalAttrCount === 0 or category_code missing
    const completionPercent = (totalAttrCount === 0 || !p.category_code)
      ? 0
      : Math.round((filledCount / totalAttrCount) * 100);

    let status: CategoryCompletionResult["status"] = "COMPLETE";
    let warningLabel: string | null = null;
    let warningType: CategoryCompletionResult["warningType"] = "none";

    if (!categoryComplete && !requiredAttributesComplete) {
      status = "BOTH_INCOMPLETE";
      warningLabel = "카테고리/속성 입력 필요";
      warningType = "both";
    } else if (!categoryComplete) {
      status = "CATEGORY_INCOMPLETE";
      warningLabel = "카테고리 설정 필요";
      warningType = "category";
    } else if (!requiredAttributesComplete) {
      status = "ATTRIBUTE_INCOMPLETE";
      warningLabel = missing.length === 1
        ? "제품 속성 입력 필요"
        : `필수 속성 ${missing.length}개 미입력`;
      warningType = "attribute";
    } else {
      status = "COMPLETE";
      warningLabel = null;
      warningType = "none";
    }

    results.set(p.id, {
      categoryComplete,
      requiredAttributesComplete,
      missingRequiredAttributes: missing,
      missingCount: missing.length,
      status,
      warningLabel,
      warningType,
      totalRequiredCount: totalAttrCount,
      filledRequiredCount: filledCount,
      completionPercent,
    });
  });

  return results;
}

export interface RegulatoryCompletionResult {
  isComplete: boolean;
  usClassification: string;
  verificationStatus: string;
  mocraListingStatus: string;
  otcListingStatus: string;
  drugFactsStatus: string;
  missingItems: string[];
  completionPercent: number;
}

/**
 * Calculates separate regulatory compliance completeness.
 * Maintains standalone regulatory completeness independent from general category attributes.
 */
export async function getProductRegulatoryCompletion(
  productId: string,
  customClient?: any
): Promise<RegulatoryCompletionResult> {
  const supabase = await getEffectiveClient(customClient);
  const { data, error } = await supabase
    .from("product_regulatory_compliance")
    .select("*")
    .eq("product_id", productId)
    .maybeSingle();

  if (error && (error.code === "42P01" || error.message?.includes("does not exist"))) {
    return {
      isComplete: false,
      usClassification: "UNDETERMINED",
      verificationStatus: "UNREVIEWED",
      mocraListingStatus: "UNKNOWN",
      otcListingStatus: "UNKNOWN",
      drugFactsStatus: "UNKNOWN",
      missingItems: ["미국 규제 분류 미지정"],
      completionPercent: 0,
    };
  }

  const missingItems: string[] = [];
  if (!data || data.us_classification === "UNDETERMINED") {
    missingItems.push("미국 규제 분류 미지정");
  }
  if (data?.us_classification === "COSMETIC" || data?.us_classification === "COSMETIC_OTC_DUAL") {
    if (!data.mocra_listing_status || data.mocra_listing_status === "UNKNOWN") {
      missingItems.push("MoCRA 리스팅 상태 미확인");
    }
  }
  if (data?.us_classification === "OTC_DRUG" || data?.us_classification === "COSMETIC_OTC_DUAL") {
    if (!data.otc_listing_status || data.otc_listing_status === "UNKNOWN") {
      missingItems.push("OTC 리스팅 상태 미확인");
    }
  }

  const isComplete = missingItems.length === 0 && Boolean(data && data.us_classification !== "UNDETERMINED");
  const completionPercent =
    !data || data.us_classification === "UNDETERMINED"
      ? 0
      : Math.max(0, 100 - missingItems.length * 25);

  return {
    isComplete,
    usClassification: data?.us_classification || "UNDETERMINED",
    verificationStatus: data?.verification_status || "UNREVIEWED",
    mocraListingStatus: data?.mocra_listing_status || "UNKNOWN",
    otcListingStatus: data?.otc_listing_status || "UNKNOWN",
    drugFactsStatus: data?.drug_facts_status || "UNKNOWN",
    missingItems,
    completionPercent,
  };
}
