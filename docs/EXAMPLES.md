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

Use this first to learn which field names to send in your `/evaluate`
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

## 5. Evaluate against data — `POST /evaluate`

### 5a. Positive payload — should match

```bash
curl -X POST http://localhost:3000/evaluate \
  -H 'content-type: application/json' \
  -d '{
    "data": {
      "objections": ["Down payment is the friction"],
      "trust": "Warm",
      "readiness": "Hot"
    }
  }'
```

**200**
```json
{
  "evaluated": 9,
  "matched": [
    {
      "ruleId": "99999999-9999-9999-9999-999999999999",
      "ruleName": "Pitch 100% financing when down-payment / upfront blocks deal",
      "branch": "true",
      "actionId": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      "actionName": "Pitch 100% financing",
      "priority": 50
    }
  ]
}
```

### 5b. Negative payload — readiness Cold, no match

```bash
curl -X POST http://localhost:3000/evaluate \
  -H 'content-type: application/json' \
  -d '{
    "data": {
      "objections": ["Down payment is the friction"],
      "trust": "Warm",
      "readiness": "Cold"
    }
  }'
```

**200**
```json
{ "evaluated": 9, "matched": [] }
```

### 5c. Multiple matches across different rules

```bash
curl -X POST http://localhost:3000/evaluate \
  -H 'content-type: application/json' \
  -d '{
    "data": {
      "objections": [
        "Wants neighbour / local reference",
        "Price gap vs local vendor"
      ],
      "trust": "Warm",
      "readiness": "Hot"
    }
  }'
```

**200** — multiple actions fire, sorted by priority desc.
```json
{
  "evaluated": 9,
  "matched": [
    {
      "ruleId": "...",
      "ruleName": "EC visit on neighbour-ref or warranty doubt + warm/hot readiness",
      "branch": "true",
      "actionId": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      "actionName": "Schedule EC visit",
      "priority": 10
    },
    {
      "ruleId": "...",
      "ruleName": "Bridge price gap when local-vendor objection + warm/hot trust",
      "branch": "true",
      "actionId": "...",
      "actionName": "Bridge the price gap with the local vendor",
      "priority": 10
    }
  ]
}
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
curl -X POST http://localhost:3000/evaluate \
  -H 'content-type: application/json' \
  -d '{ "data": { "trust": "Hot" } }'
```

**200** (relevant entry shown)
```json
{
  "ruleName": "Branch on trust temperature",
  "branch": "true",
  "actionName": "Schedule EC visit"
}
```

### 6b. Trust = Cold → false branch fires

```bash
curl -X POST http://localhost:3000/evaluate \
  -H 'content-type: application/json' \
  -d '{ "data": { "trust": "Cold" } }'
```

**200**
```json
{
  "ruleName": "Branch on trust temperature",
  "branch": "false",
  "actionName": "Re-meeting with right DM"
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
later. Inactive rules are skipped by `/evaluate`.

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

### 9e. Malformed `/evaluate` body

```bash
curl -X POST http://localhost:3000/evaluate \
  -H 'content-type: application/json' \
  -d '{}'
```

**400**
```json
{ "error": "Body must be { data: { <field>: <value>, ... } }" }
```

---

## 10. Admin (internal)

These are cache controls. You normally don't need them — rule writes
through the API invalidate the rule cache automatically.

### 10a. Reload field repository (after editing Field / RuleItem rows out of band)

```bash
curl -X POST http://localhost:3000/admin/invalidate-registry
```

### 10b. Reload active rules cache

```bash
curl -X POST http://localhost:3000/admin/invalidate-rules
```

Both return `{ "ok": true }`.
