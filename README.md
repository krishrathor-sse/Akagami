# Akagami Rule Engine

Akagami is a JSON-Logic rule engine that lets you author, store, and evaluate business rules at runtime. Rules are JSON-Logic expressions that reference a typed **field repository** (variables such as `trust`, `readiness`, `objections`) and map to one or two **actions** (fixed output tags like "Schedule EC visit"). At a decision point your backend calls `POST /evaluate/:id` with a data payload; the engine validates the data against the field repository, evaluates the rule, and returns the action that fired.

---

## Prerequisites

- **Bun ≥ 1.3** — [bun.sh](https://bun.sh)
- **PostgreSQL** — the Prisma schema targets `postgresql`. Set `DATABASE_URL` before running migrations.

---

## Local setup

```bash
# 1. Install dependencies
bun install

# 2. Copy the environment template and fill in DATABASE_URL
cp .env.example .env

# 3. Run database migrations
bunx prisma migrate dev

# 4. Seed the database (taxonomy + actions + fields + sample rules)
bunx prisma db seed

# 5. Start the server (default port 3000)
bun run src/server.ts
```

---

## Environment variables

| Variable       | Required | Description                                                                 |
| -------------- | :------: | --------------------------------------------------------------------------- |
| `DATABASE_URL` | ✓        | PostgreSQL connection string, e.g. `postgresql://user:pass@localhost:5432/db?schema=public` |
| `PORT`         |          | HTTP port (default `3000`)                                                  |

---

## Docker

```bash
# Build
docker build -t akagami .

# Run (migrations + seeds run automatically on container start)
docker run --rm -p 3000:3000 -e DATABASE_URL=postgresql://user:pass@host:5432/db akagami
```

---

## API quick reference

All requests and responses use `application/json`. Base URL: `http://localhost:3000`.

| Method   | Path                          | Purpose                                                        |
| -------- | ----------------------------- | -------------------------------------------------------------- |
| `GET`    | `/fields`                     | List the field repository (variables rules can reference)      |
| `GET`    | `/actions`                    | List all action tags                                           |
| `POST`   | `/actions`                    | Create an action                                               |
| `GET`    | `/actions/:id`                | Fetch one action                                               |
| `PATCH`  | `/actions/:id`                | Update an action                                               |
| `DELETE` | `/actions/:id`                | Delete an action (409 if referenced by a rule)                 |
| `GET`    | `/cohorts`                    | List cohorts (top level of the rule-item taxonomy)             |
| `POST`   | `/cohorts`                    | Create a cohort                                                |
| `GET`    | `/cohorts/:id`                | Fetch a cohort with its categories                             |
| `PATCH`  | `/cohorts/:id`                | Update a cohort                                                |
| `DELETE` | `/cohorts/:id`                | Delete a cohort (cascades to categories and rule items)        |
| `GET`    | `/categories`                 | List categories (`?cohortId=` to filter)                       |
| `POST`   | `/categories`                 | Create a category                                              |
| `GET`    | `/categories/:id`             | Fetch a category with its rule items                           |
| `PATCH`  | `/categories/:id`             | Update a category                                              |
| `DELETE` | `/categories/:id`             | Delete a category (cascades to rule items)                     |
| `GET`    | `/rule-items`                 | List rule items (`?categoryId=` or `?cohortId=` to filter)     |
| `POST`   | `/rule-items`                 | Create a rule item (instantly extends the field's legal values)|
| `GET`    | `/rule-items/:id`             | Fetch one rule item                                            |
| `PATCH`  | `/rule-items/:id`             | Update a rule item                                             |
| `DELETE` | `/rule-items/:id`             | Delete a rule item                                             |
| `GET`    | `/rules`                      | List all rules (sorted by priority desc)                       |
| `POST`   | `/rules`                      | Create a rule (expression is validated against field repo)     |
| `GET`    | `/rules/:id`                  | Fetch one rule                                                 |
| `PATCH`  | `/rules/:id`                  | Update a rule (expression re-validated if supplied)            |
| `DELETE` | `/rules/:id`                  | Delete a rule                                                  |
| `POST`   | `/evaluate/:id`               | Evaluate one rule against a data payload                       |
| `GET`    | `/health`                     | Liveness probe — returns `{ "ok": true }`                      |
| `POST`   | `/admin/invalidate-registry`  | Force-reload the field repository cache                        |

---

## Further reading

- **[docs/CONTRACT.md](docs/CONTRACT.md)** — full integration contract: core concepts, every endpoint, the JSON-Logic expression vocabulary, error shapes, and operational notes.
- **[docs/EXAMPLES.md](docs/EXAMPLES.md)** — annotated curl examples for every endpoint with concrete request bodies and expected responses.
- **[examples/curl-examples.sh](examples/curl-examples.sh)** — copy-paste curl one-liners.

---

## Testing

```bash
bun test
```
