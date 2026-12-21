import { test, before } from "node:test";
import assert from "node:assert/strict";
import { openDb, type Db } from "../lib/db";
import { Denied, Input } from "../lib/form";
import { OPS, sweepAlerts, type OpName, type User } from "../lib/services";
import { PLATFORMS } from "../lib/config";
import { checkLogin } from "../lib/login";
import { finishedByDay, listTasks, monthlyReport, search, weekPlan } from "../lib/queries";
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

async function make(type: string, extra: Record<string, unknown> = {}, who = "shehshadi") {
  await act(who, "createProject", {
    name: `P${++n}`, workflow_type: type, branch_id: branch, language: "EN", goal: "g", brief_text: "b", start_date: "2026-12-01", end_date: "2026-12-10",
    platforms: Object.values(PLATFORMS).flat(), ...Object.fromEntries(Object.entries(owners).map(([k, v]) => [`owner_${k}`, U[v].id])), ...extra,
  });
  return (await one(`SELECT id FROM projects WHERE name=$1`, [`P${n}`])).id as number;
}
async function submitted(type: string, extra = {}, who = "shehshadi") {
  const pid = await make(type, extra, who);
  await act("writer", "copyReady", { task_id: (await T(pid, "copy")).id, ...copy });
  const d = await T(pid, "design");
  await act("lal", "submitVersion", { task_id: d.id, link_0: L, link_1: L, link_2: L });
  return { pid, id: d.id as number };
}
const ok = async (who: string, id: number, extra = {}) => act(who, "approve", { task_id: id, version_id: await ver(id), ...extra });
const links = { proof_0: L, proof_1: L, proof_2: L };

before(async () => {
  db = await openDb(process.env.TEST_DATABASE_URL, "memory://");
  await reload();
  await act("basil", "saveBranch", { name: "A", city: "x", default_lang: "EN", is_active: 1 });
  await act("basil", "saveBranch", { name: "B", city: "x", default_lang: "EN", is_active: 1 });
  branch = (await one(`SELECT id FROM branches WHERE name='A'`)).id;
});

test("sample data shows every task status and fills last month's report", async () => {
  const seen = (await db.q(`SELECT DISTINCT status FROM tasks`)).map((r) => r.status).sort();
  assert.deepEqual(seen, ["blocked", "changes_requested", "completed", "in_progress", "locked", "pending_approval", "ready"]);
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
  assert.deepEqual(keys, ["brief", "copy", "design", "approval", "social", "ads"]);
  assert.equal((await T(pid, "copy")).status, "ready");
  await assert.rejects(act("lal", "startTask", { task_id: (await T(pid, "design")).id }), /locked until/);
});

test("copy ready names missing fields", async () => {
  const id = (await T(await make("campaign"), "copy")).id;
  await assert.rejects(act("writer", "copyReady", { task_id: id, headline: "x" }), /Sub-copy, CTA/);
});

test("QA-03..05 standalone: two children, no ads, parent closes only after both", async () => {
  const { pid, id } = await submitted("standalone");
  await ok("mishal", id, { override_reason: "urgent" });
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
    db.q(`INSERT INTO tasks (project_id,branch_id,stage_key,stage_type,title,status,created_by) VALUES ($1,$2,$3,$4,'x','ready',1)`, [pid, branch, key, type]);
  await assert.rejects(ins("ads", "ads"), /check constraint/);
  await assert.rejects(ins("social", "social"), /unique constraint/);
});

test("QA-06/07/13 three tiers in order; approval locks the creative; reopening revokes it", async () => {
  const { pid, id } = await submitted("campaign");
  await ok("shehshadi", id);
  assert.equal((await T(pid, "design")).approval_tier, 2);
  await assert.rejects(ok("shehshadi", id), Denied);
  await ok("basil", id);
  assert.equal((await T(pid, "design")).approval_tier, 3);
  assert.equal((await T(pid, "social")).status, "locked");
  await ok("mishal", id);
  assert.equal((await T(pid, "approval")).status, "completed");
  assert.equal((await T(pid, "ads")).status, "ready");
  await assert.rejects(act("lal", "submitVersion", { task_id: id, link_0: L, link_1: L, link_2: L }), /completed/);
  await assert.rejects(act("abi", "completeTask", { task_id: (await T(pid, "ads")).id }), /Campaign ID/);
  await assert.rejects(act("shehshadi", "reopenCreative", { task_id: id, reason: "x" }), Denied);
  await act("basil", "reopenCreative", { task_id: id, reason: "price typo" });
  assert.equal((await T(pid, "social")).status, "locked");
  await act("lal", "submitVersion", { task_id: id, link_0: L, link_1: L, link_2: L });
  assert.equal((await T(pid, "design")).approval_tier, 1);
});

test("QA-08 without final sign-off Basil's approval is final; tier 1 can't waive it", async () => {
  const a = await submitted("campaign", { skip_final_signoff: 1 }, "basil");
  await ok("basil", a.id, { override_reason: "fast track" });
  assert.equal((await T(a.pid, "design")).status, "completed");
  const b = await submitted("campaign", { skip_final_signoff: 1 }, "shehshadi");
  await ok("basil", b.id, { override_reason: "fast track" });
  assert.equal((await T(b.pid, "design")).approval_tier, 3);
});

test("QA-09 Mishal Sir's bypass is recorded and needs a reason", async () => {
  const { id } = await submitted("campaign");
  await assert.rejects(ok("mishal", id), /reason/);
  await ok("mishal", id, { override_reason: "launch today" });
  const rows = await db.q(`SELECT decision, auto_bypassed_by FROM approvals WHERE task_id=$1 ORDER BY tier_level`, [id]);
  assert.deepEqual(rows.map((r) => r.decision), ["Bypassed", "Bypassed", "Approved"]);
  assert.equal(rows[0].auto_bypassed_by, U.mishal.id);
});

test("QA-10/11 changes need a tag and note; stale versions are refused", async () => {
  const { pid, id } = await submitted("campaign");
  const v1 = await ver(id);
  await assert.rejects(act("shehshadi", "requestChanges", { task_id: id, version_id: v1, reason_tag: "Design" }), /note/);
  await assert.rejects(act("shehshadi", "requestChanges", { task_id: id, version_id: v1, note: "x" }), /Reason/);
  await ok("shehshadi", id);
  await act("basil", "requestChanges", { task_id: id, version_id: v1, reason_tag: "Design", note: "logo" });
  const d = await T(pid, "design");
  assert.deepEqual([d.status, d.approval_tier, d.revision_count], ["changes_requested", null, 1]);
  await act("lal", "submitVersion", { task_id: id, link_0: L, link_1: L, link_2: L });
  assert.equal((await T(pid, "design")).approval_tier, 1);
  await assert.rejects(act("shehshadi", "approve", { task_id: id, version_id: v1 }), /newer version/);
});

test("a Copy rejection goes to the writer, then back to the designer", async () => {
  const { pid, id } = await submitted("campaign");
  await act("shehshadi", "requestChanges", { task_id: id, version_id: await ver(id), reason_tag: "Copy", note: "spelling" });
  assert.equal((await T(pid, "copy")).status, "changes_requested");
  assert.equal((await T(pid, "design")).status, "locked");
  await act("writer", "copyReady", { task_id: (await T(pid, "copy")).id, ...copy, headline: "fixed" });
  assert.equal((await T(pid, "design")).status, "changes_requested");
});

test("QA-12 an SLA breach alerts each approver once and stays pending", async () => {
  const { pid, id } = await submitted("campaign");
  await db.q(`UPDATE tasks SET tier_since=now()-interval '25 hours' WHERE id=$1`, [id]);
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
  await act("shehshadi", "requestChanges", { task_id: e.id, version_id: await ver(e.id), reason_tag: "Copy", note: "caption" });
  await act("writer", "copyReady", { task_id: (await T(pid, "copy")).id, ...script });
  assert.equal((await T(pid, "edit")).status, "changes_requested");
  await act("adarsh", "submitVersion", { task_id: e.id, link_0: L });
  await ok("mishal", e.id, { override_reason: "x" });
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
  await act("shehshadi", "createTask", { branch_id: branch, meeting_id: m.id, title: "follow up", assigned_to: U.lal.id, due_at: "2026-12-06T17:00" });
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
  await assert.rejects(
    act("shehshadi", "createTask", { branch_id: branch, title: "t", assigned_to: U.lal.id, due_at: "2026-12-06T17:00", priority: "High", reason: "x" }), Denied);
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
  await act("shehshadi", "requestChanges", { task_id: a.id, version_id: await ver(a.id), reason_tag: "Copy", note: "n" });
  await db.q(`UPDATE users SET is_active=true`);
  assert.deepEqual([(await T(a.pid, "copy")).assigned_to, (await T(a.pid, "copy")).status, (await told(c)).length], [null, "changes_requested", 1]);
  const b = await submitted("campaign");
  await ok("mishal", b.id, { override_reason: "x" });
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

test("approvers only hear about branches they can open; with none, the next tier is told", async () => {
  const told = async (id: number) =>
    (await db.q(`SELECT u.username n FROM notifications x JOIN users u ON u.id=x.user_id WHERE x.trigger_type IN ('PendingApproval','SLABreach') AND x.link=$1 ORDER BY x.id`, [`/tasks/${id}`])).map((r) => r.n);
  await db.q(`UPDATE users SET branch_ids=ARRAY(SELECT id FROM branches WHERE name='B') WHERE username='shehshadi'`);
  const { id } = await submitted("campaign", {}, "basil");
  await db.q(`UPDATE tasks SET tier_since=now()-interval '25 hours' WHERE id=$1`, [id]);
  await sweepAlerts(db.q);
  assert.deepEqual(await told(id), ["basil", "basil"]);
  await db.q(`UPDATE users SET branch_ids=NULL`);
});

test("task lists leave out finished work unless asked", async () => {
  const count = async (status?: string) => (await listTasks(db.q, null, { status })).length;
  const before = await count("recent"); // the sample data already has older finished work
  await db.q(`UPDATE tasks SET completed_at=now()-interval '31 days' WHERE id=(SELECT max(id) FROM tasks WHERE status='completed' AND stage_type='brief')`);
  const [all, done, open, recent] = [await count(), await count("completed"), await count("open"), await count("recent")];
  assert.deepEqual([open, recent], [all - done, before - 1]);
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
