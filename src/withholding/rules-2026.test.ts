import { describe, expect, it } from "vitest";
import {
  allocateWithholdingForRemittance,
  computeWithholding,
  isValidBusinessNumber,
  judgeWithholdingTargetBy,
  WITHHOLDING_MAX_SUPPLY,
  WITHHOLDING_RULE_2026,
  WITHHOLDING_RULE_INTERIM,
  WITHHOLDING_TARGET_BASIS_2026,
  WITHHOLDING_TARGET_BASIS_INTERIM,
  type WithholdingRule,
} from "./index";

const R = WITHHOLDING_RULE_2026;
const one = (s: number) => {
  const r = computeWithholding(s, R);
  if (!r.ok) throw new Error(r.code);
  return r.value;
};
const alloc = (list: number[], rule: WithholdingRule = R) => {
  const r = allocateWithholdingForRemittance(list, rule);
  if (!r.ok) throw new Error(r.code);
  return r.value;
};

describe("확정 규칙 WITHHOLDING_RULE_2026 (세무사 답변 2-1)", () => {
  it("값·불변", () => {
    expect(R).toEqual({ incomeRounding: "TEN_WON", localMethod: "INCOME_RATE", smallAmountExemption: true, aggregation: "MONTHLY_SUM" });
    expect(Object.isFrozen(R)).toBe(true);
  });

  it("236,880 → 7,100 + 710 = 7,810, 실지급 229,070", () => {
    expect(one(236880)).toEqual({ total: 7810, income: 7100, local: 710, exempt: false });
    const a = alloc([236880]);
    expect(a.net).toBe(229070);
    expect(a.items).toEqual([{ paid: 236880, total: 7810, income: 7100, local: 710, net: 229070 }]);
  });

  it("소액부징수: 33,330 → 0, 33,340 → 1,000 + 100", () => {
    expect(one(33330)).toEqual({ total: 0, income: 0, local: 0, exempt: true });
    expect(one(33340)).toEqual({ total: 1100, income: 1000, local: 100, exempt: false });
  });

  it("하위 호환: INTERIM 상수 값은 그대로", () => {
    expect(WITHHOLDING_RULE_INTERIM).toEqual({ incomeRounding: "WON", localMethod: "TOTAL_MINUS_INCOME", smallAmountExemption: false, aggregation: "PER_PAYMENT" });
    expect(WITHHOLDING_TARGET_BASIS_INTERIM).toBe("TAX_INVOICE_ISSUED_ONLY");
  });
});

describe("allocateWithholdingForRemittance — 송금 1회 합계로 계산 후 건별 배분", () => {
  it("2만 + 2만 한 번에 → 합 40,000 기준 1,200 + 120 = 1,320 을 반씩", () => {
    const a = alloc([20000, 20000]);
    expect(a).toMatchObject({ paid: 40000, total: 1320, income: 1200, local: 120, exempt: false, net: 38680 });
    expect(a.items).toEqual([
      { paid: 20000, total: 660, income: 600, local: 60, net: 19340 },
      { paid: 20000, total: 660, income: 600, local: 60, net: 19340 },
    ]);
    // 따로 보냈다면 건마다 소액부징수로 0
    expect(one(20000).exempt).toBe(true);
  });

  it("끝수는 가장 큰 건에(같으면 앞의 건)", () => {
    const a = alloc([10000, 30000, 10000]); // 50,000 → 1,500 + 150
    expect(a.items.map((i) => i.income)).toEqual([300, 900, 300]);
    const b = alloc([33340, 33340, 33340]); // 100,020 → 3,000 + 300, 나머지 0
    expect(b.items.map((i) => [i.income, i.local])).toEqual([[1000, 100], [1000, 100], [1000, 100]]);
    const c = alloc([1, 1, 99998]); // 100,000 → 3,000 + 300
    expect(c.items.map((i) => i.income)).toEqual([0, 0, 3000]);
    const d = alloc([50000, 50000, 50001]); // 150,001 → 4,500 + 450
    expect(d.items.map((i) => i.income)).toEqual([1499, 1499, 1502]);
    expect(d.items.map((i) => i.local)).toEqual([149, 149, 152]);
  });

  it("1건 송금 = 건별 계산과 같음(여러 금액)", () => {
    for (const s of [0, 1, 33330, 33340, 99999, 191760, 236880, 1_000_000, WITHHOLDING_MAX_SUPPLY]) {
      const a = alloc([s]);
      const w = one(s);
      expect(a).toMatchObject(w);
      expect(a.items[0]).toEqual({ paid: s, total: w.total, income: w.income, local: w.local, net: s - w.total });
    }
  });

  it("소액 면제면 모든 건 0", () => {
    const a = alloc([10000, 20000, 3330]); // 33,330
    expect(a).toMatchObject({ paid: 33330, total: 0, income: 0, local: 0, exempt: true, net: 33330 });
    expect(a.items.every((i) => i.total === 0 && i.net === i.paid)).toBe(true);
  });

  it("0원 건·빈 목록·합계 0", () => {
    const a = alloc([0, 236880, 0]);
    expect(a.items.map((i) => i.total)).toEqual([0, 7810, 0]);
    expect(alloc([])).toEqual({ paid: 0, total: 0, income: 0, local: 0, exempt: true, net: 0, items: [] });
    expect(alloc([0, 0]).items).toEqual([
      { paid: 0, total: 0, income: 0, local: 0, net: 0 },
      { paid: 0, total: 0, income: 0, local: 0, net: 0 },
    ]);
  });

  it("오류: 음수·정수 아님은 위치와 함께, 합계 상한 초과, 잘못된 규칙", () => {
    expect(allocateWithholdingForRemittance([100, -1], R)).toEqual({ ok: false, code: "NEGATIVE", index: 1 });
    expect(allocateWithholdingForRemittance([1.5], R)).toEqual({ ok: false, code: "NOT_INTEGER", index: 0 });
    expect(allocateWithholdingForRemittance([WITHHOLDING_MAX_SUPPLY, 1], R)).toEqual({ ok: false, code: "TOO_LARGE" });
    expect(allocateWithholdingForRemittance([100], {} as never)).toEqual({ ok: false, code: "INVALID_RULE" });
    expect(allocateWithholdingForRemittance(null as never, R)).toEqual({ ok: false, code: "NOT_INTEGER" });
  });

  it("규칙의 aggregation 과 무관하게 합계로 계산", () => {
    const perPayment = { ...R, aggregation: "PER_PAYMENT" } as const;
    expect(alloc([20000, 20000], perPayment)).toEqual(alloc([20000, 20000]));
  });

  it("배분 합계 일치(의사 난수 2만 묶음, 1~12건, 큰 금액 포함)", () => {
    let x = 20261201;
    const rnd = (n: number) => {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      return x % n;
    };
    for (let k = 0; k < 20_000; k++) {
      const n = 1 + rnd(12);
      const max = rnd(4) === 0 ? 150_000_000 : 300_000;
      const list = Array.from({ length: n }, () => (rnd(10) === 0 ? 0 : rnd(max + 1)));
      const a = alloc(list);
      const sum = (f: (i: (typeof a.items)[number]) => number) => a.items.reduce((s, i) => s + f(i), 0);
      const w = one(a.paid);
      if (
        a.total !== w.total || a.income !== w.income || a.local !== w.local ||
        sum((i) => i.income) !== a.income || sum((i) => i.local) !== a.local ||
        sum((i) => i.total) !== a.total || sum((i) => i.net) !== a.net ||
        a.items.some((i) => i.income < 0 || i.local < 0 || i.total > i.paid || i.total !== i.income + i.local)
      ) throw new Error(`불일치 ${JSON.stringify(list)}`);
    }
  });
});

describe("확정 판정 WITHHOLDING_TARGET_BASIS_2026 (세무사 답변 2-2·2-3)", () => {
  const j = (bn: boolean | string | null | undefined, inv: boolean | null | undefined) =>
    judgeWithholdingTargetBy({ businessNumber: bn, taxInvoice: inv }, WITHHOLDING_TARGET_BASIS_2026);

  it("값", () => expect(WITHHOLDING_TARGET_BASIS_2026).toBe("BUSINESS_NUMBER_FIRST"));

  it("사업자번호 유효 + 계산서 없음 → 대상 아님", () => {
    expect(j(isValidBusinessNumber("123-45-67891"), false)).toEqual({ decision: "BUSINESS", personal: false, reason: "BUSINESS_NUMBER" });
    expect(j(true, undefined).decision).toBe("BUSINESS");
  });

  it("형식이 틀린 번호(검증 결과 false) + 계산서 없음 → 개인", () => {
    expect(j(isValidBusinessNumber("123-45-67890"), false)).toEqual({ decision: "PERSONAL", personal: true, reason: "NO_BUSINESS_NO_INVOICE" });
  });

  it("사업자번호 없음 + 계산서 없음 → 개인, 계산서 있음 → 대상 아님", () => {
    expect(j(false, false).decision).toBe("PERSONAL");
    expect(j(false, true).decision).toBe("BUSINESS");
  });

  it("사업자번호 불명 → NEEDS_CHECK(계산서로 정해지지 않으면)", () => {
    expect(j(undefined, false)).toEqual({ decision: "NEEDS_CHECK", personal: null, reason: "BUSINESS_NUMBER_UNKNOWN" });
    expect(j(undefined, undefined).decision).toBe("NEEDS_CHECK");
    expect(j(false, undefined)).toEqual({ decision: "NEEDS_CHECK", personal: null, reason: "TAX_INVOICE_UNKNOWN" });
  });
});
