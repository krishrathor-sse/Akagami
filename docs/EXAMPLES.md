# Akagami Rule Engine — curl Examples

A copy-paste reference for every endpoint, with concrete request bodies
and the response shape you should expect back. Mirrors
`examples/curl-examples.sh` but with literal values inline so you can
paste into Postman / Insomnia / a terminal and tweak freely.

## Setup

- Base URL used below: `http://localhost:3000` — change to your deployment.
- Boot the server locally:
  ```bash
  bun run src/server.ts
  ```
- All requests / responses are `application/json`. `DELETE` returns `204
  No Content` with an empty body.

### Placeholder IDs used in this doc

The examples reference these example action IDs throughout. **Replace
them with the real IDs from your `GET /actions` response.**

| Placeholder                              | Action name                  |
| ---------------------------------------- | ---------------------------- |
| `aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa`   | Pitch 100% financing         |
| `bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb`   | Schedule EC visit            |
| `cccccccc-cccc-cccc-cccc-cccccccccccc`   | Re-meeting with right DM     |

The rule UUID `99999999-9999-9999-9999-999999999999` stands in for the
ID you'd get back after creating a rule.

---

## 1. Health check

```bash
curl http://localhost:3000/health
```

**200**
```json
{ "ok": true }
```

---

## 2. Discover fields — `GET /fields`

Use this first to learn which field names to send in your `/evaluate/:id`
payload, what each expects, and what operators are legal on each.

```bash
curl http://localhost:3000/fields
```

**200** (abbreviated)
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
    "sourceCategoryId": null
  },
  {
    "name": "objections",
    "dataType": "ENUM_SET",
    "allowedOperators": ["contains", "not_contains", "contains_any", "contains_all"],
    "valueSource": "RULE_ITEMS",
    "allowedValuesStatic": [],
    "sourceCohortId": "...",
    "sourceCategoryId": null
  }
]
```

---

## 3. Discover actions — `GET /actions`

The action `id` values are what you put in `actionId` and (optionally)
`falseActionId` when authoring a rule.

```bash
curl http://localhost:3000/actions
```

**200** (abbreviated)
```json
[
  { "id": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "name": "Pitch 100% financing" },
  { "id": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", "name": "Schedule EC visit" },
  { "id": "cccccccc-cccc-cccc-cccc-cccccccccccc", "name": "Re-meeting with right DM" }
]
```

---

## 4. Create a single-action rule — `POST /rules`

> *English:* if the customer raised either of these two financing-related
> objections AND their readiness is Hot or Warm, fire `Pitch 100% financing`.

```bash
curl -X POST http://localhost:3000/rules \
  -H 'content-type: application/json' \
  -d '{
    "name": "Pitch 100% financing when down-payment / upfront blocks deal",
    "description": "Customer wants solar but cash flow is the blocker.",
    "actionId": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    "priority": 50,
    "expression": {
      "and": [
        { "contains_any": [
            { "var": "objections" },
            ["Down payment is the friction", "Upfront funds not available"]
        ]},
        { "in": [{ "var": "readiness" }, ["Hot", "Warm"]] }
      ]
    }
  }'
```

**201**
```json
{
  "id": "99999999-9999-9999-9999-999999999999",
  "name": "Pitch 100% financing when down-payment / upfront blocks deal",
  "description": "Customer wants solar but cash flow is the blocker.",
  "actionId": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
  "falseActionId": null,
  "expression": { "and": [ /* ... */ ] },
  "priority": 50,
  "active": true,
  "action":      { "id": "aaaaaaaa-...", "name": "Pitch 100% financing", "description": "..." },
  "falseAction": null,
  "createdAt": "2026-05-19T...",
  "updatedAt": "2026-05-19T..."
}
```

---

## 5. Evaluate a specific rule — `POST /evaluate/:id`

You always evaluate **one rule at a time** by id. The engine first checks
that your data has every field this rule needs (with the right type and
legal values), then evaluates and returns the action that fires (or
`null`).

### 5a. True branch fires

```bash
curl -X POST http://localhost:3000/evaluate/99999999-9999-9999-9999-999999999999 \
  -H 'content-type: application/json' \
  -d '{
    "data": {
      "objections": ["Down payment is the friction"],
      "readiness": "Hot"
    }
  }'
```

**200**
```json
{
  "ruleId": "99999999-9999-9999-9999-999999999999",
  "ruleName": "Pitch 100% financing when down-payment / upfront blocks deal",
  "result": true,
  "action": {
    "id": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    "name": "Pitch 100% financing",
    "branch": "true"
  }
}
```

### 5b. Expression evaluates false, no false-branch configured → `action: null`

```bash
curl -X POST http://localhost:3000/evaluate/99999999-9999-9999-9999-999999999999 \
  -H 'content-type: application/json' \
  -d '{
    "data": {
      "objections": ["Down payment is the friction"],
      "readiness": "Cold"
    }
  }'
```

**200**
```json
{
  "ruleId": "99999999-9999-9999-9999-999999999999",
  "ruleName": "Pitch 100% financing when down-payment / upfront blocks deal",
  "result": false,
  "action": null
}
```

### 5c. Missing required field → 400

If the rule references `objections` but you don't send it, the engine
will not silently evaluate to `false` — it rejects the request.

```bash
curl -X POST http://localhost:3000/evaluate/99999999-9999-9999-9999-999999999999 \
  -H 'content-type: application/json' \
  -d '{
    "data": { "readiness": "Hot" }
  }'
```

**400**
```json
{
  "error": "Data failed validation",
  "errors": [
    { "path": "data.objections", "message": "Missing required field 'objections'" }
  ]
}
```

### 5d. Wrong type → 400

`objections` is `ENUM_SET` (array of strings). Sending a string is a
type error.

```bash
curl -X POST http://localhost:3000/evaluate/99999999-9999-9999-9999-999999999999 \
  -H 'content-type: application/json' \
  -d '{
    "data": {
      "objections": "Down payment is the friction",
      "readiness": "Hot"
    }
  }'
```

**400**
```json
{
  "error": "Data failed validation",
  "errors": [
    { "path": "data.objections", "message": "Field 'objections' expects an array of strings, got string" }
  ]
}
```

### 5e. Illegal enum value → 400

```bash
curl -X POST http://localhost:3000/evaluate/99999999-9999-9999-9999-999999999999 \
  -H 'content-type: application/json' \
  -d '{
    "data": {
      "objections": ["Down payment is the friction"],
      "readiness": "Hottt"
    }
  }'
```

**400**
```json
{
  "error": "Data failed validation",
  "errors": [
    { "path": "data.readiness", "message": "Value 'Hottt' is not a legal value for field 'readiness'" }
  ]
}
```

### 5f. Unknown rule id → 404

```bash
curl -X POST http://localhost:3000/evaluate/00000000-0000-0000-0000-000000000000 \
  -H 'content-type: application/json' \
  -d '{"data":{}}'
```

**404**
```json
{ "error": "Rule not found" }
```

---

## 6. Create a dual-action rule (true + false branches)

> *English:* if `trust == "Hot"`, schedule an EC visit; otherwise re-meet
> with the decision maker.

```bash
curl -X POST http://localhost:3000/rules \
  -H 'content-type: application/json' \
  -d '{
    "name": "Branch on trust temperature",
    "actionId": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    "falseActionId": "cccccccc-cccc-cccc-cccc-cccccccccccc",
    "priority": 60,
    "expression": { "==": [{ "var": "trust" }, "Hot"] }
  }'
```

**201** — rule includes both joined actions.
```json
{
  "id": "99999999-9999-9999-9999-999999999999",
  "name": "Branch on trust temperature",
  "actionId": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
  "falseActionId": "cccccccc-cccc-cccc-cccc-cccccccccccc",
  "action":      { "name": "Schedule EC visit",        /* ... */ },
  "falseAction": { "name": "Re-meeting with right DM", /* ... */ },
  "expression": { "==": [{ "var": "trust" }, "Hot"] },
  "priority": 60,
  "active": true
}
```

### 6a. Trust = Hot → true branch fires

```bash
curl -X POST http://localhost:3000/evaluate/99999999-9999-9999-9999-999999999999 \
  -H 'content-type: application/json' \
  -d '{ "data": { "trust": "Hot" } }'
```

**200**
```json
{
  "ruleId": "99999999-9999-9999-9999-999999999999",
  "ruleName": "Branch on trust temperature",
  "result": true,
  "action": {
    "id": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    "name": "Schedule EC visit",
    "branch": "true"
  }
}
```

### 6b. Trust = Cold → false branch fires

```bash
curl -X POST http://localhost:3000/evaluate/99999999-9999-9999-9999-999999999999 \
  -H 'content-type: application/json' \
  -d '{ "data": { "trust": "Cold" } }'
```

**200**
```json
{
  "ruleId": "99999999-9999-9999-9999-999999999999",
  "ruleName": "Branch on trust temperature",
  "result": false,
  "action": {
    "id": "cccccccc-cccc-cccc-cccc-cccccccccccc",
    "name": "Re-meeting with right DM",
    "branch": "false"
  }
}
```

---

## 7. Update a rule — `PATCH /rules/:id`

### 7a. Clear the false-branch (send `null`)

```bash
curl -X PATCH http://localhost:3000/rules/99999999-9999-9999-9999-999999999999 \
  -H 'content-type: application/json' \
  -d '{ "falseActionId": null }'
```

**200**
```json
{
  "id": "99999999-9999-9999-9999-999999999999",
  "falseActionId": null,
  "falseAction": null
}
```

### 7b. Swap to a different false-branch action

```bash
curl -X PATCH http://localhost:3000/rules/99999999-9999-9999-9999-999999999999 \
  -H 'content-type: application/json' \
  -d '{ "falseActionId": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" }'
```

### 7c. Soft-disable a rule

`PATCH active: false` instead of `DELETE` if you might want to re-enable
later. The `active` flag is a soft-disable that documents intent;
`/evaluate/:id` still evaluates the rule when called explicitly.

```bash
curl -X PATCH http://localhost:3000/rules/99999999-9999-9999-9999-999999999999 \
  -H 'content-type: application/json' \
  -d '{ "active": false }'
```

### 7d. Edit the expression (re-validated server-side)

```bash
curl -X PATCH http://localhost:3000/rules/99999999-9999-9999-9999-999999999999 \
  -H 'content-type: application/json' \
  -d '{
    "expression": {
      "and": [
        { "contains": [{ "var": "objections" }, "Down payment is the friction"] },
        { "in": [{ "var": "readiness" }, ["Hot"]] }
      ]
    }
  }'
```

---

## 8. List / fetch / delete

### 8a. List all rules — `GET /rules`

```bash
curl http://localhost:3000/rules
```

Returns an array sorted by `priority` desc then `createdAt` asc, each rule
joined with `action` and `falseAction`.

### 8b. Fetch one — `GET /rules/:id`

```bash
curl http://localhost:3000/rules/99999999-9999-9999-9999-999999999999
```

### 8c. Delete — `DELETE /rules/:id`

```bash
curl -X DELETE http://localhost:3000/rules/99999999-9999-9999-9999-999999999999
```

**204** — empty body.

---

## 9. Validation errors

### 9a. Operator misuse — `contains` on a scalar field

```bash
curl -X POST http://localhost:3000/rules \
  -H 'content-type: application/json' \
  -d '{
    "name": "Will be rejected",
    "actionId": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    "expression": { "contains": [{ "var": "trust" }, "Cold"] }
  }'
```

**400**
```json
{
  "error": "Expression failed validation",
  "errors": [
    {
      "path": "$.contains",
      "message": "Field 'trust' is not a set — 'contains' only applies to ENUM_SET fields"
    }
  ]
}
```

### 9b. Unknown field

```bash
curl -X POST http://localhost:3000/rules \
  -H 'content-type: application/json' \
  -d '{
    "name": "Bad field",
    "actionId": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    "expression": { "==": [{ "var": "not_a_field" }, "x"] }
  }'
```

**400**
```json
{
  "error": "Expression failed validation",
  "errors": [
    { "path": "$.==", "message": "Unknown field 'not_a_field'" }
  ]
}
```

### 9c. Illegal enum value

```bash
curl -X POST http://localhost:3000/rules \
  -H 'content-type: application/json' \
  -d '{
    "name": "Typo in literal",
    "actionId": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    "expression": { "==": [{ "var": "readiness" }, "Hottt"] }
  }'
```

**400**
```json
{
  "error": "Expression failed validation",
  "errors": [
    { "path": "$.==", "message": "Value 'Hottt' is not a legal value for field 'readiness'" }
  ]
}
```

### 9d. Unknown action

```bash
curl -X POST http://localhost:3000/rules \
  -H 'content-type: application/json' \
  -d '{
    "name": "Bad action",
    "actionId": "00000000-0000-0000-0000-000000000000",
    "expression": { "==": [{ "var": "trust" }, "Hot"] }
  }'
```

**400**
```json
{ "error": "Unknown actionId '00000000-0000-0000-0000-000000000000'" }
```

### 9e. Malformed `/evaluate/:id` body

```bash
curl -X POST http://localhost:3000/evaluate/99999999-9999-9999-9999-999999999999 \
  -H 'content-type: application/json' \
  -d '{}'
```

**400**
```json
{ "error": "Body must be { data: { <field>: <value>, ... } }" }
```

---

## 10. Admin (internal)

You normally don't need this — rule reads are uncached, and the field
repository is reloaded automatically whenever cohorts / categories /
rule items are mutated through this API. The admin route exists for
the case where someone mutates those rows out of band (manual SQL).

### 10a. Reload field repository

```bash
curl -X POST http://localhost:3000/admin/invalidate-registry
```

Returns `{ "ok": true }`.

---

## 11. Managing actions and the taxonomy

Full CRUD for the catalogs that rules depend on. All four resources
follow the same pattern: `POST` to create, `GET` (list / by id) to read,
`PATCH /:id` to update, `DELETE /:id` to remove.

The field-registry cache is invalidated automatically on cohort,
category, and rule-item writes, so newly-added nudges immediately become
legal values in any field sourced from that cohort / category.

### 11a. Actions — `/actions`

`name` is unique. `DELETE` is rejected with **409** if any rule still
references the action via `actionId` or `falseActionId`.

```bash
# Create
curl -X POST http://localhost:3000/actions \
  -H 'content-type: application/json' \
  -d '{ "name": "Send congratulations card", "description": "Post-install delight" }'

# List
curl http://localhost:3000/actions

# Fetch one
curl http://localhost:3000/actions/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa

# Update
curl -X PATCH http://localhost:3000/actions/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa \
  -H 'content-type: application/json' \
  -d '{ "description": "Updated copy" }'

# Delete (204; 409 if referenced)
curl -X DELETE http://localhost:3000/actions/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa
```

**409 example** when name is already taken:
```json
{ "error": "Unique constraint violated", "fields": ["name"] }
```

### 11b. Cohorts — `/cohorts`

`number` and `name` are both unique. `DELETE` **cascades** to all
categories and rule items in the cohort.

```bash
# Create
curl -X POST http://localhost:3000/cohorts \
  -H 'content-type: application/json' \
  -d '{ "number": 5, "name": "Post-Install Engagement", "description": "After commissioning" }'

# List (ordered by number)
curl http://localhost:3000/cohorts

# Fetch one (with categories inlined)
curl http://localhost:3000/cohorts/<cohort-id>

# Update
curl -X PATCH http://localhost:3000/cohorts/<cohort-id> \
  -H 'content-type: application/json' \
  -d '{ "description": "Refined description" }'

# Delete — cascades to categories and rule items
curl -X DELETE http://localhost:3000/cohorts/<cohort-id>
```

### 11c. Categories — `/categories`

`(cohortId, name)` is unique. `cohortId` must reference an existing
cohort. `DELETE` cascades to rule items.

```bash
# Create
curl -X POST http://localhost:3000/categories \
  -H 'content-type: application/json' \
  -d '{ "cohortId": "<cohort-id>", "name": "Referral Asks", "description": "..." }'

# List, optionally filtered by cohort
curl 'http://localhost:3000/categories?cohortId=<cohort-id>'

# Fetch one (with rule items inlined)
curl http://localhost:3000/categories/<category-id>

# Update (e.g. move to another cohort)
curl -X PATCH http://localhost:3000/categories/<category-id> \
  -H 'content-type: application/json' \
  -d '{ "cohortId": "<new-cohort-id>" }'

# Delete
curl -X DELETE http://localhost:3000/categories/<category-id>
```

**400** when `cohortId` is unknown:
```json
{ "error": "Unknown cohortId '00000000-0000-0000-0000-000000000000'" }
```

### 11d. Rule items (nudges) — `/rule-items`

`(categoryId, name)` is unique. `categoryId` must reference an existing
category.

```bash
# Create — adding this nudge instantly extends the legal value set of any
# field whose valueSource is RULE_ITEMS pointing at this cohort/category.
curl -X POST http://localhost:3000/rule-items \
  -H 'content-type: application/json' \
  -d '{ "categoryId": "<category-id>", "name": "Asked about referral discount", "description": "..." }'

# List, filterable by category OR by cohort (joins through category)
curl 'http://localhost:3000/rule-items?categoryId=<category-id>'
curl 'http://localhost:3000/rule-items?cohortId=<cohort-id>'

# Fetch one
curl http://localhost:3000/rule-items/<rule-item-id>

# Update
curl -X PATCH http://localhost:3000/rule-items/<rule-item-id> \
  -H 'content-type: application/json' \
  -d '{ "description": "Clarified scope" }'

# Delete
curl -X DELETE http://localhost:3000/rule-items/<rule-item-id>
```

> **Caveat.** Renaming or deleting a rule item whose name is hard-coded
> as a literal inside an existing rule's expression does **not**
> re-validate the rule. The rule keeps evaluating but the literal will
> stop matching anything because the value has changed. Re-author the
> rule (`PATCH /rules/:id` with a fresh `expression`) if you rename a
> nudge that is referenced by rule literals.
