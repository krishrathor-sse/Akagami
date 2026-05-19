/**
 * The 8 sample rules from the sheet, transcribed into JSON Logic.
 *
 * Note: the sheet uses some short labels (e.g. "Wants neighbour reference")
 * that don't exactly match the seeded rule-item names. The canonical
 * rule-item names from `seed.ts` are used here so the validator passes
 * cleanly. Where I made a non-trivial interpretation of the English the
 * choice is called out in a comment.
 */
export type SampleRule = {
  name: string;
  actionName: string;
  expression: unknown;
  priority: number;
};

export const SAMPLE_RULES: SampleRule[] = [
  {
    // ((objections contains "Wants neighbour / local reference"
    //   OR (objections contains "Warranty claim worry" AND trust in {Cold, Warm}))
    //  AND readiness in {Hot, Warm})
    name: "EC visit on neighbour-ref or warranty doubt + warm/hot readiness",
    actionName: "Schedule EC visit",
    priority: 10,
    expression: {
      and: [
        {
          or: [
            { contains: [{ var: "objections" }, "Wants neighbour / local reference"] },
            {
              and: [
                { contains: [{ var: "objections" }, "Warranty claim worry"] },
                { in: [{ var: "trust" }, ["Cold", "Warm"]] },
              ],
            },
          ],
        },
        { in: [{ var: "readiness" }, ["Hot", "Warm"]] },
      ],
    },
  },
  {
    name: "Site visit on roof / drilling / readiness concerns + warm/hot readiness",
    actionName: "Schedule site visit",
    priority: 10,
    expression: {
      and: [
        {
          contains_any: [
            { var: "objections" },
            ["Roof-space constraint", "RCC drilling concern", "Site readiness conflict"],
          ],
        },
        { in: [{ var: "readiness" }, ["Hot", "Warm"]] },
      ],
    },
  },
  {
    name: "Pitch 100% financing when down-payment or upfront-funds blocking",
    actionName: "Pitch 100% financing",
    priority: 10,
    expression: {
      and: [
        {
          contains_any: [
            { var: "objections" },
            ["Down payment is the friction", "Upfront funds not available"],
          ],
        },
        { in: [{ var: "readiness" }, ["Hot", "Warm"]] },
      ],
    },
  },
  {
    name: "Bridge price gap when local-vendor objection + warm/hot trust",
    actionName: "Bridge the price gap with the local vendor",
    priority: 10,
    expression: {
      and: [
        { contains: [{ var: "objections" }, "Price gap vs local vendor"] },
        { in: [{ var: "trust" }, ["Hot", "Warm"]] },
      ],
    },
  },
  {
    name: "EMI ≤ bill when EMI-vs-bill objection + warm/hot readiness",
    actionName: "Pitch EMI ≤ current bill",
    priority: 10,
    expression: {
      and: [
        { contains: [{ var: "objections" }, "EMI vs current bill comparison"] },
        { in: [{ var: "readiness" }, ["Hot", "Warm"]] },
      ],
    },
  },
  {
    // (trust = Cold AND objections contains_any {Brand specifics asked, Fraud anxiety})
    //   OR trust_label in {Brand sceptical, Brand-curious}
    name: "Brand assurance when cold trust + brand objections, or sceptical/curious label",
    actionName: "Give more assurance on the brand",
    priority: 10,
    expression: {
      or: [
        {
          and: [
            { "==": [{ var: "trust" }, "Cold"] },
            { contains_any: [{ var: "objections" }, ["Brand specifics asked", "Fraud anxiety"]] },
          ],
        },
        { in: [{ var: "trust_label" }, ["Brand sceptical", "Brand-curious"]] },
      ],
    },
  },
  {
    // "(any readiness)" — no readiness gate.
    name: "Generation-guarantee testimonials when objection raised",
    actionName: "Show customer testimonials who experienced the generation guarantee",
    priority: 10,
    expression: { contains: [{ var: "objections" }, "Generation guarantee asked"] },
  },
  {
    name: "Re-meet with right DM when previous meeting lacked DM",
    actionName: "Re-meeting with right DM",
    priority: 10,
    expression: { "==": [{ var: "meeting_category" }, "DM Not Present"] },
  },
];
