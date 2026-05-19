import { FieldDataType } from "@prisma/client";
import type { FieldRegistry, FieldDef } from "./registry";

export type ValidationError = { path: string; message: string };
export type ValidationResult = { ok: true } | { ok: false; errors: ValidationError[] };

/**
 * Operator catalog. Each operator declares the shape of its operands and the
 * walker uses this to dispatch validation. Keep this list closed — only ops
 * here can be used in expressions.
 */
type OpKind = "boolean_n" | "boolean_1" | "compare" | "in" | "set_scalar" | "set_list";
const OPERATORS: Record<string, OpKind> = {
  and: "boolean_n",
  or: "boolean_n",
  "!": "boolean_1",

  "==": "compare",
  "!=": "compare",

  in: "in",
  not_in: "in",

  contains: "set_scalar",
  not_contains: "set_scalar",
  contains_any: "set_list",
  contains_all: "set_list",
};

function isPlainObject(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function isVarNode(x: unknown): x is { var: string } {
  return isPlainObject(x) && "var" in x && Object.keys(x).length === 1 && typeof (x as any).var === "string";
}

function nodeOp(x: unknown): string | null {
  if (!isPlainObject(x)) return null;
  const keys = Object.keys(x);
  if (keys.length !== 1) return null;
  return keys[0];
}

export function validateExpression(expr: unknown, registry: FieldRegistry): ValidationResult {
  const errors: ValidationError[] = [];
  walk(expr, "$", registry, errors);
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

function walk(node: unknown, path: string, reg: FieldRegistry, errs: ValidationError[]): void {
  // Top-level expression must be an operator node — bare literals or bare vars are
  // never valid as a rule.
  if (!isPlainObject(node)) {
    errs.push({ path, message: `Expected operator object, got ${jsType(node)}` });
    return;
  }
  const op = nodeOp(node);
  if (!op) {
    errs.push({ path, message: "Operator object must have exactly one key" });
    return;
  }
  const kind = OPERATORS[op];
  if (!kind) {
    errs.push({ path, message: `Unsupported operator '${op}'` });
    return;
  }

  const args = (node as Record<string, unknown>)[op];

  switch (kind) {
    case "boolean_n":
      validateBooleanN(op, args, path, reg, errs);
      return;
    case "boolean_1":
      walk(args, `${path}.${op}`, reg, errs);
      return;
    case "compare":
      validateCompare(op, args, path, reg, errs);
      return;
    case "in":
      validateIn(op, args, path, reg, errs);
      return;
    case "set_scalar":
      validateSetScalar(op, args, path, reg, errs);
      return;
    case "set_list":
      validateSetList(op, args, path, reg, errs);
      return;
  }
}

function validateBooleanN(op: string, args: unknown, path: string, reg: FieldRegistry, errs: ValidationError[]): void {
  if (!Array.isArray(args)) {
    errs.push({ path: `${path}.${op}`, message: `'${op}' expects an array of sub-expressions` });
    return;
  }
  if (args.length < 2) {
    errs.push({ path: `${path}.${op}`, message: `'${op}' needs at least 2 operands` });
  }
  args.forEach((child, i) => walk(child, `${path}.${op}[${i}]`, reg, errs));
}

function validateCompare(op: string, args: unknown, path: string, reg: FieldRegistry, errs: ValidationError[]): void {
  const here = `${path}.${op}`;
  if (!Array.isArray(args) || args.length !== 2) {
    errs.push({ path: here, message: `'${op}' expects [field, value]` });
    return;
  }
  // exactly one side must be a {var: ...}
  const [a, b] = args;
  const varOnLeft = isVarNode(a);
  const varOnRight = isVarNode(b);
  if (varOnLeft === varOnRight) {
    errs.push({ path: here, message: `'${op}' requires exactly one side to be {"var": "<field>"}` });
    return;
  }
  const fieldName = (varOnLeft ? a : b).var;
  const literal = varOnLeft ? b : a;

  const field = lookupField(fieldName, here, reg, errs);
  if (!field) return;

  if (field.dataType === FieldDataType.ENUM_SET) {
    errs.push({ path: here, message: `Field '${fieldName}' is a set — use 'contains' instead of '${op}'` });
    return;
  }
  if (!field.allowedOperators.has(op)) {
    errs.push({ path: here, message: `Operator '${op}' is not allowed for field '${fieldName}'` });
    return;
  }
  checkLiteralAgainstField(literal, field, here, errs);
}

function validateIn(op: string, args: unknown, path: string, reg: FieldRegistry, errs: ValidationError[]): void {
  const here = `${path}.${op}`;
  if (!Array.isArray(args) || args.length !== 2) {
    errs.push({ path: here, message: `'${op}' expects [{"var":"<field>"}, [values...]]` });
    return;
  }
  const [a, b] = args;
  if (!isVarNode(a)) {
    errs.push({ path: here, message: `'${op}' expects first operand to be {"var":"<field>"}` });
    return;
  }
  if (!Array.isArray(b)) {
    errs.push({ path: here, message: `'${op}' expects second operand to be a list of literals` });
    return;
  }
  const field = lookupField(a.var, here, reg, errs);
  if (!field) return;
  if (field.dataType === FieldDataType.ENUM_SET) {
    errs.push({ path: here, message: `Field '${a.var}' is a set — use 'contains_any' instead of '${op}'` });
    return;
  }
  if (!field.allowedOperators.has(op)) {
    errs.push({ path: here, message: `Operator '${op}' is not allowed for field '${a.var}'` });
    return;
  }
  if (b.length === 0) {
    errs.push({ path: here, message: `'${op}' list cannot be empty` });
  }
  b.forEach((v, i) => checkLiteralAgainstField(v, field, `${here}[1][${i}]`, errs));
}

function validateSetScalar(op: string, args: unknown, path: string, reg: FieldRegistry, errs: ValidationError[]): void {
  const here = `${path}.${op}`;
  if (!Array.isArray(args) || args.length !== 2) {
    errs.push({ path: here, message: `'${op}' expects [{"var":"<set-field>"}, "value"]` });
    return;
  }
  const [a, b] = args;
  if (!isVarNode(a)) {
    errs.push({ path: here, message: `'${op}' expects first operand to be {"var":"<set-field>"}` });
    return;
  }
  const field = lookupField(a.var, here, reg, errs);
  if (!field) return;
  if (field.dataType !== FieldDataType.ENUM_SET) {
    errs.push({ path: here, message: `Field '${a.var}' is not a set — '${op}' only applies to ENUM_SET fields` });
    return;
  }
  if (!field.allowedOperators.has(op)) {
    errs.push({ path: here, message: `Operator '${op}' is not allowed for field '${a.var}'` });
    return;
  }
  checkLiteralAgainstField(b, field, `${here}[1]`, errs);
}

function validateSetList(op: string, args: unknown, path: string, reg: FieldRegistry, errs: ValidationError[]): void {
  const here = `${path}.${op}`;
  if (!Array.isArray(args) || args.length !== 2) {
    errs.push({ path: here, message: `'${op}' expects [{"var":"<set-field>"}, [values...]]` });
    return;
  }
  const [a, b] = args;
  if (!isVarNode(a)) {
    errs.push({ path: here, message: `'${op}' expects first operand to be {"var":"<set-field>"}` });
    return;
  }
  if (!Array.isArray(b)) {
    errs.push({ path: here, message: `'${op}' expects second operand to be a list of literals` });
    return;
  }
  const field = lookupField(a.var, here, reg, errs);
  if (!field) return;
  if (field.dataType !== FieldDataType.ENUM_SET) {
    errs.push({ path: here, message: `Field '${a.var}' is not a set — '${op}' only applies to ENUM_SET fields` });
    return;
  }
  if (!field.allowedOperators.has(op)) {
    errs.push({ path: here, message: `Operator '${op}' is not allowed for field '${a.var}'` });
    return;
  }
  if (b.length === 0) {
    errs.push({ path: here, message: `'${op}' list cannot be empty` });
  }
  b.forEach((v, i) => checkLiteralAgainstField(v, field, `${here}[1][${i}]`, errs));
}

function lookupField(name: string, path: string, reg: FieldRegistry, errs: ValidationError[]): FieldDef | null {
  const field = reg.get(name);
  if (!field) {
    errs.push({ path, message: `Unknown field '${name}'` });
    return null;
  }
  return field;
}

function checkLiteralAgainstField(value: unknown, field: FieldDef, path: string, errs: ValidationError[]): void {
  // type check
  switch (field.dataType) {
    case FieldDataType.STRING:
    case FieldDataType.ENUM:
    case FieldDataType.ENUM_SET:
      if (typeof value !== "string") {
        errs.push({ path, message: `Field '${field.name}' expects a string literal, got ${jsType(value)}` });
        return;
      }
      break;
    case FieldDataType.NUMBER:
      if (typeof value !== "number") {
        errs.push({ path, message: `Field '${field.name}' expects a number literal, got ${jsType(value)}` });
        return;
      }
      break;
    case FieldDataType.BOOLEAN:
      if (typeof value !== "boolean") {
        errs.push({ path, message: `Field '${field.name}' expects a boolean literal, got ${jsType(value)}` });
        return;
      }
      break;
  }
  // enumeration check (skipped when the field has no enumerable value-set)
  if (field.allowedValues && typeof value === "string" && !field.allowedValues.has(value)) {
    errs.push({ path, message: `Value '${value}' is not a legal value for field '${field.name}'` });
  }
}

function jsType(x: unknown): string {
  if (x === null) return "null";
  if (Array.isArray(x)) return "array";
  return typeof x;
}
