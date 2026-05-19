import { prisma } from "./db";
import { getFieldRegistry, invalidateFieldRegistry } from "./registry";
import { validateExpression } from "./validator";
import { evaluateOne } from "./evaluator";

// ---------------- helpers ----------------

function json(data: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

function err(status: number, message: string, extra: Record<string, unknown> = {}): Response {
  return json({ error: message, ...extra }, { status });
}

async function readJson<T>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

/**
 * Translates Prisma client errors into HTTP responses. Re-throws anything
 * unexpected so server errors aren't silently swallowed.
 */
function prismaErr(e: unknown): Response {
  const ex = e as { name?: string; code?: string; message?: string; meta?: { target?: unknown } };
  if (ex?.code === "P2002") return err(409, "Unique constraint violated", { fields: ex.meta?.target });
  if (ex?.code === "P2003") return err(409, "Cannot complete: still referenced by other records");
  if (ex?.code === "P2025") return err(404, "Not found");
  // Type-shape errors thrown synchronously by the client (wrong types in body,
  // malformed where-args) — these are caller mistakes, not 500s.
  if (ex?.name === "PrismaClientValidationError") {
    return err(400, "Invalid input shape", { detail: firstUsefulLine(ex.message) });
  }
  // Prisma sometimes surfaces RESTRICT-style FK violations as an unwrapped
  // Postgres error (SQLSTATE 23001) instead of mapping it to P2003.
  if (typeof ex?.message === "string" && /foreign key constraint/i.test(ex.message)) {
    return err(409, "Cannot complete: still referenced by other records");
  }
  // Value too large for a btree-indexed text column (Postgres reports as
  // either "index row size … exceeds … maximum" or "index row requires …
  // bytes, maximum size is …"). Caller's fault, not a server fault.
  if (typeof ex?.message === "string" && /\bindex row\b/i.test(ex.message)) {
    return err(413, "Value too large for an indexed column");
  }
  throw e;
}

function firstUsefulLine(s: string | undefined): string {
  if (!s) return "";
  const lines = s.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.find((l) => l.startsWith("Argument") || l.includes("Invalid")) ?? lines[0] ?? "";
}

async function ensureActionExists(actionId: string): Promise<Response | null> {
  const action = await prisma.action.findUnique({ where: { id: actionId } });
  if (!action) return err(400, `Unknown actionId '${actionId}'`);
  return null;
}

async function validateOrFail(expression: unknown): Promise<Response | null> {
  const registry = await getFieldRegistry();
  const result = validateExpression(expression, registry);
  if (!result.ok) return err(400, "Expression failed validation", { errors: result.errors });
  return null;
}

// ---------------- body types ----------------

type RuleCreateBody = {
  name: string;
  description?: string | null;
  actionId: string;
  falseActionId?: string | null;
  expression: unknown;
  priority?: number;
  active?: boolean;
};
type RulePatchBody = Partial<RuleCreateBody>;

type ActionCreateBody = { name: string; description?: string | null };
type ActionPatchBody = Partial<ActionCreateBody>;

type CohortCreateBody = { number: number; name: string; description?: string | null };
type CohortPatchBody = Partial<CohortCreateBody>;

type CategoryCreateBody = { cohortId: string; name: string; description?: string | null };
type CategoryPatchBody = Partial<CategoryCreateBody>;

type RuleItemCreateBody = { categoryId: string; name: string; description?: string | null };
type RuleItemPatchBody = Partial<RuleItemCreateBody>;

// ---------------- routes ----------------

export const ROUTES = {
    // ============================================================
    // Field repository (read-only — type system is admin-controlled)
    // ============================================================
    "/fields": {
      GET: async () => {
        const fields = await prisma.field.findMany({ orderBy: { name: "asc" } });
        return json(fields);
      },
    },

    // ============================================================
    // Actions
    // ============================================================
    "/actions": {
      GET: async () => {
        const actions = await prisma.action.findMany({ orderBy: { name: "asc" } });
        return json(actions);
      },
      POST: async (req) => {
        const body = await readJson<ActionCreateBody>(req);
        if (!body || !body.name) return err(400, "Required field: name");
        try {
          const action = await prisma.action.create({
            data: { name: body.name, description: body.description ?? null },
          });
          return json(action, { status: 201 });
        } catch (e) {
          return prismaErr(e);
        }
      },
    },

    "/actions/:id": {
      GET: async (req) => {
        const action = await prisma.action.findUnique({ where: { id: req.params.id } });
        if (!action) return err(404, "Action not found");
        return json(action);
      },
      PATCH: async (req) => {
        const body = await readJson<ActionPatchBody>(req);
        if (!body) return err(400, "Body must be JSON");
        try {
          const action = await prisma.action.update({
            where: { id: req.params.id },
            data: {
              ...(body.name !== undefined && { name: body.name }),
              ...(body.description !== undefined && { description: body.description }),
            },
          });
          return json(action);
        } catch (e) {
          return prismaErr(e);
        }
      },
      DELETE: async (req) => {
        try {
          await prisma.action.delete({ where: { id: req.params.id } });
          return new Response(null, { status: 204 });
        } catch (e) {
          return prismaErr(e);
        }
      },
    },

    // ============================================================
    // Cohorts
    // ============================================================
    "/cohorts": {
      GET: async () => {
        const cohorts = await prisma.cohort.findMany({ orderBy: { number: "asc" } });
        return json(cohorts);
      },
      POST: async (req) => {
        const body = await readJson<CohortCreateBody>(req);
        if (!body || typeof body.number !== "number" || !body.name) {
          return err(400, "Required fields: number, name");
        }
        try {
          const cohort = await prisma.cohort.create({
            data: {
              number: body.number,
              name: body.name,
              description: body.description ?? null,
            },
          });
          // Cohort-sourced fields read from rule_items joined via category — the
          // registry's value set is unchanged by creating an empty cohort, but
          // invalidate to be safe.
          invalidateFieldRegistry();
          return json(cohort, { status: 201 });
        } catch (e) {
          return prismaErr(e);
        }
      },
    },

    "/cohorts/:id": {
      GET: async (req) => {
        const cohort = await prisma.cohort.findUnique({
          where: { id: req.params.id },
          include: { categories: true },
        });
        if (!cohort) return err(404, "Cohort not found");
        return json(cohort);
      },
      PATCH: async (req) => {
        const body = await readJson<CohortPatchBody>(req);
        if (!body) return err(400, "Body must be JSON");
        try {
          const cohort = await prisma.cohort.update({
            where: { id: req.params.id },
            data: {
              ...(body.number !== undefined && { number: body.number }),
              ...(body.name !== undefined && { name: body.name }),
              ...(body.description !== undefined && { description: body.description }),
            },
          });
          invalidateFieldRegistry();
          return json(cohort);
        } catch (e) {
          return prismaErr(e);
        }
      },
      DELETE: async (req) => {
        // Cohort cascades to Category → RuleItem. Field rows referencing this
        // cohort (via sourceCohortId) will have their FK nulled — those fields
        // lose their value source and any new rules referencing them will need
        // to be re-validated.
        try {
          await prisma.cohort.delete({ where: { id: req.params.id } });
          invalidateFieldRegistry();
          return new Response(null, { status: 204 });
        } catch (e) {
          return prismaErr(e);
        }
      },
    },

    // ============================================================
    // Categories
    // ============================================================
    "/categories": {
      GET: async (req) => {
        const params = new URL(req.url).searchParams;
        const cohortId = params.get("cohortId");
        const categories = await prisma.category.findMany({
          where: cohortId ? { cohortId } : undefined,
          orderBy: [{ cohortId: "asc" }, { name: "asc" }],
        });
        return json(categories);
      },
      POST: async (req) => {
        const body = await readJson<CategoryCreateBody>(req);
        if (!body || !body.cohortId || !body.name) {
          return err(400, "Required fields: cohortId, name");
        }
        const cohort = await prisma.cohort.findUnique({ where: { id: body.cohortId } });
        if (!cohort) return err(400, `Unknown cohortId '${body.cohortId}'`);
        try {
          const category = await prisma.category.create({
            data: {
              cohortId: body.cohortId,
              name: body.name,
              description: body.description ?? null,
            },
          });
          invalidateFieldRegistry();
          return json(category, { status: 201 });
        } catch (e) {
          return prismaErr(e);
        }
      },
    },

    "/categories/:id": {
      GET: async (req) => {
        const category = await prisma.category.findUnique({
          where: { id: req.params.id },
          include: { ruleItems: true },
        });
        if (!category) return err(404, "Category not found");
        return json(category);
      },
      PATCH: async (req) => {
        const body = await readJson<CategoryPatchBody>(req);
        if (!body) return err(400, "Body must be JSON");
        if (body.cohortId !== undefined) {
          const cohort = await prisma.cohort.findUnique({ where: { id: body.cohortId } });
          if (!cohort) return err(400, `Unknown cohortId '${body.cohortId}'`);
        }
        try {
          const category = await prisma.category.update({
            where: { id: req.params.id },
            data: {
              ...(body.cohortId !== undefined && { cohortId: body.cohortId }),
              ...(body.name !== undefined && { name: body.name }),
              ...(body.description !== undefined && { description: body.description }),
            },
          });
          invalidateFieldRegistry();
          return json(category);
        } catch (e) {
          return prismaErr(e);
        }
      },
      DELETE: async (req) => {
        try {
          await prisma.category.delete({ where: { id: req.params.id } });
          invalidateFieldRegistry();
          return new Response(null, { status: 204 });
        } catch (e) {
          return prismaErr(e);
        }
      },
    },

    // ============================================================
    // Rule items (nudges)
    // ============================================================
    "/rule-items": {
      GET: async (req) => {
        const params = new URL(req.url).searchParams;
        const categoryId = params.get("categoryId");
        const cohortId = params.get("cohortId");
        const items = await prisma.ruleItem.findMany({
          where: {
            ...(categoryId && { categoryId }),
            ...(cohortId && { category: { cohortId } }),
          },
          orderBy: [{ categoryId: "asc" }, { name: "asc" }],
        });
        return json(items);
      },
      POST: async (req) => {
        const body = await readJson<RuleItemCreateBody>(req);
        if (!body || !body.categoryId || !body.name) {
          return err(400, "Required fields: categoryId, name");
        }
        const category = await prisma.category.findUnique({ where: { id: body.categoryId } });
        if (!category) return err(400, `Unknown categoryId '${body.categoryId}'`);
        try {
          const item = await prisma.ruleItem.create({
            data: {
              categoryId: body.categoryId,
              name: body.name,
              description: body.description ?? null,
            },
          });
          // Adding a new rule item extends the legal value set of any field
          // sourced from this category / cohort — the registry must drop.
          invalidateFieldRegistry();
          return json(item, { status: 201 });
        } catch (e) {
          return prismaErr(e);
        }
      },
    },

    "/rule-items/:id": {
      GET: async (req) => {
        const item = await prisma.ruleItem.findUnique({ where: { id: req.params.id } });
        if (!item) return err(404, "Rule item not found");
        return json(item);
      },
      PATCH: async (req) => {
        const body = await readJson<RuleItemPatchBody>(req);
        if (!body) return err(400, "Body must be JSON");
        if (body.categoryId !== undefined) {
          const category = await prisma.category.findUnique({ where: { id: body.categoryId } });
          if (!category) return err(400, `Unknown categoryId '${body.categoryId}'`);
        }
        try {
          const item = await prisma.ruleItem.update({
            where: { id: req.params.id },
            data: {
              ...(body.categoryId !== undefined && { categoryId: body.categoryId }),
              ...(body.name !== undefined && { name: body.name }),
              ...(body.description !== undefined && { description: body.description }),
            },
          });
          invalidateFieldRegistry();
          return json(item);
        } catch (e) {
          return prismaErr(e);
        }
      },
      DELETE: async (req) => {
        try {
          await prisma.ruleItem.delete({ where: { id: req.params.id } });
          invalidateFieldRegistry();
          return new Response(null, { status: 204 });
        } catch (e) {
          return prismaErr(e);
        }
      },
    },

    // ============================================================
    // Rules
    // ============================================================
    "/rules": {
      GET: async () => {
        const rules = await prisma.rule.findMany({
          orderBy: [{ priority: "desc" }, { createdAt: "asc" }],
          include: { action: true, falseAction: true },
        });
        return json(rules);
      },
      POST: async (req) => {
        const body = await readJson<RuleCreateBody>(req);
        if (!body) return err(400, "Body must be JSON");
        if (!body.name || !body.actionId || body.expression === undefined) {
          return err(400, "Required fields: name, actionId, expression");
        }
        const badTrue = await ensureActionExists(body.actionId);
        if (badTrue) return badTrue;
        if (body.falseActionId != null) {
          const badFalse = await ensureActionExists(body.falseActionId);
          if (badFalse) return badFalse;
        }

        const bad = await validateOrFail(body.expression);
        if (bad) return bad;

        try {
          const rule = await prisma.rule.create({
            data: {
              name: body.name,
              description: body.description ?? null,
              actionId: body.actionId,
              falseActionId: body.falseActionId ?? null,
              expression: body.expression as never,
              priority: body.priority ?? 0,
              active: body.active ?? true,
            },
            include: { action: true, falseAction: true },
          });
          return json(rule, { status: 201 });
        } catch (e) {
          return prismaErr(e);
        }
      },
    },

    "/rules/:id": {
      GET: async (req) => {
        const rule = await prisma.rule.findUnique({
          where: { id: req.params.id },
          include: { action: true, falseAction: true },
        });
        if (!rule) return err(404, "Rule not found");
        return json(rule);
      },
      PATCH: async (req) => {
        const body = await readJson<RulePatchBody>(req);
        if (!body) return err(400, "Body must be JSON");

        if (body.expression !== undefined) {
          const bad = await validateOrFail(body.expression);
          if (bad) return bad;
        }
        if (body.actionId !== undefined) {
          const bad = await ensureActionExists(body.actionId);
          if (bad) return bad;
        }
        if (body.falseActionId !== undefined && body.falseActionId !== null) {
          const bad = await ensureActionExists(body.falseActionId);
          if (bad) return bad;
        }

        try {
          const rule = await prisma.rule.update({
            where: { id: req.params.id },
            data: {
              ...(body.name !== undefined && { name: body.name }),
              ...(body.description !== undefined && { description: body.description }),
              ...(body.actionId !== undefined && { actionId: body.actionId }),
              ...(body.falseActionId !== undefined && { falseActionId: body.falseActionId }),
              ...(body.expression !== undefined && { expression: body.expression as never }),
              ...(body.priority !== undefined && { priority: body.priority }),
              ...(body.active !== undefined && { active: body.active }),
            },
            include: { action: true, falseAction: true },
          });
          return json(rule);
        } catch (e) {
          return prismaErr(e);
        }
      },
      DELETE: async (req) => {
        try {
          await prisma.rule.delete({ where: { id: req.params.id } });
          return new Response(null, { status: 204 });
        } catch (e) {
          return prismaErr(e);
        }
      },
    },

    // ============================================================
    // Evaluate a single rule against a data payload
    // ============================================================
    "/evaluate/:id": {
      POST: async (req) => {
        const body = await readJson<{ data?: Record<string, unknown> }>(req);
        if (!body || typeof body.data !== "object" || body.data === null || Array.isArray(body.data)) {
          return err(400, "Body must be { data: { <field>: <value>, ... } }");
        }
        const outcome = await evaluateOne(req.params.id, body.data);
        switch (outcome.kind) {
          case "not_found":
            return err(404, "Rule not found");
          case "data_invalid":
            return err(400, "Data failed validation", { errors: outcome.errors });
          case "ok":
            return json({
              ruleId: outcome.ruleId,
              ruleName: outcome.ruleName,
              result: outcome.result,
              action: outcome.action,
            });
        }
      },
    },

    // ============================================================
    // Admin / liveness
    // ============================================================
    "/admin/invalidate-registry": {
      POST: () => {
        invalidateFieldRegistry();
        return json({ ok: true });
      },
    },

    "/health": () => json({ ok: true }),
};

/** Catch-all for unrouted paths. */
export function fetchFallback(): Response {
  return err(404, "Not found");
}

/** Last-resort error handler. Any thrown error from a route lands here. */
export function errorFallback(e: unknown): Response {
  console.error("[server error]", e);
  return err(500, "Internal server error");
}

/**
 * Boots the HTTP server. `port: 0` picks an ephemeral port (used by tests).
 * Tests should call `server.stop()` in their teardown.
 */
export function startServer(port: number = Number(process.env.PORT ?? 3000)) {
  return Bun.serve({
    port,
    routes: ROUTES,
    fetch: fetchFallback,
    error: errorFallback,
  });
}

if (import.meta.main) {
  const server = startServer();
  console.log(`Akagami rule engine listening on http://localhost:${server.port}`);
}
