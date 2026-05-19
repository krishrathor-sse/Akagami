import { PrismaClient, FieldDataType, FieldValueSource } from "@prisma/client";

const prisma = new PrismaClient();

// ---------- Domain taxonomy ----------

type NudgeSeed = { name: string; description?: string };
type CategorySeed = { name: string; description?: string; nudges: NudgeSeed[] };
type CohortSeed = { number: number; name: string; description?: string; categories: CategorySeed[] };

const COHORTS: CohortSeed[] = [
  {
    number: 1,
    name: "Objection Handling",
    categories: [
      {
        name: "Understanding the economics",
        nudges: [
          { name: "Zero-Investment math not landing", description: "Customer hasn't understood how he still has to pay even when the ad claims zero investment" },
          { name: "Payback timeline unclear", description: "Wants a specific year-count for cost recovery, not a vague range." },
          { name: "EMI vs current bill comparison", description: "Looking for an EMI that's at or below current electricity bill - wants cashflow-neutrality from day one." },
          { name: "FY-end settlement confusion", description: "Unsure about what happens to surplus units - whether they're paid for, adjusted, or lost." },
        ],
      },
      {
        name: "Pricing & Affordability",
        nudges: [
          { name: "Price gap vs local vendor", description: "Local vendor has quoted significantly less; gap needs to be explained, not matched." },
          { name: "Upfront funds not available", description: "Wants solar but can't put the full amount upfront - financing is a hard dependency." },
          { name: "Pure price haggle", description: "Customer is optimising on price alone; value-pitches aren't moving them." },
          { name: "Down payment is the friction", description: "Comfortable with EMI but the down payment ask itself is what's blocking the deal." },
          { name: "Subsidy timing & flow unclear", description: "Confused about when subsidy lands, how much, and how it gets credited." },
        ],
      },
      {
        name: "Financing & Loan",
        nudges: [
          { name: "Interest rate transparency", description: "Wants the actual rate spelled out - flat vs reducing, real percentage." },
          { name: "Tenure options not laid out", description: "Looking for 3 / 5 / 7 / 10-year EMI choices to see what fits their cashflow." },
          { name: "Documentation worry", description: "Concerned about ITR, GST or bank statements they may not have ready." },
          { name: "Informal / no-income-proof case", description: "Has undocumented or informal income - needs an alternate loan path to be possible." },
          { name: "Name / phase change uncertainty", description: "Bill or property in someone else's name - unsure whether correction is needed first." },
        ],
      },
      {
        name: "Trust & Credibility",
        nudges: [
          { name: "Wants neighbour / local reference", description: "Needs to see a real installation nearby before trusting - generic claims aren't enough." },
          { name: "Fraud anxiety", description: "Wary of being cheated - too many vendors in the market, doesn't know who to trust." },
          { name: "Warranty claim worry", description: "Has heard of claims being refused - wants to know what actually happens at claim time." },
          { name: "AMC / service plan unclear", description: "Wants clarity on who services post-installation, for how many years, and at what cost." },
        ],
      },
      {
        name: "Quality & Performance",
        nudges: [
          { name: "Panel grade & longevity", description: "Looking for validation on panel grade, technology and the 25-year claim." },
          { name: "Brand specifics asked", description: "Wants to know which exact panel and inverter brand - Premier, JSW, Sungrow, etc." },
          { name: "Generation guarantee asked", description: "Looking for a written commitment on units the plant will produce." },
          { name: "Weather durability concern", description: "Worried about hailstorms, extreme heat or heavy winds damaging the system." },
          { name: "Long-term service worry", description: "Concerned about service ownership and charges beyond the warranty period." },
        ],
      },
      {
        name: "Execution & Hassle",
        nudges: [
          { name: "Wants end-to-end handling", description: "Doesn't want to be involved in execution - looking for a turnkey experience." },
          { name: "Installation date not committed", description: "Wants a specific go-live date, not a vague window." },
          { name: "Govt portal / paperwork burden", description: "Doesn't want to deal with PM Surya Ghar portal or applications themselves." },
          { name: "Liaisoning scope unclear", description: "Wants to know who handles net meter, load change, electricity dept work." },
          { name: "Site readiness conflict", description: "House is under construction or repair — installation timing conflicts with site work." },
          { name: "Future flexibility concern", description: "Wants room for future shifting, floor addition or plant expansion." },
        ],
      },
      {
        name: "Design & Site",
        nudges: [
          { name: "Roof-space constraint", description: "Roof area or shadow is limiting the plant size that can be quoted." },
          { name: "RCC drilling concern", description: "RCC roof - worried about drilling, leakage and structural integrity." },
          { name: "Existing structure to dismantle", description: "Old shed, tank or other structure on roof needs removal before installation can start." },
        ],
      },
    ],
  },
  {
    number: 2,
    name: "Brand Affinity / Social Proof",
    categories: [
      {
        name: "Where the customer stands on SS",
        nudges: [
          { name: "Sold on SS", description: "Customer has openly indicated SS is their preferred choice; brand-work is largely done." },
          { name: "Open but unconvinced", description: "Heard the brand pitch, didn't reject it but hasn't committed either - sitting on the fence." },
          { name: "Brand-curious", description: "Asking questions about who SS is - 'kab se hai company?', 'kahan-kahan kaam hai?'" },
          { name: "Brand sceptical", description: "Pushing back - 'naam to suna nahi', 'Tata-Adani kyu nahi?'. Brand pitch hasn't landed." },
          { name: "Brand indifferent", description: "Doesn't care who installs - purely price / value driven; brand pitch won't move them." },
        ],
      },
      {
        name: "Proof point that may move the needle",
        nudges: [
          { name: "PM Surya Ghar ranking", description: "Government-backed ranking - strongest external trust anchor for fraud-anxious customers." },
          { name: "Neighbour / nearby installations", description: "Hyperlocal proof - customer has explicitly asked or hinted at wanting to see local references." },
          { name: "IIT founders / corporate backing", description: "Institutional credibility - works for customers who compare with Tata, Adani, Waree." },
          { name: "Installation count & scale", description: "Numbers anchor trust on 'too big to disappear' - useful when customer doubts company longevity." },
          { name: "Third-party reviews (Google / Justdial)", description: "Independent endorsement - useful when customer has done online research or mentions reviews." },
          { name: "Warranty enforcement track record", description: "Shows we honour what we promise - useful when customer has had past bad experience." },
          { name: "GoodZero service network in pin code", description: "Local service presence - useful when customer is worried about post-sale availability." },
          { name: "Customer testimonial videos / photos", description: "Faces and voices land harder than spec sheets - useful for emotional / story-led customers." },
          { name: "SS vs unbranded local vendor comparison", description: "Reframes the price gap as a risk-mitigation cost - useful when customer is torn on price." },
        ],
      },
    ],
  },
  {
    number: 3,
    name: "Metabolic Rate / Peak Re-engagement Window",
    categories: [
      {
        name: "How strong is customer's intent",
        nudges: [
          { name: "Immediate Buyer", description: "Hot lead - wants to install in days, paperwork-ready, asks about timeline upfront, asked about Financing options, payment terms etc" },
          { name: "Actively evaluating", description: "Genuinely interested, comparing options, asked questions on product, price, energy generation, local vendors, will likely decide soon" },
          { name: "Still Exploring", description: "Real interest but no urgency; sits in the still to be nurtured zone, Waiting on construction which is expected to finish in finite timelines, pace depends on the trigger event which shall happen within finite timeline" },
          { name: "Lesser Intent to go Solar", description: "Will buy, but timeline is post-festival or next-quarter; calendar-anchored response, travelling for weeks / months, he just wanted to understand about Solar" },
        ],
      },
      {
        name: "When the next nudge makes sense",
        nudges: [
          { name: "Re-engage after the closure of current personal financial obligation", description: "Customer is waiting to achieve some type of personal financial milestone, it can be closure of current personal loan, waiting to get some funds freed-up" },
          { name: "When subsidy clarity arrives", description: "Customer was waiting on subsidy news / govt update - re-engage when that drops." },
          { name: "Post-festival / post-Diwali / post-personal event", description: "Customer explicitly anchored their decision post festival / family function or event - re-engage right after." },
          { name: "On spouse / family / decision maker return", description: "Decision was blocked on a person being available - re-engage on the return date." },
          { name: "On site / construction readiness", description: "Construction or repair was the blocker - re-engage when site is ready." },
          { name: "Re-engage if there is any value prop / pricing change", description: "Customer rejected on price or value prop - re-engage when there is a discount, lower price point available or new value prop released." },
          { name: "On neighbour conversion", description: "Customer was waiting to see local social proof - re-engage when the neighbour plant gets installed, or customer engages with the neighbours" },
          { name: "No re-engagement signal", description: "Nothing concrete to re-engage on - better to release bandwidth than keep chasing." },
        ],
      },
    ],
  },
  {
    number: 4,
    name: "Customer Persona",
    categories: [
      {
        name: "Awareness about Solar / SS",
        nudges: [
          { name: "Quality Seeker", description: "Premium-minded buyer - prioritises quality, warranty and longevity over price." },
          { name: "Value Hunter", description: "Wants the best balance of price and quality; needs justification before paying more." },
          { name: "Explorer", description: "Curious - still figuring out the basics, no clear view yet on what are the nuances of getting solar, but want to make an informed decision" },
          { name: "Brand Conscious", description: "Prefers a known, established name over a local or unknown vendor. (Keeps mentioning TATA / Waree / Adani)" },
          { name: "Brand Agnostic", description: "Brand doesn't matter - picks on price and value alone (Keeps mentioning services provided by known / unknown local vendors)" },
          { name: "Technically Highly aware", description: "Asks deep technical questions; often comes in with research from Internet / Surroundings / Experience" },
          { name: "Risk-Averse Buyer", description: "Cautious by default - needs strong reassurance, references, written guarantees, longetivity commitments" },
        ],
      },
      {
        name: "Price sensitivity",
        nudges: [
          { name: "Financing Options Seeker", description: "Brings up EMI, loan or subsidy consistently in the conversation - leveraging financing options is on their mind." },
          { name: "Cost comparison Prone", description: "Actively comparing quotes from other vendors - price gap is the lens they're evaluating on." },
          { name: "ROI-Cautious", description: "Focused on payback period and ROI - wants to know when their money comes back." },
        ],
      },
      {
        name: "Decision Style Persona",
        nudges: [
          { name: "Decisive Closer", description: "Ready to commit if the pitch lands well; can be closed in the meeting itself." },
          { name: "Procrastinator", description: "Keeps deferring without a hard reason - 'sochke batate hain', 'Diwali ke baad'." },
          { name: "Methodical Comparer", description: "Will decide after evaluating 2-3 vendors side-by-side; data-driven, not emotional." },
          { name: "Consultative Decider", description: "Needs spouse, parent or family member in the loop before committing." },
        ],
      },
    ],
  },
];

// ---------- Actions ----------

const ACTIONS: { name: string; description?: string }[] = [
  { name: "Schedule EC visit", description: "Bring an existing customer / energy consultant to meet the prospect at their site." },
  { name: "Schedule site visit", description: "Send a technical team to assess roof, structure, and site readiness." },
  { name: "Pitch 100% financing", description: "Offer a financing plan that needs no down payment." },
  { name: "Bridge the price gap with the local vendor", description: "Justify the SS price premium against a local vendor's lower quote." },
  { name: "Pitch EMI ≤ current bill", description: "Position an EMI plan that is at or below the customer's current electricity bill." },
  { name: "Give more assurance on the brand", description: "Reinforce SS brand credentials and remove brand-related doubt." },
  { name: "Show customer testimonials who experienced the generation guarantee", description: "Share testimonials of customers who saw the guaranteed generation honoured." },
  { name: "Re-meeting with right DM", description: "Re-schedule the meeting when the actual decision maker is present." },
];

// ---------- Field repository ----------
// Operators are stored as JSON-Logic-compatible names where possible;
// `contains*` are custom operators we'll register in the evaluator.

type FieldSeed = {
  name: string;
  description: string;
  dataType: FieldDataType;
  allowedOperators: string[];
  valueSource: FieldValueSource;
  allowedValuesStatic?: string[];
  sourceCohortNumber?: number;
  sourceCategoryName?: string; // resolved against the cohort above
};

const FIELDS: FieldSeed[] = [
  {
    name: "objections",
    description: "Set of nudges raised by the customer (from Cohort 1 — Objection Handling).",
    dataType: FieldDataType.ENUM_SET,
    allowedOperators: ["contains", "not_contains", "contains_any", "contains_all"],
    valueSource: FieldValueSource.RULE_ITEMS,
    sourceCohortNumber: 1,
  },
  {
    name: "trust",
    description: "Overall trust temperature of the customer toward SS.",
    dataType: FieldDataType.ENUM,
    allowedOperators: ["==", "!=", "in", "not_in"],
    valueSource: FieldValueSource.STATIC,
    allowedValuesStatic: ["Cold", "Warm", "Hot"],
  },
  {
    name: "readiness",
    description: "How ready the customer is to act / close.",
    dataType: FieldDataType.ENUM,
    allowedOperators: ["==", "!=", "in", "not_in"],
    valueSource: FieldValueSource.STATIC,
    allowedValuesStatic: ["Cold", "Warm", "Hot"],
  },
  {
    name: "trust_label",
    description: "Where the customer currently stands on SS as a brand (Cohort 2).",
    dataType: FieldDataType.ENUM,
    allowedOperators: ["==", "!=", "in", "not_in"],
    valueSource: FieldValueSource.RULE_ITEMS,
    sourceCohortNumber: 2,
    sourceCategoryName: "Where the customer stands on SS",
  },
  {
    name: "meeting_category",
    description: "Classification of the most recent meeting outcome.",
    dataType: FieldDataType.ENUM,
    allowedOperators: ["==", "!=", "in", "not_in"],
    valueSource: FieldValueSource.STATIC,
    allowedValuesStatic: ["DM Not Present", "DM Present", "Rescheduled", "No Show"],
  },
];

// ---------- Seed runner ----------

async function main() {
  console.log("Seeding cohorts → categories → rule items…");
  for (const cohort of COHORTS) {
    const c = await prisma.cohort.upsert({
      where: { number: cohort.number },
      update: { name: cohort.name, description: cohort.description },
      create: { number: cohort.number, name: cohort.name, description: cohort.description },
    });

    for (const cat of cohort.categories) {
      const category = await prisma.category.upsert({
        where: { cohortId_name: { cohortId: c.id, name: cat.name } },
        update: { description: cat.description },
        create: { cohortId: c.id, name: cat.name, description: cat.description },
      });

      for (const n of cat.nudges) {
        await prisma.ruleItem.upsert({
          where: { categoryId_name: { categoryId: category.id, name: n.name } },
          update: { description: n.description },
          create: { categoryId: category.id, name: n.name, description: n.description },
        });
      }
    }
  }

  console.log("Seeding actions…");
  for (const a of ACTIONS) {
    await prisma.action.upsert({
      where: { name: a.name },
      update: { description: a.description },
      create: { name: a.name, description: a.description },
    });
  }

  console.log("Seeding field repository…");
  for (const f of FIELDS) {
    let sourceCohortId: string | null = null;
    let sourceCategoryId: string | null = null;

    if (f.valueSource === FieldValueSource.RULE_ITEMS && f.sourceCohortNumber != null) {
      const cohort = await prisma.cohort.findUnique({ where: { number: f.sourceCohortNumber } });
      if (!cohort) throw new Error(`Cohort ${f.sourceCohortNumber} not found for field ${f.name}`);
      sourceCohortId = cohort.id;

      if (f.sourceCategoryName) {
        const category = await prisma.category.findUnique({
          where: { cohortId_name: { cohortId: cohort.id, name: f.sourceCategoryName } },
        });
        if (!category) throw new Error(`Category '${f.sourceCategoryName}' not found in cohort ${f.sourceCohortNumber}`);
        sourceCategoryId = category.id;
      }
    }

    await prisma.field.upsert({
      where: { name: f.name },
      update: {
        description: f.description,
        dataType: f.dataType,
        allowedOperators: f.allowedOperators,
        valueSource: f.valueSource,
        allowedValuesStatic: f.allowedValuesStatic ?? [],
        sourceCohortId,
        sourceCategoryId,
      },
      create: {
        name: f.name,
        description: f.description,
        dataType: f.dataType,
        allowedOperators: f.allowedOperators,
        valueSource: f.valueSource,
        allowedValuesStatic: f.allowedValuesStatic ?? [],
        sourceCohortId,
        sourceCategoryId,
      },
    });
  }

  const counts = {
    cohorts: await prisma.cohort.count(),
    categories: await prisma.category.count(),
    ruleItems: await prisma.ruleItem.count(),
    fields: await prisma.field.count(),
    actions: await prisma.action.count(),
  };
  console.log("Seed complete:", counts);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
