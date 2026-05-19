/**
 * Integration tests for the HTTP API. Boots the server on an ephemeral
 * port, exercises every endpoint and many error paths, and tears the
 * server down at the end.
 *
 * Each suite tracks the rows it creates and cleans them up. Existing
 * seeded data (rules / actions / cohorts) is left intact.
 */
import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { prisma } from "./db";
import { ROUTES, fetchFallback, errorFallback } from "./server";
import { invalidateFieldRegistry } from "./registry";

const server = Bun.serve({
  port: 0,
  routes: ROUTES,
  fetch: fetchFallback,
  error: errorFallback,
});
const BASE = `http://localhost:${server.port}`;

afterAll(async () => {
  server.stop(true);
  await prisma.$disconnect();
});

// ---------------- helpers ----------------

type ApiResult = { status: number; body: any; raw: string };

async function api(path: string, init: RequestInit = {}): Promise<ApiResult> {
  const res = await fetch(`${BASE}${path}`, init);
  const raw = await res.text();
  let body: unknown = null;
  if (raw) {
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
  }
  return { status: res.status, body, raw };
}

function jsonReq(method: string, body: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

const rand = () => Math.random().toString(36).slice(2, 8);

// ---------------- /health & fallback ----------------

describe("liveness + fallback", () => {
  test("GET /health → 200", async () => {
    const r = await api("/health");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true });
  });

  test("unknown path → 404", async () => {
    const r = await api("/does-not-exist");
    expect(r.status).toBe(404);
    expect(r.body.error).toBe("Not found");
  });

  test("wrong HTTP method on a method-scoped route → 404", async () => {
    // /fields is declared as { GET }. POST should fall through to the 404
    // catch-all rather than being dispatched to GET.
    const r = await api("/fields", { method: "POST" });
    expect([404, 405]).toContain(r.status);
  });
});

// ---------------- /fields ----------------

describe("GET /fields", () => {
  test("returns the seeded field repository", async () => {
    const r = await api("/fields");
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body)).toBe(true);
    const names = r.body.map((f: any) => f.name);
    for (const f of ["trust", "readiness", "objections", "trust_label", "meeting_category"]) {
      expect(names).toContain(f);
    }
  });
});

// ---------------- /actions CRUD ----------------

describe("/actions CRUD", () => {
  const createdIds: string[] = [];

  afterAll(async () => {
    for (const id of createdIds) {
      await prisma.action.deleteMany({ where: { id } });
    }
  });

  test("POST /actions creates", async () => {
    const r = await api("/actions", jsonReq("POST", { name: `test:act:${rand()}`, description: "x" }));
    expect(r.status).toBe(201);
    expect(r.body.id).toBeTruthy();
    createdIds.push(r.body.id);
  });

  test("POST /actions missing name → 400", async () => {
    const r = await api("/actions", jsonReq("POST", { description: "no name" }));
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("Required field");
  });

  test("POST /actions duplicate name → 409", async () => {
    const name = `test:act:${rand()}`;
    const first = await api("/actions", jsonReq("POST", { name }));
    expect(first.status).toBe(201);
    createdIds.push(first.body.id);

    const dup = await api("/actions", jsonReq("POST", { name }));
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe("Unique constraint violated");
    expect(dup.body.fields).toContain("name");
  });

  test("POST /actions with malformed JSON body → 400", async () => {
    const r = await api("/actions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{ not json ",
    });
    expect(r.status).toBe(400);
  });

  test("POST /actions with empty body → 400", async () => {
    const r = await api("/actions", { method: "POST" });
    expect(r.status).toBe(400);
  });

  test("GET /actions/:id round trip", async () => {
    const created = await api("/actions", jsonReq("POST", { name: `test:act:${rand()}` }));
    createdIds.push(created.body.id);

    const r = await api(`/actions/${created.body.id}`);
    expect(r.status).toBe(200);
    expect(r.body.id).toBe(created.body.id);
  });

  test("GET /actions/:id unknown → 404", async () => {
    const r = await api("/actions/00000000-0000-0000-0000-000000000000");
    expect(r.status).toBe(404);
  });

  test("PATCH /actions/:id updates description", async () => {
    const created = await api("/actions", jsonReq("POST", { name: `test:act:${rand()}` }));
    createdIds.push(created.body.id);

    const r = await api(`/actions/${created.body.id}`, jsonReq("PATCH", { description: "updated" }));
    expect(r.status).toBe(200);
    expect(r.body.description).toBe("updated");
  });

  test("PATCH /actions/:id unknown → 404", async () => {
    const r = await api("/actions/00000000-0000-0000-0000-000000000000", jsonReq("PATCH", { description: "x" }));
    expect(r.status).toBe(404);
  });

  test("DELETE /actions/:id removes", async () => {
    const created = await api("/actions", jsonReq("POST", { name: `test:act:${rand()}` }));
    const r = await api(`/actions/${created.body.id}`, { method: "DELETE" });
    expect(r.status).toBe(204);
    const re = await api(`/actions/${created.body.id}`);
    expect(re.status).toBe(404);
  });

  test("DELETE /actions/:id when referenced by a rule → 409", async () => {
    // pick a seeded action that's already referenced
    const all = await api("/actions");
    const ec = all.body.find((a: any) => a.name === "Schedule EC visit");
    expect(ec).toBeTruthy();
    const r = await api(`/actions/${ec.id}`, { method: "DELETE" });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("still referenced");
  });
});

// ---------------- /cohorts → /categories → /rule-items ----------------

describe("/cohorts /categories /rule-items CRUD", () => {
  let cohortId = "";
  let categoryId = "";
  let ruleItemId = "";

  afterAll(async () => {
    if (cohortId) await prisma.cohort.deleteMany({ where: { id: cohortId } });
    invalidateFieldRegistry();
  });

  test("POST /cohorts", async () => {
    const r = await api("/cohorts", jsonReq("POST", { number: 90 + Math.floor(Math.random() * 9), name: `test:cohort:${rand()}` }));
    expect(r.status).toBe(201);
    cohortId = r.body.id;
  });

  test("POST /cohorts duplicate number → 409", async () => {
    const numA = 80 + Math.floor(Math.random() * 9);
    const a = await api("/cohorts", jsonReq("POST", { number: numA, name: `test:cohort:${rand()}` }));
    expect(a.status).toBe(201);
    const dup = await api("/cohorts", jsonReq("POST", { number: numA, name: `test:cohort:${rand()}` }));
    expect(dup.status).toBe(409);
    await prisma.cohort.deleteMany({ where: { id: a.body.id } });
  });

  test("POST /cohorts missing number → 400", async () => {
    const r = await api("/cohorts", jsonReq("POST", { name: "x" }));
    expect(r.status).toBe(400);
  });

  test("POST /cohorts non-numeric 'number' → 400", async () => {
    const r = await api("/cohorts", jsonReq("POST", { number: "abc", name: "x" }));
    expect(r.status).toBe(400);
  });

  test("POST /categories with valid cohortId", async () => {
    const r = await api("/categories", jsonReq("POST", { cohortId, name: `test:cat:${rand()}` }));
    expect(r.status).toBe(201);
    categoryId = r.body.id;
  });

  test("POST /categories with unknown cohortId → 400", async () => {
    const r = await api("/categories", jsonReq("POST", { cohortId: "00000000-0000-0000-0000-000000000000", name: "x" }));
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("Unknown cohortId");
  });

  test("POST /categories duplicate (cohortId, name) → 409", async () => {
    const name = `test:cat:${rand()}`;
    const first = await api("/categories", jsonReq("POST", { cohortId, name }));
    expect(first.status).toBe(201);
    const dup = await api("/categories", jsonReq("POST", { cohortId, name }));
    expect(dup.status).toBe(409);
  });

  test("GET /categories?cohortId filters", async () => {
    const r = await api(`/categories?cohortId=${cohortId}`);
    expect(r.status).toBe(200);
    expect(r.body.every((c: any) => c.cohortId === cohortId)).toBe(true);
    expect(r.body.length).toBeGreaterThanOrEqual(1);
  });

  test("POST /rule-items", async () => {
    const r = await api("/rule-items", jsonReq("POST", { categoryId, name: `test:ri:${rand()}`, description: "n" }));
    expect(r.status).toBe(201);
    ruleItemId = r.body.id;
  });

  test("POST /rule-items unknown categoryId → 400", async () => {
    const r = await api("/rule-items", jsonReq("POST", { categoryId: "00000000-0000-0000-0000-000000000000", name: "x" }));
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("Unknown categoryId");
  });

  test("POST /rule-items duplicate (categoryId, name) → 409", async () => {
    const name = `test:ri:${rand()}`;
    const first = await api("/rule-items", jsonReq("POST", { categoryId, name }));
    expect(first.status).toBe(201);
    const dup = await api("/rule-items", jsonReq("POST", { categoryId, name }));
    expect(dup.status).toBe(409);
  });

  test("GET /rule-items?categoryId filters", async () => {
    const r = await api(`/rule-items?categoryId=${categoryId}`);
    expect(r.status).toBe(200);
    expect(r.body.every((ri: any) => ri.categoryId === categoryId)).toBe(true);
    expect(r.body.length).toBeGreaterThanOrEqual(1);
  });

  test("GET /rule-items?cohortId joins through category", async () => {
    const r = await api(`/rule-items?cohortId=${cohortId}`);
    expect(r.status).toBe(200);
    expect(r.body.length).toBeGreaterThanOrEqual(1);
  });

  test("PATCH /rule-items/:id updates", async () => {
    const r = await api(`/rule-items/${ruleItemId}`, jsonReq("PATCH", { description: "updated" }));
    expect(r.status).toBe(200);
    expect(r.body.description).toBe("updated");
  });

  test("PATCH /rule-items/:id with unknown categoryId → 400", async () => {
    const r = await api(`/rule-items/${ruleItemId}`, jsonReq("PATCH", { categoryId: "00000000-0000-0000-0000-000000000000" }));
    expect(r.status).toBe(400);
  });

  test("DELETE /cohorts/:id cascades to category and rule item", async () => {
    const r = await api(`/cohorts/${cohortId}`, { method: "DELETE" });
    expect(r.status).toBe(204);

    const cat = await api(`/categories/${categoryId}`);
    expect(cat.status).toBe(404);

    const ri = await api(`/rule-items/${ruleItemId}`);
    expect(ri.status).toBe(404);

    cohortId = ""; // already deleted, skip cleanup
  });
});

// ---------------- /rules CRUD + expression validation ----------------

describe("/rules CRUD + expression validation", () => {
  let actionId = "";
  let altActionId = "";
  const createdRuleIds: string[] = [];

  beforeAll(async () => {
    const actions = await prisma.action.findMany();
    actionId = actions.find((a) => a.name === "Schedule EC visit")!.id;
    altActionId = actions.find((a) => a.name === "Re-meeting with right DM")!.id;
  });

  afterAll(async () => {
    for (const id of createdRuleIds) {
      await prisma.rule.deleteMany({ where: { id } });
    }
  });

  test("POST /rules valid expression → 201", async () => {
    const r = await api("/rules", jsonReq("POST", {
      name: `test:rule:${rand()}`,
      actionId,
      expression: { "==": [{ var: "trust" }, "Hot"] },
    }));
    expect(r.status).toBe(201);
    expect(r.body.action.name).toBe("Schedule EC visit");
    createdRuleIds.push(r.body.id);
  });

  test("POST /rules missing required fields → 400", async () => {
    const r = await api("/rules", jsonReq("POST", { name: "x" }));
    expect(r.status).toBe(400);
  });

  test("POST /rules unknown actionId → 400", async () => {
    const r = await api("/rules", jsonReq("POST", {
      name: `test:rule:${rand()}`,
      actionId: "00000000-0000-0000-0000-000000000000",
      expression: { "==": [{ var: "trust" }, "Hot"] },
    }));
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("Unknown actionId");
  });

  test("POST /rules unknown falseActionId → 400", async () => {
    const r = await api("/rules", jsonReq("POST", {
      name: `test:rule:${rand()}`,
      actionId,
      falseActionId: "00000000-0000-0000-0000-000000000000",
      expression: { "==": [{ var: "trust" }, "Hot"] },
    }));
    expect(r.status).toBe(400);
  });

  describe("expression validation rejections", () => {
    const bad: { label: string; expression: unknown; expect: string | RegExp }[] = [
      { label: "unknown field", expression: { "==": [{ var: "not_a_field" }, "x"] }, expect: "Unknown field" },
      { label: "illegal enum value", expression: { "==": [{ var: "trust" }, "Hottt"] }, expect: "not a legal value" },
      { label: "contains on scalar", expression: { contains: [{ var: "trust" }, "Cold"] }, expect: "not a set" },
      { label: "== on set", expression: { "==": [{ var: "objections" }, "x"] }, expect: "is a set" },
      { label: "unsupported operator", expression: { ">": [{ var: "trust" }, "Cold"] }, expect: "Unsupported operator" },
      { label: "in with empty list", expression: { in: [{ var: "trust" }, []] }, expect: "cannot be empty" },
      { label: "in with var on right", expression: { in: ["Cold", { var: "trust" }] }, expect: /first operand to be/ },
      { label: "== with var on both sides", expression: { "==": [{ var: "trust" }, { var: "readiness" }] }, expect: /exactly one side/ },
      { label: "and with one operand", expression: { and: [{ "==": [{ var: "trust" }, "Hot"] }] }, expect: "at least 2 operands" },
      { label: "and with non-array operand", expression: { and: { "==": [{ var: "trust" }, "Hot"] } }, expect: "expects an array" },
      { label: "non-object root", expression: "just a string", expect: /Expected operator object/ },
      { label: "object with multiple keys", expression: { "==": [{ var: "trust" }, "Hot"], or: [] }, expect: /exactly one key/ },
      { label: "empty object", expression: {}, expect: /exactly one key/ },
      { label: "deeply nested error path", expression: { and: [{ "==": [{ var: "trust" }, "Hot"] }, { in: [{ var: "readiness" }, ["Nope"]] }] }, expect: /Nope/ },
    ];
    for (const tc of bad) {
      test(`rejects: ${tc.label}`, async () => {
        const r = await api("/rules", jsonReq("POST", {
          name: `test:bad:${rand()}`,
          actionId,
          expression: tc.expression,
        }));
        expect(r.status).toBe(400);
        expect(r.body.error).toBe("Expression failed validation");
        const messages = r.body.errors.map((e: any) => e.message).join(" | ");
        if (tc.expect instanceof RegExp) {
          expect(messages).toMatch(tc.expect);
        } else {
          expect(messages).toContain(tc.expect);
        }
      });
    }
  });

  test("PATCH /rules/:id re-validates expression", async () => {
    const created = await api("/rules", jsonReq("POST", {
      name: `test:rule:${rand()}`,
      actionId,
      expression: { "==": [{ var: "trust" }, "Hot"] },
    }));
    createdRuleIds.push(created.body.id);

    const bad = await api(`/rules/${created.body.id}`, jsonReq("PATCH", {
      expression: { contains: [{ var: "trust" }, "Hot"] },
    }));
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("Expression failed validation");

    const good = await api(`/rules/${created.body.id}`, jsonReq("PATCH", { priority: 99 }));
    expect(good.status).toBe(200);
    expect(good.body.priority).toBe(99);
  });

  test("PATCH /rules/:id can set falseActionId then clear it", async () => {
    const created = await api("/rules", jsonReq("POST", {
      name: `test:rule:${rand()}`,
      actionId,
      expression: { "==": [{ var: "trust" }, "Hot"] },
    }));
    createdRuleIds.push(created.body.id);

    const set = await api(`/rules/${created.body.id}`, jsonReq("PATCH", { falseActionId: altActionId }));
    expect(set.status).toBe(200);
    expect(set.body.falseAction.id).toBe(altActionId);

    const clear = await api(`/rules/${created.body.id}`, jsonReq("PATCH", { falseActionId: null }));
    expect(clear.status).toBe(200);
    expect(clear.body.falseAction).toBeNull();
  });

  test("DELETE /rules/:id then GET → 404", async () => {
    const created = await api("/rules", jsonReq("POST", {
      name: `test:rule:${rand()}`,
      actionId,
      expression: { "==": [{ var: "trust" }, "Hot"] },
    }));
    const del = await api(`/rules/${created.body.id}`, { method: "DELETE" });
    expect(del.status).toBe(204);
    const re = await api(`/rules/${created.body.id}`);
    expect(re.status).toBe(404);
  });

  test("DELETE /rules/:id unknown → 404", async () => {
    const r = await api("/rules/00000000-0000-0000-0000-000000000000", { method: "DELETE" });
    expect(r.status).toBe(404);
  });
});

// ---------------- /evaluate/:id ----------------

describe("POST /evaluate/:id", () => {
  let trueOnlyId = "";
  let bothBranchesId = "";
  let inactiveRuleId = "";
  let trueActionId = "";
  let falseActionId = "";

  beforeAll(async () => {
    const trueAction = await prisma.action.findUniqueOrThrow({ where: { name: "Pitch 100% financing" } });
    const falseAction = await prisma.action.findUniqueOrThrow({ where: { name: "Re-meeting with right DM" } });
    trueActionId = trueAction.id;
    falseActionId = falseAction.id;

    const t = await prisma.rule.create({
      data: {
        name: `test:eval:true-only:${rand()}`,
        actionId: trueAction.id,
        expression: {
          and: [
            { contains_any: [{ var: "objections" }, ["Down payment is the friction", "Upfront funds not available"]] },
            { in: [{ var: "readiness" }, ["Hot", "Warm"]] },
          ],
        } as never,
      },
    });
    trueOnlyId = t.id;

    const b = await prisma.rule.create({
      data: {
        name: `test:eval:both:${rand()}`,
        actionId: trueAction.id,
        falseActionId: falseAction.id,
        expression: { "==": [{ var: "trust" }, "Hot"] } as never,
      },
    });
    bothBranchesId = b.id;

    const i = await prisma.rule.create({
      data: {
        name: `test:eval:inactive:${rand()}`,
        actionId: trueAction.id,
        expression: { "==": [{ var: "trust" }, "Hot"] } as never,
        active: false,
      },
    });
    inactiveRuleId = i.id;
  });

  afterAll(async () => {
    await prisma.rule.deleteMany({ where: { id: { in: [trueOnlyId, bothBranchesId, inactiveRuleId] } } });
  });

  test("true → action with branch:true", async () => {
    const r = await api(`/evaluate/${trueOnlyId}`, jsonReq("POST", { data: { objections: ["Down payment is the friction"], readiness: "Hot" } }));
    expect(r.status).toBe(200);
    expect(r.body.result).toBe(true);
    expect(r.body.action.branch).toBe("true");
    expect(r.body.action.id).toBe(trueActionId);
  });

  test("false + no falseAction → action null", async () => {
    const r = await api(`/evaluate/${trueOnlyId}`, jsonReq("POST", { data: { objections: ["Down payment is the friction"], readiness: "Cold" } }));
    expect(r.status).toBe(200);
    expect(r.body.result).toBe(false);
    expect(r.body.action).toBeNull();
  });

  test("false + falseAction → action with branch:false", async () => {
    const r = await api(`/evaluate/${bothBranchesId}`, jsonReq("POST", { data: { trust: "Cold" } }));
    expect(r.status).toBe(200);
    expect(r.body.action.branch).toBe("false");
    expect(r.body.action.id).toBe(falseActionId);
  });

  test("inactive rule still evaluates when called explicitly", async () => {
    const r = await api(`/evaluate/${inactiveRuleId}`, jsonReq("POST", { data: { trust: "Hot" } }));
    expect(r.status).toBe(200);
    expect(r.body.result).toBe(true);
  });

  test("missing required field → 400", async () => {
    const r = await api(`/evaluate/${trueOnlyId}`, jsonReq("POST", { data: { readiness: "Hot" } }));
    expect(r.status).toBe(400);
    expect(r.body.errors.some((e: any) => /Missing required field/.test(e.message))).toBe(true);
  });

  test("missing readiness when both fields are required", async () => {
    const r = await api(`/evaluate/${trueOnlyId}`, jsonReq("POST", { data: { objections: ["Down payment is the friction"] } }));
    expect(r.status).toBe(400);
    expect(r.body.errors[0].path).toBe("data.readiness");
  });

  test("wrong type: string where set expected → 400", async () => {
    const r = await api(`/evaluate/${trueOnlyId}`, jsonReq("POST", { data: { objections: "Fraud anxiety", readiness: "Hot" } }));
    expect(r.status).toBe(400);
    expect(r.body.errors[0].message).toContain("array of strings");
  });

  test("wrong type: number where string-enum expected → 400", async () => {
    const r = await api(`/evaluate/${trueOnlyId}`, jsonReq("POST", { data: { objections: ["Down payment is the friction"], readiness: 42 } }));
    expect(r.status).toBe(400);
    expect(r.body.errors[0].message).toContain("expects a string");
  });

  test("illegal enum value → 400", async () => {
    const r = await api(`/evaluate/${trueOnlyId}`, jsonReq("POST", { data: { objections: ["Down payment is the friction"], readiness: "Hottt" } }));
    expect(r.status).toBe(400);
    expect(r.body.errors[0].message).toContain("'Hottt'");
  });

  test("illegal element inside an ENUM_SET → 400 with index path", async () => {
    const r = await api(`/evaluate/${trueOnlyId}`, jsonReq("POST", { data: { objections: ["Down payment is the friction", "Bogus"], readiness: "Hot" } }));
    expect(r.status).toBe(400);
    const offending = r.body.errors.find((e: any) => e.path === "data.objections[1]");
    expect(offending).toBeDefined();
  });

  test("non-string element in ENUM_SET → 400", async () => {
    const r = await api(`/evaluate/${trueOnlyId}`, jsonReq("POST", { data: { objections: ["Down payment is the friction", 7], readiness: "Hot" } }));
    expect(r.status).toBe(400);
  });

  test("extra fields are ignored", async () => {
    const r = await api(`/evaluate/${bothBranchesId}`, jsonReq("POST", { data: { trust: "Hot", whatever: "ignored", nested: { x: 1 } } }));
    expect(r.status).toBe(200);
    expect(r.body.result).toBe(true);
  });

  test("unknown rule id → 404", async () => {
    const r = await api(`/evaluate/00000000-0000-0000-0000-000000000000`, jsonReq("POST", { data: {} }));
    expect(r.status).toBe(404);
  });

  test("body without data field → 400", async () => {
    const r = await api(`/evaluate/${bothBranchesId}`, jsonReq("POST", {}));
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("Body must be");
  });

  test("body where data is null → 400", async () => {
    const r = await api(`/evaluate/${bothBranchesId}`, jsonReq("POST", { data: null }));
    expect(r.status).toBe(400);
  });

  test("body where data is an array → 400", async () => {
    const r = await api(`/evaluate/${bothBranchesId}`, jsonReq("POST", { data: [1, 2] }));
    expect(r.status).toBe(400);
  });

  test("malformed JSON body → 400", async () => {
    const r = await api(`/evaluate/${bothBranchesId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{ broken",
    });
    expect(r.status).toBe(400);
  });

  test("empty body → 400", async () => {
    const r = await api(`/evaluate/${bothBranchesId}`, { method: "POST" });
    expect(r.status).toBe(400);
  });

  test("null value for required field → treated as missing → 400", async () => {
    const r = await api(`/evaluate/${bothBranchesId}`, jsonReq("POST", { data: { trust: null } }));
    expect(r.status).toBe(400);
  });
});

// ---------------- additional edge cases ----------------

describe("expression edge cases", () => {
  let actionId = "";
  const createdRuleIds: string[] = [];

  beforeAll(async () => {
    const a = await prisma.action.findFirstOrThrow();
    actionId = a.id;
  });

  afterAll(async () => {
    for (const id of createdRuleIds) await prisma.rule.deleteMany({ where: { id } });
  });

  test("deeply-nested AND/OR passes the validator without crashing", async () => {
    // Build {and: [base, {and: [base, {and: [...]}]}]} 60 levels deep.
    const base = { in: [{ var: "readiness" }, ["Hot", "Warm"]] };
    let expr: unknown = base;
    for (let i = 0; i < 60; i++) {
      expr = { and: [base, expr] };
    }
    const r = await api("/rules", jsonReq("POST", {
      name: `test:deep:${rand()}`,
      actionId,
      expression: expr,
    }));
    expect(r.status).toBe(201);
    createdRuleIds.push(r.body.id);

    // Evaluate it too.
    const e = await api(`/evaluate/${r.body.id}`, jsonReq("POST", { data: { readiness: "Hot" } }));
    expect(e.status).toBe(200);
    expect(e.body.result).toBe(true);
  });

  test("expression: null → 400", async () => {
    const r = await api("/rules", jsonReq("POST", { name: `t:${rand()}`, actionId, expression: null }));
    expect(r.status).toBe(400);
  });

  test("expression: 42 (number) → 400 with 'Expected operator object'", async () => {
    const r = await api("/rules", jsonReq("POST", { name: `t:${rand()}`, actionId, expression: 42 }));
    expect(r.status).toBe(400);
    expect(r.body.errors[0].message).toContain("Expected operator object");
  });

  test("expression: array at root → 400", async () => {
    const r = await api("/rules", jsonReq("POST", { name: `t:${rand()}`, actionId, expression: [1, 2, 3] }));
    expect(r.status).toBe(400);
  });

  test("special characters & unicode in rule name → 201", async () => {
    const r = await api("/rules", jsonReq("POST", {
      name: `t:🚀:"quotes":<tag>:${rand()}`,
      actionId,
      expression: { "==": [{ var: "trust" }, "Hot"] },
    }));
    expect(r.status).toBe(201);
    createdRuleIds.push(r.body.id);
  });

  test("negative priority is accepted", async () => {
    const r = await api("/rules", jsonReq("POST", {
      name: `t:neg-prio:${rand()}`,
      actionId,
      priority: -100,
      expression: { "==": [{ var: "trust" }, "Hot"] },
    }));
    expect(r.status).toBe(201);
    expect(r.body.priority).toBe(-100);
    createdRuleIds.push(r.body.id);
  });

  test("PATCH /rules/:id with empty body returns 200 unchanged", async () => {
    const created = await api("/rules", jsonReq("POST", {
      name: `t:empty-patch:${rand()}`,
      actionId,
      expression: { "==": [{ var: "trust" }, "Hot"] },
    }));
    createdRuleIds.push(created.body.id);

    const r = await api(`/rules/${created.body.id}`, jsonReq("PATCH", {}));
    expect(r.status).toBe(200);
    expect(r.body.id).toBe(created.body.id);
  });

  test("empty name on POST /rules → 400", async () => {
    const r = await api("/rules", jsonReq("POST", {
      name: "",
      actionId,
      expression: { "==": [{ var: "trust" }, "Hot"] },
    }));
    expect(r.status).toBe(400);
  });

  test("evaluation skips rules whose stored expression uses an unknown operator (returns false, action null)", async () => {
    // Directly persist a rule with a broken expression to simulate either a
    // schema drift or a manual DB poke. The validator would normally have
    // rejected this, so we bypass the route.
    const rule = await prisma.rule.create({
      data: {
        name: `t:broken-expr:${rand()}`,
        actionId,
        // operator name not registered with json-logic-js — apply() throws.
        expression: { something_unsupported: [{ var: "trust" }, "Hot"] } as never,
        active: true,
      },
    });
    createdRuleIds.push(rule.id);

    const r = await api(`/evaluate/${rule.id}`, jsonReq("POST", { data: { trust: "Hot" } }));
    expect(r.status).toBe(200);
    expect(r.body.result).toBe(false);
    expect(r.body.action).toBeNull();
  });
});

// ---------------- service stays up under hostile inputs ----------------

describe("service resilience", () => {
  test("server stays responsive after a barrage of bad requests", async () => {
    const probes = [
      api("/evaluate/not-a-uuid", jsonReq("POST", { data: { trust: "Hot" } })),
      api("/rules", jsonReq("POST", { name: "x", actionId: "not-a-uuid", expression: { "==": [{ var: "trust" }, "Hot"] } })),
      api("/rules", jsonReq("POST", { name: "x" })),
      api("/categories/not-a-uuid"),
      api("/rule-items/not-a-uuid"),
      api("/cohorts/not-a-uuid", jsonReq("PATCH", { number: "abc" })),
      api("/actions", { method: "POST", body: "garbage" }),
      api("/rules", jsonReq("POST", { name: "x", actionId: "x", expression: { weird: {} } })),
    ];
    const results = await Promise.all(probes);
    // Every probe should resolve to a structured 4xx response — bad inputs
    // are caller errors, never 5xx. None may hang or 0.
    for (const [i, r] of results.entries()) {
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
      expect(typeof (r.body?.error)).toBe("string");
      // attach an index hint if any single probe is the outlier
      if (r.status >= 500) throw new Error(`probe ${i} returned ${r.status}: ${r.raw}`);
    }
    // service still up
    const ping = await api("/health");
    expect(ping.status).toBe(200);
  });

  test("body that JSON.parses to literal null is treated as bad body, not crash", async () => {
    const r = await api("/rules", { method: "POST", headers: { "content-type": "application/json" }, body: "null" });
    expect(r.status).toBe(400);
  });

  test("massive payload (~1 MB) is rejected cleanly, not crashed", async () => {
    const huge = "x".repeat(1_000_000);
    const r = await api("/actions", jsonReq("POST", { name: huge }));
    // Either accepted (201) or rejected with 4xx — must never be 5xx.
    expect(r.status).toBeLessThan(500);
    if (r.status === 201) {
      // clean up if it was accepted
      await prisma.action.deleteMany({ where: { id: r.body.id } });
    }
  });
});
