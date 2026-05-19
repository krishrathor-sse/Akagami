import { test, expect, beforeAll, afterAll } from "bun:test";
import { prisma } from "./db";
import { getFieldRegistry, invalidateFieldRegistry } from "./registry";
import { validateExpression } from "./validator";
import { SAMPLE_RULES } from "./sampleRules";

beforeAll(async () => {
  invalidateFieldRegistry();
  // Warm the registry once so each test isn't doing a cold load.
  await getFieldRegistry();
});

afterAll(async () => {
  await prisma.$disconnect();
});

test("all 8 sample rules pass the validator", async () => {
  const reg = await getFieldRegistry();
  for (const r of SAMPLE_RULES) {
    const result = validateExpression(r.expression, reg);
    if (!result.ok) {
      console.error(r.name, result.errors);
    }
    expect(result.ok).toBe(true);
  }
});

test("rejects unknown field", async () => {
  const reg = await getFieldRegistry();
  const result = validateExpression(
    { "==": [{ var: "not_a_field" }, "Cold"] },
    reg,
  );
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.errors[0].message).toContain("Unknown field");
  }
});

test("rejects illegal enum value", async () => {
  const reg = await getFieldRegistry();
  const result = validateExpression(
    { "==": [{ var: "readiness" }, "Hottt" /* typo */] },
    reg,
  );
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.errors.some((e) => e.message.includes("Hottt"))).toBe(true);
  }
});

test("rejects 'contains' on a non-set field", async () => {
  const reg = await getFieldRegistry();
  const result = validateExpression(
    { contains: [{ var: "trust" }, "Cold"] },
    reg,
  );
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.errors[0].message).toContain("not a set");
  }
});

test("rejects '==' on a set field", async () => {
  const reg = await getFieldRegistry();
  const result = validateExpression(
    { "==": [{ var: "objections" }, "Fraud anxiety"] },
    reg,
  );
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.errors[0].message).toContain("is a set");
  }
});

test("rejects unsupported operator", async () => {
  const reg = await getFieldRegistry();
  const result = validateExpression(
    { weird_op: [{ var: "trust" }, "Cold"] },
    reg,
  );
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.errors[0].message).toContain("Unsupported operator");
  }
});

test("rejects rule-item value not in source cohort", async () => {
  const reg = await getFieldRegistry();
  // "Sold on SS" is a cohort-2 rule item; objections is sourced from cohort 1.
  const result = validateExpression(
    { contains: [{ var: "objections" }, "Sold on SS"] },
    reg,
  );
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.errors[0].message).toContain("not a legal value");
  }
});

test("accepts trust_label with values from its category only", async () => {
  const reg = await getFieldRegistry();
  const ok = validateExpression(
    { in: [{ var: "trust_label" }, ["Brand sceptical", "Brand-curious"]] },
    reg,
  );
  expect(ok.ok).toBe(true);

  const bad = validateExpression(
    // "PM Surya Ghar ranking" is cohort-2 but in a different category
    { "==": [{ var: "trust_label" }, "PM Surya Ghar ranking"] },
    reg,
  );
  expect(bad.ok).toBe(false);
});

test("returns precise error paths", async () => {
  const reg = await getFieldRegistry();
  const result = validateExpression(
    {
      and: [
        { "==": [{ var: "trust" }, "Cold"] },
        { in: [{ var: "readiness" }, ["Nope", "Hot"]] },
      ],
    },
    reg,
  );
  expect(result.ok).toBe(false);
  if (!result.ok) {
    // The bad value is at $.and[1].in[1][0]
    const err = result.errors.find((e) => e.message.includes("'Nope'"));
    expect(err).toBeDefined();
    expect(err!.path).toContain("and[1].in");
  }
});
