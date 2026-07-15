# Akagami

A lightweight JSON-Logic rule engine built with [Bun](https://bun.com) and Prisma. It lets you author, store, and evaluate conditional rules against structured data — without hard-coding business logic in your application.

At runtime a caller sends a data payload to `POST /evaluate/:id`; the engine validates the data against a field repository, evaluates the rule's JSON-Logic expression, and returns the action that fires (or `null` if none). Rules are managed through a REST API and stored in a PostgreSQL database.

Key concepts:

- **Fields** — typed variables (`STRING`, `NUMBER`, `BOOLEAN`, `ENUM`, `ENUM_SET`) with operator and value constraints, defined in the field repository.
- **Actions** — named outputs a rule can emit (e.g. `"Schedule EC visit"`).
- **Rules** — JSON-Logic expressions mapped to one or two actions (`actionId` for the true branch, optional `falseActionId` for the false branch), validated at write time.
- **Taxonomy** — cohorts → categories → rule items, used as enumerated value sets for `ENUM_SET` fields.

See [`docs/CONTRACT.md`](docs/CONTRACT.md) for the full API reference and expression vocabulary.

---

## Development

Install dependencies:

```bash
bun install
```

Run the server:

```bash
bun run index.ts
```

Run tests:

```bash
bun test
```

The server listens on `http://localhost:3000` by default. Set `DATABASE_URL` in a `.env` file (Bun loads it automatically).

---

## Docker

```bash
docker build -t akagami .
docker run -e DATABASE_URL=<your-db-url> -p 3000:3000 akagami
```

---

This project was created using `bun init` in bun v1.3.13. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.
