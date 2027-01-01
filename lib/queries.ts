// Reads shared by several screens. `branches` is null for "all branches", otherwise the ids to include.
// The KPI meanings here are the single definition used by dashboards and exports.
import type { Q, Row } from "./db";
import { AUTOMATIC, PUBLISHING, SLA_HOURS } from "./config";
import { istDate } from "./time";
import { LEAD_LOAD } from "./services";

export type Scope = number[] | null;

/** Steps the system runs by itself (see config AUTOMATIC), as a SQL list. */
const AUTO = `(${AUTOMATIC.map((x) => `'${x}'`).join(",")})`;
/** Statuses where the owner can't act: not unlocked yet, waiting for Gate 1, refused at Gate 1, or done. */
const IDLE = `('completed','locked','pending_go_ahead','rejected')`;

const TASK = `
  SELECT t.*, b.name AS branch, p.name AS project, p.workflow_type, u.full_name AS owner, u.is_on_leave AS owner_on_leave,
    cu.full_name AS creator, pre.title AS waiting_for,
    (t.due_at < now() AND t.status NOT IN ${IDLE}) AS overdue,
    (t.gate IS NOT NULL AND t.gate_since < now() - interval '${SLA_HOURS} hours') AS sla_breached,
    (SELECT max(d.due_at) FROM tasks d WHERE d.predecessor_id=t.id) AS downstream_due,
    (SELECT v.label FROM creative_versions v WHERE v.task_id=t.id ORDER BY v.version_no DESC LIMIT 1) AS version_label,
    (SELECT array_agg(f.full_name ORDER BY f.id) FROM users f WHERE f.id=ANY(t.forwarded_to)) AS forwarded_names
  FROM tasks t JOIN branches b ON b.id=t.branch_id JOIN users cu ON cu.id=t.created_by_user_id
  LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN users u ON u.id=t.assigned_to LEFT JOIN tasks pre ON pre.id=t.predecessor_id`;

/** Queue order: today's Top Focus, then priority, then the deadline of whoever is waiting on it. */
const ORDER = `ORDER BY (t.focus_date IS NOT DISTINCT FROM (now() AT TIME ZONE 'Asia/Kolkata')::date) DESC,
  array_position(ARRAY['Critical','High','Medium','Low'], t.priority) NULLS LAST, coalesce(downstream_due, due_at), t.id`;
const wrap = (where: string) => `SELECT * FROM (${TASK} WHERE ${where}) t ${ORDER}`;

export const getTask = async (q: Q, id: number) => (await q(`${TASK} WHERE t.id=$1`, [id]))[0] as Row | undefined;

export const myTasks = (q: Q, userId: number, b: Scope) =>
  q(wrap(`t.assigned_to=$1 AND t.stage_type NOT IN ${AUTO} AND t.status NOT IN ${IDLE} AND ($2::int[] IS NULL OR t.branch_id=ANY($2))`), [userId, b]);

/** Everything waiting at Gate 1 or Gate 2, oldest first. Each screen picks what its viewer may act on. */
export const gateQueue = (q: Q, b: Scope) =>
  q(`SELECT * FROM (${TASK} WHERE t.gate IS NOT NULL AND ($1::int[] IS NULL OR t.branch_id=ANY($1))) t ORDER BY gate_since, id`, [b]);

/** The viewer's own share of the gate queue, as the Approvals badge counts it. */
export function mine(queue: Row[], u: { id: number; can_scope_approve: boolean; can_creative_approve: boolean }) {
  return queue.filter((t) =>
    (t.gate === "scope" && u.can_scope_approve) || (t.gate === "creative" && (u.can_creative_approve || t.forwarded_to.includes(u.id))));
}

/** Work the viewer created that is waiting for, or was refused at, Gate 1. */
export const myRequests = (q: Q, userId: number) =>
  q(wrap(`t.created_by_user_id=$1 AND t.status IN ('pending_go_ahead','rejected') AND t.stage_type <> 'parent'`), [userId]);

/** Basil's dashboard: what passed Gate 1 by Auto-Go-Ahead in the last 14 days. */
export const autoGoAheads = (q: Q, b: Scope) =>
  q(`SELECT * FROM (${TASK} WHERE t.is_auto_go_ahead AND t.stage_type IN ('note','scope') AND t.created_at > now() - interval '14 days'
       AND ($1::int[] IS NULL OR t.branch_id=ANY($1))) t ORDER BY created_at DESC, id DESC`, [b]);

/** KPI: flagged for Basil's spot-check, counted once per creative or one-off task. The Control Tower tile and list share it. */
const SPOT_CHECK = `t.spot_check_flag AND (t.stage_type IN ('design','edit') OR t.project_id IS NULL)`;

/** Basil's dashboard: flagged high-impact work, one row per creative (or one-off task), until a week after it is done. */
export const spotChecks = (q: Q, b: Scope) =>
  q(`SELECT * FROM (${TASK} WHERE ${SPOT_CHECK}
       AND (t.status <> 'completed' OR t.completed_at > now() - interval '7 days') AND ($1::int[] IS NULL OR t.branch_id=ANY($1))) t
     ORDER BY status='completed', due_at, id`, [b]);

/** Recent Gate 1, Gate 2 and override decisions, with who decided and for whom. */
export const gateDecisions = (q: Q, b: Scope, limit = 50) =>
  q(`SELECT g.*, t.title, t.stage_type, v.label, a.full_name AS actor, w.full_name AS pending_name FROM gate_logs g JOIN tasks t ON t.id=g.task_id
       LEFT JOIN creative_versions v ON v.id=g.version_id LEFT JOIN users a ON a.id=g.actor_id LEFT JOIN users w ON w.id=g.pending_with
     WHERE ($1::int[] IS NULL OR t.branch_id=ANY($1)) ORDER BY g.id DESC LIMIT $2`, [b, limit]);

/** Everything the gates recorded for a task: decisions and referrals, oldest first, for its timeline. */
export async function gateTrail(q: Q, ids: number[]) {
  const [logs, referrals] = await Promise.all([
    q(`SELECT g.*, a.full_name AS actor, w.full_name AS pending_name, v.label FROM gate_logs g LEFT JOIN users a ON a.id=g.actor_id
         LEFT JOIN users w ON w.id=g.pending_with LEFT JOIN creative_versions v ON v.id=g.version_id WHERE g.task_id=ANY($1) ORDER BY g.id`, [ids]),
    q(`SELECT r.*, f.full_name AS sender, v.label, (SELECT array_agg(x.full_name ORDER BY x.id) FROM users x WHERE x.id=ANY(r.to_user_ids)) AS recipients
         FROM gate_referrals r JOIN users f ON f.id=r.from_user_id JOIN creative_versions v ON v.id=r.version_id WHERE r.task_id=ANY($1) ORDER BY r.id`, [ids]),
  ]);
  return { logs, referrals };
}

export const comments = (q: Q, taskId: number) =>
  q(`SELECT c.*, u.full_name AS author, u.role_title, v.label AS version_label FROM task_comments c JOIN users u ON u.id=c.author_user_id
       LEFT JOIN creative_versions v ON v.id=c.version_id WHERE c.task_id=$1 ORDER BY c.id`, [taskId]);

export const templates = (q: Q, b: Scope) =>
  q(`SELECT t.*, b.name AS branch, c.full_name AS creator, a.full_name AS approver,
       (SELECT max(r.run_date) FROM template_runs r WHERE r.template_id=t.id) AS last_run,
       (SELECT count(*) FROM template_runs r WHERE r.template_id=t.id AND r.task_id IS NOT NULL)::int AS runs
     FROM task_templates t JOIN branches b ON b.id=t.branch_id JOIN users c ON c.id=t.created_by LEFT JOIN users a ON a.id=t.pre_approved_by
     WHERE ($1::int[] IS NULL OR t.branch_id=ANY($1)) ORDER BY t.is_active DESC, t.id DESC`, [b]);

export type TaskFilter = { status?: string; owner?: number | null; priority?: string; project?: number | null; show?: string; workflow?: string };
/** `status` also takes "open" (not completed or refused) and "recent" (open, or completed in the last 30 days). */
export const listTasks = (q: Q, b: Scope, f: TaskFilter) =>
  q(wrap(`t.stage_type<>'parent' AND ($1::int[] IS NULL OR t.branch_id=ANY($1)) AND ($2::text IS NULL OR t.status=$2 OR ($2 IN ('open','recent') AND t.status NOT IN ('completed','rejected')) OR ($2='recent' AND t.completed_at > now() - interval '30 days')) AND ($3::int IS NULL OR t.assigned_to=$3)
     AND ($4::text IS NULL OR coalesce(t.priority,'None')=$4) AND ($5::int IS NULL OR t.project_id=$5) AND ($6::text IS NULL OR p.workflow_type=$6)
     AND ($7::text IS NULL OR ($7='overdue' AND ${OVERDUE}) OR ($7='proof' AND ${MISSING_PROOF}))`),
    [b, f.status || null, f.owner ?? null, f.priority || null, f.project ?? null, f.workflow || null, f.show || null]);

// KPI: overdue = past due and still open. Locked or not-yet-approved tasks don't count, because their owner can't act yet.
const OVERDUE = `t.due_at < now() AND t.status NOT IN ${IDLE} AND t.stage_type NOT IN ${AUTO}`;
// KPI: missing proof = a publishing task that is unlocked but not closed (closing requires the proof).
const MISSING_PROOF = `t.stage_type = ANY('{${PUBLISHING.join(",")}}'::text[]) AND t.status IN ('ready','in_progress','blocked','changes_requested')`;

export async function controlKpis(q: Q, b: Scope) {
  const inB = (c: string) => `($1::int[] IS NULL OR ${c}=ANY($1))`;
  const [k] = await q(
    `SELECT
      (SELECT count(*) FROM tasks t WHERE t.gate='scope' AND ${inB("t.branch_id")})::int AS scope,
      (SELECT count(*) FROM tasks t WHERE t.gate='creative' AND ${inB("t.branch_id")})::int AS creative,
      (SELECT count(*) FROM tasks t WHERE t.gate IS NOT NULL AND t.gate_since < now() - interval '${SLA_HOURS} hours' AND ${inB("t.branch_id")})::int AS sla,
      (SELECT count(*) FROM tasks t WHERE ${SPOT_CHECK} AND t.status<>'completed' AND ${inB("t.branch_id")})::int AS spot,
      (SELECT count(*) FROM tasks t WHERE t.is_auto_go_ahead AND t.stage_type IN ('note','scope') AND t.created_at > now() - interval '7 days' AND ${inB("t.branch_id")})::int AS auto,
      (SELECT count(*) FROM gate_logs g JOIN tasks t ON t.id=g.task_id WHERE g.gate_type='override' AND g.decided_at > now() - interval '30 days' AND ${inB("t.branch_id")})::int AS overrides,
      (SELECT count(*) FROM tasks t WHERE ${OVERDUE} AND ${inB("t.branch_id")})::int AS overdue,
      (SELECT count(*) FROM tasks t WHERE ${MISSING_PROOF} AND ${inB("t.branch_id")})::int AS proof,
      (SELECT count(*) FROM market_audits a WHERE a.flagged AND a.linked_task_id IS NULL AND ${inB("a.branch_id")})::int AS dropoff,
      (SELECT count(*) FROM users WHERE is_on_leave AND is_active)::int AS leave,
      (SELECT count(*) FROM shoot_logs s WHERE s.status='in_field' AND ${inB("s.branch_id")})::int AS shoots`, [b]);
  return k;
}

/** Executive view: open and overdue work per active branch, with the same meanings as the Control Tower KPIs. */
export const branchHealth = (q: Q, b: Scope) =>
  q(`SELECT b.id, b.name, (count(t.id) FILTER (WHERE t.status NOT IN ${IDLE}))::int AS open,
       (count(t.id) FILTER (WHERE ${OVERDUE}))::int AS overdue
     FROM branches b LEFT JOIN tasks t ON t.branch_id=b.id AND t.stage_type NOT IN ${AUTO}
     WHERE b.is_active AND ($1::int[] IS NULL OR b.id=ANY($1)) GROUP BY b.id ORDER BY overdue DESC, b.name`, [b]);

export const liveShoots = (q: Q, b: Scope) =>
  q(`SELECT s.*, u.full_name AS shooter, b.name AS branch, t.title FROM shoot_logs s JOIN users u ON u.id=s.shooter_id JOIN branches b ON b.id=s.branch_id
     JOIN tasks t ON t.id=s.task_id WHERE s.status='in_field' AND ($1::int[] IS NULL OR s.branch_id=ANY($1))`, [b]);

export const workload = (q: Q, b: Scope) =>
  q(`SELECT u.id, u.full_name, u.role_title, u.is_on_leave, u.backup_ids,
       EXISTS (SELECT 1 FROM shoot_logs s WHERE s.shooter_id=u.id AND s.status='in_field') AS on_shoot,
       count(t.id)::int AS open, (count(t.id) FILTER (WHERE t.due_at<now()))::int AS overdue,
       (count(t.id) FILTER (WHERE t.priority IN ('Critical','High')))::int AS urgent,
       (SELECT count(*) FROM daily_slots d WHERE d.user_id=u.id AND d.slot_date=$2::text::date)::int AS slots, u.role
     FROM users u LEFT JOIN tasks t ON t.assigned_to=u.id AND t.status NOT IN ('completed','locked','pending_approval','pending_go_ahead','rejected') AND t.stage_type NOT IN ${AUTO}
       AND ($1::int[] IS NULL OR t.branch_id=ANY($1))
     WHERE u.is_active GROUP BY u.id ORDER BY u.id`, [b, istDate()]);

export const leadLoad = (q: Q) => q(LEAD_LOAD, [istDate()]);

export const audits = (q: Q, b: Scope, from: string, to: string) =>
  q(`SELECT a.*, b.name AS branch, u.full_name AS analyst, t.status AS task_status FROM market_audits a JOIN branches b ON b.id=a.branch_id
     JOIN users u ON u.id=a.logged_by LEFT JOIN tasks t ON t.id=a.linked_task_id
     WHERE a.audit_date BETWEEN $2 AND $3 AND ($1::int[] IS NULL OR a.branch_id=ANY($1)) ORDER BY a.audit_date DESC, a.id DESC`, [b, from, to]);

export const slotNotes = (q: Q, date: string) =>
  q(`SELECT d.*, u.full_name FROM daily_slots d JOIN users u ON u.id=d.user_id WHERE d.slot_date=$1 AND u.role='analyst' ORDER BY d.slot`, [date]);

export const history = (q: Q, entity: string, id: number) =>
  q(`SELECT e.*, u.full_name AS actor FROM audit_events e LEFT JOIN users u ON u.id=e.actor_id WHERE e.entity=$1 AND e.entity_id=$2 ORDER BY e.id DESC`, [entity, id]);

// ---------- monthly report ----------
export type ReportFilter = { month: string; branches: Scope; employee: number | null };
export async function monthlyReport(q: Q, f: ReportFilter) {
  // $1 month start, $2 branches, $3 employee. A record belongs to the IST month it finished in.
  const p = [`${f.month}-01`, f.branches, f.employee];
  const inMonth = (col: string) => `date_trunc('month', ${col} AT TIME ZONE 'Asia/Kolkata') = date_trunc('month', $1::text::date::timestamp)`;
  const inBranch = (col: string) => `($2::int[] IS NULL OR ${col}=ANY($2))`;
  const published = await q(
    `SELECT t.id, t.title, t.stage_type, t.proof, t.completed_at, b.name AS branch, u.full_name AS owner FROM tasks t
     JOIN branches b ON b.id=t.branch_id LEFT JOIN users u ON u.id=t.assigned_to
     WHERE t.status='completed' AND t.stage_type=ANY('{${PUBLISHING.join(",")}}'::text[]) AND ${inMonth("t.completed_at")} AND ${inBranch("t.branch_id")}
       AND ($3::int IS NULL OR t.assigned_to=$3) ORDER BY t.completed_at`, p);
  const meetings = await q(
    `SELECT m.*, b.name AS branch, u.full_name AS organizer FROM meetings m JOIN branches b ON b.id=m.branch_id JOIN users u ON u.id=m.organizer_id
     WHERE m.status='completed' AND ${inMonth("m.start_at")} AND ${inBranch("m.branch_id")}
       AND ($3::int IS NULL OR m.organizer_id=$3 OR $3=ANY(m.attendee_ids)) ORDER BY m.start_at`, p);
  const shoots = await q(
    `SELECT s.*, b.name AS branch, u.full_name AS shooter, t.title FROM shoot_logs s JOIN branches b ON b.id=s.branch_id JOIN users u ON u.id=s.shooter_id
     JOIN tasks t ON t.id=s.task_id WHERE s.status='completed' AND ${inMonth("s.start_at")} AND ${inBranch("s.branch_id")}
       AND ($3::int IS NULL OR s.shooter_id=$3) ORDER BY s.start_at`, p);
  // Backlog is as of now, not month end: footage is in, the edit isn't approved yet.
  const backlog = await q(
    `SELECT t.id, t.title, t.status, t.due_at, b.name AS branch, u.full_name AS owner FROM tasks t JOIN branches b ON b.id=t.branch_id LEFT JOIN users u ON u.id=t.assigned_to
     WHERE t.stage_type='edit' AND t.status<>'completed' AND EXISTS (SELECT 1 FROM tasks s WHERE s.project_id=t.project_id AND s.stage_type='shoot' AND s.status='completed')
       AND ${inBranch("t.branch_id")} AND ($3::int IS NULL OR t.assigned_to=$3) AND $1::text IS NOT NULL ORDER BY t.due_at`, p);
  const priorities = await q(
    `SELECT e.at, e.detail, e.before->>'priority' AS old, e.after->>'priority' AS new, a.full_name AS actor, t.id, t.title, b.name AS branch
     FROM audit_events e JOIN tasks t ON e.entity='task' AND t.id=e.entity_id JOIN branches b ON b.id=t.branch_id JOIN users a ON a.id=e.actor_id
     WHERE e.action IN ('Priority set','Priority changed') AND ${inMonth("e.at")} AND ${inBranch("t.branch_id")} AND ($3::int IS NULL OR t.assigned_to=$3) ORDER BY e.at`, p);
  const sum = (rows: Row[]) => rows.reduce((n: number, r: Row) => n + r.duration_mins, 0);
  return { published, meetings, shoots, backlog, priorities, meetingMins: sum(meetings), shootMins: sum(shoots) };
}

// ---------- search and dashboard cards ----------
export const search = (q: Q, b: Scope, term: string) =>
  q<{ kind: string; title: string; sub: string; href: string }>(
    `(SELECT 'projects' AS kind, p.name AS title, b.name AS sub, '/projects/' || p.id AS href FROM projects p JOIN branches b ON b.id=p.branch_id
       WHERE (p.name ILIKE $2 OR b.name ILIKE $2) AND ($1::int[] IS NULL OR p.branch_id=ANY($1)) ORDER BY p.status, p.id DESC LIMIT 5)
     UNION ALL
     (SELECT t.stage_type, t.title, b.name || coalesce(', ' || u.full_name, ''), '/tasks/' || t.id FROM tasks t JOIN branches b ON b.id=t.branch_id LEFT JOIN users u ON u.id=t.assigned_to
       WHERE t.title ILIKE $2 AND t.stage_type NOT IN ('parent','approval','scope','brief') AND ($1::int[] IS NULL OR t.branch_id=ANY($1)) ORDER BY t.status='completed', t.id DESC LIMIT 8)
     UNION ALL
     (SELECT 'meetings', m.title, b.name, '/meetings/' || m.id FROM meetings m JOIN branches b ON b.id=m.branch_id
       WHERE m.title ILIKE $2 AND ($1::int[] IS NULL OR m.branch_id=ANY($1)) ORDER BY m.planned_at DESC LIMIT 4)`,
    [b, `%${term.replace(/[\\%_]/g, "\\$&")}%`]);

/** Monday to Sunday of this week: open work due, planned shoots and meetings. `user` null = everyone. */
export async function weekPlan(q: Q, b: Scope, user: number | null) {
  const now = new Date(`${istDate()}T00:00:00Z`);
  const dates = Array.from({ length: 7 }, (_, i) => new Date(+now + (i - ((now.getUTCDay() + 6) % 7)) * 86_400_000).toISOString().slice(0, 10));
  const rows = await q(
    `SELECT x.*, to_char(x.at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, br.name AS branch FROM (
       SELECT t.stage_type AS kind, t.title, t.due_at AS at, t.branch_id, '/tasks/' || t.id AS href, 'Due' AS verb FROM tasks t
         WHERE t.status NOT IN ${IDLE} AND t.stage_type NOT IN ${AUTO} AND ($2::int IS NULL OR t.assigned_to=$2)
       UNION ALL SELECT 'shoots', t.title, s.planned_at, s.branch_id, '/tasks/' || t.id, 'Shoot' FROM shoot_logs s JOIN tasks t ON t.id=s.task_id
         WHERE s.status<>'completed' AND ($2::int IS NULL OR s.shooter_id=$2)
       UNION ALL SELECT 'meetings', m.title, m.planned_at, m.branch_id, '/meetings/' || m.id, 'Meeting' FROM meetings m
         WHERE $2::int IS NULL OR m.organizer_id=$2 OR $2=ANY(m.attendee_ids)
     ) x JOIN branches br ON br.id=x.branch_id
     WHERE (x.at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $3::text::date AND $4::text::date AND ($1::int[] IS NULL OR x.branch_id=ANY($1)) ORDER BY x.at, x.href`,
    [b, user, dates[0], dates[6]]);
  return dates.map((date) => ({ date, items: rows.filter((r) => r.day === date) }));
}

/** Steps finished on each of the last 7 days, and in the 7 days before that. Gate steps repeat other work, so they don't count. */
export async function finishedByDay(q: Q, b: Scope) {
  const rows = await q(
    `SELECT to_char(d, 'YYYY-MM-DD') AS date, count(t.id)::int AS n FROM generate_series($2::text::date - 13, $2::text::date, interval '1 day') d
     LEFT JOIN tasks t ON (t.completed_at AT TIME ZONE 'Asia/Kolkata')::date=d::date AND t.status='completed' AND t.stage_type NOT IN ${AUTO} AND ($1::int[] IS NULL OR t.branch_id=ANY($1))
     GROUP BY d ORDER BY d`, [b, istDate()]);
  return { days: rows.slice(7) as { date: string; n: number }[], before: rows.slice(0, 7).reduce((s: number, r: Row) => s + r.n, 0) as number };
}
