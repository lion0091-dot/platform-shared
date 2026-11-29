import { describe, expect, it } from "vitest";
import {
  computePersonalWithholding,
  computeWithholding,
  computeWithholdingForPeriod,
  isValidWithholdingRule,
  judgeWithholdingTarget,
  judgeWithholdingTargetBy,
  WITHHOLDING_MAX_SUPPLY,
  WITHHOLDING_RULE_INTERIM,
  WITHHOLDING_SMALL_AMOUNT_LIMIT,
  WITHHOLDING_TARGET_BASIS_INTERIM,
  type WithholdingRule,
} from "./index";

const rule = (r: Partial<WithholdingRule> = {}): WithholdingRule => ({
  incomeRounding: "WON",
  localMethod: "TOTAL_MINUS_INCOME",
  smallAmountExemption: false,
  aggregation: "PER_PAYMENT",
  ...r,
});
const WON_TOTAL = rule();
const WON_RATE = rule({ localMethod: "INCOME_RATE" });
const TEN_RATE = rule({ incomeRounding: "TEN_WON", localMethod: "INCOME_RATE" });
const TEN_TOTAL = rule({ incomeRounding: "TEN_WON" });
const ALL = [WON_TOTAL, WON_RATE, TEN_RATE, TEN_TOTAL];

const val = (paid: number, r: WithholdingRule) => {
  const x = computeWithholding(paid, r);
  if (!x.ok) throw new Error(x.code);
  return [x.value.total, x.value.income, x.value.local];
};

describe("computeWithholding — 끝수·지방소득세 규칙", () => {
  it("236,880: 네 규칙의 값(총액·소득세·지방소득세)", () => {
    expect(val(236880, WON_TOTAL)).toEqual([7817, 7106, 711]);
    expect(val(236880, WON_RATE)).toEqual([7816, 7106, 710]);
    expect(val(236880, TEN_RATE)).toEqual([7810, 7100, 710]);
    expect(val(236880, TEN_TOTAL)).toEqual([7810, 7100, 710]);
  });

  it("191,760: 네 규칙의 값", () => {
    expect(val(191760, WON_TOTAL)).toEqual([6328, 5752, 576]);
    expect(val(191760, WON_RATE)).toEqual([6327, 5752, 575]);
    expect(val(191760, TEN_RATE)).toEqual([6320, 5750, 570]);
    expect(val(191760, TEN_TOTAL)).toEqual([6320, 5750, 570]);
  });

  it("끝수 없는 금액(100,000)은 규칙과 관계없이 3,300 = 3,000 + 300, 0 은 0", () => {
    for (const r of ALL) {
      expect(val(100000, r)).toEqual([3300, 3000, 300]);
      expect(val(0, r)).toEqual([0, 0, 0]);
    }
  });

  it("WON·TOTAL_MINUS_INCOME 은 기존 computePersonalWithholding 과 같다(0~20,000 전수 + 큰 값)", () => {
    const same = (s: number) => {
      const a = computePersonalWithholding(s);
      const b = computeWithholding(s, WON_TOTAL);
      if (!a.ok || !b.ok) throw new Error(String(s));
      return a.value.total === b.value.total && a.value.income === b.value.income && a.value.local === b.value.local;
    };
    for (let s = 0; s <= 20000; s++) if (!same(s)) throw new Error(`불일치 ${s}`);
    for (const s of [99999, 236880, 4227180, 999999999, WITHHOLDING_MAX_SUPPLY]) expect(same(s), String(s)).toBe(true);
  });

  it("항등식: 모든 규칙에서 소득세 + 지방소득세 = 총액, 각 값 ≥ 0, TEN_WON 이면 10원 단위", () => {
    const amounts = [...Array.from({ length: 5000 }, (_, i) => i * 7 + 1), 33333, 33334, 236880, WITHHOLDING_MAX_SUPPLY];
    for (const exempt of [false, true])
      for (const base of ALL) {
        const r = { ...base, smallAmountExemption: exempt };
        for (const s of amounts) {
          const [t, i, l] = val(s, r);
          if (i + l !== t || i < 0 || l < 0) throw new Error(`항등식 ${s}`);
          if (r.incomeRounding === "TEN_WON" && (i % 10 !== 0 || l % 10 !== 0)) throw new Error(`10원 단위 ${s}`);
        }
      }
  });

  it("규칙 간 차이는 최대 몇 원이다(WON 끼리 지방세 방식 차이 ≤ 1원, TEN_WON 과 WON 차이 < 20원)", () => {
    for (let s = 0; s < 300000; s += 37) {
      const [a] = val(s, WON_TOTAL);
      const [b] = val(s, WON_RATE);
      const [c] = val(s, TEN_RATE);
      if (a - b < 0 || a - b > 1) throw new Error(`WON 차이 ${s}`);
      if (b - c < 0 || b - c >= 20) throw new Error(`TEN 차이 ${s}`);
    }
  });
});

describe("computeWithholding — 소액부징수", () => {
  it("경계: 소득세 1,000원 미만이면 0(33,333 → 999 → 면제), 1,000원부터 징수(33,334 → 1,000)", () => {
    const ex = rule({ smallAmountExemption: true });
    const a = computeWithholding(33333, ex);
    const b = computeWithholding(33334, ex);
    expect(a.ok && a.value).toEqual({ total: 0, income: 0, local: 0, exempt: true });
    expect(b.ok && b.value).toEqual({ total: 1100, income: 1000, local: 100, exempt: false });
    expect(WITHHOLDING_SMALL_AMOUNT_LIMIT).toBe(1000);
  });

  it("10원 끝수 규칙에서는 끝수를 처리한 소득세로 판단한다(33,333 → 990 → 면제)", () => {
    const r = computeWithholding(33333, rule({ incomeRounding: "TEN_WON", smallAmountExemption: true }));
    expect(r.ok && r.value.exempt).toBe(true);
  });

  it("소액부징수를 끄면 작은 금액도 뗀다(33,333 → 1,099 = 999 + 100)", () => {
    expect(val(33333, WON_TOTAL)).toEqual([1099, 999, 100]);
    const r = computeWithholding(33333, WON_TOTAL);
    expect(r.ok && r.value.exempt).toBe(false);
  });
});

describe("computeWithholding — 입력 거부", () => {
  it("정수 아님·음수·상한 초과", () => {
    expect(computeWithholding(1.5, WON_TOTAL)).toEqual({ ok: false, code: "NOT_INTEGER" });
    expect(computeWithholding(Number.NaN, WON_TOTAL)).toEqual({ ok: false, code: "NOT_INTEGER" });
    expect(computeWithholding("1000" as unknown as number, WON_TOTAL)).toEqual({ ok: false, code: "NOT_INTEGER" });
    expect(computeWithholding(-1, WON_TOTAL)).toEqual({ ok: false, code: "NEGATIVE" });
    expect(computeWithholding(WITHHOLDING_MAX_SUPPLY + 1, WON_TOTAL)).toEqual({ ok: false, code: "TOO_LARGE" });
    expect(computeWithholding(WITHHOLDING_MAX_SUPPLY, WON_TOTAL).ok).toBe(true);
  });

  it("규칙이 없거나 선택지 밖이면 INVALID_RULE(기본 규칙이 없다)", () => {
    expect(computeWithholding(100000, undefined as unknown as WithholdingRule)).toEqual({ ok: false, code: "INVALID_RULE" });
    expect(computeWithholding(100000, {} as WithholdingRule)).toEqual({ ok: false, code: "INVALID_RULE" });
    expect(computeWithholding(100000, { ...WON_TOTAL, incomeRounding: "HUNDRED_WON" } as unknown as WithholdingRule)).toEqual({ ok: false, code: "INVALID_RULE" });
    expect(computeWithholding(100000, { ...WON_TOTAL, smallAmountExemption: "yes" } as unknown as WithholdingRule)).toEqual({ ok: false, code: "INVALID_RULE" });
    expect(isValidWithholdingRule(WON_TOTAL)).toBe(true);
    expect(isValidWithholdingRule(null)).toBe(false);
  });
});

describe("computeWithholdingForPeriod — 건별 vs 한 달 합산", () => {
  it("건별(PER_PAYMENT)은 건마다 계산해 더한다: 236,880 + 191,760 → 7,817 + 6,328 = 14,145", () => {
    const r = computeWithholdingForPeriod([236880, 191760], WON_TOTAL);
    expect(r.ok && r.value).toMatchObject({ paid: 428640, total: 14145, income: 12858, local: 1287, exempt: false });
    expect(r.ok && r.value.perPayment?.map((w) => w.total)).toEqual([7817, 6328]);
  });

  it("한 달 합산(MONTHLY_SUM)은 합계로 한 번 계산한다: 428,640 → 14,145(이 예는 같다), perPayment 는 null", () => {
    const r = computeWithholdingForPeriod([236880, 191760], rule({ aggregation: "MONTHLY_SUM" }));
    expect(r.ok && r.value).toMatchObject({ paid: 428640, total: 14145, income: 12859, local: 1286, perPayment: null });
  });

  it("건별·합산이 같은 예(33,334 × 3 → 3,300)와 끝수 때문에 달라지는 예(15원 × 7 → 건별 0, 합산 3)", () => {
    const per = computeWithholdingForPeriod([33334, 33334, 33334], WON_RATE);
    const sum = computeWithholdingForPeriod([33334, 33334, 33334], rule({ localMethod: "INCOME_RATE", aggregation: "MONTHLY_SUM" }));
    expect(per.ok && [per.value.total, per.value.income, per.value.local]).toEqual([3300, 3000, 300]);
    expect(sum.ok && [sum.value.total, sum.value.income, sum.value.local]).toEqual([3300, 3000, 300]);
    const per2 = computeWithholdingForPeriod([15, 15, 15, 15, 15, 15, 15], WON_TOTAL); // 건마다 0
    const sum2 = computeWithholdingForPeriod([15, 15, 15, 15, 15, 15, 15], rule({ aggregation: "MONTHLY_SUM" })); // 105 → 3
    expect(per2.ok && per2.value.total).toBe(0);
    expect(sum2.ok && [sum2.value.total, sum2.value.income, sum2.value.local]).toEqual([3, 3, 0]);
  });

  it("소액부징수는 건별이면 건마다, 합산이면 합계로 판단한다: 20,000 × 2", () => {
    const per = computeWithholdingForPeriod([20000, 20000], rule({ smallAmountExemption: true }));
    const sum = computeWithholdingForPeriod([20000, 20000], rule({ smallAmountExemption: true, aggregation: "MONTHLY_SUM" }));
    expect(per.ok && per.value).toMatchObject({ total: 0, income: 0, local: 0, exempt: true });
    expect(sum.ok && sum.value).toMatchObject({ total: 1320, income: 1200, local: 120, exempt: false });
  });

  it("빈 목록은 0, 잘못된 건은 위치와 함께 거부, 합계가 상한을 넘으면 거부", () => {
    const e = computeWithholdingForPeriod([], WON_TOTAL);
    expect(e.ok && e.value).toMatchObject({ paid: 0, total: 0, exempt: false, perPayment: [] });
    expect(computeWithholdingForPeriod([1000, -5], WON_TOTAL)).toEqual({ ok: false, code: "NEGATIVE", index: 1 });
    expect(computeWithholdingForPeriod([1000, 2.5], WON_TOTAL)).toEqual({ ok: false, code: "NOT_INTEGER", index: 1 });
    expect(computeWithholdingForPeriod([WITHHOLDING_MAX_SUPPLY, 1], WON_TOTAL)).toEqual({ ok: false, code: "TOO_LARGE" });
    expect(computeWithholdingForPeriod([1000], {} as WithholdingRule)).toEqual({ ok: false, code: "INVALID_RULE" });
    expect(computeWithholdingForPeriod(null as unknown as number[], WON_TOTAL)).toEqual({ ok: false, code: "NOT_INTEGER" });
  });
});

describe("judgeWithholdingTargetBy — 판정 근거 선택", () => {
  const cases: Array<[boolean | null | undefined, boolean | null | undefined]> = [];
  for (const bn of [true, false, null, undefined]) for (const inv of [true, false, null, undefined]) cases.push([bn, inv]);

  it("BUSINESS_NUMBER_FIRST 는 기존 judgeWithholdingTarget 과 16가지 조합 모두 같다", () => {
    for (const [bn, inv] of cases) {
      expect(judgeWithholdingTargetBy({ businessNumber: bn, taxInvoice: inv }, "BUSINESS_NUMBER_FIRST")).toEqual(judgeWithholdingTarget({ businessNumber: bn, taxInvoice: inv }));
    }
  });

  it("TAX_INVOICE_ONLY: 계산서만 본다(사업자번호가 있어도 계산서가 없으면 개인)", () => {
    expect(judgeWithholdingTargetBy({ businessNumber: true, taxInvoice: false }, "TAX_INVOICE_ONLY")).toEqual({ decision: "PERSONAL", personal: true, reason: "NO_TAX_INVOICE" });
    expect(judgeWithholdingTargetBy({ businessNumber: false, taxInvoice: true }, "TAX_INVOICE_ONLY")).toEqual({ decision: "BUSINESS", personal: false, reason: "TAX_INVOICE" });
    expect(judgeWithholdingTargetBy({ taxInvoice: null }, "TAX_INVOICE_ONLY").decision).toBe("PERSONAL");
    expect(judgeWithholdingTargetBy({ businessNumber: true }, "TAX_INVOICE_ONLY")).toEqual({ decision: "NEEDS_CHECK", personal: null, reason: "TAX_INVOICE_UNKNOWN" });
  });

  it("BUSINESS_NUMBER_ONLY: 사업자번호만 본다(계산서가 있어도 번호가 없으면 개인)", () => {
    expect(judgeWithholdingTargetBy({ businessNumber: false, taxInvoice: true }, "BUSINESS_NUMBER_ONLY")).toEqual({ decision: "PERSONAL", personal: true, reason: "NO_BUSINESS_NUMBER" });
    expect(judgeWithholdingTargetBy({ businessNumber: "  ", taxInvoice: true }, "BUSINESS_NUMBER_ONLY").decision).toBe("PERSONAL");
    expect(judgeWithholdingTargetBy({ businessNumber: true }, "BUSINESS_NUMBER_ONLY")).toEqual({ decision: "BUSINESS", personal: false, reason: "BUSINESS_NUMBER" });
    expect(judgeWithholdingTargetBy({ taxInvoice: false }, "BUSINESS_NUMBER_ONLY")).toEqual({ decision: "NEEDS_CHECK", personal: null, reason: "BUSINESS_NUMBER_UNKNOWN" });
  });

  it("근거 값이 선택지 밖이면 던지지 않고 확인 필요", () => {
    expect(judgeWithholdingTargetBy({ businessNumber: false, taxInvoice: false }, "X" as never)).toEqual({ decision: "NEEDS_CHECK", personal: null, reason: "BASIS_UNKNOWN" });
  });
});

describe("임시 기본값(세무사 답 대기) — 기준 구현 현행 DB 식과 1원도 다르지 않음", () => {
  // 기준 DB 식: 총액 (s::bigint * 33 / 1000)::integer, 소득세 (s::bigint * 3 / 100)::integer, 지방 = 총액 − 소득세 (정수 나눗셈은 0 방향 절사)
  const sql = (s: number) => {
    const b = BigInt(s);
    const total = Number((b * 33n) / 1000n);
    const income = Number((b * 3n) / 100n);
    return [total, income, total - income];
  };
  const same = (s: number) => {
    const r = computeWithholding(s, WITHHOLDING_RULE_INTERIM);
    if (!r.ok) return false;
    const [t, i, l] = sql(s);
    return r.value.total === t && r.value.income === i && r.value.local === l && r.value.exempt === false;
  };

  it("규칙 값: 원 미만 버림·총액−소득세·소액부징수 없음·건별, 바꿀 수 없음", () => {
    expect(WITHHOLDING_RULE_INTERIM).toEqual({ incomeRounding: "WON", localMethod: "TOTAL_MINUS_INCOME", smallAmountExemption: false, aggregation: "PER_PAYMENT" });
    expect(Object.isFrozen(WITHHOLDING_RULE_INTERIM)).toBe(true);
    expect(val(236880, WITHHOLDING_RULE_INTERIM)).toEqual([7817, 7106, 711]);
    expect(val(191760, WITHHOLDING_RULE_INTERIM)).toEqual([6328, 5752, 576]);
  });

  it("0 ~ 1,000,000 전수 일치", () => {
    for (let s = 0; s <= 1_000_000; s++) if (!same(s)) throw new Error(`불일치 ${s}`);
  });

  it("큰 값: 1,000원 간격 1,000,000 ~ 100,000,000, 경계·상한 근처, 의사 난수 20만 건(0 ~ 상한)", () => {
    for (let s = 1_000_000; s <= 100_000_000; s += 1000) if (!same(s) || !same(s + 999)) throw new Error(`불일치 ${s}`);
    for (let s = WITHHOLDING_MAX_SUPPLY - 5000; s <= WITHHOLDING_MAX_SUPPLY; s++) if (!same(s)) throw new Error(`불일치 ${s}`);
    let x = 123456789;
    for (let k = 0; k < 200_000; k++) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      const s = x % (WITHHOLDING_MAX_SUPPLY + 1);
      if (!same(s)) throw new Error(`불일치 ${s}`);
    }
  });

  it("한 달 목록도 건별 합이다(건별 DB 계산의 합과 같음)", () => {
    const list = [236880, 191760, 99999, 33333, 0];
    const r = computeWithholdingForPeriod(list, WITHHOLDING_RULE_INTERIM);
    const expectTotal = list.reduce((a, s) => a + sql(s)[0], 0);
    expect(r.ok && r.value.total).toBe(expectTotal);
  });

  it("임시 판정: 계산서 발행 확인(true)만 사업자, 미발행·모름·null 은 개인, 사업자번호는 보지 않는다", () => {
    expect(WITHHOLDING_TARGET_BASIS_INTERIM).toBe("TAX_INVOICE_ISSUED_ONLY");
    const j = (bn: boolean | string | null | undefined, inv: boolean | null | undefined) => judgeWithholdingTargetBy({ businessNumber: bn, taxInvoice: inv }, WITHHOLDING_TARGET_BASIS_INTERIM);
    for (const bn of [true, false, null, undefined, "1234567890"]) {
      expect(j(bn, true)).toEqual({ decision: "BUSINESS", personal: false, reason: "TAX_INVOICE" });
      for (const inv of [false, null, undefined]) expect(j(bn, inv)).toEqual({ decision: "PERSONAL", personal: true, reason: "TAX_INVOICE_NOT_CONFIRMED" });
    }
  });
});
