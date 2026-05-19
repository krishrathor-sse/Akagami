import jsonLogic from "json-logic-js";
import type { Action, Rule } from "@prisma/client";
import { prisma } from "./db";

/**
 * The evaluator wraps json-logic-js with:
 *   - 5 custom operators that match the validator's vocabulary
 *     (not_in, contains, not_contains, contains_any, contains_all)
 *   - a process-local cache of active rules so warm /evaluate calls do 0 queries
 *
 * Built-in json-logic-js operators we rely on: and, or, !, ==, !=, in.
 */

type RuleWithActions = Rule & { action: Action; falseAction: Action | null };

let opsRegistered = false;
let cachedRules: RuleWithActions[] | null = null;

function registerOps(): void {
  if (opsRegistered) return;

  jsonLogic.add_operation("not_in", (needle: unknown, haystack: unknown) => {
    if (!Array.isArray(haystack)) return true;
    return !haystack.includes(needle);
  });

  jsonLogic.add_operation("contains", (set: unknown, value: unknown) => {
    if (!Array.isArray(set)) return false;
    return set.includes(value);
  });

  jsonLogic.add_operation("not_contains", (set: unknown, value: unknown) => {
    if (!Array.isArray(set)) return true;
    return !set.includes(value);
  });

  jsonLogic.add_operation("contains_any", (set: unknown, values: unknown) => {
    if (!Array.isArray(set) || !Array.isArray(values)) return false;
    return values.some((v) => set.includes(v));
  });

  jsonLogic.add_operation("contains_all", (set: unknown, values: unknown) => {
    if (!Array.isArray(set) || !Array.isArray(values)) return false;
    return values.every((v) => set.includes(v));
  });

  opsRegistered = true;
}

async function getActiveRules(): Promise<RuleWithActions[]> {
  if (cachedRules) return cachedRules;
  cachedRules = await prisma.rule.findMany({
    where: { active: true },
    include: { action: true, falseAction: true },
    orderBy: [{ priority: "desc" }, { createdAt: "asc" }],
  });
  return cachedRules;
}

export function invalidateRuleCache(): void {
  cachedRules = null;
}

export type EvaluationMatch = {
  ruleId: string;
  ruleName: string;
  /** Which side of the rule fired: "true" = expression matched, "false" = expression did not match and the rule had a falseAction. */
  branch: "true" | "false";
  actionId: string;
  actionName: string;
  priority: number;
};

export type EvaluationResult = {
  evaluated: number;
  matched: EvaluationMatch[];
};

/**
 * Runs every active rule against `data` and returns the matches.
 * - 0 DB calls on a warm cache, 1 call on cold cache.
 * - Matches are returned sorted by priority desc (then insertion order).
 */
export async function evaluate(data: Record<string, unknown>): Promise<EvaluationResult> {
  registerOps();
  const rules = await getActiveRules();
  const matched: EvaluationMatch[] = [];

  for (const rule of rules) {
    let result: unknown;
    try {
      result = jsonLogic.apply(rule.expression as never, data);
    } catch {
      // json-logic-js throws on a few malformed shapes — skip rather than fail the whole batch.
      continue;
    }
    if (result === true) {
      matched.push({
        ruleId: rule.id,
        ruleName: rule.name,
        branch: "true",
        actionId: rule.action.id,
        actionName: rule.action.name,
        priority: rule.priority,
      });
    } else if (result === false && rule.falseAction) {
      matched.push({
        ruleId: rule.id,
        ruleName: rule.name,
        branch: "false",
        actionId: rule.falseAction.id,
        actionName: rule.falseAction.name,
        priority: rule.priority,
      });
    }
  }

  return { evaluated: rules.length, matched };
}
