import { prisma } from "./db";
import { getFieldRegistry, invalidateFieldRegistry } from "./registry";
import { validateExpression } from "./validator";
import { evaluateOne } from "./evaluator";

type RuleCreateBody = {
  name: string;
  description?: string | null;
  actionId: string;
  /** Optional. Fires when expression evaluates to false. Set to null on PATCH to clear. */
  falseActionId?: string | null;
  expression: unknown;
  priority?: number;
  active?: boolean;
};

type RulePatchBody = Partial<RuleCreateBody>;

async function ensureActionExists(actionId: string): Promise<Response | null> {
  const action = await prisma.action.findUnique({ where: { id: actionId } });
  if (!action) return err(400, `Unknown actionId '${actionId}'`);
  return null;
}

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

async function validateOrFail(expression: unknown): Promise<Response | null> {
  const registry = await getFieldRegistry();
  const result = validateExpression(expression, registry);
  if (!result.ok) return err(400, "Expression failed validation", { errors: result.errors });
  return null;
}

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  routes: {
    // -------- Field repository (read-only here; admin would extend) --------
    "/fields": {
      GET: async () => {
        const fields = await prisma.field.findMany({ orderBy: { name: "asc" } });
        return json(fields);
      },
    },

    // -------- Actions (read-only) --------
    "/actions": {
      GET: async () => {
        const actions = await prisma.action.findMany({ orderBy: { name: "asc" } });
        return json(actions);
      },
    },

    // -------- Rules --------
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

        const rule = await prisma.rule.create({
          data: {
            name: body.name,
            description: body.description ?? null,
            actionId: body.actionId,
            falseActionId: body.falseActionId ?? null,
            expression: body.expression as any,
            priority: body.priority ?? 0,
            active: body.active ?? true,
          },
          include: { action: true, falseAction: true },
        });
        return json(rule, { status: 201 });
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
              ...(body.expression !== undefined && { expression: body.expression as any }),
              ...(body.priority !== undefined && { priority: body.priority }),
              ...(body.active !== undefined && { active: body.active }),
            },
            include: { action: true, falseAction: true },
          });
            return json(rule);
        } catch {
          return err(404, "Rule not found");
        }
      },
      DELETE: async (req) => {
        try {
          await prisma.rule.delete({ where: { id: req.params.id } });
          return new Response(null, { status: 204 });
        } catch {
          return err(404, "Rule not found");
        }
      },
    },

    // -------- Evaluate a single rule against a data payload --------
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

    // -------- Cache control (field repository only) --------
    "/admin/invalidate-registry": {
      POST: () => {
        invalidateFieldRegistry();
        return json({ ok: true });
      },
    },

    "/health": () => json({ ok: true }),
  },

  fetch() {
    return err(404, "Not found");
  },
});

console.log(`Akagami rule engine listening on http://localhost:${server.port}`);
