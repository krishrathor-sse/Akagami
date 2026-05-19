# Akagami Rule Engine — Integration Contract

This document is the source of truth for any backend system integrating with
the Akagami rule engine. It covers what the engine does, every endpoint it
exposes, the expression vocabulary used to author rules, and how to call
evaluation at runtime.

If something here disagrees with the running service, the running service
wins — `GET /fields` and `GET /actions` are always the authoritative live
view of what's installable.

---

## 1. What the engine does

Given:

- a **field repository** describing the variables your rules can reference
  (e.g. `trust`, `objections`, `meeting_category`), each with a data type,
  the set of operators allowed on it, and the set of legal values it can
  take;
- a set of **actions** — the fixed catalog of outputs a rule can emit
  (e.g. `Schedule EC visit`, `Pitch 100% financing`);
- a set of **rules** — JSON-Logic expressions, each mapped to one action,
  authored by humans and validated against the field repository at write
  time;

the engine evaluates a payload of data against every active rule and
returns the list of actions that fire, sorted by priority.

Backend systems integrate in one or both of two roles:

| Role           | What you do                                                 |
| -------------- | ----------------------------------------------------------- |
| **Author**     | Create / update / disable rules via the `/rules` endpoints. |
| **Caller**     | At runtime, send a data payload to `/evaluate` and act on the returned actions. |

---

## 2. Base URL & auth

- Local dev: `http://localhost:3000`
- Production: TBD by the platform team.
- Auth: **not yet implemented.** Callers in production will need to send
  whatever auth header is decided; this doc will be updated.
- Content type: every request / response body is `application/json` unless
  the response is `204 No Content`.

---

## 3. Core concepts

### Field

A variable that may appear in an expression. Each field declares:

| Property              | Meaning                                                                              |
| --------------------- | ------------------------------------------------------------------------------------ |
| `name`                | The string used in `{"var": "<name>"}`. Globally unique.                             |
| `dataType`            | `STRING` \| `NUMBER` \| `BOOLEAN` \| `ENUM` \| `ENUM_SET`                            |
| `allowedOperators`    | The operators that may be applied to this field. Anything else is a validation error.|
| `valueSource`         | `STATIC` (legal values are listed inline) or `RULE_ITEMS` (drawn from the taxonomy). |
| `allowedValuesStatic` | Used when `valueSource = STATIC`.                                                    |
| `sourceCohortId` / `sourceCategoryId` | Used when `valueSource = RULE_ITEMS` to narrow which rule items are legal. |

The set of legal values for a field is materialised by the engine at
expression-validation time. Callers and authors do **not** need to compute
this themselves — they just need to send valid expressions and valid data.

### Action

A fixed-name output. A rule emits at most one action **per evaluation**,
chosen by which side of the rule's expression fires (see below). The list
of actions is managed in the database; new actions are added by the
engine team, not by rule authors.

### Rule

A row in the `Rule` table containing:

```jsonc
{
  "id": "uuid",
  "name": "human-readable label",
  "description": "optional",
  "actionId": "uuid (FK to Action) — fires when expression evaluates to true (required)",
  "falseActionId": "uuid (FK to Action) — fires when expression evaluates to false (optional, may be null)",
  "expression": { /* JSON Logic — see §6 */ },
  "priority": 10,        // higher fires first in the matched[] response
  "active": true,        // inactive rules are skipped at /evaluate
  "createdAt": "2026-05-18T16:34:00.000Z",
  "updatedAt": "2026-05-18T16:34:00.000Z"
}
```

A rule has up to two outcomes per evaluation:

| Expression evaluates to | `falseActionId` set? | What fires                                |
| ----------------------- | -------------------- | ----------------------------------------- |
| `true`                  | (any)                | The action referenced by `actionId`.      |
| `false`                 | yes                  | The action referenced by `falseActionId`. |
| `false`                 | no                   | Nothing — the rule is silent.             |
| Errored                 | (any)                | Nothing — the rule is skipped.            |

`actionId` is always required. `falseActionId` is optional and may be left
unset, set to a different action, or set to the same action as the true
branch (rare, but valid).

### Evaluation

`POST /evaluate` runs every active rule against your data and returns each
rule that evaluated to `true`. Rules that error during evaluation (e.g.
because your data is malformed) are silently skipped — they do not abort
the batch.

---

## 4. Endpoints

### 4.1 `GET /fields`

Returns the full field repository. Call this to discover what variables
your data payload may include and what their legal values are.

**Response 200**

```json
[
  {
    "id": "...",
    "name": "trust",
    "description": "Overall trust temperature of the customer toward SS.",
    "dataType": "ENUM",
    "allowedOperators": ["==", "!=", "in", "not_in"],
    "valueSource": "STATIC",
    "allowedValuesStatic": ["Cold", "Warm", "Hot"],
    "sourceCohortId": null,
    "sourceCategoryId": null,
    "createdAt": "...",
    "updatedAt": "..."
  }
]
```

For fields with `valueSource: "RULE_ITEMS"`, the live list of legal values
is the names of rule items in the referenced cohort / category. Authors
should fetch those separately (see §4.5 below) or trust the validator to
reject illegal values at rule-write time.

### 4.2 `GET /actions`

Returns the catalog of action tags. A rule's `actionId` must be one of
these.

**Response 200**

```json
[
  { "id": "...", "name": "Schedule EC visit", "description": "...", "createdAt": "...", "updatedAt": "..." }
]
```

### 4.3 `GET /rules`

Lists all rules, sorted by priority desc then `createdAt` asc.

**Response 200** — array of rule objects, each with `action` joined in:

```json
[
  {
    "id": "...",
    "name": "...",
    "description": null,
    "actionId": "...",
    "expression": { "and": [ ... ] },
    "priority": 10,
    "active": true,
    "action": { "id": "...", "name": "Schedule EC visit", "description": "..." },
    "createdAt": "...",
    "updatedAt": "..."
  }
]
```

### 4.4 `GET /rules/:id`

Returns a single rule (same shape as the array element above) or `404`.

### 4.5 `POST /rules`

Creates a rule. The expression is validated against the field repository
**before** insert; if validation fails the rule is not created and a 400
is returned with per-error paths.

**Request body**

| Field           | Type              | Required | Default     | Notes                                                   |
| --------------- | ----------------- | :------: | ----------- | ------------------------------------------------------- |
| `name`          | string            | ✓        |             | Free-form, human-readable.                              |
| `description`   | string \| null    |          | `null`      |                                                         |
| `actionId`      | uuid              | ✓        |             | Must exist in `GET /actions`. Fires when expr is true.  |
| `falseActionId` | uuid \| null      |          | `null`      | Must exist if non-null. Fires when expr is false.       |
| `expression`    | JSON Logic object | ✓        |             | See §6.                                                 |
| `priority`      | integer           |          | `0`         | Higher = earlier in matched[].                          |
| `active`        | boolean           |          | `true`      |                                                         |

**Response 201** — the created rule (same shape as `GET /rules/:id`,
including the `falseAction` join when set).

**Response 400 — validation failed**

```json
{
  "error": "Expression failed validation",
  "errors": [
    { "path": "$.and[1].in[1][0]", "message": "Value 'Hottt' is not a legal value for field 'readiness'" }
  ]
}
```

**Response 400 — bad action**

```json
{ "error": "Unknown actionId '00000000-0000-0000-0000-000000000000'" }
```

### 4.6 `PATCH /rules/:id`

Partial update. Any subset of `{ name, description, actionId,
falseActionId, expression, priority, active }` may be provided.

- If `expression` is supplied it is re-validated.
- If `actionId` is supplied it is checked to exist.
- `falseActionId` may be supplied as a uuid (assign / replace) or as
  `null` (clear the false-branch).

**Response 200** — the updated rule. **400** on validation failure. **404**
if the rule doesn't exist.

### 4.7 `DELETE /rules/:id`

Deletes the rule. **Response 204** on success, **404** if not found.

### 4.8 `POST /evaluate`

The main runtime endpoint. Send a payload of field values, receive the
list of matched rules and their action tags.

**Request body**

```json
{
  "data": {
    "objections": ["Price gap vs local vendor", "Down payment is the friction"],
    "trust": "Cold",
    "readiness": "Hot",
    "trust_label": "Brand sceptical",
    "meeting_category": "DM Present"
  }
}
```

Field-by-field semantics:

- `ENUM` fields expect a single string (`trust: "Cold"`).
- `ENUM_SET` fields expect an array of strings (`objections: [...]`).
- Missing fields are treated as `null`. Rules that reference them will
  evaluate to `false` rather than error.
- Extra fields that aren't in the repository are ignored.

**The caller does NOT have to validate the payload against the repository
before sending.** The evaluator is tolerant: bad values just cause rules
to not match, they don't return errors. If you want strict input
validation, do it client-side using `GET /fields`.

**Response 200**

```json
{
  "evaluated": 8,
  "matched": [
    {
      "ruleId": "...",
      "ruleName": "Pitch 100% financing when down-payment or upfront-funds blocking",
      "branch": "true",
      "actionId": "...",
      "actionName": "Pitch 100% financing",
      "priority": 10
    },
    {
      "ruleId": "...",
      "ruleName": "Some rule with a false-branch action",
      "branch": "false",
      "actionId": "...",
      "actionName": "Park for nurture",
      "priority": 0
    }
  ]
}
```

- `evaluated` — count of active rules that were checked.
- `matched` — rules that produced an action, **sorted by priority desc**
  (ties broken by `createdAt` asc).
- `branch` — `"true"` if the expression evaluated to true (`actionId`
  fired), `"false"` if the expression evaluated to false **and** the
  rule had a `falseActionId` set (`falseActionId` fired). Use this to
  tell callers which side of the rule produced the action.
- Rules whose expression evaluated to `false` with no `falseActionId`
  set do **not** appear in `matched[]`.
- Empty `matched: []` is a normal outcome and does not indicate an error.

**Response 400 — bad body**

```json
{ "error": "Body must be { data: { <field>: <value>, ... } }" }
```

### 4.9 Admin endpoints (internal)

| Endpoint                             | Purpose                                                |
| ------------------------------------ | ------------------------------------------------------ |
| `POST /admin/invalidate-registry`    | Force a reload of the field repository cache.          |
| `POST /admin/invalidate-rules`       | Force a reload of the active-rules cache.              |
| `GET /health`                        | `{ "ok": true }` — for liveness probes.                |

The rule cache is invalidated automatically on rule POST/PATCH/DELETE, so
callers should never need `/admin/invalidate-rules` in normal operation.
The field-registry cache is invalidated only when the engine team mutates
fields, rule items, or categories — until those endpoints exist, the
admin route is the manual lever.

---

## 5. Field repository — current contents

Authoritative live view: `GET /fields`. Snapshot at time of writing:

| Field              | Type       | Operators                                              | Values                                                            |
| ------------------ | ---------- | ------------------------------------------------------ | ----------------------------------------------------------------- |
| `objections`       | `ENUM_SET` | `contains`, `not_contains`, `contains_any`, `contains_all` | All 32 nudges in **Cohort 1 — Objection Handling**.            |
| `trust`            | `ENUM`     | `==`, `!=`, `in`, `not_in`                             | `"Cold"`, `"Warm"`, `"Hot"`                                       |
| `readiness`        | `ENUM`     | `==`, `!=`, `in`, `not_in`                             | `"Cold"`, `"Warm"`, `"Hot"`                                       |
| `trust_label`      | `ENUM`     | `==`, `!=`, `in`, `not_in`                             | The 5 nudges in **Cohort 2 / "Where the customer stands on SS"**. |
| `meeting_category` | `ENUM`     | `==`, `!=`, `in`, `not_in`                             | `"DM Not Present"`, `"DM Present"`, `"Rescheduled"`, `"No Show"`  |

---

## 6. Expression vocabulary (JSON Logic dialect)

Expressions are stored and transported as JSON. The engine accepts a
**closed** set of operators — anything outside this list fails validation.

### 6.1 Boolean combinators

| Operator | Shape                                          | Notes                                |
| -------- | ---------------------------------------------- | ------------------------------------ |
| `and`    | `{"and": [<expr>, <expr>, ...]}`               | Needs ≥ 2 operands.                  |
| `or`     | `{"or":  [<expr>, <expr>, ...]}`               | Needs ≥ 2 operands.                  |
| `!`      | `{"!": <expr>}`                                | Negation. Single operand.            |

### 6.2 Scalar field operators (for `STRING` / `NUMBER` / `BOOLEAN` / `ENUM`)

| Operator | Shape                                                       | Meaning                          |
| -------- | ----------------------------------------------------------- | -------------------------------- |
| `==`     | `{"==": [{"var": "trust"}, "Cold"]}`                        | Equality.                        |
| `!=`     | `{"!=": [{"var": "trust"}, "Cold"]}`                        | Inequality.                      |
| `in`     | `{"in":     [{"var": "readiness"}, ["Hot", "Warm"]]}`       | Field's value is in the list.    |
| `not_in` | `{"not_in": [{"var": "readiness"}, ["Cold"]]}`              | Field's value is NOT in the list.|

Exactly one operand of `==` / `!=` must be `{"var": "<field>"}`; the other
must be a literal. For `in` / `not_in` the var is always on the left.

### 6.3 Set field operators (for `ENUM_SET`)

| Operator        | Shape                                                                  | Meaning                                  |
| --------------- | ---------------------------------------------------------------------- | ---------------------------------------- |
| `contains`      | `{"contains":     [{"var": "objections"}, "Fraud anxiety"]}`           | Set contains the value.                  |
| `not_contains`  | `{"not_contains": [{"var": "objections"}, "Fraud anxiety"]}`           | Set does **not** contain the value.      |
| `contains_any`  | `{"contains_any": [{"var": "objections"}, ["X", "Y"]]}`                | Set contains at least one of the values. |
| `contains_all`  | `{"contains_all": [{"var": "objections"}, ["X", "Y"]]}`                | Set contains every value listed.         |

The `var` is always the first operand. Set operators **only** work on
`ENUM_SET` fields — applying them to a scalar field is a validation error.
Conversely `==` / `!=` / `in` / `not_in` cannot be used on set fields.

### 6.4 Field references

`{"var": "fieldName"}` resolves to the value of that field in the
`/evaluate` payload. The field must exist in the repository or rule
creation fails validation. Bare `{"var": ...}` outside an operator is
**not** a legal top-level expression — every rule must root at an
operator.

### 6.5 Literals

- Strings: JSON strings.
- Numbers: JSON numbers.
- Booleans: JSON booleans.
- Arrays of literals: `["a", "b", "c"]` — used as the RHS of `in`,
  `not_in`, `contains_any`, `contains_all`.

When a literal is compared to a field that has an enumerated value set,
the literal must be a member of that set. The validator enforces this
case-sensitively.

---

## 7. Worked examples

### 7.1 Single condition

> English: customer raised "EMI vs current bill comparison" and readiness is warm or hot.

```json
{
  "and": [
    { "contains": [{ "var": "objections" }, "EMI vs current bill comparison"] },
    { "in":       [{ "var": "readiness" }, ["Hot", "Warm"]] }
  ]
}
```

### 7.2 Nested OR / AND

> English: customer asked for a neighbour reference, OR (raised warranty
> doubt AND trust is cold/warm), AND readiness is warm/hot.

```json
{
  "and": [
    {
      "or": [
        { "contains": [{ "var": "objections" }, "Wants neighbour / local reference"] },
        {
          "and": [
            { "contains": [{ "var": "objections" }, "Warranty claim worry"] },
            { "in":       [{ "var": "trust" }, ["Cold", "Warm"]] }
          ]
        }
      ]
    },
    { "in": [{ "var": "readiness" }, ["Hot", "Warm"]] }
  ]
}
```

### 7.3 Set membership over multiple values

> English: any of three site-related objections AND warm/hot readiness.

```json
{
  "and": [
    {
      "contains_any": [
        { "var": "objections" },
        ["Roof-space constraint", "RCC drilling concern", "Site readiness conflict"]
      ]
    },
    { "in": [{ "var": "readiness" }, ["Hot", "Warm"]] }
  ]
}
```

### 7.4 Bare equality

> English: previous meeting did not have the decision maker.

```json
{ "==": [{ "var": "meeting_category" }, "DM Not Present"] }
```

---

## 8. End-to-end usage — caller side

```ts
// 1. Build the payload from your domain.
const data = {
  objections: deriveObjectionsFromTranscript(call),
  trust: customer.trustLabel,
  readiness: customer.readinessLabel,
  trust_label: customer.brandStance,
  meeting_category: lastMeeting.outcome,
};

// 2. Hit /evaluate.
const res = await fetch(`${RULE_ENGINE}/evaluate`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ data }),
});
const { matched } = await res.json();

// 3. Act on the highest-priority action (or all of them, depending on UX).
for (const m of matched) {
  enqueueAction(m.actionName, { ruleId: m.ruleId, customerId: customer.id });
}
```

Callers do **not** need to load `/fields` at runtime — the field names in
`data` are stable (additions are non-breaking, renames are flagged as a
breaking-change release).

---

## 9. End-to-end usage — author side

```ts
// 1. Find the action you want the rule to emit.
const actions = await fetch(`${RULE_ENGINE}/actions`).then(r => r.json());
const action  = actions.find(a => a.name === "Pitch 100% financing");

// 2. Compose the JSON Logic expression.
const expression = {
  and: [
    { contains_any: [{ var: "objections" }, ["Down payment is the friction", "Upfront funds not available"]] },
    { in:           [{ var: "readiness" }, ["Hot", "Warm"]] }
  ]
};

// 3. POST it. If validation fails, the response carries error paths.
const res = await fetch(`${RULE_ENGINE}/rules`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    name: "Pitch 100% financing when down-payment / upfront blocks deal",
    actionId: action.id,
    expression,
    priority: 10,
  }),
});

if (!res.ok) {
  const { errors } = await res.json();
  // errors[].path points at the offending node, e.g. "$.and[1].in[1][0]"
}
```

---

## 10. Error contract

All non-2xx responses use:

```json
{ "error": "<short message>", ...optional structured fields }
```

The most common cases:

| Status | Cause                                                  | Extra fields              |
| -----: | ------------------------------------------------------ | ------------------------- |
| 400    | Body wasn't valid JSON, or required fields missing.    | —                         |
| 400    | Expression failed validation.                          | `errors: [{path, message}]` |
| 400    | `actionId` does not exist.                             | —                         |
| 400    | `/evaluate` body wasn't `{ "data": {...} }`.           | —                         |
| 404    | Rule not found (GET/PATCH/DELETE `/rules/:id`).        | —                         |

The validator error vocabulary you should expect in `errors[].message`:

- `Unknown field '<name>'`
- `Operator '<op>' is not allowed for field '<name>'`
- `Field '<name>' is a set — use 'contains' instead of '<op>'`
- `Field '<name>' is not a set — '<op>' only applies to ENUM_SET fields`
- `Value '<v>' is not a legal value for field '<name>'`
- `Field '<name>' expects a <type> literal, got <type>`
- `Unsupported operator '<op>'`
- `'<op>' requires exactly one side to be {"var": "<field>"}`
- `'<op>' list cannot be empty`

`errors[].path` is a dotted / bracketed path into the JSON expression,
starting at `$` for the root. Use it to highlight the offending node in
authoring UIs.

---

## 11. Operational notes

- **Caching.** The engine keeps the field repository and the active-rules
  list in memory. Writes through the API invalidate the relevant cache
  automatically. Out-of-band DB writes (rare) need a manual
  `POST /admin/invalidate-registry` or `/admin/invalidate-rules`.
- **Idempotency.** None of the endpoints are idempotent on retry — a
  retried `POST /rules` creates a second rule. Use rule `name` as a
  natural key in your authoring tools.
- **Versioning.** Rules are mutated in place; there is no history table
  yet. If you need an audit trail today, capture the response body of
  POST/PATCH at the caller.
- **Soft delete.** Use `PATCH /rules/:id` with `{"active": false}` rather
  than DELETE if you might want to re-enable the rule later — the engine
  skips inactive rules at evaluation.
- **Priority.** Priority only orders the `matched[]` array; it does not
  short-circuit. Every active rule is evaluated on every request. If you
  need first-match semantics, take `matched[0]`.

---

## 12. Change log

| Version | Date       | Change                                                                                                |
| ------- | ---------- | ----------------------------------------------------------------------------------------------------- |
| 0.2.0   | 2026-05-18 | Rules gain optional `falseActionId`. `/evaluate` matches now include a `branch: "true"\|"false"` field. |
| 0.1.0   | 2026-05-18 | Initial contract. Field repository, rules CRUD, `/evaluate`.                                          |
