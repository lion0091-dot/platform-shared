/**
 * 사업소득 3.3% 원천징수 — 끝수·지방소득세·소액부징수·합산 방식을 «규칙»으로 받아 계산하는 공용 함수. 순수 함수, 의존성 0.
 *
 * [세무사 답 대기] 어느 규칙이 맞는지는 아직 정하지 않았다. 그래서 **기본 규칙이 없다** — 호출 쪽이 규칙을 반드시 넘긴다.
 * 세무사 답이 오면 확정 규칙을 상수로 추가하고, 앱은 그 상수를 넘기도록 바꾼다(이 파일의 계산 방식은 그대로).
 *
 * 율은 고정이다: 소득세 = 지급액의 3%(30/1000), 지방소득세 = 소득세의 10%(지급액 기준 0.3%), 합계 3.3%(33/1000).
 * 율을 바꾸는 별도 설정이 필요하면 이 함수가 아니라 앱 쪽 기존 식을 쓴다(이 함수는 받지 않는다).
 *
 * 규칙 항목:
 *  - incomeRounding  소득세 끝수: "WON" = 원 미만 버림, "TEN_WON" = 10원 미만 버림
 *  - localMethod     지방소득세: "INCOME_RATE" = 소득세 × 10%(같은 끝수 버림)
 *                               "TOTAL_MINUS_INCOME" = 총액(지급액 × 3.3%, 같은 끝수 버림) − 소득세
 *  - smallAmountExemption  소액부징수: true 면 끝수를 처리한 소득세가 1,000원 미만일 때 소득세·지방소득세·총액을 모두 0 으로 한다
 *  - aggregation     "PER_PAYMENT" = 지급 건마다 계산해 더한다, "MONTHLY_SUM" = 기간(한 달) 지급액을 먼저 합한 뒤 한 번 계산한다
 *                    (aggregation 은 computeWithholdingForPeriod 에만 쓰인다. 한 건 계산 computeWithholding 은 이 값을 보지 않는다)
 *
 * 예(지급액 236,880): WON·TOTAL_MINUS_INCOME → 7,817 = 7,106 + 711 / WON·INCOME_RATE → 7,816 = 7,106 + 710 /
 *   TEN_WON·INCOME_RATE → 7,810 = 7,100 + 710 / TEN_WON·TOTAL_MINUS_INCOME → 7,810 = 7,100 + 710.
 *
 * 항상 성립: 소득세 + 지방소득세 = 총액, 각 값 ≥ 0.
 * 음수 입력은 거부한다(computePersonalWithholding 과 같은 원칙). 취소 반대 행은 호출 쪽이 절댓값으로 계산한 뒤 부호를 붙인다.
 * 대상 판정(사업자/개인)은 이 함수 밖의 일이다 — judgeWithholdingTarget / judgeWithholdingTargetBy 를 쓴다.
 */

/** 허용 최대 지급액(DB integer 상한). index.ts 의 WITHHOLDING_MAX_SUPPLY 와 같은 값(순환 import 를 피하려고 따로 둔다, 시험으로 대조). */
const WITHHOLDING_MAX_SUPPLY = 2_147_483_647;

export type WithholdingIncomeRounding = "WON" | "TEN_WON";
export type WithholdingLocalMethod = "INCOME_RATE" | "TOTAL_MINUS_INCOME";
export type WithholdingAggregation = "PER_PAYMENT" | "MONTHLY_SUM";

export interface WithholdingRule {
  readonly incomeRounding: WithholdingIncomeRounding;
  readonly localMethod: WithholdingLocalMethod;
  readonly smallAmountExemption: boolean;
  readonly aggregation: WithholdingAggregation;
}

/**
 * **임시 기본 규칙 — 세무사 답 대기.** 세무사 답(2026-12 회의) 전까지 쓰는 임시 값이며, 답이 다르면 이 상수의 값만 바꾼다.
 * 기준 구현의 현행 DB 식과 같다: 총액 = (지급액 × 33 / 1000) 정수 나눗셈, 소득세 = (지급액 × 3 / 100) 정수 나눗셈, 지방소득세 = 총액 − 소득세,
 * 소액부징수 없음, 건별 계산(0 이상 입력에서 1원도 다르지 않음을 시험으로 고정). = computePersonalWithholding 과 같은 값.
 */
export const WITHHOLDING_RULE_INTERIM: WithholdingRule = Object.freeze({
  incomeRounding: "WON",
  localMethod: "TOTAL_MINUS_INCOME",
  smallAmountExemption: false,
  aggregation: "PER_PAYMENT",
});

/**
 * **확정 규칙(2026-12-01 세무사 답변 2-1 반영).** 소득세 = 지급액 × 3% 의 10원 미만 버림, 지방소득세 = 소득세 × 10% 의 10원 미만 버림,
 * 소득세가 1,000원 미만이면 소득세·지방소득세 모두 0(지급액 33,330원 이하), 계산 단위 = **실제 송금 1회의 합계**.
 * 예: 236,880 → 7,810 = 7,100 + 710(실지급 229,070) / 33,330 → 0 / 33,340 → 1,100 = 1,000 + 100.
 * 송금 1회에 여러 건이 묶이면 `allocateWithholdingForRemittance(그 송금의 건별 금액, WITHHOLDING_RULE_2026)` 을 쓴다
 * (aggregation 은 "MONTHLY_SUM" = 넘긴 목록을 먼저 합한다는 뜻 — 목록은 한 달이 아니라 **송금 1회** 단위로 넘긴다).
 * WITHHOLDING_RULE_INTERIM 은 이음·레저코어가 이 상수로 바꾼 뒤 제거할 예정이다.
 */
export const WITHHOLDING_RULE_2026: WithholdingRule = Object.freeze({
  incomeRounding: "TEN_WON",
  localMethod: "INCOME_RATE",
  smallAmountExemption: true,
  aggregation: "MONTHLY_SUM",
});

/** 소액부징수 기준: 소득세가 이 값 미만이면 징수하지 않는다(규칙에서 켰을 때만). */
export const WITHHOLDING_SMALL_AMOUNT_LIMIT = 1000;

export interface WithholdingAmount {
  /** 원천징수 총액 = income + local */
  readonly total: number;
  /** 소득세 */
  readonly income: number;
  /** 지방소득세 */
  readonly local: number;
  /** 소액부징수로 0 이 되었으면 true */
  readonly exempt: boolean;
}

export type WithholdingErrorCode = "NOT_INTEGER" | "NEGATIVE" | "TOO_LARGE" | "INVALID_RULE";

export type WithholdingAmountResult =
  | { readonly ok: true; readonly value: WithholdingAmount }
  | { readonly ok: false; readonly code: WithholdingErrorCode };

export interface WithholdingPeriod extends WithholdingAmount {
  /** 계산에 쓴 지급액 합계 */
  readonly paid: number;
  /** PER_PAYMENT 면 입력 순서대로 건별 결과, MONTHLY_SUM 이면 null(합계를 건별로 나누는 방법은 정하지 않았다 — 앱 몫·세무사 확인) */
  readonly perPayment: readonly WithholdingAmount[] | null;
}

export type WithholdingPeriodResult =
  | { readonly ok: true; readonly value: WithholdingPeriod }
  | { readonly ok: false; readonly code: WithholdingErrorCode; /** 문제가 된 지급 건의 위치(0부터). 규칙 오류·합계 초과면 없음 */ readonly index?: number };

/** 규칙 값이 정해진 선택지 안에 있는지. */
export function isValidWithholdingRule(rule: unknown): rule is WithholdingRule {
  if (!rule || typeof rule !== "object") return false;
  const r = rule as Record<string, unknown>;
  return (
    (r.incomeRounding === "WON" || r.incomeRounding === "TEN_WON") &&
    (r.localMethod === "INCOME_RATE" || r.localMethod === "TOTAL_MINUS_INCOME") &&
    typeof r.smallAmountExemption === "boolean" &&
    (r.aggregation === "PER_PAYMENT" || r.aggregation === "MONTHLY_SUM")
  );
}

function checkAmount(v: unknown): WithholdingErrorCode | null {
  if (typeof v !== "number" || !Number.isSafeInteger(v)) return "NOT_INTEGER";
  if (v < 0) return "NEGATIVE";
  if (v > WITHHOLDING_MAX_SUPPLY) return "TOO_LARGE";
  return null;
}

/** 정수 나눗셈 버림 후 끝수 단위(1 또는 10) 미만 버림. 0 이상 입력만 들어온다. */
function floorTo(numerator: number, denominator: number, unit: number): number {
  return Math.floor(numerator / (denominator * unit)) * unit;
}

/** 규칙 검증이 끝난 뒤의 계산(내부용). */
function compute(paid: number, rule: WithholdingRule): WithholdingAmount {
  const unit = rule.incomeRounding === "TEN_WON" ? 10 : 1;
  const income = floorTo(paid * 30, 1000, unit);
  if (rule.smallAmountExemption && income < WITHHOLDING_SMALL_AMOUNT_LIMIT) return { total: 0, income: 0, local: 0, exempt: true };
  const local = rule.localMethod === "INCOME_RATE" ? floorTo(income * 10, 100, unit) : floorTo(paid * 33, 1000, unit) - income;
  return { total: income + local, income, local, exempt: false };
}

/** 지급 한 건의 원천징수(규칙의 aggregation 은 보지 않는다). 던지지 않는다. */
export function computeWithholding(paid: number, rule: WithholdingRule): WithholdingAmountResult {
  if (!isValidWithholdingRule(rule)) return { ok: false, code: "INVALID_RULE" };
  const bad = checkAmount(paid);
  if (bad) return { ok: false, code: bad };
  return { ok: true, value: compute(paid, rule) };
}

/**
 * 한 기간(보통 한 달, 한 사람)의 지급 목록으로 원천징수를 계산한다. 던지지 않는다.
 * PER_PAYMENT: 건마다 계산(소액부징수도 건마다 판단)해 더한다. MONTHLY_SUM: 지급액을 먼저 더하고 한 번 계산한다(소액부징수도 합계로 판단).
 * 기간·사람 묶기는 호출 쪽이 한다(이 함수는 받은 목록을 한 묶음으로 본다). 빈 목록은 0.
 */
export function computeWithholdingForPeriod(payments: readonly number[], rule: WithholdingRule): WithholdingPeriodResult {
  if (!isValidWithholdingRule(rule)) return { ok: false, code: "INVALID_RULE" };
  if (!Array.isArray(payments)) return { ok: false, code: "NOT_INTEGER" };
  let paid = 0;
  for (let i = 0; i < payments.length; i++) {
    const bad = checkAmount(payments[i]);
    if (bad) return { ok: false, code: bad, index: i };
    paid += payments[i];
  }
  if (paid > WITHHOLDING_MAX_SUPPLY) return { ok: false, code: "TOO_LARGE" };
  if (rule.aggregation === "MONTHLY_SUM") return { ok: true, value: { paid, ...compute(paid, rule), perPayment: null } };
  const perPayment = payments.map((p) => compute(p, rule));
  const sum = perPayment.reduce((a, w) => ({ total: a.total + w.total, income: a.income + w.income, local: a.local + w.local }), { total: 0, income: 0, local: 0 });
  return { ok: true, value: { paid, ...sum, exempt: perPayment.length > 0 && perPayment.every((w) => w.exempt), perPayment } };
}

/** 송금 1회 배분에서 한 건의 몫. total = income + local, net = paid − total. */
export interface WithholdingAllocationItem {
  readonly paid: number;
  readonly total: number;
  readonly income: number;
  readonly local: number;
  /** 실지급액 = paid − total */
  readonly net: number;
}

export interface WithholdingRemittance extends WithholdingAmount {
  /** 송금 1회의 지급액 합계(계산 기준) */
  readonly paid: number;
  /** 실지급액 합계 = paid − total */
  readonly net: number;
  /** 입력 순서대로 건별 몫. 각 세목(income·local·total·net)의 건별 합은 위 합계와 정확히 같다. */
  readonly items: readonly WithholdingAllocationItem[];
}

export type WithholdingRemittanceResult =
  | { readonly ok: true; readonly value: WithholdingRemittance }
  | { readonly ok: false; readonly code: WithholdingErrorCode; /** 문제가 된 건의 위치(0부터). 규칙 오류·합계 초과면 없음 */ readonly index?: number };

/** 세액 tax 를 금액 비율로 나눈다(각 건 버림, 남는 끝수는 가장 큰 건 — 같으면 앞의 건 — 에 몰아준다). sum > 0 일 때만 부른다. */
function splitByRatio(tax: number, amounts: readonly number[], sum: number, largest: number): number[] {
  const t = BigInt(tax);
  const s = BigInt(sum);
  const out = amounts.map((a) => Number((t * BigInt(a)) / s));
  out[largest] += tax - out.reduce((a, b) => a + b, 0);
  return out;
}

/**
 * **실제 송금 1회**에 묶인 여러 건의 원천징수: 건별 금액을 먼저 합해 그 합계로 소득세·지방소득세를 한 번 계산하고(규칙의 aggregation 은 보지 않는다),
 * 그 세액을 건별 금액 비율로 나눈다. 던지지 않는다. 확정 규칙은 `WITHHOLDING_RULE_2026` 을 넘긴다.
 *  - 배분: 세목(소득세·지방소득세)마다 따로 «세액 × 건 금액 ÷ 합계» 를 원 미만 버림하고, 남는 끝수(건수 미만의 원)는 **가장 큰 건**(같으면 앞의 건)에 더한다.
 *    그래서 건별 소득세 합 = 소득세, 건별 지방소득세 합 = 지방소득세가 항상 정확히 맞는다. 건별 몫은 원 단위다(10원 단위 끝수는 합계에만 적용 — 신고는 합계 기준).
 *  - 소액부징수(규칙에서 켰고 합계 소득세가 1,000원 미만)면 모든 건이 0, exempt = true.
 *  - 0원 건은 허용하며 몫은 0(합계가 0 이면 모든 건 0, 소액부징수를 켰으면 exempt = true). 빈 목록은 합계 0·items 빈 배열.
 *  - 음수·정수 아님·상한 초과 건은 거부(index 에 위치). 취소 반대 행은 호출 쪽이 절댓값으로 계산한 뒤 부호를 붙인다.
 *  - 건이 1개면 결과는 computeWithholding(그 금액, 규칙)과 같다.
 * 송금 묶기(어떤 건을 한 번에 보내는지)는 호출 쪽이 한다. 여러 번 나눠 보내면 송금마다 따로 부른다.
 */
export function allocateWithholdingForRemittance(payments: readonly number[], rule: WithholdingRule): WithholdingRemittanceResult {
  if (!isValidWithholdingRule(rule)) return { ok: false, code: "INVALID_RULE" };
  if (!Array.isArray(payments)) return { ok: false, code: "NOT_INTEGER" };
  let paid = 0;
  let largest = 0;
  for (let i = 0; i < payments.length; i++) {
    const bad = checkAmount(payments[i]);
    if (bad) return { ok: false, code: bad, index: i };
    paid += payments[i];
    if (payments[i] > payments[largest]) largest = i;
  }
  if (paid > WITHHOLDING_MAX_SUPPLY) return { ok: false, code: "TOO_LARGE" };
  const w = compute(paid, rule);
  const incomes = paid > 0 ? splitByRatio(w.income, payments, paid, largest) : payments.map(() => 0);
  const locals = paid > 0 ? splitByRatio(w.local, payments, paid, largest) : payments.map(() => 0);
  const items = payments.map((p, i) => {
    const total = incomes[i] + locals[i];
    return { paid: p, total, income: incomes[i], local: locals[i], net: p - total };
  });
  return { ok: true, value: { paid, ...w, net: paid - w.total, items } };
}
