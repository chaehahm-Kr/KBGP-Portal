import type {
  EvaluationCategoryId,
  EvaluationCategoryMeta,
  EvaluationCriterionDefinition,
  EvaluationCriterionId,
  EvaluationRecommendation,
  EvaluationRegulatoryStatus,
  EvaluationStatus,
} from "./types";

/**
 * KSN-EVALUATION-V1 (KSN-EVAL-002)
 * Authoritative Central Rubric & Info Content (6 Categories, 15 Criteria, 100 Points).
 * Agent 2 (Detail UI) must consume this module directly without duplicating or editing criteria text.
 */

export const EVALUATION_CATEGORIES: readonly EvaluationCategoryMeta[] = [
  {
    id: "CUSTOMER_FIT",
    order: 1,
    labelKo: "고객 적합성",
    labelEn: "Customer Fit",
    maxScore: 30,
    descriptionKo: "미국 뷰티 서플라이 핵심 고객층의 실제 구매 수요, 시장 경쟁력 및 재구매 가능성을 평가합니다.",
  },
  {
    id: "PRICE_COMPETITIVENESS",
    order: 2,
    labelKo: "가격 경쟁력",
    labelEn: "Price Competitiveness",
    maxScore: 30,
    descriptionKo: "미국 목표 소비자가의 적정성, FOB 기준 마진/수익성 및 고객 체감 가성비를 평가합니다.",
  },
  {
    id: "PRODUCT_DIFFERENTIATION",
    order: 3,
    labelKo: "제품 차별성",
    labelEn: "Product Differentiation",
    maxScore: 15,
    descriptionKo: "제품의 효능·품질 완성도와 브랜드/패키징의 매장 내 시선 집중력을 평가합니다.",
  },
  {
    id: "SUPPLY_STABILITY",
    order: 4,
    labelKo: "공급 안정성",
    labelEn: "Supply Stability",
    maxScore: 5,
    descriptionKo: "발주·재발주 대응 신뢰도 및 생산 리드타임의 운영 적합성을 평가합니다.",
  },
  {
    id: "OPERATIONAL_FIT",
    order: 5,
    labelKo: "운영 적합성",
    labelEn: "Operational Fit",
    maxScore: 5,
    descriptionKo: "오프라인 매장 진열·패키징 적합성과 보관·유통기한·물류 효율성을 평가합니다.",
  },
  {
    id: "US_COMPLIANCE_READINESS",
    order: 6,
    labelKo: "미국 규제 준비도",
    labelEn: "U.S. Compliance Readiness",
    maxScore: 15,
    descriptionKo: "영문 라벨, FDA/MoCRA/OTC 준비 현황 및 전성분·품질 증빙 서류의 완성도를 평가합니다.",
  },
] as const;

export const EVALUATION_CRITERIA: readonly EvaluationCriterionDefinition[] = [
  // 1. Customer Fit (30 pts)
  {
    id: "CF-01",
    categoryId: "CUSTOMER_FIT",
    order: 1,
    labelKo: "뷰티 서플라이 고객 수요",
    labelEn: "Beauty Supply Customer Demand",
    maxScore: 15,
    purposeKo: "미국 뷰티 서플라이 주요 고객층(아프리칸 아메리칸·히스패닉·다문화 매장 방문객 포함)의 피부·헤어 고민과 즉시 구매 니즈에 부합하는지 판단합니다.",
    purposeEn: "Assess alignment with immediate purchasing demand of U.S. beauty supply core shoppers.",
    gradeGuidance: {
      A: "뷰티 서플라이 핵심 타깃의 대표 고민(보습·장벽·색소·두피/헤어 케어 등)에 정확히 부합하며, 매장 내 즉각적인 회전율이 검증되었거나 매우 높게 예상됨.",
      B: "타깃 고객 수요가 명확하고 유사 카테고리에서 안정적인 판매 흐름이 확인되나, 일부 고객군에서는 간단한 진열·설명 보조가 필요함.",
      C: "일반적인 수요는 존재하나 뷰티 서플라이 핵심 방문객의 최우선 구매 품목은 아니며, 계절성 또는 프로모션 의존도가 높음.",
      D: "타깃 고객층과의 적합도가 낮아 매장 내 자연 회전이 어렵고, 별도 교육·마케팅 없이는 판매 전환이 제한적임.",
      F: "뷰티 서플라이 고객 수요가 거의 없거나 채널 특성상 취급 부적합(타깃 불일치, 사용법 과도한 진입장벽 등).",
    },
    suggestedEvidence: [
      "미국 뷰티 서플라이 유사 품목 판매 데이터 또는 매장 바이어 피드백",
      "타깃 피부/헤어 타입 적합성 및 핵심 소구 포인트",
      "SNS(TikTok/Instagram) 및 미국 리테일 리뷰 반응",
    ],
  },
  {
    id: "CF-02",
    categoryId: "CUSTOMER_FIT",
    order: 2,
    labelKo: "미국 시장 및 경쟁 환경",
    labelEn: "U.S. Market & Competitors",
    maxScore: 10,
    purposeKo: "미국 오프라인·온라인 시장 내 카테고리 성장성과 기존 경쟁 제품 대비 진입 우위를 평가합니다.",
    purposeEn: "Evaluate U.S. category demand trends and competitive positioning against incumbent brands.",
    gradeGuidance: {
      A: "미국 내 뚜렷한 성장 카테고리이며 기존 경쟁 제품 대비 성분·가격·포지셔닝에서 명확한 우위를 확보함.",
      B: "안정적인 미국 시장 수요가 있으며 주요 경쟁 제품과 대등 이상의 경쟁력을 보유함.",
      C: "시장 규모는 유지되나 대형 브랜드/저가 경쟁 제품이 포화되어 있어 차별화 전략 없이는 점유율 확보가 보통 수준임.",
      D: "경쟁 과열 또는 수요 정체 카테고리로 기존 강자 대비 뚜렷한 선택 이유가 부족함.",
      F: "미국 시장 내 수요가 미미하거나 대체 불가능한 기존 독점 브랜드에 밀려 진입 실익이 없음.",
    },
    suggestedEvidence: [
      "Amazon US / Ulta / Beauty Supply 경쟁 제품 비교 리스트",
      "미국 내 K-Beauty 카테고리 트렌드 및 검색량",
      "기존 취급 SKU와의 카니발라이제이션 여부",
    ],
  },
  {
    id: "CF-03",
    categoryId: "CUSTOMER_FIT",
    order: 3,
    labelKo: "재구매 가능성",
    labelEn: "Repurchase Potential",
    maxScore: 5,
    purposeKo: "소비자의 반복 사용 주기, 체감 효과 및 매장 내 지속적 리오더 발생 가능성을 평가합니다.",
    purposeEn: "Evaluate repeat purchase cycle, noticeable user benefit, and sustained reorder potential.",
    gradeGuidance: {
      A: "데일리 필수 소모품(1~2개월 사용 주기)이며 사용 만족도·체감 효과가 높아 자연 재구매율이 매우 높음.",
      B: "정기적인 재구매가 기대되는 카테고리이며 제품 만족도 기준 반복 구매 가능성이 양호함.",
      C: "사용 주기가 길거나(3~6개월 이상) 타 브랜드로 쉽게 전환될 수 있어 재구매율이 보통 수준임.",
      D: "일회성 체험·호기심 구매 성격이 강해 반복 구매로 이어지기 어려움.",
      F: "소모성·반복성이 거의 없거나 품질·사용감 이슈로 재구매가 사실상 기대 불가함.",
    },
    suggestedEvidence: [
      "권장 사용 빈도 및 1개당 평균 소진 기간",
      "한국/미국 기존 판매처 재구매율 또는 장기 사용 리뷰",
    ],
  },

  // 2. Price Competitiveness (30 pts)
  {
    id: "PC-01",
    categoryId: "PRICE_COMPETITIVENESS",
    order: 4,
    labelKo: "목표 소비자가 적정성",
    labelEn: "Target Retail Price",
    maxScore: 10,
    purposeKo: "미국 뷰티 서플라이 매장에서 고객 저항 없이 판매 가능한 목표 소비자가(MSRP) 대역인지 평가합니다.",
    purposeEn: "Assess whether target U.S. retail price sits within the beauty supply sweet spot.",
    gradeGuidance: {
      A: "뷰티 서플라이 핵심 저항선 내 최적 소비자가(스위트스팟)로 설정 가능하며 동일 카테고리 경쟁가 대비 가격 매력이 매우 높음.",
      B: "시장 평균 소비자가 범위 내에 있어 별도 할인 없이도 정상가 판매가 무난함.",
      C: "경쟁 제품 대비 다소 높은 가격대이나 브랜드·용량·효능 설득을 통해 제한적으로 수용 가능함.",
      D: "뷰티 서플라이 고객 체감가 대비 고가로 가격 저항이 크며 회전율 저하 우려가 큼.",
      F: "채널 수용 가능 가격대를 크게 초과하여 정상 판매가 사실상 불가능함.",
    },
    suggestedEvidence: [
      "제안 미국 소비자가(MSRP) 및 Amazon/오프라인 실판매가 비교",
      "한국 소비자가(KRW) 대비 미국 가격 정합성",
    ],
  },
  {
    id: "PC-02",
    categoryId: "PRICE_COMPETITIVENESS",
    order: 5,
    labelKo: "FOB 수익성",
    labelEn: "FOB Profitability",
    maxScore: 15,
    purposeKo: "FOB 공급가 기준으로 국제 물류·관세·유통 마진 및 리테일러 마진을 모두 확보할 수 있는지 평가합니다.",
    purposeEn: "Evaluate landed cost and margin structure for both K·SELECT and retail partners from FOB pricing.",
    gradeGuidance: {
      A: "FOB 단가가 매우 경쟁력 있어 물류·관세 반영 후에도 K·SELECT와 리테일러 모두 목표 마진 이상을 여유 있게 확보함.",
      B: "목표 도매가 및 리테일러 마진 기준을 안정적으로 충족하며 프로모션 여력도 일부 존재함.",
      C: "기본 마진 기준선은 겨우 충족하나 물류비 변동 또는 할인 행사 시 수익성 압박이 발생함.",
      D: "FOB 단가가 높아 정상 유통 마진 구조 형성이 어렵고 공급가 재협상이 필수적임.",
      F: "원가·물류비 반영 시 적자 또는 취급 불가 수준의 마진 구조임.",
    },
    suggestedEvidence: [
      "제출된 FOB USD 공급가 및 수량별 가격 구간(Price Tiers)",
      "K·SELECT Pricing Simulator Landed Cost 및 도매/소매 마진 시뮬레이션 결과",
    ],
  },
  {
    id: "PC-03",
    categoryId: "PRICE_COMPETITIVENESS",
    order: 6,
    labelKo: "체감 가성비",
    labelEn: "Value for Money",
    maxScore: 5,
    purposeKo: "소비자가 지불하는 가격 대비 용량, 성분 구성, 패키지 퀄리티의 체감 가치를 평가합니다.",
    purposeEn: "Evaluate perceived customer value relative to volume, formulation quality, and price.",
    gradeGuidance: {
      A: "동일 가격대 경쟁 제품 대비 용량·핵심 성분 함량·사용감이 월등해 즉각적인 가성비 우위가 체감됨.",
      B: "가격 대비 용량과 품질 균형이 우수하여 소비자가 합리적인 구매로 인식함.",
      C: "가격에 상응하는 무난한 수준이나 경쟁 제품 대비 뚜렷한 가성비 강점은 약함.",
      D: "용량이나 체감 품질 대비 가격이 비싸게 느껴져 구매 전환이 떨어짐.",
      F: "가격 대비 제공 가치가 현저히 낮아 소비자 불만·반품 우려가 높음.",
    },
    suggestedEvidence: [
      "ml/g당 단가 비교(경쟁 3개 제품 대비)",
      "핵심 유효 성분 구성 및 패키지 완성도",
    ],
  },

  // 3. Product Differentiation (15 pts)
  {
    id: "PD-01",
    categoryId: "PRODUCT_DIFFERENTIATION",
    order: 7,
    labelKo: "기능 및 품질 차별성",
    labelEn: "Function & Quality",
    maxScore: 10,
    purposeKo: "제형 완성도, 유효 성분 차별성, 임상/사용 후기 등 제품 본연의 기능적 경쟁력을 평가합니다.",
    purposeEn: "Assess formulation quality, active ingredient differentiation, and functional efficacy.",
    gradeGuidance: {
      A: "독자 성분·특허 기술·임상 근거 또는 뚜렷한 제형 우위를 갖추어 경쟁 제품과 확실히 구별됨.",
      B: "전반적인 제형 완성도와 사용감이 우수하며 검증된 핵심 성분 조합으로 신뢰도가 높음.",
      C: "기본 품질은 양호하나 시중 유사 K-Beauty 제품과 기능적 차별점이 크지 않음.",
      D: "사용감·안정성·효능 측면에서 아쉬움이 있거나 경쟁 제품 대비 열세임.",
      F: "품질 결함 우려(제형 분리, 자극성, 효능 근거 부재 등)로 판매 부적합함.",
    },
    suggestedEvidence: [
      "실물 샘플 테스트 결과 및 제형/향/흡수력 평가",
      "임상 시험·피부 저자극 테스트 결과서 또는 핵심 성분 함량 정보",
    ],
  },
  {
    id: "PD-02",
    categoryId: "PRODUCT_DIFFERENTIATION",
    order: 8,
    labelKo: "브랜드 및 패키징 매력도",
    labelEn: "Brand & Packaging",
    maxScore: 5,
    purposeKo: "매장 선반에서의 시각적 주목도, 영문 커뮤니케이션 직관성 및 브랜드 인지도를 평가합니다.",
    purposeEn: "Evaluate shelf appeal, visual clarity for U.S. shoppers, and brand recognition.",
    gradeGuidance: {
      A: "매장 선반에서 즉각 시선을 끄는 고급·트렌디 디자인이며, 영문 전면 메시지로 효능이 3초 내 전달됨.",
      B: "깔끔하고 신뢰감 있는 패키징이며 미국 소비자 기준에서도 브랜드 정체성이 잘 전달됨.",
      C: "무난한 디자인이나 선반 주목도가 보통이며 영문 메시지 보완 시 개선 여지가 있음.",
      D: "구식 디자인, 과도한 한글 위주 전면 표기 등으로 미국 매장 내 시인성·매력도가 떨어짐.",
      F: "패키징 완성도 불량 또는 브랜드 신뢰도를 저해하는 외관 이슈가 존재함.",
    },
    suggestedEvidence: [
      "제품 실물/렌더링 이미지 및 단상자 전면 디자인",
      "브랜드 인지도(SNS 팔로워, 수상 이력, 미국 유통 레퍼런스)",
    ],
  },

  // 4. Supply Stability (5 pts)
  {
    id: "SS-01",
    categoryId: "SUPPLY_STABILITY",
    order: 9,
    labelKo: "재발주 및 생산 신뢰도",
    labelEn: "Reorder & Production Reliability",
    maxScore: 3,
    purposeKo: "지속적 재발주 대응 능력, MOQ 유연성, 제조사/OEM 생산 역량 및 결품 리스크를 평가합니다.",
    purposeEn: "Assess manufacturer capacity, MOQ flexibility, and reorder fulfillment reliability.",
    gradeGuidance: {
      A: "검증된 제조시설·안정적 재고/생산 캐파와 합리적 MOQ를 갖추어 급증하는 재발주에도 안정 대응 가능함.",
      B: "정기 발주 및 일반적인 리오더 대응이 안정적이며 공급사와의 커뮤니케이션이 원활함.",
      C: "소량 초기 발주는 가능하나 MOQ 제약 또는 성수기 생산 캐파 변동 리스크가 일부 존재함.",
      D: "공급 불안정 이력, 과도한 MOQ 또는 제조사 의존 리스크가 높아 운영 부담이 큼.",
      F: "지속 공급 보장 불가(단종 예정, 영세 생산 중단 위험, 응답 불가 등).",
    },
    suggestedEvidence: [
      "제조시설(OEM/ODM) 정보, MOQ 및 월간 생산 가능 수량",
      "브랜드사 기존 납품 이력 및 응대 속도",
    ],
  },
  {
    id: "SS-02",
    categoryId: "SUPPLY_STABILITY",
    order: 10,
    labelKo: "생산 리드타임",
    labelEn: "Production Lead Time",
    maxScore: 2,
    purposeKo: "발주 후 출고까지 소요되는 생산·준비 리드타임이 미국 수입 및 재고 보충 주기에 적합한지 평가합니다.",
    purposeEn: "Evaluate whether production lead time supports timely U.S. inventory replenishment.",
    gradeGuidance: {
      A: "즉시 출고 재고 보유 또는 2주(14일) 이내 출고 가능하여 품절 리스크를 최소화할 수 있음.",
      B: "3~4주(15~30일) 이내 안정적 출고 가능하여 표준 해상/항공 보충 일정에 무리가 없음.",
      C: "5~6주(31~45일) 소요되어 선제적 안전재고 계획이 필요함.",
      D: "7~8주(46~60일) 이상 소요되어 판매 호조 시 결품 위험이 높음.",
      F: "60일 초과 또는 리드타임 예측 불가로 정상적인 유통 운영이 어려움.",
    },
    suggestedEvidence: [
      "제품 등록 정보의 Lead Time 및 공급사 확인서",
      "기성 재고 보유 여부 및 재발주 출고 일정",
    ],
  },

  // 5. Operational Fit (5 pts)
  {
    id: "OF-01",
    categoryId: "OPERATIONAL_FIT",
    order: 11,
    labelKo: "진열 및 패키징 적합성",
    labelEn: "Display & Packaging Suitability",
    maxScore: 3,
    purposeKo: "오프라인 매장 진열 안정성(자립성·크기·바코드), 누수/파손 방지 및 인박스 구성 적합성을 평가합니다.",
    purposeEn: "Assess retail shelf displayability, leak/breakage resistance, and case pack efficiency.",
    gradeGuidance: {
      A: "선반 자립·진열 효율이 뛰어나고 표준 UPC/EAN 바코드·견고한 용기·적정 입수량(Carton Pack)을 완벽 구비함.",
      B: "매장 진열 및 취급에 문제가 없으며 파손·누수 위험이 낮음.",
      C: "진열 가능하나 비정형 용기, 과도한 카톤 입수량 또는 별도 트레이/행거 보조가 필요함.",
      D: "파손·누수 위험이 높거나(유리 용기 완충 미흡 등) 매장 진열 공간 효율이 현저히 낮음.",
      F: "바코드 부재, 심각한 누수·파손 이력 등으로 오프라인 매장 진열·판매가 불가함.",
    },
    suggestedEvidence: [
      "단품/패키지/마스터 카톤 규격 및 입수량 정보",
      "실물 용기 내구성·실링 상태 및 UPC/EAN 바코드 확인",
    ],
  },
  {
    id: "OF-02",
    categoryId: "OPERATIONAL_FIT",
    order: 12,
    labelKo: "보관·유통기한 및 물류 효율",
    labelEn: "Storage, Shelf Life & Logistics",
    maxScore: 2,
    purposeKo: "유통기한(Shelf Life), 상온 보관 가능 여부, CBM/중량 대비 물류 효율 및 위험물 해당 여부를 평가합니다.",
    purposeEn: "Evaluate shelf life, ambient storage compatibility, shipping cube efficiency, and hazmat constraints.",
    gradeGuidance: {
      A: "유통기한 30~36개월 이상, 상온 보관, 비위험물이며 CBM·중량 효율이 우수해 물류비 부담이 낮음.",
      B: "유통기한 24개월 이상, 상온 보관 가능하며 표준 물류 운영에 특이 제약이 없음.",
      C: "유통기한 18~24개월 미만 또는 부피/중량이 다소 커서 재고 회전·운송비 관리가 필요함.",
      D: "유통기한이 짧거나(12~18개월 미만) 온도 민감성·특수 취급(알코올/에어로졸 등) 제약이 큼.",
      F: "냉장 필수, 항공/해상 위험물 선적 불가 또는 잔여 유통기한 부족으로 수입·보관 부적합함.",
    },
    suggestedEvidence: [
      "전체 유통기한(Shelf Life), 개봉 후 사용기한(PAO) 및 보관 조건",
      "카톤 CBM/중량 및 위험물(MSDS) 여부",
    ],
  },

  // 6. U.S. Compliance Readiness (15 pts)
  {
    id: "UC-01",
    categoryId: "US_COMPLIANCE_READINESS",
    order: 13,
    labelKo: "영문 라벨 준비도",
    labelEn: "English Label Readiness",
    maxScore: 5,
    purposeKo: "미국 FDA 화장품/OTC 표기 규정(영문 제품명, 순중량 fl oz/g, INCI 전성분, 책임자 주소, 주의사항 등)에 부합하는 영문 라벨 준비 수준을 평가합니다.",
    purposeEn: "Evaluate readiness of U.S.-compliant English packaging/labeling (INCI, net weight, responsible person, warnings).",
    gradeGuidance: {
      A: "미국 FDA 규정(INCI, Net Wt, Responsible Person, 경고문, OTC 시 Drug Facts 포함)에 부합하는 영문 패키지/라벨이 완성되어 즉시 출고 가능함.",
      B: "영문 라벨 초안 또는 스티커 시안이 준비되어 있으며 경미한 문구 보완만으로 출고 가능함.",
      C: "영문 표기가 일부 누락되었거나(순중량 단위, 책임자 정보 등) 스티커 제작·수정이 필요함.",
      D: "국문 전용 패키지만 존재하며 영문 라벨·클레임 수정에 상당한 시간과 비용이 소요됨.",
      F: "허위·과장 의약품성 클레임 포함 또는 영문 라벨 대응 의사/역량이 없어 미국 판매 불가함.",
    },
    suggestedEvidence: [
      "제품 단상자·용기 영문 라벨 전개도 또는 스티커 시안",
      "OTC 해당 시 Drug Facts 라벨 준비 상태",
    ],
  },
  {
    id: "UC-02",
    categoryId: "US_COMPLIANCE_READINESS",
    order: 14,
    labelKo: "FDA / MoCRA / OTC 준비도",
    labelEn: "FDA / MoCRA / OTC Readiness",
    maxScore: 7,
    purposeKo: "제조시설 FEI 및 MoCRA 시설 등록, 제품 리스팅, OTC 해당 시 NDC 등록 등 미국 법정 규제 제출 준비도를 평가합니다.",
    purposeEn: "Evaluate statutory FDA/MoCRA facility & product listing readiness and OTC/NDC compliance where applicable.",
    gradeGuidance: {
      A: "주 제조시설 FEI·MoCRA 시설 등록 및 제품 리스팅(OTC 시 NDC 포함)이 완료·증빙되어 즉시 수입 통관 가능함.",
      B: "제조시설 FEI·시설 등록이 완료되었으며 제품 리스팅 진행 중으로 선적 전 완료가 확실함.",
      C: "규제 분류는 파악되었으나 시설 등록 또는 제품 리스팅이 착수 단계로 일정 관리가 필요함.",
      D: "MoCRA/OTC 해당 여부 불명확, 제조시설 FEI 미확보 등 통관 지연·보류 리스크가 높음.",
      F: "필수 OTC/MoCRA 등록 불가 또는 금지 성분·중대한 FDA 위반 소지로 미국 수입 불가함.",
    },
    suggestedEvidence: [
      "Compliance 탭의 제조시설 FEI/MoCRA 등록 현황(읽기 전용 참조)",
      "MoCRA Product Listing 번호 또는 OTC NDC 번호 및 증빙 서류",
    ],
  },
  {
    id: "UC-03",
    categoryId: "US_COMPLIANCE_READINESS",
    order: 15,
    labelKo: "전성분 및 품질 서류 준비도",
    labelEn: "Ingredient & Quality Documentation",
    maxScore: 3,
    purposeKo: "영문 INCI 전성분표, COA, MSDS, GMP/ISO 22716 등 수입 통관 및 안전성 입증 서류 구비 수준을 평가합니다.",
    purposeEn: "Evaluate availability and completeness of English INCI, COA, MSDS, and GMP/safety documentation.",
    gradeGuidance: {
      A: "영문 INCI 전성분표, COA, MSDS, ISO 22716/CGMP 등 핵심 품질·안전 서류가 모두 최신본으로 구비됨.",
      B: "영문 전성분표 및 주요 품질 서류가 확보되어 있으며 추가 요청 서류도 단기간 내 제출 가능함.",
      C: "국문 전성분표만 보유하거나 일부 품질 서류(COA/MSDS 등) 보완이 필요함.",
      D: "전성분 표기 불명확 또는 품질 증빙 서류 제출이 지연되어 안전성 검증이 어려움.",
      F: "전성분 공개 거부 또는 필수 안전·품질 서류 확보 불가함.",
    },
    suggestedEvidence: [
      "영문 INCI 전성분 파일 및 안전성 입증 자료",
      "COA, MSDS, ISO 22716 / CGMP 인증서",
    ],
  },
] as const;

export const EVALUATION_CATEGORY_BY_ID: Record<EvaluationCategoryId, EvaluationCategoryMeta> =
  EVALUATION_CATEGORIES.reduce((acc, cat) => {
    acc[cat.id] = cat;
    return acc;
  }, {} as Record<EvaluationCategoryId, EvaluationCategoryMeta>);

export const EVALUATION_CRITERION_BY_ID: Record<EvaluationCriterionId, EvaluationCriterionDefinition> =
  EVALUATION_CRITERIA.reduce((acc, item) => {
    acc[item.id] = item;
    return acc;
  }, {} as Record<EvaluationCriterionId, EvaluationCriterionDefinition>);

export const EVALUATION_CRITERIA_BY_CATEGORY: Record<
  EvaluationCategoryId,
  readonly EvaluationCriterionDefinition[]
> = EVALUATION_CATEGORIES.reduce((acc, cat) => {
  acc[cat.id] = EVALUATION_CRITERIA.filter((c) => c.categoryId === cat.id);
  return acc;
}, {} as Record<EvaluationCategoryId, readonly EvaluationCriterionDefinition[]>);

export const EVALUATION_STATUS_LABELS: Record<
  EvaluationStatus,
  { ko: string; en: string }
> = {
  NOT_EVALUATED: { ko: "미평가", en: "Not Evaluated" },
  IN_PROGRESS: { ko: "평가 중", en: "In Progress" },
  COMPLETED: { ko: "평가 완료", en: "Completed" },
};

export const EVALUATION_RECOMMENDATION_META: Record<
  EvaluationRecommendation,
  { code: EvaluationRecommendation; labelKo: string; labelEn: string; descriptionKo: string }
> = {
  PRIORITY: {
    code: "PRIORITY",
    labelKo: "우선 추천",
    labelEn: "Priority Recommend",
    descriptionKo: "즉시 도입·발주 검토를 우선 진행할 것을 추천합니다.",
  },
  CONDITIONAL: {
    code: "CONDITIONAL",
    labelKo: "조건부 추천",
    labelEn: "Conditional Recommend",
    descriptionKo: "가격·라벨·규제 등 특정 조건 보완 후 도입 검토를 추천합니다.",
  },
  HOLD: {
    code: "HOLD",
    labelKo: "보류",
    labelEn: "Hold",
    descriptionKo: "현 시점 도입 보류 또는 추가 시장·품질 검증이 필요합니다.",
  },
};

export const EVALUATION_REGULATORY_STATUS_LABELS: Record<
  EvaluationRegulatoryStatus,
  { code: EvaluationRegulatoryStatus; labelKo: string; labelEn: string; disclaimerKo: string }
> = {
  PENDING: {
    code: "PENDING",
    labelKo: "규제 검토 대기 (Pending)",
    labelEn: "Pending",
    disclaimerKo: "평가 내 규제 판정 대기 상태입니다. 법적 적합성 확인 전 판매 가능 상태로 확정할 수 없습니다.",
  },
  PASS: {
    code: "PASS",
    labelKo: "규제 적합 (Pass)",
    labelEn: "Pass",
    disclaimerKo: "평가자 기준 규제 준비도 적합 판정입니다. 공식 수입/판매 확정은 Compliance 탭의 공식 검증을 따릅니다.",
  },
  FAIL: {
    code: "FAIL",
    labelKo: "규제 부적합 (Fail)",
    labelEn: "Fail",
    disclaimerKo: "규제 요건 미충족 상태입니다. 점수가 높더라도 법적 적합성 해소 전 판매를 진행할 수 없습니다.",
  },
};

/**
 * Advisory score-band recommendation guide (non-binding; evaluator always selects explicitly).
 */
export function getAdvisoryRecommendationForScore(score: number | null): {
  suggested: EvaluationRecommendation | null;
  guideTextKo: string;
} {
  if (score === null || Number.isNaN(score)) {
    return {
      suggested: null,
      guideTextKo: "15개 항목을 평가하면 점수 구간별 추천 가이드가 표시됩니다.",
    };
  }
  if (score >= 80) {
    return {
      suggested: "PRIORITY",
      guideTextKo: "80점 이상: 우선 추천(PRIORITY) 검토 권장 구간입니다. (최종 추천은 평가자가 직접 선택)",
    };
  }
  if (score >= 65) {
    return {
      suggested: "CONDITIONAL",
      guideTextKo: "65~79.9점: 조건부 추천(CONDITIONAL) 검토 권장 구간입니다. (최종 추천은 평가자가 직접 선택)",
    };
  }
  return {
    suggested: "HOLD",
    guideTextKo: "65점 미만: 보류(HOLD) 검토 권장 구간입니다. (최종 추천은 평가자가 직접 선택)",
  };
}
