# Marketing Operations

Internal web app for the marketing team: briefs, copy, design, shoots, dual-gate approvals, publishing proof, meetings, market audits, recurring routines and monthly reports. All times are IST.

## Run it

Needs Node.js 22 or later.

1. `npm install`
2. Copy `.env.example` to `.env.local` and set `SEED_PASSWORD` (10+ characters).
3. `npm run dev`, then open the address it prints.

The first start creates the tables and the 14 accounts. Everyone signs in with their username and `SEED_PASSWORD`:

| Role | Usernames |
|---|---|
| Executive: read-only view and urgent override | `mishal` |
| Manager, Gate 1 Scope / Go-Ahead | `basil` |
| Lead, Gate 2 Creative QA | `shehshadi` |
| Team | `writer`, `abi`, `adarsh`, `ajay`, `anal`, `lal`, `arshad`, `sarathi`, `mubin`, `abiram`, `sai` |

## How work is approved (v5.2)

1. **Anyone creates** a task or project, with Branch, Brief and Source Tag.
2. **Gate 1, Scope / Go-Ahead (Basil)** decides whether it goes ahead. Refused work can be fixed and resubmitted by its creator. A recurring routine that Basil has pre-approved for Auto-Go-Ahead skips this wait, and each run is still logged and shown on his dashboard.
3. **Execution**: copy, design, shoot and edit.
4. **Gate 2, Creative QA (Shehshadi)** is the single creative sign-off. She can forward an item to Basil, Mishal Sir or both. Basil can escalate it to Mishal Sir, and can approve anything pending with her; that is recorded as a management intervention.
5. **Final approved**, then publishing proof.

Mishal Sir is not a step. He has a read-only executive view and an urgent override, which needs a reason and is logged in `gate_logs` as `override`. Gate rights are the `can_scope_approve`, `can_creative_approve` and `can_override` flags on each account, and only Mishal Sir can change them.

Upgrading a v5.1 database needs nothing extra: the next start adds the new columns and tables, grants the gate rights, creates Abiram and Sai (with `SEED_PASSWORD`), and moves creatives that were waiting in the old tier chain to Creative QA.

In production (`npm run build`, then `npm start`) each person must replace the temporary password at first sign-in.

**Production needs HTTPS.** Over plain `http://` (for example `http://192.168.1.5:3000`) browsers drop the sign-in cookie, so people land back on the sign-in page with no error. Only `localhost` works without it.

## Settings

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | PostgreSQL connection. If empty, an embedded database in `.data/` is used. |
| `PGLITE_DIR` | Folder for that embedded database (default `.data/pg`). Point it at an empty folder to try things without touching real data. |
| `SEED_PASSWORD` | Temporary password for the seeded accounts. Read on first start, and once more when upgrading to v5.2 (for Abiram and Sai). |
| `SEED_DEMO` | `1` adds sample branches and projects on first start. Leave empty for real use. |

The embedded database allows **one server process at a time**. Use PostgreSQL, with backups, for real work.

To start again with fresh sample data, stop the server, delete `.data/`, and start it. This erases everything in the embedded database.

## Where things are

- `lib/config.ts`: business rules that may change (approval time limit, platforms, required copy, workflow steps, gate reasons, source tags), including the defaults chosen for the spec's open decisions (v5.2: CF-1 to CF-7)
- `lib/services.ts`: every change to data, with its permission checks
- `lib/queries.ts`: dashboards and reports
- `db/schema.ts`: tables and database-level rules
- `lib/migrate.ts`: one-time data steps when upgrading an existing database
- `test/rules.test.ts`: the acceptance rules

## Check it

`npm test` and `npm run typecheck`. Tests use a temporary in-memory database. Set `TEST_DATABASE_URL` to an **empty, disposable** PostgreSQL database to run them there.
