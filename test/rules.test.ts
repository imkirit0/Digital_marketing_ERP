import { test, before } from "node:test";
import assert from "node:assert/strict";
import { openDb, type Db } from "../lib/db";
import { Denied, Input } from "../lib/form";
import { OPS, runRecurring, runTemplate, sweepAlerts, type OpName, type User } from "../lib/services";
import { PLATFORMS } from "../lib/config";
import { checkLogin } from "../lib/login";
import { checkPassword } from "../lib/password";
import { autoGoAheads, branchHealth, controlKpis, finishedByDay, gateQueue, listTasks, mine, monthlyReport, search, spotChecks, weekPlan } from "../lib/queries";
import { istDate } from "../lib/time";

process.env.SEED_PASSWORD = "test-only-password";
process.env.SEED_DEMO = "1"; // also proves the sample data obeys the rules
let db: Db, U: Record<string, User>, branch: number, n = 0;
const L = "https://example.com/x";

const act = (who: string, op: OpName, data: Record<string, unknown>) => db.tx((q) => OPS[op](q, U[who], Input.from(data)));
const one = async (sql: string, p: unknown[] = []) => (await db.q(sql, p))[0];
const T = (pid: number, key: string) => one(`SELECT * FROM tasks WHERE project_id=$1 AND stage_key=$2`, [pid, key]);
const ver = async (id: number) => (await one(`SELECT max(id) id FROM creative_versions WHERE task_id=$1`, [id])).id;
const reload = async () => {
  U = Object.fromEntries((await db.q<User>(`SELECT * FROM users`)).map((u) => [u.username, u]));
};
const copy = { headline: "h", sub_copy: "s", cta: "c", caption: "cap", hashtags: "#h", ad_copy: "ad" };
const owners = {
  copy: "writer", design: "lal", shoot: "adarsh", edit: "adarsh", social: "anal", ads: "abi", directory: "ajay",
  keywords: "ajay", publish: "ajay", meeting: "shehshadi", audit: "mubin", action: "shehshadi",
};

/** A project, created by `who` and (unless `wait`) given Basil's go-ahead, so its work is unlocked. */
async function make(type: string, extra: Record<string, unknown> = {}, who = "shehshadi", wait = false) {
  await act(who, "createProject", {
    name: `P${++n}`, workflow_type: type, branch_id: branch, language: "EN", goal: "g", brief_text: "b", start_date: "2026-12-01", end_date: "2026-12-10",
    source_tag: "Campaign calendar", platforms: Object.values(PLATFORMS).flat(),
    ...Object.fromEntries(Object.entries(owners).map(([k, v]) => [`owner_${k}`, U[v].id])), ...extra,
  });
  const pid = (await one(`SELECT id FROM projects WHERE name=$1`, [`P${n}`])).id as number;
  if (!wait && (await T(pid, "scope")).status === "pending_go_ahead") await act("basil", "goAhead", { task_id: (await T(pid, "scope")).id });
  return pid;
}
/** A one-off task with the three mandatory fields. */
const task = (who: string, extra: Record<string, unknown> = {}) =>
  act(who, "createTask", { branch_id: branch, title: `T${++n}`, instructions: "brief", source_tag: "Branch request", assigned_to: U.lal.id, due_at: "2026-12-06T17:00", ...extra });
const lastTask = async () => (await one(`SELECT * FROM tasks ORDER BY id DESC LIMIT 1`));
async function submitted(type: string, extra = {}, who = "shehshadi") {
  const pid = await make(type, extra, who);
  await act("writer", "copyReady", { task_id: (await T(pid, "copy")).id, ...copy });
  const d = await T(pid, "design");
  await act("lal", "submitVersion", { task_id: d.id, link_0: L, link_1: L, link_2: L });
  return { pid, id: d.id as number };
}
const ok = async (who: string, id: number, extra = {}) => act(who, "approve", { task_id: id, version_id: await ver(id), ...extra });
const links = { proof_0: L, proof_1: L, proof_2: L, proof_3: L, proof_4: L };

before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL, "memory://");
  await reload();
  await act("basil", "saveBranch", { name: "A", city: "x", default_lang: "EN", is_active: 1 });
  await act("basil", "saveBranch", { name: "B", city: "x", default_lang: "EN", is_active: 1 });
  branch = (await one(`SELECT id FROM branches WHERE name='A'`)).id;
});

test("sample data shows every task status and fills last month's report", async () => {
  const seen = (await db.q(`SELECT DISTINCT status FROM tasks`)).map((r) => r.status).sort();
  assert.deepEqual(seen, ["blocked", "changes_requested", "completed", "in_progress", "locked", "pending_approval", "pending_go_ahead", "ready", "rejected"]);
  const [y, m] = istDate().split("-").map(Number);
  const month = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
  assert.ok((await monthlyReport(db.q, { month, branches: null, employee: null })).published.length > 0);
});

test("QA-01 a project needs an active branch", async () => {
  await assert.rejects(make("campaign", { branch_id: "" }), /Branch is required/);
  await act("basil", "saveBranch", { name: "C", city: "x", default_lang: "EN" });
  await assert.rejects(make("campaign", { branch_id: (await one(`SELECT id FROM branches WHERE name='C'`)).id }), /inactive/);
});

test("QA-02 campaign generates every stage, and locked ones can't start", async () => {
  const pid = await make("campaign");
  const keys = (await db.q(`SELECT stage_key k FROM tasks WHERE project_id=$1 AND stage_key<>'parent' ORDER BY id`, [pid])).map((r) => r.k);
  assert.deepEqual(keys, ["brief", "scope", "copy", "design", "approval", "social", "directory", "ads"]);
  assert.equal((await T(pid, "copy")).status, "ready");
  await assert.rejects(act("lal", "startTask", { task_id: (await T(pid, "design")).id }), /locked until/);
});

test("copy ready names missing fields", async () => {
  const id = (await T(await make("campaign"), "copy")).id;
  await assert.rejects(act("writer", "copyReady", { task_id: id, headline: "x" }), /Sub-copy, CTA/);
});

test("QA-03..05 standalone: two children, no ads, parent closes only after both", async () => {
  const { pid, id } = await submitted("standalone");
  await ok("shehshadi", id);
  assert.equal(await T(pid, "ads"), undefined);
  const [s, d] = [await T(pid, "social"), await T(pid, "directory")];
  assert.deepEqual([s.status, d.status], ["ready", "ready"]);
  await assert.rejects(act("anal", "completeTask", { task_id: s.id, proof_0: L, proof_1: "http://x.com" }), /Facebook, LinkedIn/);
  await act("anal", "completeTask", { task_id: s.id, ...links });
  assert.equal((await T(pid, "parent")).status, "in_progress");
  await assert.rejects(act("anal", "completeTask", { task_id: s.id, ...links }), /completed/);
  await act("ajay", "completeTask", { task_id: d.id, ...links });
  assert.equal((await T(pid, "parent")).status, "completed");
  assert.equal((await one(`SELECT status FROM projects WHERE id=$1`, [pid])).status, "completed");
});

test("the database itself refuses ads without Meta Ads, and duplicate stages", async () => {
  const pid = await make("standalone");
  const ins = (key: string, type: string) =>
    db.q(`INSERT INTO tasks (project_id,branch_id,stage_key,stage_type,title,status,created_by_user_id,source_tag) VALUES ($1,$2,$3,$4,'x','ready',1,'Routine')`, [pid, branch, key, type]);
  await assert.rejects(ins("ads", "ads"), /check constraint/);
  await assert.rejects(ins("social", "social"), /unique constraint/);
});

test("QA-06/07/13 Gate 2 is one sign-off by Shehshadi; approval locks the creative; reopening revokes it", async () => {
  const { pid, id } = await submitted("campaign");
  assert.deepEqual([(await T(pid, "design")).gate, (await T(pid, "approval")).status], ["creative", "pending_approval"]);
  await assert.rejects(ok("lal", id), Denied);
  await ok("shehshadi", id);
  const d = await T(pid, "design");
  assert.deepEqual([d.status, d.gate, !!d.final_approved_at], ["completed", null, true]);
  assert.equal((await T(pid, "approval")).status, "completed");
  assert.equal((await T(pid, "ads")).status, "ready");
  const g = await db.q(`SELECT gate_type, decision, actor_id, is_intervention FROM gate_logs WHERE task_id=$1`, [id]);
  assert.deepEqual(g, [{ gate_type: "creative", decision: "approved", actor_id: U.shehshadi.id, is_intervention: false }]);
  await assert.rejects(act("lal", "submitVersion", { task_id: id, link_0: L, link_1: L, link_2: L }), /completed/);
  await assert.rejects(act("abi", "completeTask", { task_id: (await T(pid, "ads")).id }), /Campaign ID/);
  await assert.rejects(act("shehshadi", "reopenCreative", { task_id: id, reason: "x" }), Denied);
  await act("basil", "reopenCreative", { task_id: id, reason: "price typo" });
  assert.deepEqual([(await T(pid, "social")).status, (await T(pid, "design")).final_approved_at], ["locked", null]);
  await act("lal", "submitVersion", { task_id: id, link_0: L, link_1: L, link_2: L });
  assert.equal((await T(pid, "design")).gate, "creative");
});

test("v5.2 Mishal Sir is not in the normal chain: nothing waits for him, and he can't use the normal approve", async () => {
  const { pid, id } = await submitted("campaign");
  await assert.rejects(ok("mishal", id), Denied);
  await ok("shehshadi", id);
  assert.equal((await T(pid, "design")).status, "completed"); // no third tier
});

test("QA-09 Mishal Sir's urgent override needs a reason, is logged as override, and passes either pending gate", async () => {
  const { pid, id } = await submitted("campaign");
  await assert.rejects(act("mishal", "overrideGate", { task_id: id, version_id: await ver(id) }), /reason/);
  await assert.rejects(act("basil", "overrideGate", { task_id: id, version_id: await ver(id), reason: "x" }), Denied);
  await act("mishal", "overrideGate", { task_id: id, version_id: await ver(id), reason: "launch today" });
  const [g] = await db.q(`SELECT * FROM gate_logs WHERE task_id=$1`, [id]);
  assert.deepEqual([g.gate_type, g.overridden_gate, g.decision, g.actor_id, g.pending_with, g.note], ["override", "creative", "approved", U.mishal.id, U.shehshadi.id, "launch today"]);
  assert.equal((await T(pid, "ads")).status, "ready");
  await assert.rejects(act("mishal", "overrideGate", { task_id: id, version_id: await ver(id), reason: "again" }), /Already actioned/);
  const p2 = await make("campaign", {}, "shehshadi", true);
  await act("mishal", "overrideGate", { task_id: (await T(p2, "scope")).id, reason: "urgent" });
  assert.equal((await T(p2, "copy")).status, "ready");
  assert.equal((await one(`SELECT overridden_gate FROM gate_logs WHERE task_id=$1`, [(await T(p2, "scope")).id])).overridden_gate, "scope");
});

test("QA-10/11 changes need a Gate 2 tag and a note; Gate 1 tags are refused; stale versions are refused", async () => {
  const { pid, id } = await submitted("campaign");
  const v1 = await ver(id);
  const back = (extra: Record<string, unknown>, who = "shehshadi") => act(who, "requestChanges", { task_id: id, version_id: v1, ...extra });
  await assert.rejects(back({ reject_reason_tag: "Design Polish" }), /note/);
  await assert.rejects(back({ note: "x" }), /Reason/);
  await assert.rejects(back({ reject_reason_tag: "Duplicate", note: "x" }), /valid reason/); // a Gate 1 tag
  await assert.rejects(back({ reject_reason_tag: "Design Polish", note: "x" }, "basil"), Denied); // not forwarded to him
  await back({ reject_reason_tag: "Design Polish", note: "logo" });
  const d = await T(pid, "design");
  assert.deepEqual([d.status, d.gate, d.revision_count], ["changes_requested", null, 1]);
  assert.equal((await one(`SELECT reject_reason_tag t FROM gate_logs WHERE task_id=$1`, [id])).t, "Design Polish");
  await act("lal", "submitVersion", { task_id: id, link_0: L, link_1: L, link_2: L });
  assert.equal((await T(pid, "design")).gate, "creative");
  await assert.rejects(act("shehshadi", "approve", { task_id: id, version_id: v1 }), /newer version/);
  // The database refuses a reason from the other gate too.
  await assert.rejects(db.q(`INSERT INTO gate_logs (task_id, version_id, gate_type, decision, reject_reason_tag, actor_id) VALUES ($1,$2,'creative','rejected','Not Priority',1)`, [id, v1]), /check constraint/);
  await assert.rejects(db.q(`INSERT INTO gate_logs (task_id, gate_type, decision, reject_reason_tag, actor_id) VALUES ($1,'scope','rejected','Copy Fix',1)`, [id]), /check constraint/);
});

test("a Copy rejection goes to the writer, then back to the designer", async () => {
  const { pid, id } = await submitted("campaign");
  await act("shehshadi", "requestChanges", { task_id: id, version_id: await ver(id), reject_reason_tag: "Copy Fix", note: "spelling" });
  assert.equal((await T(pid, "copy")).status, "changes_requested");
  assert.equal((await T(pid, "design")).status, "locked");
  await act("writer", "copyReady", { task_id: (await T(pid, "copy")).id, ...copy, headline: "fixed" });
  assert.equal((await T(pid, "design")).status, "changes_requested");
});

test("QA-12 an SLA breach alerts each approver once and stays pending", async () => {
  const { pid, id } = await submitted("campaign");
  await db.q(`UPDATE tasks SET gate_since=now()-interval '25 hours' WHERE id=$1`, [id]);
  await sweepAlerts(db.q);
  await sweepAlerts(db.q);
  const rows = await db.q(`SELECT user_id FROM notifications WHERE trigger_type='SLABreach' AND link=$1 ORDER BY 1`, [`/tasks/${id}`]);
  assert.deepEqual(rows.map((r) => r.user_id), [U.basil.id, U.shehshadi.id]);
  assert.equal((await T(pid, "design")).status, "pending_approval");
});

test("QA-14/15/17 footage and duration unlock editing; overrun flags without blocking; a Copy rejection skips a re-shoot", async () => {
  const pid = await make("video", { requires_meta_ad: 1 });
  const script = { hook: "a", scenes: "b", voice_over: "c", on_screen: "d", ...copy };
  await act("writer", "copyReady", { task_id: (await T(pid, "copy")).id, ...script });
  const id = (await T(pid, "shoot")).id;
  const enter = (end: string, reason?: string) => act("adarsh", "enterShootTime", { task_id: id, start_at: "2026-12-05T10:00", end_at: `2026-12-05T${end}`, reason });
  await act("adarsh", "scheduleShoot", { task_id: id, planned_at: "2026-12-05T10:00", planned_mins: 60 });
  await assert.rejects(act("adarsh", "completeShoot", { task_id: id, raw_url: L }), /duration/);
  await act("adarsh", "startShoot", { task_id: id });
  await assert.rejects(act("adarsh", "completeShoot", { task_id: id, raw_url: L }), /duration/);
  await act("adarsh", "stopShoot", { task_id: id });
  await assert.rejects(act("adarsh", "completeShoot", { task_id: id }), /raw footage/);
  await assert.rejects(enter("09:00", "Traffic"), /after/);
  await assert.rejects(enter("13:01"), /Reason/);
  await enter("13:00", "Traffic");
  const flag = async () => (await one(`SELECT * FROM shoot_logs WHERE task_id=$1`, [id]));
  assert.equal((await flag()).overrun_flag, false); // exactly +120 is not over
  await enter("13:01", "Traffic");
  const s = await flag();
  assert.deepEqual([s.duration_mins, s.overrun_flag, s.start_at.toISOString()], [181, true, "2026-12-05T04:30:00.000Z"]);
  await act("adarsh", "completeShoot", { task_id: id, raw_url: L });
  const e = await T(pid, "edit");
  assert.equal(e.status, "ready");
  await act("adarsh", "submitVersion", { task_id: e.id, link_0: L });
  await act("shehshadi", "requestChanges", { task_id: e.id, version_id: await ver(e.id), reject_reason_tag: "Copy Fix", note: "caption" });
  await act("writer", "copyReady", { task_id: (await T(pid, "copy")).id, ...script });
  assert.equal((await T(pid, "edit")).status, "changes_requested");
  await act("adarsh", "submitVersion", { task_id: e.id, link_0: L });
  await ok("shehshadi", e.id);
  assert.equal((await T(pid, "ads")).status, "ready");
});

test("QA-16 a meeting closes only with MOM and times, and completes its task", async () => {
  const pid = await make("meeting");
  const t = await T(pid, "meeting");
  await act("shehshadi", "createMeeting", { branch_id: branch, task_id: t.id, title: "m", meeting_type: "Branch", planned_at: "2026-12-05T10:00", attendee_ids: [U.mubin.id] });
  const m = await one(`SELECT id FROM meetings WHERE task_id=$1`, [t.id]);
  const times = { meeting_id: m.id, start_at: "2026-12-05T10:00", end_at: "2026-12-05T11:30" };
  await assert.rejects(act("shehshadi", "closeMeeting", times), /MOM/);
  await assert.rejects(act("shehshadi", "closeMeeting", { meeting_id: m.id, mom_notes: "x" }), /start and end/);
  await assert.rejects(act("lal", "saveMeeting", times), Denied);
  await task("shehshadi", { meeting_id: m.id, source_tag: "Meeting action" });
  await act("mubin", "closeMeeting", { ...times, mom_notes: "ok" });
  assert.equal((await one(`SELECT duration_mins d FROM meetings WHERE id=$1`, [m.id])).d, 90);
  assert.equal((await T(pid, "parent")).status, "completed");
});

test("SEO and audit workflows run to the end", async () => {
  const seo = await make("seo");
  await act("ajay", "completeTask", { task_id: (await T(seo, "keywords")).id, output_note: "kw" });
  await act("writer", "copyReady", { task_id: (await T(seo, "copy")).id, seo_content: "blog" });
  await assert.rejects(act("ajay", "completeTask", { task_id: (await T(seo, "publish")).id, live_url: L }), /Rank check/);
  await act("ajay", "completeTask", { task_id: (await T(seo, "publish")).id, live_url: L, rank_check: "#4" });
  assert.equal((await T(seo, "parent")).status, "completed");
  const aud = await make("audit");
  const a = (await T(aud, "audit")).id;
  await assert.rejects(act("mubin", "completeTask", { task_id: a }), /Log at least one/);
  await act("mubin", "logAudit", { branch_id: branch, task_id: a, audit_date: "2026-12-05", activity: "Diagnostic", source_tag: "GMB", dropoff: "Stock", leads_checked: 0, feedback: "f" });
  await act("mubin", "completeTask", { task_id: a });
  assert.equal((await T(aud, "action")).status, "ready");
});

test("QA-18 a finding converts once, notifies, and closes when a project launches from it", async () => {
  await act("mubin", "logAudit", { branch_id: branch, audit_date: "2026-12-05", activity: "Callback", source_tag: "GMB", dropoff: "Price", leads_checked: 5, feedback: "f" });
  const a = await one(`SELECT max(id) id FROM market_audits`);
  await act("mubin", "convertAudit", { audit_id: a.id });
  await act("mubin", "convertAudit", { audit_id: a.id });
  const ts = await db.q(`SELECT * FROM tasks WHERE audit_id=$1`, [a.id]);
  assert.equal(ts.length, 1);
  assert.equal(ts[0].branch_id, branch);
  assert.equal((await db.q(`SELECT 1 FROM notifications WHERE trigger_type='DropOff' AND link=$1`, [`/tasks/${ts[0].id}`])).length, 2);
  await make("campaign", { audit_id: a.id });
  assert.equal((await one(`SELECT status FROM tasks WHERE id=$1`, [ts[0].id])).status, "completed");
  await assert.rejects(act("lal", "logAudit", {}), Denied);
});

test("QA-20 branch access and approval rights are enforced", async () => {
  const { id } = await submitted("campaign");
  await assert.rejects(ok("lal", id), Denied);
  await db.q(`UPDATE users SET branch_ids=ARRAY(SELECT id FROM branches WHERE name='B') WHERE username IN ('shehshadi','arshad')`);
  await reload();
  await assert.rejects(ok("shehshadi", id), /access to this branch/);
  await assert.rejects(act("basil", "reassign", { task_id: id, assigned_to: U.arshad.id, reason: "x" }), /access to this branch/);
  await db.q(`UPDATE users SET branch_ids=NULL`);
  await reload();
});

test("priority: only Basil and Mishal Sir, reason required, nothing else changes", async () => {
  const { pid, id } = await submitted("campaign");
  const was = await T(pid, "design");
  assert.equal(was.priority, null);
  for (const who of ["shehshadi", "lal"]) await assert.rejects(act(who, "setPriority", { task_id: id, priority: "High", reason: "x" }), Denied);
  await assert.rejects(task("shehshadi", { priority: "High", reason: "x" }), Denied);
  await act("lal", "requestPriority", { task_id: id, priority: "High", reason: "x" });
  assert.equal((await T(pid, "design")).priority, null);
  await assert.rejects(act("basil", "setPriority", { task_id: id, priority: "High" }), /reason/);
  await act("basil", "setPriority", { task_id: id, priority: "Medium", reason: "a" });
  await act("mishal", "setPriority", { task_id: id, priority: "High", reason: "b" });
  assert.deepEqual({ ...(await T(pid, "design")), priority: null }, was);
  const h = await db.q(`SELECT before, after FROM audit_events WHERE entity='task' AND entity_id=$1 AND action IN ('Priority set','Priority changed') ORDER BY id`, [id]);
  assert.deepEqual(h, [
    { before: { priority: null }, after: { priority: "Medium" } },
    { before: { priority: "Medium" }, after: { priority: "High" } },
  ]);
  await assert.rejects(db.q(`DELETE FROM audit_events`), /append-only/);
});

test("Tamil copy written by the designer is flagged and must be checked", async () => {
  const pid = await make("standalone", { language: "TA", owner_design: U.sarathi.id });
  await act("writer", "copyReady", { task_id: (await T(pid, "copy")).id, ...copy });
  const id = (await T(pid, "design")).id;
  await assert.rejects(act("sarathi", "submitVersion", { task_id: id, link_0: L }), /Tamil copy/);
  await act("sarathi", "submitVersion", { task_id: id, link_0: L, tamil_copy: "தமிழ்" });
  await assert.rejects(ok("shehshadi", id), /Tamil/);
  await ok("shehshadi", id, { tamil_checked: 1 });
});

test("leave hand-over goes to a listed backup only; Top Focus stops at two", async () => {
  const ids: number[] = [];
  for (let i = 0; i < 3; i++) ids.push((await T(await make("campaign"), "copy")).id);
  await assert.rejects(act("writer", "handOver", { user_id: U.writer.id, backup_id: U.lal.id, task_ids: ids }), Denied);
  await assert.rejects(act("lal", "handOver", { user_id: U.writer.id, backup_id: U.arshad.id, task_ids: ids }), Denied);
  for (const t of ids.slice(0, 2)) await act("basil", "setFocus", { task_id: t });
  await assert.rejects(act("basil", "setFocus", { task_id: ids[2] }), /Remove one/);
  await act("writer", "handOver", { user_id: U.writer.id, backup_id: U.shehshadi.id, task_ids: ids });
  assert.equal((await one(`SELECT assigned_to a FROM tasks WHERE id=$1`, [ids[0]])).a, U.shehshadi.id);
});

test("vault refuses credentials; accounts can't be escalated or dropped with open work", async () => {
  await assert.rejects(act("basil", "addAsset", { branch_id: branch, kind: "Guideline", label: "Insta password", value: "abc" }), /password/);
  const acct = (who: string, x = {}) => ({ user_id: U[who].id, username: who, full_name: who, role_title: "x", role: U[who].role, all_branches: 1, is_active: 1, ...x });
  await assert.rejects(act("basil", "saveUser", acct("mishal")), Denied);
  await assert.rejects(act("basil", "saveUser", acct("lal", { role: "head" })), Denied);
  await assert.rejects(act("shehshadi", "saveUser", acct("lal")), Denied);
  await assert.rejects(act("basil", "saveUser", acct("lal", { is_active: null })), /Reassign/);
});

test("sign-in locks after five wrong passwords; changing a password signs out every device", async () => {
  const login = (password: string) => checkLogin(db.q, Input.from({ username: "Arshad", password }));
  const pw = process.env.SEED_PASSWORD!, id = U.arshad.id;
  for (let i = 0; i < 4; i++) assert.match(JSON.stringify(await login("wrong")), /is wrong/);
  assert.deepEqual(await login(pw), { userId: id }); // four misses don't lock, and success clears them
  for (let i = 0; i < 5; i++) await login("wrong");
  assert.match(JSON.stringify(await login(pw)), /Too many/);
  await db.q(`UPDATE users SET locked_until=now()-interval '1 second' WHERE id=$1`, [id]);
  assert.deepEqual(await login(pw), { userId: id });
  await db.q(`INSERT INTO sessions VALUES ('mine',$1,now()+interval '1 day'),('stolen',$1,now()+interval '1 day'),('other',$2,now()+interval '1 day')`, [id, U.lal.id]);
  await act("arshad", "changePassword", { current: pw, next: "a-new-password" });
  assert.deepEqual((await db.q(`SELECT token_hash t FROM sessions`)).map((r) => r.t), ["other"]);
});

test("a meeting can't close with a future end or an impossible length", async () => {
  await act("shehshadi", "createMeeting", { branch_id: branch, title: "typo", meeting_type: "Branch", planned_at: "2026-12-05T10:00" });
  const m = { meeting_id: (await one(`SELECT max(id) id FROM meetings`)).id, mom_notes: "x" };
  await assert.rejects(act("shehshadi", "closeMeeting", { ...m, start_at: "2099-01-01T10:00", end_at: "2099-01-01T11:00" }), /future/);
  await assert.rejects(act("shehshadi", "closeMeeting", { ...m, start_at: "2025-01-01T10:00", end_at: "2025-01-02T10:01" }), /24 hours/);
  assert.equal((await one(`SELECT status FROM meetings WHERE id=$1`, [m.meeting_id])).status, "scheduled");
});

test("work sent back to someone who has left loses its owner and alerts Basil", async () => {
  const told = (id: number) => db.q(`SELECT 1 FROM notifications WHERE user_id=$1 AND trigger_type='Unassigned' AND link=$2`, [U.basil.id, `/tasks/${id}`]);
  const a = await submitted("campaign"), c = (await T(a.pid, "copy")).id;
  await db.q(`UPDATE users SET is_active=false WHERE username='writer'`);
  await act("shehshadi", "requestChanges", { task_id: a.id, version_id: await ver(a.id), reject_reason_tag: "Copy Fix", note: "n" });
  await db.q(`UPDATE users SET is_active=true`);
  assert.deepEqual([(await T(a.pid, "copy")).assigned_to, (await T(a.pid, "copy")).status, (await told(c)).length], [null, "changes_requested", 1]);
  const b = await submitted("campaign");
  await ok("shehshadi", b.id);
  await db.q(`UPDATE users SET is_active=false WHERE username='lal'`);
  await act("basil", "reopenCreative", { task_id: b.id, reason: "x" });
  await db.q(`UPDATE users SET is_active=true`);
  assert.deepEqual([(await T(b.pid, "design")).assigned_to, (await told(b.id)).length], [null, 1]);
});

test("renaming a project renames its steps", async () => {
  const pid = await make("campaign");
  await act("shehshadi", "editBrief", { project_id: pid, name: "New: name", goal: "g", brief_text: "b" });
  await act("shehshadi", "editBrief", { project_id: pid, name: "Final name", goal: "g", brief_text: "b" });
  assert.deepEqual([(await T(pid, "parent")).title, (await T(pid, "copy")).title], ["Final name", "Copy: Final name"]);
});

test("approvers only hear about branches they can open; with no Creative QA for the branch, Basil is told", async () => {
  const told = async (id: number) =>
    (await db.q(`SELECT u.username n FROM notifications x JOIN users u ON u.id=x.user_id WHERE x.trigger_type IN ('PendingApproval','SLABreach') AND x.link=$1 ORDER BY x.id`, [`/tasks/${id}`])).map((r) => r.n);
  await db.q(`UPDATE users SET branch_ids=ARRAY(SELECT id FROM branches WHERE name='B') WHERE username='shehshadi'`);
  const { id } = await submitted("campaign", {}, "basil");
  await db.q(`UPDATE tasks SET gate_since=now()-interval '25 hours' WHERE id=$1`, [id]);
  await sweepAlerts(db.q);
  assert.deepEqual(await told(id), ["basil", "basil"]);
  await db.q(`UPDATE users SET branch_ids=NULL`);
});

test("task lists leave out finished work unless asked", async () => {
  const count = async (status?: string) => (await listTasks(db.q, null, { status })).length;
  const before = await count("recent"); // the sample data already has older finished work
  await db.q(`UPDATE tasks SET completed_at=now()-interval '31 days' WHERE id=(SELECT max(id) FROM tasks WHERE status='completed' AND stage_type='brief')`);
  const [all, done, refused, open, recent] = [await count(), await count("completed"), await count("rejected"), await count("open"), await count("recent")];
  assert.deepEqual([open, recent], [all - done - refused, before - 1]);
  await db.q(`UPDATE tasks SET completed_at=now() WHERE completed_at < now()-interval '30 days'`);
});

test("QA-19 report totals match the records and respect filters", async () => {
  const month = istDate().slice(0, 7);
  const all = await monthlyReport(db.q, { month, branches: null, employee: null });
  const { c } = await one(`SELECT count(*)::int c FROM tasks WHERE status='completed' AND stage_type IN ('social','directory','ads','seo_publish')
    AND to_char(completed_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')=$1`, [month]);
  assert.ok(c > 0);
  assert.equal(all.published.length, c);
  const mine = await monthlyReport(db.q, { month, branches: null, employee: U.ajay.id });
  assert.ok(mine.published.length > 0 && mine.published.every((p) => p.owner === "Ajay"));
  const dec = await monthlyReport(db.q, { month: "2026-12", branches: [branch], employee: null });
  assert.deepEqual([dec.meetingMins, dec.shootMins], [90, 181]);
  const other = (await one(`SELECT id FROM branches WHERE name='B'`)).id;
  assert.equal((await monthlyReport(db.q, { month: "2026-12", branches: [other], employee: null })).shootMins, 0);
});

test("a shoot can't be blocked while its timer runs", async () => {
  const pid = await make("video");
  await act("writer", "copyReady", { task_id: (await T(pid, "copy")).id, hook: "a", scenes: "b", voice_over: "c", on_screen: "d", ...copy });
  const task_id = (await T(pid, "shoot")).id;
  await act("adarsh", "startShoot", { task_id });
  await assert.rejects(act("adarsh", "blockTask", { task_id, reason: "rain" }), /timer first/);
  await act("adarsh", "stopShoot", { task_id });
  await act("adarsh", "blockTask", { task_id, reason: "rain" });
});

test("search and the dashboard cards stay inside a person's branches", async () => {
  const pid = await make("campaign");
  await db.q(`UPDATE projects SET name='Zebra 100% launch' WHERE id=$1`, [pid]);
  const other = (await one(`SELECT id FROM branches WHERE name='B'`)).id;
  assert.ok((await search(db.q, null, "zebra")).some((h) => h.href === `/projects/${pid}`));
  assert.ok((await search(db.q, [branch], "100%")).length > 0);
  assert.equal((await search(db.q, null, "Zebra_100")).length, 0); // _ and % are plain characters
  assert.equal((await search(db.q, [other], "zebra")).length, 0);

  const id = (await T(pid, "copy")).id;
  await db.q(`UPDATE tasks SET status='ready', due_at=now() WHERE id=$1`, [id]);
  const planned = async (b: number[] | null, user: number | null) => (await weekPlan(db.q, b, user)).find((d) => d.date === istDate())!.items.some((x) => x.href === `/tasks/${id}`);
  assert.deepEqual([await planned([branch], U.writer.id), await planned([other], null), await planned(null, U.lal.id)], [true, false, false]);

  const before = (await finishedByDay(db.q, [branch])).days.at(-1)!;
  await db.q(`UPDATE tasks SET status='completed', completed_at=now() WHERE id=$1`, [id]);
  const after = await finishedByDay(db.q, [branch]);
  assert.deepEqual([after.days.length, after.days.at(-1)], [7, { date: istDate(), n: before.n + 1 }]);
});

// ======================= v5.2 =======================

test("v5.2 §1 every team member can create a task; Branch, Brief and Source Tag are mandatory; the creator is recorded", async () => {
  await assert.rejects(task("lal", { branch_id: "" }), /Branch is required/);
  await assert.rejects(task("lal", { instructions: "" }), /Brief is required/);
  await assert.rejects(task("lal", { source_tag: "" }), /Source tag is required/);
  await assert.rejects(task("lal", { source_tag: "Made up" }), /valid source tag/);
  await task("lal", { created_by_user_id: U.basil.id }); // a forged creator field is ignored
  const t = await lastTask();
  assert.deepEqual([t.created_by_user_id, t.source_tag, t.status, t.gate], [U.lal.id, "Branch request", "pending_go_ahead", "scope"]);
  // Creating doesn't grant approving: the creator can't give the go-ahead, and the owner can't start yet.
  await assert.rejects(act("lal", "goAhead", { task_id: t.id }), Denied);
  await assert.rejects(act("lal", "startTask", { task_id: t.id }), /go-ahead/);
  assert.equal((await myTasksFor("lal")).some((x) => x.id === t.id), false);
  await act("basil", "goAhead", { task_id: t.id });
  assert.equal((await one(`SELECT status FROM tasks WHERE id=$1`, [t.id])).status, "ready");
  assert.ok((await db.q(`SELECT 1 FROM notifications WHERE user_id=$1 AND trigger_type='Assigned' AND link=$2`, [U.lal.id, `/tasks/${t.id}`])).length);
  await act("lal", "startTask", { task_id: t.id });
  // Projects too: any member may write the brief.
  const pid = await make("standalone", {}, "anal", true);
  assert.equal((await T(pid, "copy")).created_by_user_id, U.anal.id);
  assert.equal((await one(`SELECT source_tag FROM projects WHERE id=$1`, [pid])).source_tag, "Campaign calendar");
});
const myTasksFor = async (who: string) => (await import("../lib/queries")).myTasks(db.q, U[who].id, null);

test("v5.2 §2 project work waits at Gate 1 for Basil; tasks Basil or Mishal Sir create pass with a log entry", async () => {
  const pid = await make("campaign", {}, "writer", true);
  const scope = await T(pid, "scope");
  assert.deepEqual([scope.status, scope.assigned_to, (await T(pid, "copy")).status], ["pending_go_ahead", U.basil.id, "locked"]);
  await assert.rejects(act("writer", "copyReady", { task_id: (await T(pid, "copy")).id, ...copy }), /locked until/);
  await assert.rejects(act("shehshadi", "goAhead", { task_id: scope.id }), Denied);
  await act("basil", "goAhead", { task_id: scope.id, note: "fits the plan" });
  assert.equal((await T(pid, "copy")).status, "ready");
  await assert.rejects(act("basil", "goAhead", { task_id: scope.id }), /Already actioned: approved by Basil/);
  await task("basil");
  const b = await lastTask();
  assert.equal(b.status, "ready");
  assert.equal((await one(`SELECT gate_type, decision FROM gate_logs WHERE task_id=$1`, [b.id])).decision, "approved");
});

test("v5.2 §6 Gate 1 refusal takes only a Gate 1 tag; the creator edits and resubmits", async () => {
  await task("writer");
  const t = await lastTask();
  await assert.rejects(act("basil", "rejectScope", { task_id: t.id, reject_reason_tag: "Copy Fix" }), /valid reason/);
  await act("basil", "rejectScope", { task_id: t.id, reject_reason_tag: "Hold for Branch", note: "after the branch confirms" });
  assert.equal((await one(`SELECT status FROM tasks WHERE id=$1`, [t.id])).status, "rejected");
  await assert.rejects(act("lal", "startTask", { task_id: t.id }), /not approved/);
  await assert.rejects(act("lal", "resubmitScope", { task_id: t.id, note: "x" }), Denied);
  await assert.rejects(act("writer", "resubmitScope", { task_id: t.id }), /What changed/);
  await act("writer", "editTask", { task_id: t.id, title: "Better title", instructions: "clearer brief", source_tag: "Branch request" });
  await act("writer", "resubmitScope", { task_id: t.id, note: "branch confirmed" });
  const again = await one(`SELECT * FROM tasks WHERE id=$1`, [t.id]);
  assert.deepEqual([again.status, again.title], ["pending_go_ahead", "Better title"]);
  const g = await db.q(`SELECT decision, reject_reason_tag FROM gate_logs WHERE task_id=$1`, [t.id]);
  assert.deepEqual(g, [{ decision: "rejected", reject_reason_tag: "Hold for Branch" }]);
});

test("v5.2 §4 Auto-Go-Ahead skips Gate 1 only for a pre-approved routine, and is logged and shown to Basil", async () => {
  const weekday = ((new Date("2027-01-04T00:00:00Z").getUTCDay() + 6) % 7) + 1; // a Monday
  await task("ajay", { title: "Weekly GMB", repeat: "weekly", run_day: weekday, assigned_to: U.ajay.id });
  const tpl = await one(`SELECT * FROM task_templates ORDER BY id DESC LIMIT 1`);
  assert.deepEqual([tpl.kind, tpl.frequency, tpl.run_day, tpl.auto_go_ahead], ["task", "weekly", 1, false]);
  const get = async () => one(`SELECT * FROM task_templates WHERE id=$1`, [tpl.id]);
  // Not pre-approved: a recurring run still waits for Basil.
  const first = await db.tx((q) => runTemplate(q, tpl, "2027-01-04"));
  assert.equal((await one(`SELECT status, is_auto_go_ahead FROM tasks WHERE id=$1`, [first])).status, "pending_go_ahead");
  assert.equal(await db.tx((q) => runTemplate(q, tpl, "2027-01-04")), null); // never twice for one day
  await assert.rejects(act("shehshadi", "setAutoGoAhead", { template_id: tpl.id, auto_go_ahead: 1 }), Denied);
  await act("basil", "setAutoGoAhead", { template_id: tpl.id, auto_go_ahead: 1 });
  const on = await get();
  assert.deepEqual([on.auto_go_ahead, on.pre_approved_by], [true, U.basil.id]);
  const on2 = await get();
  const second = await db.tx((q) => runTemplate(q, on2, "2027-01-11"));
  const t = await one(`SELECT * FROM tasks WHERE id=$1`, [second]);
  assert.deepEqual([t.status, t.is_auto_go_ahead, t.template_id, t.due_at.toISOString()], ["ready", true, tpl.id, "2027-01-11T11:30:00.000Z"]);
  assert.deepEqual(await db.q(`SELECT gate_type, decision, actor_id FROM gate_logs WHERE task_id=$1`, [second]), [{ gate_type: "scope", decision: "auto", actor_id: null }]);
  assert.ok((await autoGoAheads(db.q, null)).some((x) => x.id === second));
  // runRecurring follows the schedule: nothing on a Tuesday, the run on a Monday.
  await runRecurring(db, "2027-01-19");
  assert.equal((await one(`SELECT count(*)::int n FROM template_runs WHERE template_id=$1`, [tpl.id])).n, 3);
  await runRecurring(db, "2027-01-18");
  await runRecurring(db, "2027-01-18");
  assert.equal((await one(`SELECT count(*)::int n FROM template_runs WHERE template_id=$1`, [tpl.id])).n, 4);
  // A pre-approval stops counting once its approver no longer holds the Gate 1 right.
  await db.q(`UPDATE users SET can_scope_approve=false WHERE username='basil'`);
  const off = await get();
  const third = await db.tx((q) => runTemplate(q, off, "2027-01-25"));
  await db.q(`UPDATE users SET can_scope_approve=true WHERE username='basil'`);
  assert.equal((await one(`SELECT status FROM tasks WHERE id=$1`, [third])).status, "pending_go_ahead");
  await act("ajay", "toggleTemplate", { template_id: tpl.id });
  assert.equal((await get()).is_active, false);
});

test("v5.2 §5 a spot-check flag is shown to Basil and blocks nothing", async () => {
  const { pid, id } = await submitted("campaign", { spot_check_flag: 1 });
  assert.equal((await T(pid, "design")).spot_check_flag, true);
  assert.ok((await spotChecks(db.q, null)).some((x) => x.id === id));
  assert.ok((await db.q(`SELECT 1 FROM notifications WHERE user_id=$1 AND trigger_type='SpotCheck'`, [U.basil.id])).length);
  await ok("shehshadi", id);
  assert.equal((await T(pid, "social")).status, "ready");
  await assert.rejects(act("lal", "setSpotCheck", { task_id: id }), Denied);
});

test("v5.2 §13 Shehshadi forwards to Basil, Mishal Sir or both; Basil escalates; the chain and the version are kept", async () => {
  const { id } = await submitted("campaign");
  const v = await ver(id);
  const fwd = (to: string, who = "shehshadi", reason = "fee looks different") => act(who, "forwardApproval", { task_id: id, version_id: v, forward_to: to, reason });
  await assert.rejects(fwd("scope", "shehshadi", ""), /reason/);
  await assert.rejects(fwd("scope", "basil"), Denied);
  await fwd("scope");
  assert.deepEqual((await one(`SELECT forwarded_to FROM tasks WHERE id=$1`, [id])).forwarded_to, [U.basil.id]);
  assert.ok(mine(await gateQueue(db.q, null), U.basil).some((x) => x.id === id));
  await assert.rejects(act("basil", "escalateApproval", { task_id: id, version_id: v }), /reason/);
  await act("basil", "escalateApproval", { task_id: id, version_id: v, reason: "needs your call on pricing" });
  const r = await db.q(`SELECT kind, from_user_id, to_user_ids, reason, version_id FROM gate_referrals WHERE task_id=$1 ORDER BY id`, [id]);
  assert.deepEqual(r, [
    { kind: "forward", from_user_id: U.shehshadi.id, to_user_ids: [U.basil.id], reason: "fee looks different", version_id: v },
    { kind: "escalate", from_user_id: U.basil.id, to_user_ids: [U.mishal.id], reason: "needs your call on pricing", version_id: v },
  ]);
  // Mishal Sir decides it as the executive reviewer; the record says who acted and for whom.
  await act("mishal", "requestChanges", { task_id: id, version_id: v, reject_reason_tag: "Copy Fix", note: "use the old fee" });
  const g = await one(`SELECT * FROM gate_logs WHERE task_id=$1`, [id]);
  assert.deepEqual([g.gate_type, g.actor_id, g.pending_with, g.is_intervention], ["creative", U.mishal.id, U.shehshadi.id, true]);
  assert.deepEqual((await one(`SELECT forwarded_to FROM tasks WHERE id=$1`, [id])).forwarded_to, []);
  const events = (await db.q(`SELECT action FROM audit_events WHERE entity='task' AND entity_id=$1 ORDER BY id`, [id])).map((e) => e.action);
  assert.ok(["Forwarded for review", "Escalated", "Changes requested"].every((a) => events.includes(a)));
  // Forwarding to both reaches both at once.
  const b = await submitted("campaign");
  await act("shehshadi", "forwardApproval", { task_id: b.id, version_id: await ver(b.id), forward_to: "both", reason: "big launch" });
  assert.deepEqual((await one(`SELECT forwarded_to FROM tasks WHERE id=$1`, [b.id])).forwarded_to, [U.mishal.id, U.basil.id].sort((x, y) => x - y));
  await assert.rejects(act("shehshadi", "forwardApproval", { task_id: b.id, version_id: await ver(b.id), forward_to: "executive", reason: "again" }), /already with them/);
});

test("v5.2 §13.3 Basil sees Shehshadi's queue and can approve from it; the first decision wins", async () => {
  const { pid, id } = await submitted("campaign");
  const queue = await gateQueue(db.q, null);
  assert.ok(queue.some((x) => x.id === id && x.gate === "creative"));
  const v = await ver(id);
  // Concurrent attempts: both start, only one decision is recorded, the other is told it was actioned.
  const results = await Promise.allSettled([
    act("basil", "approve", { task_id: id, version_id: v }),
    act("shehshadi", "approve", { task_id: id, version_id: v }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.match(String((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason), /Already actioned/);
  const g = await db.q(`SELECT actor_id, pending_with, is_intervention FROM gate_logs WHERE task_id=$1`, [id]);
  assert.equal(g.length, 1);
  if (g[0].actor_id === U.basil.id) assert.deepEqual([g[0].pending_with, g[0].is_intervention], [U.shehshadi.id, true]);
  assert.equal((await T(pid, "design")).status, "completed");
});

test("v5.2 §14 leads start discussions, anyone with access replies; comments change nothing and can't be edited", async () => {
  const { pid, id } = await submitted("campaign");
  const before = await T(pid, "design");
  await assert.rejects(act("lal", "addComment", { task_id: id, comment_text: "hi" }), Denied);
  await assert.rejects(act("basil", "addComment", { task_id: id, comment_text: "" }), /Comment is required/);
  await act("basil", "addComment", { task_id: id, comment_text: "Use the brighter photo", refers_to: "version" });
  const c = await one(`SELECT * FROM task_comments ORDER BY id DESC LIMIT 1`);
  assert.deepEqual([c.author_user_id, c.version_id, c.parent_comment_id], [U.basil.id, await ver(id), null]);
  await act("lal", "addComment", { task_id: id, parent_comment_id: c.id, comment_text: "Will do" });
  const reply = await one(`SELECT * FROM task_comments ORDER BY id DESC LIMIT 1`);
  await act("mishal", "addComment", { task_id: id, parent_comment_id: reply.id, comment_text: "Agreed" });
  assert.equal((await one(`SELECT parent_comment_id p FROM task_comments ORDER BY id DESC LIMIT 1`)).p, c.id); // one thread
  assert.deepEqual(await T(pid, "design"), before); // status, gate, priority unchanged
  assert.ok((await db.q(`SELECT 1 FROM notifications WHERE user_id=$1 AND trigger_type='Comment' AND link LIKE $2`, [U.lal.id, `/tasks/${id}#c%`])).length);
  await assert.rejects(db.q(`UPDATE task_comments SET comment_text='changed' WHERE id=$1`, [c.id]), /append-only/);
  await assert.rejects(db.q(`DELETE FROM gate_logs`), /append-only/);
  await db.q(`UPDATE users SET branch_ids=ARRAY(SELECT id FROM branches WHERE name='B') WHERE username='arshad'`);
  await reload();
  await assert.rejects(act("arshad", "addComment", { task_id: id, parent_comment_id: c.id, comment_text: "x" }), /access to this branch/);
  await db.q(`UPDATE users SET branch_ids=NULL`);
  await reload();
});

test("v5.2 §7/§8 14 logins; Abiram and Sai are designers backed by Arshad; gate rights; IST gate times", async () => {
  assert.equal((await one(`SELECT count(*)::int n FROM users WHERE is_active`)).n, 14);
  for (const who of ["abiram", "sai"]) {
    assert.deepEqual([U[who].role, U[who].role_title, U[who].backup_ids], ["designer", "Graphic Designer", [U.arshad.id]]);
  }
  const rights = await db.q(`SELECT username FROM users WHERE can_scope_approve OR can_creative_approve OR can_override ORDER BY id`);
  assert.deepEqual(rights.map((r) => r.username), ["mishal", "basil", "shehshadi"]);
  assert.deepEqual([U.basil.can_scope_approve, U.shehshadi.can_creative_approve, U.mishal.can_override], [true, true, true]);
  const pid = await make("standalone", { owner_design: U.sai.id });
  assert.equal((await T(pid, "design")).assigned_to, U.sai.id);
  const g = await one(`SELECT decided_at, to_char(decided_at_ist, 'YYYY-MM-DD"T"HH24:MI:SS') ist FROM gate_logs ORDER BY id DESC LIMIT 1`);
  assert.equal(g.ist, new Date(+g.decided_at + 330 * 60_000).toISOString().slice(0, 19));
  // Only Mishal Sir grants gate rights; Basil saving an account leaves them as they were.
  const acct = { user_id: U.sai.id, username: "sai", full_name: "Sai", role_title: "Graphic Designer", role: "designer", all_branches: 1, is_active: 1, backup_ids: [U.arshad.id] };
  await act("basil", "saveUser", { ...acct, can_creative_approve: 1 });
  assert.equal((await one(`SELECT can_creative_approve c FROM users WHERE id=$1`, [U.sai.id])).c, false);
});

test("v5.2 upgrade steps run once and an existing database keeps working", async () => {
  const { migrate } = await import("../lib/migrate");
  await migrate(db);
  await migrate(db);
  assert.equal((await one(`SELECT count(*)::int n FROM users WHERE username IN ('abiram','sai')`)).n, 2);
  assert.deepEqual((await db.q(`SELECT name FROM app_migrations ORDER BY name`)).map((r) => r.name), ["v5.2-gate-rights", "v5.2-roster", "v5.2-step-labels"]);
});

// ---------- regression tests for the January 2027 review ----------

test("a blocked task resumes in the state it was in, so 'Changes requested' and its feedback survive", async () => {
  const { pid, id } = await submitted("campaign");
  await act("shehshadi", "requestChanges", { task_id: id, version_id: await ver(id), reject_reason_tag: "Design Polish", note: "Bigger logo" });
  await act("lal", "blockTask", { task_id: id, reason: "Waiting for the logo file" });
  assert.equal((await T(pid, "design")).status, "blocked");
  await act("lal", "unblockTask", { task_id: id });
  const d = await T(pid, "design");
  assert.deepEqual([d.status, d.blocked_reason, d.blocked_from], ["changes_requested", null, null]);
  const social = await T(await make("standalone"), "copy");
  await act("writer", "blockTask", { task_id: social.id, reason: "x" });
  await act("writer", "unblockTask", { task_id: social.id });
  assert.equal((await one(`SELECT status FROM tasks WHERE id=$1`, [social.id])).status, "ready");
});

test("a copy draft is saved without finishing the step", async () => {
  const pid = await make("campaign");
  const c = await T(pid, "copy");
  await act("writer", "saveCopy", { task_id: c.id, headline: "Draft headline" });
  const saved = await T(pid, "copy");
  assert.deepEqual([saved.status, saved.copy.headline], ["in_progress", "Draft headline"]);
  assert.equal((await T(pid, "design")).status, "locked");
});

test("proof corrections need a manager and a reason; due dates stop changing once work is done", async () => {
  const { pid, id } = await submitted("standalone");
  await ok("shehshadi", id);
  const s = await T(pid, "social");
  await act("anal", "completeTask", { task_id: s.id, ...links });
  const fixed = { task_id: s.id, proof_0: L + "1", proof_1: L + "2", proof_2: L + "3", proof_3: L + "4", proof_4: L + "5" };
  await assert.rejects(act("anal", "correctProof", { ...fixed, reason: "typo" }), Denied);
  await assert.rejects(act("basil", "correctProof", fixed), /Reason is required/);
  await act("basil", "correctProof", { ...fixed, reason: "wrong post linked" });
  assert.equal((await T(pid, "social")).proof.Instagram, L + "1");
  await assert.rejects(act("shehshadi", "setDue", { task_id: s.id, due_at: "2027-02-01T10:00" }), /completed/);
  await act("shehshadi", "setDue", { task_id: (await T(pid, "directory")).id, due_at: "2027-02-01T10:00" });
});

test("leave: everyone sets their own, Basil sets his team's, only Mishal Sir sets Basil's or his own level", async () => {
  await act("writer", "toggleLeave", {});
  assert.equal((await one(`SELECT is_on_leave FROM users WHERE id=$1`, [U.writer.id])).is_on_leave, true);
  await act("basil", "toggleLeave", { user_id: U.writer.id });
  assert.equal((await one(`SELECT is_on_leave FROM users WHERE id=$1`, [U.writer.id])).is_on_leave, false);
  await assert.rejects(act("writer", "toggleLeave", { user_id: U.lal.id }), Denied);
  await assert.rejects(act("basil", "toggleLeave", { user_id: U.mishal.id }), Denied);
  await act("mishal", "toggleLeave", { user_id: U.basil.id });
  await act("mishal", "toggleLeave", { user_id: U.basil.id });
  assert.equal((await one(`SELECT is_on_leave FROM users WHERE id=$1`, [U.basil.id])).is_on_leave, false);
});

test("daily checklist, vault removal and read alerts", async () => {
  await assert.rejects(act("mubin", "saveSlot", { slot: 3 }), /note/);
  await act("mubin", "saveSlot", { slot: 3, note: "Price is the main drop-off" });
  await act("writer", "saveSlot", { slot: 1 }); // the writer's notes are optional
  await assert.rejects(act("lal", "saveSlot", { slot: 1 }), Denied);
  await assert.rejects(act("mubin", "saveSlot", { slot: 5, note: "x" }), /doesn't exist/);
  await act("basil", "addAsset", { branch_id: branch, kind: "Colour", label: "Accent", value: "#ff9900" });
  const a = await one(`SELECT max(id) id FROM branch_assets`);
  await assert.rejects(act("writer", "removeAsset", { asset_id: a.id }), Denied);
  await act("shehshadi", "removeAsset", { asset_id: a.id });
  await assert.rejects(act("shehshadi", "removeAsset", { asset_id: a.id }), /already removed/);
  const unread = () => one(`SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND NOT is_read`, [U.basil.id]);
  const first = await one(`SELECT id FROM notifications WHERE user_id=$1 AND NOT is_read ORDER BY id LIMIT 1`, [U.basil.id]);
  const before = (await unread()).n;
  await act("basil", "markRead", { notif_id: first.id });
  assert.equal((await unread()).n, before - 1);
  await act("lal", "markRead", { notif_id: first.id }); // someone else's alert is left alone
  await act("basil", "markRead", {});
  assert.equal((await unread()).n, 0);
});

test("a project routine replays the whole brief on its own dates, and waits at Gate 1", async () => {
  const pid = await make("campaign", { repeat: "weekly", run_day: 1 }, "shehshadi", true);
  const tpl = await one(`SELECT * FROM task_templates ORDER BY id DESC LIMIT 1`);
  assert.equal(tpl.kind, "project");
  const root = await db.tx((q) => runTemplate(q, tpl, "2027-01-11"));
  const p = await one(`SELECT p.* FROM projects p JOIN tasks t ON t.project_id=p.id WHERE t.id=$1`, [root]);
  const orig = await one(`SELECT * FROM projects WHERE id=$1`, [pid]);
  assert.notEqual(p.id, orig.id);
  assert.deepEqual([p.start_date, p.end_date, p.workflow_type, p.name.startsWith(orig.name)], ["2027-01-11", "2027-01-20", "campaign", true]);
  assert.equal((await T(p.id, "scope")).status, "pending_go_ahead");
  assert.equal((await T(p.id, "design")).assigned_to, U.lal.id);
  assert.deepEqual((await T(p.id, "social")).required_proof, ["Instagram", "Facebook", "LinkedIn", "Pinterest", "Other directory"]);
});

test("a project from a missing or other-branch market finding is refused before anything is created", async () => {
  const count = async () => (await one(`SELECT count(*)::int n FROM projects`)).n;
  const before = await count();
  await assert.rejects(make("campaign", { audit_id: 999999 }), /no longer exists/);
  const other = (await one(`SELECT id FROM branches WHERE name='B'`)).id;
  await act("mubin", "logAudit", { branch_id: other, audit_date: "2026-12-05", activity: "Callback", source_tag: "GMB", dropoff: "Trust", leads_checked: 3, feedback: "f" });
  await assert.rejects(make("campaign", { audit_id: (await one(`SELECT max(id) id FROM market_audits`)).id }), /different branch/);
  assert.equal(await count(), before);
});

test("the Spot-check tile and Branch health count the same way as the lists and KPIs beside them", async () => {
  await task("anal", { spot_check_flag: 1 });
  const k = await controlKpis(db.q, null);
  assert.equal(k.spot, (await spotChecks(db.q, null)).filter((t) => t.status !== "completed").length);
  assert.ok(k.spot > 0);
  await task("ajay", { due_at: "2026-01-01T10:00" });
  await act("basil", "rejectScope", { task_id: (await lastTask()).id, reject_reason_tag: "Duplicate" });
  const health = await branchHealth(db.q, null);
  assert.equal(health.reduce((s, b) => s + b.overdue, 0), (await controlKpis(db.q, null)).overdue);
});

test("a damaged password hash fails sign-in instead of crashing it", async () => {
  assert.equal(checkPassword("anything", "not-a-hash"), false);
  assert.equal(checkPassword("anything", ""), false);
  await db.q(`UPDATE users SET password_hash='broken' WHERE username='sai'`);
  assert.deepEqual(await checkLogin(db.q, Input.from({ username: "sai", password: "test-only-password" })), { error: "Username or password is wrong." });
});

test("campaign and video posters get a directory step, left out when Google Business Profile is unticked", async () => {
  const social = ["Instagram", "Facebook", "LinkedIn", "Pinterest", "Other directory"];
  // Campaign without the directory platform: no directory step, and the project closes without one.
  const { pid, id } = await submitted("campaign", { platforms: social });
  assert.equal(await T(pid, "directory"), undefined);
  await ok("shehshadi", id);
  await act("anal", "completeTask", { task_id: (await T(pid, "social")).id, ...links });
  await act("abi", "completeTask", { task_id: (await T(pid, "ads")).id, campaign_id: "C-1" });
  assert.equal((await one(`SELECT status FROM projects WHERE id=$1`, [pid])).status, "completed");
  // A video with every platform: the directory step unlocks after Creative QA, and the project waits for it.
  const vid = await make("video");
  await act("writer", "copyReady", { task_id: (await T(vid, "copy")).id, hook: "h", scenes: "s", voice_over: "v", on_screen: "o", caption: "c", hashtags: "#" });
  const shoot = (await T(vid, "shoot")).id;
  await act("adarsh", "enterShootTime", { task_id: shoot, start_at: "2026-12-02T10:00", end_at: "2026-12-02T11:00", reason: "Traffic" });
  await act("adarsh", "completeShoot", { task_id: shoot, raw_url: L });
  const edit = (await T(vid, "edit")).id;
  await act("adarsh", "submitVersion", { task_id: edit, link_0: L });
  await ok("shehshadi", edit);
  const dir = await T(vid, "directory");
  assert.deepEqual([dir.status, dir.assigned_to, dir.required_proof], ["ready", U.ajay.id, ["Google Business Profile"]]);
  await act("anal", "completeTask", { task_id: (await T(vid, "social")).id, ...links });
  assert.equal((await T(vid, "parent")).status, "in_progress");
  await act("ajay", "completeTask", { task_id: dir.id, proof_0: L });
  assert.equal((await T(vid, "parent")).status, "completed");
  // Something has to go live somewhere.
  await assert.rejects(make("standalone", { platforms: [] }), /at least one platform/);
});
