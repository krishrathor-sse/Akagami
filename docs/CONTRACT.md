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

at runtime, given a specific rule id and a payload of data, the engine
validates that the data matches the field repository, evaluates the
rule's expression, and returns the action (if any) that the result
should emit.

Backend systems integrate in one or both of two roles:

| Role           | What you do                                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------ |
| **Author**     | Create / update / disable rules via the `/rules` endpoints.                                                  |
| **Caller**     | At a decision point in your flow, call `POST /evaluate/:id` with the relevant data and act on the action returned. |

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
  "priority": 10,        // ordering only — has no effect on a single-rule eval
  "active": true,        // soft-disable flag; `/evaluate/:id` still evaluates if called explicitly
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

`POST /evaluate/:id` runs a **single rule** — the one identified by `:id`
— against your data and returns the action that fires (or `null` if no
action is configured for the side that fired).

Unlike a batch evaluator, this endpoint is **strict** about the data
payload: it inspects which fields the rule's expression depends on and
rejects the request with a precise error list if any of them are
missing, the wrong type, or hold an illegal value. The rule is only
evaluated once the data passes that check.

Inactive rules (`active: false`) are still evaluable when addressed by id
— the caller has explicitly asked for them.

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

### 4.2 Actions — `/actions`

The catalog of action tags. A rule's `actionId` / `falseActionId` must
refer to one of these.

| Verb     | Path             | Body                                  | Response                 |
| -------- | ---------------- | ------------------------------------- | ------------------------ |
| `GET`    | `/actions`       | —                                     | `Action[]`               |
| `POST`   | `/actions`       | `{ name, description? }`              | `Action` (201)           |
| `GET`    | `/actions/:id`   | —                                     | `Action`                 |
| `PATCH`  | `/actions/:id`   | partial `{ name?, description? }`     | `Action`                 |
| `DELETE` | `/actions/:id`   | —                                     | 204 / 409 if referenced  |

`name` is **unique**. `POST` with a duplicate `name` returns **409 Unique
constraint violated**. `DELETE` returns **409 Cannot complete: still
referenced by other records** when the action is referenced by any rule
(`actionId` or `falseActionId`); detach the rules first.

**Response shape**
```json
{
  "id": "...",
  "name": "Schedule EC visit",
  "description": "...",
  "createdAt": "2026-05-19T...",
  "updatedAt": "2026-05-19T..."
}
```

### 4.3 Cohorts — `/cohorts`

Top level of the rule-item taxonomy. A cohort groups categories; each
category groups rule items. Used as the source of legal values for any
field with `valueSource: "RULE_ITEMS"` and a `sourceCohortId`.

| Verb     | Path             | Body                                            | Response                |
| -------- | ---------------- | ----------------------------------------------- | ----------------------- |
| `GET`    | `/cohorts`       | —                                               | `Cohort[]`              |
| `POST`   | `/cohorts`       | `{ number, name, description? }`                | `Cohort` (201)          |
| `GET`    | `/cohorts/:id`   | —                                               | `Cohort & { categories }` |
| `PATCH`  | `/cohorts/:id`   | partial `{ number?, name?, description? }`     | `Cohort`                |
| `DELETE` | `/cohorts/:id`   | —                                               | 204                     |

Both `number` and `name` are **unique**. **Delete cascades** to
`Category` and `RuleItem`. Any `Field` whose `sourceCohortId` points at
this cohort will have its FK nulled (the field keeps existing but loses
its enumerated value list). The field-registry cache is invalidated
automatically on every cohort write.

### 4.4 Categories — `/categories`

Categories sit between cohorts and rule items.

| Verb     | Path                | Body                                                       | Response                  |
| -------- | ------------------- | ---------------------------------------------------------- | ------------------------- |
| `GET`    | `/categories`       | query: `?cohortId=<uuid>` (optional filter)                | `Category[]`              |
| `POST`   | `/categories`       | `{ cohortId, name, description? }`                         | `Category` (201)          |
| `GET`    | `/categories/:id`   | —                                                          | `Category & { ruleItems }` |
| `PATCH`  | `/categories/:id`   | partial `{ cohortId?, name?, description? }`              | `Category`                |
| `DELETE` | `/categories/:id`   | —                                                          | 204                       |

`(cohortId, name)` is **unique**. `cohortId` must reference an existing
cohort; unknown id → 400. **Delete cascades** to `RuleItem`. Field-registry
cache is invalidated on every category write.

### 4.5 Rule items — `/rule-items`

The leaves of the taxonomy: the named nudges used as legal values for
`ENUM_SET` / `ENUM` fields whose `valueSource: "RULE_ITEMS"`.

| Verb     | Path                | Body                                                              | Response          |
| -------- | ------------------- | ----------------------------------------------------------------- | ----------------- |
| `GET`    | `/rule-items`       | query: `?categoryId=<uuid>` or `?cohortId=<uuid>` (optional)      | `RuleItem[]`      |
| `POST`   | `/rule-items`       | `{ categoryId, name, description? }`                              | `RuleItem` (201)  |
| `GET`    | `/rule-items/:id`   | —                                                                 | `RuleItem`        |
| `PATCH`  | `/rule-items/:id`   | partial `{ categoryId?, name?, description? }`                    | `RuleItem`        |
| `DELETE` | `/rule-items/:id`   | —                                                                 | 204               |

`(categoryId, name)` is **unique**. `categoryId` must reference an
existing category; unknown id → 400. The field-registry cache is
invalidated on every rule-item write, so adding a nudge immediately
extends the legal value set of any field sourced from that category /
cohort.

> **Note on rule integrity.** Renaming or deleting a rule item whose
> name appears as a literal inside an existing rule's expression does
> **not** retro-validate the rule. The rule continues to evaluate; the
> literal just stops matching anything because the value has changed.
> Re-validate by editing and re-`PATCH`ing the rule.

### 4.6 `GET /rules`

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

### 4.7 `GET /rules/:id`

Returns a single rule (same shape as the array element above) or `404`.

### 4.8 `POST /rules`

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

### 4.9 `PATCH /rules/:id`

Partial update. Any subset of `{ name, description, actionId,
falseActionId, expression, priority, active }` may be provided.

- If `expression` is supplied it is re-validated.
- If `actionId` is supplied it is checked to exist.
- `falseActionId` may be supplied as a uuid (assign / replace) or as
  `null` (clear the false-branch).

**Response 200** — the updated rule. **400** on validation failure. **404**
if the rule doesn't exist.

### 4.10 `DELETE /rules/:id`

Deletes the rule. **Response 204** on success, **404** if not found.

### 4.11 `POST /evaluate/:id`

Runtime endpoint. Evaluates the **one rule** identified by `:id` against
the data payload, after first validating the payload against the field
repository.

**Request body**

```json
{
  "data": {
    "trust": "Cold",
    "readiness": "Hot",
    "objections": ["Price gap vs local vendor", "Down payment is the friction"]
  }
}
```

Field-by-field rules the engine enforces **before** evaluating:

- The data must contain **every field the rule's expression references**
  (`{"var": "<name>"}`). Missing fields → 400.
- `ENUM` / `STRING` fields require a string value.
- `NUMBER` fields require a number.
- `BOOLEAN` fields require a boolean.
- `ENUM_SET` fields require an **array of strings**.
- For enumerated fields (`ENUM`, `ENUM_SET`), every value must be one of
  the field's legal values — see `GET /fields` for the live list.
- Extra fields not referenced by this particular rule are **ignored**.

**Response 200**

```json
{
  "ruleId": "...",
  "ruleName": "Branch on trust temperature",
  "result": true,
  "action": {
    "id": "...",
    "name": "Schedule EC visit",
    "branch": "true"
  }
}
```

Field-by-field:

- `result` — the raw boolean output of the expression.
- `action` — the action that fires. May be `null` when `result` is
  `false` and the rule has no `falseActionId` set. Otherwise it is an
  object `{ id, name, branch }` where `branch` is `"true"` or `"false"`
  matching which side of the rule emitted this action.

Possible `action` shapes summarised:

| `result` | `falseActionId` set? | `action`                                             |
| -------- | -------------------- | ---------------------------------------------------- |
| `true`   | (any)                | `{ id, name, branch: "true" }`                       |
| `false`  | yes                  | `{ id, name, branch: "false" }`                      |
| `false`  | no                   | `null`                                               |

**Response 400 — bad body**

```json
{ "error": "Body must be { data: { <field>: <value>, ... } }" }
```

**Response 400 — data failed validation**

```json
{
  "error": "Data failed validation",
  "errors": [
    { "path": "data.trust", "message": "Missing required field 'trust'" },
    { "path": "data.readiness", "message": "Value 'Hottt' is not a legal value for field 'readiness'" }
  ]
}
```

**Response 404 — rule not found**

```json
{ "error": "Rule not found" }
```

### 4.12 Admin endpoints (internal)

| Endpoint                             | Purpose                                                |
| ------------------------------------ | ------------------------------------------------------ |
| `POST /admin/invalidate-registry`    | Force a reload of the field repository cache.          |
| `GET /health`                        | `{ "ok": true }` — for liveness probes.                |

The field-registry cache is invalidated automatically on cohort,
category, and rule-item writes through this API. The admin route exists
for the case where someone mutates those rows out of band (manual SQL,
seed scripts). Rules themselves are not cached — `/evaluate/:id` reads
the rule by primary key on each call.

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
// 1. You know which rule applies at this decision point.
const RULE_ID = "5857cd70-678e-42a8-8a63-d5a61aafcdbc";

// 2. Build the payload. You only need the fields *this rule* references —
//    sending extras is fine, missing required ones is a 400.
const data = {
  trust: customer.trustLabel,           // required by this rule
  readiness: customer.readinessLabel,   // required by this rule
};

// 3. Hit /evaluate/:id.
const res = await fetch(`${RULE_ENGINE}/evaluate/${RULE_ID}`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ data }),
});

if (res.status === 400) {
  const { errors } = await res.json();
  // errors[].path identifies the offending field (e.g. "data.trust");
  // fix the payload and retry.
}

const { result, action } = await res.json();

// 4. Act on the action (if any).
if (action) {
  enqueueAction(action.name, { customerId: customer.id, branch: action.branch });
}
```

Callers do **not** need to load `/fields` at runtime — the field names in
`data` are stable (additions are non-breaking, renames are flagged as a
breaking-change release). If the engine's field repository changes such
that a rule now needs a field your caller doesn't send, you'll get a 400
with a clear `Missing required field` message.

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

| Status | Cause                                                       | Extra fields                  |
| -----: | ----------------------------------------------------------- | ----------------------------- |
| 400    | Body wasn't valid JSON, or required body fields missing.    | —                             |
| 400    | Expression failed validation (`POST` / `PATCH /rules`).     | `errors: [{path, message}]`   |
| 400    | `actionId` / `falseActionId` does not exist.                | —                             |
| 400    | `/evaluate/:id` body wasn't `{ "data": {...} }`.            | —                             |
| 400    | `/evaluate/:id` data failed validation against fields.      | `errors: [{path, message}]`   |
| 404    | Rule not found (GET/PATCH/DELETE/POST `/rules/:id`, `/evaluate/:id`). | —                   |

### Expression validation errors (rule authoring)

`errors[].message` vocabulary from `POST` / `PATCH /rules`:

- `Unknown field '<name>'`
- `Operator '<op>' is not allowed for field '<name>'`
- `Field '<name>' is a set — use 'contains' instead of '<op>'`
- `Field '<name>' is not a set — '<op>' only applies to ENUM_SET fields`
- `Value '<v>' is not a legal value for field '<name>'`
- `Field '<name>' expects a <type> literal, got <type>`
- `Unsupported operator '<op>'`
- `'<op>' requires exactly one side to be {"var": "<field>"}`
- `'<op>' list cannot be empty`

`errors[].path` starts at `$` and points into the JSON expression.

### Data validation errors (`/evaluate/:id`)

`errors[].message` vocabulary, `errors[].path` of the form `data.<field>`
or `data.<field>[<index>]`:

- `Missing required field '<name>'`
- `Field '<name>' expects a string, got <type>`
- `Field '<name>' expects a number, got <type>`
- `Field '<name>' expects a boolean, got <type>`
- `Field '<name>' expects an array of strings, got <type>`
- `Field '<name>' expects an array of strings, got <type> at index <i>`
- `Value '<v>' is not a legal value for field '<name>'`
- `Field '<name>' no longer exists in the field repository` *(rare; happens if a field is dropped while old rules still reference it)*

---

## 11. Operational notes

- **Caching.** The engine keeps the field repository in memory; out-of-band
  DB writes to `Field` / `RuleItem` / `Category` need a manual `POST
  /admin/invalidate-registry`. Rules themselves are not cached — each
  `/evaluate/:id` call reads the rule by primary key (one indexed lookup).
- **Idempotency.** None of the endpoints are idempotent on retry — a
  retried `POST /rules` creates a second rule. Use rule `name` as a
  natural key in your authoring tools.
- **Versioning.** Rules are mutated in place; there is no history table
  yet. If you need an audit trail today, capture the response body of
  POST/PATCH at the caller.
- **Soft delete.** Use `PATCH /rules/:id` with `{"active": false}` rather
  than DELETE if you might want to re-enable the rule later. Note that
  `/evaluate/:id` will still evaluate inactive rules when called
  explicitly — `active` is for filtering in any future batch evaluator,
  not for blocking direct calls.
- **Priority.** Priority is still on the rule (used to order
  `GET /rules`); it has no effect on a single-rule evaluation.
- **Strict by design.** `/evaluate/:id` rejects malformed data before
  evaluating. This is intentional: in a multi-team setup, silent fallback
  hides upstream bugs. If you need permissive evaluation, omit the rule
  from your decision flow rather than relaxing the engine.

---

## 12. Change log

| Version | Date       | Change                                                                                                                              |
| ------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 0.4.0   | 2026-05-19 | CRUD endpoints for `/actions`, `/cohorts`, `/categories`, `/rule-items`. Taxonomy mutations invalidate the field-registry cache automatically. |
| 0.3.0   | 2026-05-19 | **Breaking.** `POST /evaluate` removed; replaced by `POST /evaluate/:id` — single-rule, strict data validation, returns one action. |
| 0.2.0   | 2026-05-18 | Rules gain optional `falseActionId`. `/evaluate` matches gained `branch: "true"\|"false"`.                                          |
| 0.1.0   | 2026-05-18 | Initial contract. Field repository, rules CRUD, `/evaluate`.                                                                        |
