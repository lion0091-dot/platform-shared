/**
 * 개인 차주(사업자 아닌 개인) 원천징수 계산. 순수 함수, 의존성 0.
 *
 * [세무사 확인 필요] 율·절사 규칙은 기준 구현의 현행 식을 그대로 옮긴 것이다.
 * 세무사 확인 전에는 «확정된 세무 규칙»이 아니라 «기준 구현의 현행 식과 같은 값»으로만 쓴다.
 *
 * 식(공급가 s, 원 단위 정수):
 *  - 총액     = floor(s × 33 / 1000)   (3.3%, 원 미만 버림)
 *  - 소득세   = floor(s × 30 / 1000)   (3%, 원 미만 버림)
 *  - 지방소득세 = 총액 − 소득세          (그래서 소득세 + 지방소득세 = 총액이 항상 성립, 지방소득세는 음수가 되지 않는다)
 *  예: 191,760 → 6,328 = 5,752 + 576 / 100,000 → 3,300 / 99,999 → 3,299.
 *
 * 이 함수는 «대상이면 계산»만 한다. 대상 판정(계산서 발행 여부·사업자번호 유무)은 앱 몫이다.
 * **음수 입력은 거부한다(확정)**: 기준 구현의 코드 식은 내림(Math.floor), DB 식은 0 방향 절사라 음수에서 서로 달라지므로 한쪽으로 고르지 않는다.
 * 취소 반대 행처럼 부호가 필요한 경우 **호출 쪽이 절댓값으로 계산한 뒤 부호를 붙인다**.
 */

/** 총률(1000분율): 3.3% */
export const WITHHOLDING_TOTAL_PER_1000 = 33;
/** 소득세율(1000분율): 3% */
export const WITHHOLDING_INCOME_PER_1000 = 30;
/** 허용 최대 공급가(DB integer 상한). 넘으면 거부. */
export const WITHHOLDING_MAX_SUPPLY = 2_147_483_647;

export interface PersonalWithholding {
  /** 원천징수 총액 = 소득세 + 지방소득세 */
  readonly total: number;
  readonly income: number;
  readonly local: number;
}

export type PersonalWithholdingResult =
  | { readonly ok: true; readonly value: PersonalWithholding }
  | { readonly ok: false; readonly code: "NOT_INTEGER" | "NEGATIVE" | "TOO_LARGE" };

/** 개인 차주 원천징수(총액·소득세·지방소득세). 던지지 않는다. */
export function computePersonalWithholding(supply: number): PersonalWithholdingResult {
  if (typeof supply !== "number" || !Number.isSafeInteger(supply)) return { ok: false, code: "NOT_INTEGER" };
  if (supply < 0) return { ok: false, code: "NEGATIVE" };
  if (supply > WITHHOLDING_MAX_SUPPLY) return { ok: false, code: "TOO_LARGE" };
  const total = Math.floor((supply * WITHHOLDING_TOTAL_PER_1000) / 1000);
  const income = Math.floor((supply * WITHHOLDING_INCOME_PER_1000) / 1000);
  return { ok: true, value: { total, income, local: total - income } };
}

/**
 * 개인 차주 대상 판정(순수 함수). [세무사 확인 필요] 판정 순서는 제품 결정이다.
 *  ① 사업자번호가 있으면 사업자(원천징수 없음)
 *  ② 없으면 세금계산서(계산서) 발행 여부를 본다. 있으면 사업자(원천징수 없음)
 *  ③ 둘 다 없으면 개인(3.3% 원천징수 대상)
 * 사업자번호는 «있는지 없는지»만 받는다(이 함수는 형식을 검증하지 않는다). 문자열은 앞뒤 공백을 뺀 뒤 비어 있지 않으면 «있음».
 * **사용 지침: 판정에는 «유효한 번호가 있는지» 불리언(`isValidBusinessNumber(값)` 의 결과)을 넘길 것. 형식이 틀린 번호는 사업자로 보지 말 것** —
 * 값이 있다는 이유만으로 문자열을 그대로 넘기면 형식이 틀린 번호도 사업자로 판정되어 원천징수가 빠진다.
 * 입력 의미: `true`/값 있는 문자열 = 있음, `false`/빈 문자열/`null`(저장소에 값이 없음) = 없음, `undefined`(아직 모름) = 불명.
 * **주의: 아직 조회하지 않았거나 값을 모르는 항목은 반드시 `undefined` 로 넘길 것. `null` 은 «없음»으로 판정된다**(둘 다 `null` 이면 개인으로 판정됨).
 * 불명이면 임의로 단정하지 않고 NEEDS_CHECK 를 돌려준다(자동 단정 금지). 다른 쪽 근거만으로 결과가 정해지면 그대로 정한다
 * (예: 사업자번호 불명이어도 계산서가 있으면 어느 경우든 사업자).
 */
export interface WithholdingTargetInput {
  /** 사업자번호 유무 또는 값 */
  readonly businessNumber?: boolean | string | null;
  /** 세금계산서(계산서) 발행 여부 */
  readonly taxInvoice?: boolean | null;
}

export type WithholdingTargetReason =
  | "BUSINESS_NUMBER" // 사업자번호 있음 → 사업자
  | "TAX_INVOICE" // 사업자번호 없음 + 계산서 있음 → 사업자
  | "NO_BUSINESS_NO_INVOICE" // 둘 다 없음 → 개인
  | "BUSINESS_NUMBER_UNKNOWN" // 사업자번호 불명, 계산서로도 정해지지 않음
  | "TAX_INVOICE_UNKNOWN"; // 사업자번호 없음, 계산서 불명

export interface WithholdingTarget {
  /** PERSONAL = 개인(원천징수 대상), BUSINESS = 사업자(원천징수 없음), NEEDS_CHECK = 확인 필요(단정 금지) */
  readonly decision: "PERSONAL" | "BUSINESS" | "NEEDS_CHECK";
  /** 개인 대상이면 true, 사업자면 false, 확인 필요면 null */
  readonly personal: boolean | null;
  readonly reason: WithholdingTargetReason;
}

function presence(v: boolean | string | null | undefined): boolean | undefined {
  if (v === undefined) return undefined;
  if (v === null) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "string") return v.trim().length > 0;
  return undefined; // 그 밖의 타입은 모르는 것으로 본다
}

export function judgeWithholdingTarget(input: WithholdingTargetInput): WithholdingTarget {
  const bn = presence(input?.businessNumber);
  const inv = presence(input?.taxInvoice);
  if (bn === true) return { decision: "BUSINESS", personal: false, reason: "BUSINESS_NUMBER" };
  if (inv === true) return { decision: "BUSINESS", personal: false, reason: "TAX_INVOICE" };
  if (bn === undefined) return { decision: "NEEDS_CHECK", personal: null, reason: "BUSINESS_NUMBER_UNKNOWN" };
  if (inv === undefined) return { decision: "NEEDS_CHECK", personal: null, reason: "TAX_INVOICE_UNKNOWN" };
  return { decision: "PERSONAL", personal: true, reason: "NO_BUSINESS_NO_INVOICE" };
}

/**
 * 판정 근거를 골라 대상 판정을 한다(judgeWithholdingTarget 의 선택형). [세무사 답 대기] 어느 근거를 쓸지는 정하지 않았다(기본값 없음).
 *  - "BUSINESS_NUMBER_FIRST": judgeWithholdingTarget 과 같다(사업자번호 → 계산서 순).
 *  - "TAX_INVOICE_ONLY": 계산서 발행 여부만 본다(있으면 사업자, 없으면 개인, 모르면 확인 필요). 사업자번호는 보지 않는다.
 *  - "BUSINESS_NUMBER_ONLY": 사업자번호 유무만 본다(있으면 사업자, 없으면 개인, 모르면 확인 필요). 계산서는 보지 않는다.
 * 입력 의미와 «사업자번호는 isValidBusinessNumber 결과를 넘길 것» 지침은 judgeWithholdingTarget 과 같다.
 * 모르면 단정하지 않고 NEEDS_CHECK — 확인 필요 건을 어떻게 처리할지(떼고 줄지, 보류할지)는 앱 몫이다. 근거 값이 선택지 밖이면 던지지 않고 NEEDS_CHECK.
 */
export type WithholdingTargetBasis = "BUSINESS_NUMBER_FIRST" | "TAX_INVOICE_ONLY" | "BUSINESS_NUMBER_ONLY" | "TAX_INVOICE_ISSUED_ONLY";

/**
 * **임시 기본 판정 근거 — 세무사 답 대기.** "TAX_INVOICE_ISSUED_ONLY": 계산서가 발행됐다고 확인된 건(taxInvoice === true)만 사업자,
 * 그 밖(미발행·모름·null)은 모두 개인(원천징수 대상)으로 본다. 모름도 단정하는 유일한 근거다(NEEDS_CHECK 를 내지 않는다).
 * 사업자번호는 판정에 쓰지 않는다(보조 근거로만 — 사업자번호가 있고 계산서가 없는 건의 처리는 세무사 답 대기). 답이 다르면 이 상수만 바꾼다.
 */
export const WITHHOLDING_TARGET_BASIS_INTERIM: WithholdingTargetBasis = "TAX_INVOICE_ISSUED_ONLY";

/**
 * **확정 판정 근거(2026-12-01 세무사 답변 2-2·2-3 반영).** "BUSINESS_NUMBER_FIRST": 유효한 사업자번호가 있으면 계산서가 없어도 사업자(원천징수 없음),
 * 사업자번호 없음 + 계산서 없음이면 개인(3.3%), 사업자번호를 모르면 NEEDS_CHECK(확인될 때까지 지급 보류 — 처리는 앱 몫).
 * **businessNumber 에는 `isValidBusinessNumber(값)` 결과를 넘기고, 조회하지 않은 값은 `undefined` 로 넘긴다**(넘기지 않으면 모든 건이 NEEDS_CHECK).
 * WITHHOLDING_TARGET_BASIS_INTERIM 은 이음·레저코어가 이 상수로 바꾼 뒤 제거할 예정이다.
 */
export const WITHHOLDING_TARGET_BASIS_2026: WithholdingTargetBasis = "BUSINESS_NUMBER_FIRST";

/** judgeWithholdingTargetBy 의 사유: 기존 다섯 가지 + 선택형에서만 나오는 세 가지(기존 WithholdingTargetReason 은 바꾸지 않는다). */
export type WithholdingTargetByReason =
  | WithholdingTargetReason
  | "NO_TAX_INVOICE" // TAX_INVOICE_ONLY: 계산서 없음 → 개인
  | "NO_BUSINESS_NUMBER" // BUSINESS_NUMBER_ONLY: 사업자번호 없음 → 개인
  | "BASIS_UNKNOWN" // 판정 근거 값이 선택지 밖
  | "TAX_INVOICE_NOT_CONFIRMED"; // TAX_INVOICE_ISSUED_ONLY: 계산서 발행이 확인되지 않음(모름 포함) → 개인

export interface WithholdingTargetBy extends Omit<WithholdingTarget, "reason"> {
  readonly reason: WithholdingTargetByReason;
}

export function judgeWithholdingTargetBy(input: WithholdingTargetInput, basis: WithholdingTargetBasis): WithholdingTargetBy {
  if (basis === "BUSINESS_NUMBER_FIRST") return judgeWithholdingTarget(input);
  if (basis === "TAX_INVOICE_ONLY") {
    const inv = presence(input?.taxInvoice);
    if (inv === true) return { decision: "BUSINESS", personal: false, reason: "TAX_INVOICE" };
    if (inv === false) return { decision: "PERSONAL", personal: true, reason: "NO_TAX_INVOICE" };
    return { decision: "NEEDS_CHECK", personal: null, reason: "TAX_INVOICE_UNKNOWN" };
  }
  if (basis === "BUSINESS_NUMBER_ONLY") {
    const bn = presence(input?.businessNumber);
    if (bn === true) return { decision: "BUSINESS", personal: false, reason: "BUSINESS_NUMBER" };
    if (bn === false) return { decision: "PERSONAL", personal: true, reason: "NO_BUSINESS_NUMBER" };
    return { decision: "NEEDS_CHECK", personal: null, reason: "BUSINESS_NUMBER_UNKNOWN" };
  }
  if (basis === "TAX_INVOICE_ISSUED_ONLY") {
    if (presence(input?.taxInvoice) === true) return { decision: "BUSINESS", personal: false, reason: "TAX_INVOICE" };
    return { decision: "PERSONAL", personal: true, reason: "TAX_INVOICE_NOT_CONFIRMED" };
  }
  return { decision: "NEEDS_CHECK", personal: null, reason: "BASIS_UNKNOWN" };
}

export * from "./rules";

const BIZ_WEIGHTS = [1, 3, 7, 1, 3, 7, 1, 3, 5];

/**
 * 사업자등록번호 형식 검증(순수 함수). 숫자 10자리 + 검증 자리(체크섬)가 맞으면 true.
 * 하이픈·공백은 지우고 본다(`123-45-67891`, `123 45 67891` 모두 가능). 문자열이 아닌 값(null·undefined·숫자 등)·자리수 오류·
 * 숫자 아닌 글자·체크섬 불일치·전부 0 은 false. 번호가 «실제로 등록된 사업자인지»는 확인하지 못한다(형식만 본다).
 * 체크섬: 앞 9자리에 가중치 1·3·7·1·3·7·1·3·5 를 곱해 합하고, 9번째 자리×5 를 10 으로 나눈 몫을 더한 뒤, (10 − 합 % 10) % 10 이 10번째 자리와 같아야 한다.
 */
export function isValidBusinessNumber(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const digits = value.replace(/[-\s]/g, "");
  if (!/^\d{10}$/.test(digits) || digits === "0000000000") return false;
  const d = [...digits].map(Number);
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += d[i] * BIZ_WEIGHTS[i];
  sum += Math.floor((d[8] * 5) / 10);
  return (10 - (sum % 10)) % 10 === d[9];
}
