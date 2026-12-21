# Marketing Operations

Internal web app for the marketing team: briefs, copy, design, shoots, tiered approvals, publishing proof, meetings, market audits and monthly reports. All times are IST.

## Run it

Needs Node.js 22 or later.

1. `npm install`
2. Copy `.env.example` to `.env.local` and set `SEED_PASSWORD` (10+ characters).
3. `npm run dev`, then open the address it prints.

The first start creates the tables and the 12 accounts. Everyone signs in with their username and `SEED_PASSWORD`:

| Role | Usernames |
|---|---|
| Final approval | `mishal` |
| Manager | `basil` |
| Lead | `shehshadi` |
| Team | `writer`, `abi`, `adarsh`, `ajay`, `anal`, `lal`, `arshad`, `sarathi`, `mubin` |

In production (`npm run build`, then `npm start`) each person must replace the temporary password at first sign-in.

**Production needs HTTPS.** Over plain `http://` (for example `http://192.168.1.5:3000`) browsers drop the sign-in cookie, so people land back on the sign-in page with no error. Only `localhost` works without it.

## Settings

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | PostgreSQL connection. If empty, an embedded database in `.data/` is used. |
| `SEED_PASSWORD` | Temporary password for the seeded accounts. Read on first start only. |
| `SEED_DEMO` | `1` adds sample branches and projects on first start. Leave empty for real use. |

The embedded database allows **one server process at a time**. Use PostgreSQL, with backups, for real work.

To start again with fresh sample data, stop the server, delete `.data/`, and start it. This erases everything in the embedded database.

## Where things are

- `lib/config.ts`: business rules that may change (approval time limit, platforms, required copy, workflow steps), including the defaults chosen for the spec's open decisions
- `lib/services.ts`: every change to data, with its permission checks
- `lib/queries.ts`: dashboards and reports
- `db/schema.ts`: tables and database-level rules
- `test/rules.test.ts`: the acceptance rules

## Check it

`npm test` and `npm run typecheck`. Tests use a temporary in-memory database. Set `TEST_DATABASE_URL` to an **empty, disposable** PostgreSQL database to run them there.
