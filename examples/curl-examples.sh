#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Akagami rule engine — curl playbook
#
# Walks through every endpoint that a backend integrator needs:
#   1. discover the field repository
#   2. discover the action catalog
#   3. create a single-action rule (true-branch only)
#   4. evaluate that rule via POST /evaluate/:id — positive, negative,
#      missing-field, and illegal-value scenarios
#   5. create a dual-action rule (true + false branches)
#   6. evaluate it to see each branch return its action
#   7. PATCH the rule (clear the false-branch)
#   8. show what an authoring validation error looks like
#   9. DELETE the demo rules
#
# Prerequisites:
#   - the server is running:    bun run src/server.ts
#   - jq is available           brew install jq
#
# Usage:
#   bash examples/curl-examples.sh                 # against localhost:3000
#   BASE=https://rules.prod bash examples/curl-examples.sh   # against any other base
#
# The script is idempotent in spirit: it cleans up the rules it creates at
# the end. Comment out the cleanup section if you want to inspect them.
# ---------------------------------------------------------------------------

set -euo pipefail

BASE="${BASE:-http://localhost:3000}"
JQ="${JQ:-jq}"

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
header() { printf '\n\033[1;34m==== %s ====\033[0m\n' "$*"; }

# ---------------------------------------------------------------------------
# 1. Liveness check.
# ---------------------------------------------------------------------------
header "1. Health check"
curl -fsS "$BASE/health" | $JQ .

# ---------------------------------------------------------------------------
# 2. Discover the field repository.
#    Use this to learn (a) which field names to put in your /evaluate
#    payload, (b) what data type each expects, (c) which operators are
#    legal for each field.
# ---------------------------------------------------------------------------
header "2. GET /fields  — the field repository"
curl -fsS "$BASE/fields" |
  $JQ 'map({name, dataType, allowedOperators, valueSource, allowedValuesStatic})'

# ---------------------------------------------------------------------------
# 3. Discover the action catalog.
#    Authors pick from this list — rule.actionId / rule.falseActionId must
#    refer to one of these IDs.
# ---------------------------------------------------------------------------
header "3. GET /actions  — the action catalog"
curl -fsS "$BASE/actions" | $JQ 'map({id, name})'

ACTION_FINANCING=$(curl -fsS "$BASE/actions" | $JQ -r '.[] | select(.name=="Pitch 100% financing") | .id')
ACTION_EC_VISIT=$(curl -fsS "$BASE/actions" | $JQ -r '.[] | select(.name=="Schedule EC visit")  | .id')
ACTION_REMEET=$(curl -fsS "$BASE/actions" | $JQ -r '.[] | select(.name=="Re-meeting with right DM") | .id')

bold "Captured action ids:"
echo "  ACTION_FINANCING = $ACTION_FINANCING"
echo "  ACTION_EC_VISIT  = $ACTION_EC_VISIT"
echo "  ACTION_REMEET    = $ACTION_REMEET"

# ---------------------------------------------------------------------------
# 4. Create a true-branch-only rule.
#    English: "If the customer raised either of these two financing-related
#    objections, AND their readiness is Hot or Warm, pitch 100% financing."
# ---------------------------------------------------------------------------
header "4. POST /rules  — single-action rule (true branch only)"

RULE_SIMPLE=$(
  curl -fsS -X POST "$BASE/rules" \
    -H 'content-type: application/json' \
    -d @- <<JSON
{
  "name": "demo: financing push when down-payment / upfront blocks deal",
  "description": "Demo rule from curl-examples.sh",
  "actionId": "$ACTION_FINANCING",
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
}
JSON
)
echo "$RULE_SIMPLE" | $JQ '{id, name, action: .action.name, priority}'
RULE_SIMPLE_ID=$(echo "$RULE_SIMPLE" | $JQ -r '.id')

# ---------------------------------------------------------------------------
# 5. Evaluate the simple rule.
#    /evaluate/:id targets ONE rule by id. The engine validates that the
#    data has every field this rule references with the correct type and
#    legal values before evaluating.
# ---------------------------------------------------------------------------
header "5a. POST /evaluate/:id  — true branch fires"
curl -fsS -X POST "$BASE/evaluate/$RULE_SIMPLE_ID" \
  -H 'content-type: application/json' \
  -d '{
    "data": {
      "objections": ["Down payment is the friction"],
      "readiness": "Hot"
    }
  }' |
  $JQ '{ruleName, result, action}'

header "5b. POST /evaluate/:id  — expression false, no false-branch → action: null"
curl -fsS -X POST "$BASE/evaluate/$RULE_SIMPLE_ID" \
  -H 'content-type: application/json' \
  -d '{
    "data": {
      "objections": ["Down payment is the friction"],
      "readiness": "Cold"
    }
  }' |
  $JQ '{ruleName, result, action}'

header "5c. POST /evaluate/:id  — missing required field (HTTP 400)"
curl -sS -o /tmp/akagami-eval.json -w "HTTP %{http_code}\n" -X POST "$BASE/evaluate/$RULE_SIMPLE_ID" \
  -H 'content-type: application/json' \
  -d '{"data": {"readiness": "Hot"}}'
$JQ . /tmp/akagami-eval.json

header "5d. POST /evaluate/:id  — illegal enum value (HTTP 400)"
curl -sS -o /tmp/akagami-eval.json -w "HTTP %{http_code}\n" -X POST "$BASE/evaluate/$RULE_SIMPLE_ID" \
  -H 'content-type: application/json' \
  -d '{"data": {"objections": ["Down payment is the friction"], "readiness": "Hottt"}}'
$JQ . /tmp/akagami-eval.json

# ---------------------------------------------------------------------------
# 6. Create a dual-action rule (true + false branches both emit actions).
# ---------------------------------------------------------------------------
header "6. POST /rules  — dual-action rule (true + false branches)"

RULE_DUAL=$(
  curl -fsS -X POST "$BASE/rules" \
    -H 'content-type: application/json' \
    -d @- <<JSON
{
  "name": "demo: branch on trust temperature",
  "description": "Demo dual-action rule from curl-examples.sh",
  "actionId": "$ACTION_EC_VISIT",
  "falseActionId": "$ACTION_REMEET",
  "priority": 60,
  "expression": { "==": [{ "var": "trust" }, "Hot"] }
}
JSON
)
echo "$RULE_DUAL" | $JQ '{id, name, trueAction: .action.name, falseAction: .falseAction.name, priority}'
RULE_DUAL_ID=$(echo "$RULE_DUAL" | $JQ -r '.id')

header "6a. POST /evaluate/:id  — trust=Hot  →  true-branch action"
curl -fsS -X POST "$BASE/evaluate/$RULE_DUAL_ID" \
  -H 'content-type: application/json' \
  -d '{"data": {"trust": "Hot"}}' |
  $JQ '{result, action}'

header "6b. POST /evaluate/:id  — trust=Cold  →  false-branch action"
curl -fsS -X POST "$BASE/evaluate/$RULE_DUAL_ID" \
  -H 'content-type: application/json' \
  -d '{"data": {"trust": "Cold"}}' |
  $JQ '{result, action}'

# ---------------------------------------------------------------------------
# 7. PATCH the dual-action rule to clear the false branch.
#    Sending falseActionId = null is how you remove a previously-set
#    false action. After this PATCH, an expression-false evaluation will
#    return result: false and action: null instead of emitting an action.
# ---------------------------------------------------------------------------
header "7. PATCH /rules/:id  — clear the false branch"
curl -fsS -X PATCH "$BASE/rules/$RULE_DUAL_ID" \
  -H 'content-type: application/json' \
  -d '{"falseActionId": null}' |
  $JQ '{id, name, action: .action.name, falseAction}'

header "7a. POST /evaluate/:id  — trust=Cold now returns action: null"
curl -fsS -X POST "$BASE/evaluate/$RULE_DUAL_ID" \
  -H 'content-type: application/json' \
  -d '{"data": {"trust": "Cold"}}' |
  $JQ '{result, action}'

# ---------------------------------------------------------------------------
# 8. Validation error — what authoring failures look like.
#    "trust" is a scalar ENUM. Applying 'contains' to it must fail with a
#    precise error path, and the rule is NOT created.
# ---------------------------------------------------------------------------
header "8. POST /rules  — invalid expression (expect HTTP 400)"
curl -sS -o /tmp/akagami-bad.json -w "HTTP %{http_code}\n" -X POST "$BASE/rules" \
  -H 'content-type: application/json' \
  -d "{
    \"name\": \"demo: should fail validation\",
    \"actionId\": \"$ACTION_FINANCING\",
    \"expression\": { \"contains\": [{ \"var\": \"trust\" }, \"Cold\"] }
  }"
$JQ . /tmp/akagami-bad.json
rm -f /tmp/akagami-bad.json /tmp/akagami-eval.json

# ---------------------------------------------------------------------------
# 9. Cleanup — remove the demo rules so the DB stays tidy.
#    Comment this section out if you want to inspect them via GET /rules.
# ---------------------------------------------------------------------------
header "9. DELETE /rules/:id  — cleanup"
curl -sS -o /dev/null -w "DELETE simple  → HTTP %{http_code}\n" -X DELETE "$BASE/rules/$RULE_SIMPLE_ID"
curl -sS -o /dev/null -w "DELETE dual    → HTTP %{http_code}\n" -X DELETE "$BASE/rules/$RULE_DUAL_ID"

bold "Done."
