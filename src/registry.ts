import { FieldDataType, FieldValueSource } from "@prisma/client";
import { prisma } from "./db";

export type FieldDef = {
  name: string;
  description: string | null;
  dataType: FieldDataType;
  allowedOperators: Set<string>;
  /** null when the field is not value-enumerated (NUMBER / BOOLEAN / open STRING). */
  allowedValues: Set<string> | null;
};

export type FieldRegistry = ReadonlyMap<string, FieldDef>;

let cache: { registry: FieldRegistry; loadedAt: number } | null = null;

/**
 * Builds the registry with exactly TWO Prisma queries (fields + rule-items+category).
 * The AST walker that uses this registry performs zero DB I/O.
 */
async function load(): Promise<FieldRegistry> {
  const [fields, ruleItems] = await Promise.all([
    prisma.field.findMany(),
    prisma.ruleItem.findMany({
      select: { name: true, categoryId: true, category: { select: { cohortId: true } } },
    }),
  ]);

  const map = new Map<string, FieldDef>();
  for (const f of fields) {
    let allowedValues: Set<string> | null = null;

    if (f.valueSource === FieldValueSource.STATIC) {
      allowedValues = new Set(f.allowedValuesStatic);
    } else if (f.valueSource === FieldValueSource.RULE_ITEMS) {
      const filtered = ruleItems.filter((ri) => {
        if (f.sourceCategoryId) return ri.categoryId === f.sourceCategoryId;
        if (f.sourceCohortId) return ri.category.cohortId === f.sourceCohortId;
        return true;
      });
      allowedValues = new Set(filtered.map((ri) => ri.name));
    }

    map.set(f.name, {
      name: f.name,
      description: f.description,
      dataType: f.dataType,
      allowedOperators: new Set(f.allowedOperators),
      allowedValues,
    });
  }
  return map;
}

/**
 * Returns a cached registry. Cache is process-local; invalidate on any
 * Field / RuleItem / Category / Cohort mutation.
 */
export async function getFieldRegistry(): Promise<FieldRegistry> {
  if (cache) return cache.registry;
  const registry = await load();
  cache = { registry, loadedAt: Date.now() };
  return registry;
}

export function invalidateFieldRegistry(): void {
  cache = null;
}
