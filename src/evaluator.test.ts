import { test, expect, beforeAll, afterAll, describe } from "bun:test";
import { prisma } from "./db";
import { evaluate, invalidateRuleCache } from "./evaluator";

/**
 * These tests assume `bun run prisma/seedRules.ts` has been run (the 8 sheet
 * rules are persisted with priority 10). Each test builds a data payload and
 * asserts the expected action(s) fire.
 *
 * We assert by actionName because the same action could in principle be
 * driven by multiple rules — actionName is the stable contract.
 */

beforeAll(() => {
  invalidateRuleCache();
});

afterAll(async () => {
  await prisma.$disconnect();
});

function actionsOf(matched: { actionName: string }[]): Set<string> {
  return new Set(matched.map((m) => m.actionName));
}

test("rule 1: neighbour-ref objection + warm readiness → Schedule EC visit", async () => {
  const r = await evaluate({
    objections: ["Wants neighbour / local reference"],
    trust: "Warm",
    readiness: "Warm",
  });
  expect(actionsOf(r.matched).has("Schedule EC visit")).toBe(true);
});

test("rule 1: warranty-claim + cold trust + hot readiness → EC visit fires", async () => {
  const r = await evaluate({
    objections: ["Warranty claim worry"],
    trust: "Cold",
    readiness: "Hot",
  });
  expect(actionsOf(r.matched).has("Schedule EC visit")).toBe(true);
});

test("rule 1 does NOT fire when readiness is Cold", async () => {
  const r = await evaluate({
    objections: ["Wants neighbour / local reference"],
    trust: "Warm",
    readiness: "Cold",
  });
  expect(actionsOf(r.matched).has("Schedule EC visit")).toBe(false);
});

test("rule 2: roof / drilling / readiness conflict + warm readiness → Schedule site visit", async () => {
  const r = await evaluate({
    objections: ["RCC drilling concern"],
    readiness: "Warm",
  });
  expect(actionsOf(r.matched).has("Schedule site visit")).toBe(true);
});

test("rule 3: down-payment friction + hot readiness → Pitch 100% financing", async () => {
  const r = await evaluate({
    objections: ["Down payment is the friction"],
    readiness: "Hot",
  });
  expect(actionsOf(r.matched).has("Pitch 100% financing")).toBe(true);
});

test("rule 4: price-gap objection + warm trust → Bridge price gap", async () => {
  const r = await evaluate({
    objections: ["Price gap vs local vendor"],
    trust: "Warm",
  });
  expect(actionsOf(r.matched).has("Bridge the price gap with the local vendor")).toBe(true);
});

test("rule 4 does NOT fire when trust is Cold", async () => {
  const r = await evaluate({
    objections: ["Price gap vs local vendor"],
    trust: "Cold",
  });
  expect(actionsOf(r.matched).has("Bridge the price gap with the local vendor")).toBe(false);
});

test("rule 5: EMI-vs-bill objection + hot readiness → Pitch EMI ≤ current bill", async () => {
  const r = await evaluate({
    objections: ["EMI vs current bill comparison"],
    readiness: "Hot",
  });
  expect(actionsOf(r.matched).has("Pitch EMI ≤ current bill")).toBe(true);
});

test("rule 6 (branch A): cold trust + brand objections → Give brand assurance", async () => {
  const r = await evaluate({
    objections: ["Fraud anxiety"],
    trust: "Cold",
  });
  expect(actionsOf(r.matched).has("Give more assurance on the brand")).toBe(true);
});

test("rule 6 (branch B): trust_label = Brand sceptical → Give brand assurance", async () => {
  const r = await evaluate({
    objections: [],
    trust: "Hot",
    trust_label: "Brand sceptical",
  });
  expect(actionsOf(r.matched).has("Give more assurance on the brand")).toBe(true);
});

test("rule 7 fires regardless of readiness", async () => {
  for (const readiness of ["Cold", "Warm", "Hot"]) {
    const r = await evaluate({
      objections: ["Generation guarantee asked"],
      readiness,
    });
    expect(actionsOf(r.matched).has("Show customer testimonials who experienced the generation guarantee")).toBe(true);
  }
});

test("rule 8: meeting_category = 'DM Not Present' → Re-meet with right DM", async () => {
  const r = await evaluate({ meeting_category: "DM Not Present" });
  expect(actionsOf(r.matched).has("Re-meeting with right DM")).toBe(true);
});

test("matched results are sorted by priority desc", async () => {
  const r = await evaluate({
    objections: ["Wants neighbour / local reference", "Price gap vs local vendor"],
    trust: "Warm",
    readiness: "Warm",
  });
  for (let i = 1; i < r.matched.length; i++) {
    expect(r.matched[i - 1].priority).toBeGreaterThanOrEqual(r.matched[i].priority);
  }
});

test("empty input matches nothing", async () => {
  const r = await evaluate({});
  expect(r.matched.length).toBe(0);
});

test("evaluate reports total rules evaluated", async () => {
  const r = await evaluate({});
  expect(r.evaluated).toBeGreaterThanOrEqual(8);
});

test("existing matches carry branch: 'true'", async () => {
  const r = await evaluate({ meeting_category: "DM Not Present" });
  const m = r.matched.find((x) => x.actionName === "Re-meeting with right DM");
  expect(m?.branch).toBe("true");
});

// ---------- False-branch behavior ----------

describe("false-branch action", () => {
  let testRuleId: string | null = null;
  const TEST_RULE_NAME = "__test_false_branch__";

  beforeAll(async () => {
    const trueAction = await prisma.action.findUniqueOrThrow({ where: { name: "Schedule EC visit" } });
    const falseAction = await prisma.action.findUniqueOrThrow({ where: { name: "Re-meeting with right DM" } });

    // expression: trust == "Hot"
    //   true  → Schedule EC visit
    //   false → Re-meeting with right DM
    const rule = await prisma.rule.create({
      data: {
        name: TEST_RULE_NAME,
        actionId: trueAction.id,
        falseActionId: falseAction.id,
        expression: { "==": [{ var: "trust" }, "Hot"] } as never,
        priority: 100, // bump above the seeded rules so it shows up first
        active: true,
      },
    });
    testRuleId = rule.id;
    invalidateRuleCache();
  });

  afterAll(async () => {
    if (testRuleId) {
      await prisma.rule.delete({ where: { id: testRuleId } });
      invalidateRuleCache();
    }
  });

  test("true-branch fires with branch label 'true'", async () => {
    const r = await evaluate({ trust: "Hot" });
    const m = r.matched.find((x) => x.ruleName === TEST_RULE_NAME);
    expect(m).toBeDefined();
    expect(m!.branch).toBe("true");
    expect(m!.actionName).toBe("Schedule EC visit");
  });

  test("false-branch fires with branch label 'false'", async () => {
    const r = await evaluate({ trust: "Cold" });
    const m = r.matched.find((x) => x.ruleName === TEST_RULE_NAME);
    expect(m).toBeDefined();
    expect(m!.branch).toBe("false");
    expect(m!.actionName).toBe("Re-meeting with right DM");
  });

  test("rules without falseActionId stay silent on a false eval", async () => {
    // Rule 8 (Re-meet with right DM) has no false action; with a non-matching
    // meeting_category it must NOT appear in matched[].
    const r = await evaluate({ meeting_category: "DM Present" });
    const m = r.matched.find((x) => x.ruleName === "Re-meet with right DM when previous meeting lacked DM");
    expect(m).toBeUndefined();
  });
});
