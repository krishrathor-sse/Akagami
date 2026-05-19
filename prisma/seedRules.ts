/**
 * Idempotent seed for the 8 sample rules from the sheet.
 *
 * Every expression goes through the validator before insert — so this script
 * doubles as an end-to-end smoke test that the field repository, registry,
 * and validator agree with the real-world rules.
 */
import { prisma } from "../src/db";
import { getFieldRegistry, invalidateFieldRegistry } from "../src/registry";
import { validateExpression } from "../src/validator";
import { SAMPLE_RULES } from "../src/sampleRules";

async function main() {
  invalidateFieldRegistry();
  const registry = await getFieldRegistry();
  const actions = await prisma.action.findMany();
  const actionByName = new Map(actions.map((a) => [a.name, a]));

  for (const r of SAMPLE_RULES) {
    const action = actionByName.get(r.actionName);
    if (!action) throw new Error(`Action not found: ${r.actionName}`);

    const result = validateExpression(r.expression, registry);
    if (!result.ok) {
      console.error(`Validation failed for '${r.name}':`, result.errors);
      throw new Error(`Validation failed for '${r.name}'`);
    }

    // Upsert by (actionId, name). There's no unique constraint on that pair,
    // so we look up first and update if present.
    const existing = await prisma.rule.findFirst({
      where: { actionId: action.id, name: r.name },
    });

    if (existing) {
      await prisma.rule.update({
        where: { id: existing.id },
        data: {
          expression: r.expression as any,
          priority: r.priority,
          active: true,
        },
      });
    } else {
      await prisma.rule.create({
        data: {
          name: r.name,
          actionId: action.id,
          expression: r.expression as any,
          priority: r.priority,
          active: true,
        },
      });
    }
    console.log(`✓ ${r.actionName} :: ${r.name}`);
  }

  const total = await prisma.rule.count();
  console.log(`Seeded ${SAMPLE_RULES.length} sample rules. Rule table total: ${total}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
