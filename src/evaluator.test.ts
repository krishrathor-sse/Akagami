import { test, expect, beforeAll, afterAll, describe } from "bun:test";
import { prisma } from "./db";
import { evaluateOne } from "./evaluator";

/**
 * Single-rule evaluation tests. Each test creates the rule(s) it needs in
 * beforeAll and cleans up in afterAll so it doesn't depend on which sample
 * rules happen to be seeded.
 */

afterAll(async () => {
  await prisma.$disconnect();
});

// ------------------------------------------------------------------
// True branch
// ------------------------------------------------------------------
describe("true branch", () => {
  let ruleId = "";

  beforeAll(async () => {
    const action = await prisma.action.findUniqueOrThrow({ where: { name: "Pitch 100% financing" } });
    const rule = await prisma.rule.create({
      data: {
        name: "test: financing on down-payment friction + warm/hot readiness",
        actionId: action.id,
        expression: {
          and: [
            { contains_any: [{ var: "objections" }, ["Down payment is the friction", "Upfront funds not available"]] },
            { in: [{ var: "readiness" }, ["Hot", "Warm"]] },
          ],
        } as never,
        priority: 0,
        active: true,
      },
    });
    ruleId = rule.id;
  });

  afterAll(async () => {
    await prisma.rule.delete({ where: { id: ruleId } });
  });

  test("true → emits true-branch action", async () => {
    const r = await evaluateOne(ruleId, {
      objections: ["Down payment is the friction"],
      readiness: "Hot",
    });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.result).toBe(true);
    expect(r.action).not.toBeNull();
    expect(r.action!.branch).toBe("true");
    expect(r.action!.name).toBe("Pitch 100% financing");
  });

  test("false (no false action) → action is null, result is false", async () => {
    const r = await evaluateOne(ruleId, {
      objections: ["Down payment is the friction"],
      readiness: "Cold",
    });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.result).toBe(false);
    expect(r.action).toBeNull();
  });
});

// ------------------------------------------------------------------
// False branch
// ------------------------------------------------------------------
describe("false branch", () => {
  let ruleId = "";

  beforeAll(async () => {
    const trueAction = await prisma.action.findUniqueOrThrow({ where: { name: "Schedule EC visit" } });
    const falseAction = await prisma.action.findUniqueOrThrow({ where: { name: "Re-meeting with right DM" } });
    const rule = await prisma.rule.create({
      data: {
        name: "test: branch on trust=Hot",
        actionId: trueAction.id,
        falseActionId: falseAction.id,
        expression: { "==": [{ var: "trust" }, "Hot"] } as never,
        priority: 0,
        active: true,
      },
    });
    ruleId = rule.id;
  });

  afterAll(async () => {
    await prisma.rule.delete({ where: { id: ruleId } });
  });

  test("trust=Hot → true-branch action", async () => {
    const r = await evaluateOne(ruleId, { trust: "Hot" });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.result).toBe(true);
    expect(r.action!.branch).toBe("true");
    expect(r.action!.name).toBe("Schedule EC visit");
  });

  test("trust=Cold → false-branch action", async () => {
    const r = await evaluateOne(ruleId, { trust: "Cold" });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.result).toBe(false);
    expect(r.action!.branch).toBe("false");
    expect(r.action!.name).toBe("Re-meeting with right DM");
  });
});

// ------------------------------------------------------------------
// Data validation
// ------------------------------------------------------------------
describe("data validation", () => {
  let ruleId = "";

  beforeAll(async () => {
    const action = await prisma.action.findUniqueOrThrow({ where: { name: "Schedule EC visit" } });
    const rule = await prisma.rule.create({
      data: {
        name: "test: data validation",
        actionId: action.id,
        expression: {
          and: [
            { contains: [{ var: "objections" }, "Fraud anxiety"] },
            { "==": [{ var: "trust" }, "Cold"] },
          ],
        } as never,
        priority: 0,
        active: true,
      },
    });
    ruleId = rule.id;
  });

  afterAll(async () => {
    await prisma.rule.delete({ where: { id: ruleId } });
  });

  test("missing required field rejects with data_invalid", async () => {
    const r = await evaluateOne(ruleId, { trust: "Cold" }); // objections missing
    expect(r.kind).toBe("data_invalid");
    if (r.kind !== "data_invalid") return;
    expect(r.errors.some((e) => e.message.includes("Missing required field 'objections'"))).toBe(true);
  });

  test("wrong type rejects: string where set is expected", async () => {
    const r = await evaluateOne(ruleId, {
      objections: "Fraud anxiety", // should be an array
      trust: "Cold",
    });
    expect(r.kind).toBe("data_invalid");
    if (r.kind !== "data_invalid") return;
    expect(r.errors[0].message).toContain("expects an array of strings");
  });

  test("illegal enum value rejects: 'Hottt'", async () => {
    const r = await evaluateOne(ruleId, {
      objections: ["Fraud anxiety"],
      trust: "Hottt",
    });
    expect(r.kind).toBe("data_invalid");
    if (r.kind !== "data_invalid") return;
    expect(r.errors[0].message).toContain("'Hottt'");
  });

  test("illegal set value rejects with element path", async () => {
    const r = await evaluateOne(ruleId, {
      objections: ["Fraud anxiety", "Not a real nudge"],
      trust: "Cold",
    });
    expect(r.kind).toBe("data_invalid");
    if (r.kind !== "data_invalid") return;
    const err = r.errors.find((e) => e.path === "data.objections[1]");
    expect(err).toBeDefined();
    expect(err!.message).toContain("not a legal value");
  });

  test("non-string element in set rejects", async () => {
    const r = await evaluateOne(ruleId, {
      objections: ["Fraud anxiety", 42 as unknown as string],
      trust: "Cold",
    });
    expect(r.kind).toBe("data_invalid");
  });

  test("valid data passes validation and evaluates", async () => {
    const r = await evaluateOne(ruleId, {
      objections: ["Fraud anxiety"],
      trust: "Cold",
    });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.result).toBe(true);
    expect(r.action!.name).toBe("Schedule EC visit");
  });

  test("extra fields are ignored", async () => {
    const r = await evaluateOne(ruleId, {
      objections: ["Fraud anxiety"],
      trust: "Cold",
      something_unrelated: "value",
    });
    expect(r.kind).toBe("ok");
  });
});

// ------------------------------------------------------------------
// Unknown rule id
// ------------------------------------------------------------------
test("unknown rule id → not_found", async () => {
  const r = await evaluateOne("00000000-0000-0000-0000-000000000000", { trust: "Hot" });
  expect(r.kind).toBe("not_found");
});

// ------------------------------------------------------------------
// Inactive rules still evaluate when requested by id
// ------------------------------------------------------------------
test("inactive rules still evaluate when requested explicitly", async () => {
  const action = await prisma.action.findUniqueOrThrow({ where: { name: "Schedule EC visit" } });
  const rule = await prisma.rule.create({
    data: {
      name: "test: inactive",
      actionId: action.id,
      expression: { "==": [{ var: "trust" }, "Hot"] } as never,
      active: false,
    },
  });
  try {
    const r = await evaluateOne(rule.id, { trust: "Hot" });
    expect(r.kind).toBe("ok");
    if (r.kind === "ok") expect(r.result).toBe(true);
  } finally {
    await prisma.rule.delete({ where: { id: rule.id } });
  }
});
