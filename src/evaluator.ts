import jsonLogic from "json-logic-js";
import { FieldDataType, type Action, type Rule } from "@prisma/client";
import { prisma } from "./db";
import { getFieldRegistry, type FieldDef, type FieldRegistry } from "./registry";

/**
 * The evaluator wraps json-logic-js with:
 *   - 5 custom operators that match the validator's vocabulary
 *     (not_in, contains, not_contains, contains_any, contains_all)
 *   - data-shape validation against the field repository, so an evaluation
 *     never silently misbehaves because the caller sent bad data
 *
 * Built-in json-logic-js operators we rely on: and, or, !, ==, !=, in.
 */

type RuleWithActions = Rule & { action: Action; falseAction: Action | null };

let opsRegistered = false;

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

// ---------- helpers ----------

/** Walks a JSON Logic expression and collects every field name referenced by {"var": "<name>"}. */
function collectFieldRefs(expr: unknown, out: Set<string> = new Set()): Set<string> {
  if (expr === null || expr === undefined) return out;
  if (Array.isArray(expr)) {
    for (const e of expr) collectFieldRefs(e, out);
    return out;
  }
  if (typeof expr !== "object") return out;
  for (const [key, value] of Object.entries(expr as Record<string, unknown>)) {
    if (key === "var" && typeof value === "string") {
      out.add(value);
    } else {
      collectFieldRefs(value, out);
    }
  }
  return out;
}

export type DataValidationError = { path: string; message: string };

/**
 * Checks every field the expression depends on against the data the caller
 * sent. Each error pinpoints exactly which field / element is at fault so
 * the caller can fix the payload without guessing.
 */
function validateData(
  data: Record<string, unknown>,
  referencedFields: Set<string>,
  registry: FieldRegistry,
): DataValidationError[] {
  const errors: DataValidationError[] = [];

  for (const name of referencedFields) {
    const field = registry.get(name);
    if (!field) {
      // A rule that survived authoring shouldn't reference unknown fields,
      // but if the field repository changed under us, surface it.
      errors.push({ path: `data.${name}`, message: `Field '${name}' no longer exists in the field repository` });
      continue;
    }

    const value = data[name];
    if (value === undefined || value === null) {
      errors.push({ path: `data.${name}`, message: `Missing required field '${name}'` });
      continue;
    }

    validateFieldValue(name, value, field, errors);
  }

  return errors;
}

function validateFieldValue(name: string, value: unknown, field: FieldDef, errors: DataValidationError[]): void {
  switch (field.dataType) {
    case FieldDataType.STRING:
    case FieldDataType.ENUM: {
      if (typeof value !== "string") {
        errors.push({ path: `data.${name}`, message: `Field '${name}' expects a string, got ${jsType(value)}` });
        return;
      }
      if (field.allowedValues && !field.allowedValues.has(value)) {
        errors.push({ path: `data.${name}`, message: `Value '${value}' is not a legal value for field '${name}'` });
      }
      return;
    }
    case FieldDataType.NUMBER:
      if (typeof value !== "number") {
        errors.push({ path: `data.${name}`, message: `Field '${name}' expects a number, got ${jsType(value)}` });
      }
      return;
    case FieldDataType.BOOLEAN:
      if (typeof value !== "boolean") {
        errors.push({ path: `data.${name}`, message: `Field '${name}' expects a boolean, got ${jsType(value)}` });
      }
      return;
    case FieldDataType.ENUM_SET: {
      if (!Array.isArray(value)) {
        errors.push({ path: `data.${name}`, message: `Field '${name}' expects an array of strings, got ${jsType(value)}` });
        return;
      }
      value.forEach((v, i) => {
        const path = `data.${name}[${i}]`;
        if (typeof v !== "string") {
          errors.push({ path, message: `Field '${name}' expects an array of strings, got ${jsType(v)} at index ${i}` });
          return;
        }
        if (field.allowedValues && !field.allowedValues.has(v)) {
          errors.push({ path, message: `Value '${v}' is not a legal value for field '${name}'` });
        }
      });
      return;
    }
  }
}

function jsType(x: unknown): string {
  if (x === null) return "null";
  if (Array.isArray(x)) return "array";
  return typeof x;
}

// ---------- public surface ----------

export type EmittedAction = { id: string; name: string; branch: "true" | "false" };

export type EvaluateOutcome =
  | { kind: "not_found" }
  | { kind: "data_invalid"; errors: DataValidationError[] }
  | {
      kind: "ok";
      ruleId: string;
      ruleName: string;
      result: boolean;
      action: EmittedAction | null;
    };

/**
 * Loads the rule by id, validates the caller's data against the fields its
 * expression depends on, and evaluates the expression. Returns:
 *
 *   { kind: "not_found" }     — no such rule
 *   { kind: "data_invalid", errors } — data doesn't match the field repository
 *   { kind: "ok", result, action }   — `result` is the raw boolean; `action`
 *                                      is the action that fires (true-branch,
 *                                      false-branch, or null if no action is
 *                                      configured for the side that fired).
 */
export async function evaluateOne(
  ruleId: string,
  data: Record<string, unknown>,
): Promise<EvaluateOutcome> {
  registerOps();

  const rule = (await prisma.rule.findUnique({
    where: { id: ruleId },
    include: { action: true, falseAction: true },
  })) as RuleWithActions | null;

  if (!rule) return { kind: "not_found" };

  const registry = await getFieldRegistry();
  const refs = collectFieldRefs(rule.expression);
  const errors = validateData(data, refs, registry);
  if (errors.length > 0) return { kind: "data_invalid", errors };

  let result: boolean;
  try {
    result = jsonLogic.apply(rule.expression as never, data) === true;
  } catch {
    result = false;
  }

  let action: EmittedAction | null = null;
  if (result) {
    action = { id: rule.action.id, name: rule.action.name, branch: "true" };
  } else if (rule.falseAction) {
    action = { id: rule.falseAction.id, name: rule.falseAction.name, branch: "false" };
  }

  return {
    kind: "ok",
    ruleId: rule.id,
    ruleName: rule.name,
    result,
    action,
  };
}
