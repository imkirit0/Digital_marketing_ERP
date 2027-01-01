// One-time data changes for databases created before a release. Each step runs once and is recorded in app_migrations.
// Table and column changes live in db/schema.ts; this file only changes rows.
import type { Db, Q } from "./db";
import { hashPassword } from "./password";
import { GATE_RIGHTS, V52_ROSTER } from "../db/seed";

type Step = { name: string; run: (q: Q) => Promise<boolean> }; // false = not applied yet, try again on the next start

export const STEPS: Step[] = [
  {
    // v5.2 section 8: Basil decides Gate 1, Shehshadi Gate 2, Mishal Sir may override.
    name: "v5.2-gate-rights",
    run: async (q) => {
      for (const [username, cap] of Object.entries(GATE_RIGHTS)) await q(`UPDATE users SET ${cap}=true WHERE username=$1`, [username]);
      return true;
    },
  },
  {
    // v5.2 section 7: two new graphic designers, with Arshad as their backup.
    name: "v5.2-roster",
    run: async (q) => {
      const pw = process.env.SEED_PASSWORD;
      if (!pw || pw.length < 10) {
        console.warn("SEED_PASSWORD is not set, so the v5.2 accounts (Abiram, Sai) were not created. Set it and restart, or add them on the Team page.");
        return false;
      }
      for (const [username, name, title, role, tier, skills, backups] of V52_ROSTER) {
        if ((await q(`SELECT 1 FROM users WHERE username=$1`, [username])).length) continue;
        await q(
          `INSERT INTO users (username, full_name, role_title, role, approval_tier, skills, password_hash, backup_ids)
           VALUES ($1,$2,$3,$4,$5,$6,$7, ARRAY(SELECT id FROM users WHERE username = ANY($8::text[]) ORDER BY id))`,
          [username, name, title, role, tier, skills, hashPassword(pw), backups]);
      }
      return true;
    },
  },
  {
    // v5.2 checklist: approval labels read "Scope / Go-Ahead" and "Creative QA". Steps made before keep their old titles otherwise.
    name: "v5.2-step-labels",
    run: async (q) => {
      await q(`UPDATE tasks SET title = 'Creative QA: ' || substr(title, 11) WHERE stage_type='approval' AND title LIKE 'Approval: %'`);
      await q(`UPDATE tasks SET title = 'Scope / Go-Ahead: ' || substr(title, 11) WHERE stage_type='scope' AND title LIKE 'Go-ahead: %'`);
      return true;
    },
  },
];

export async function migrate(db: Db) {
  for (const s of STEPS)
    await db.tx(async (q) => {
      await q(`SELECT pg_advisory_xact_lock(7242)`); // two servers starting together run each step once
      if ((await q(`SELECT 1 FROM app_migrations WHERE name=$1`, [s.name])).length) return;
      if (await s.run(q)) await q(`INSERT INTO app_migrations (name) VALUES ($1)`, [s.name]);
    });
}
