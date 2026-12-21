import Link from "next/link";
import type { Row } from "@/lib/db";
import { SKILL_TAG, STATUS } from "@/lib/config";
import { ago, fmtDateTime, istDate } from "@/lib/time";
import { isHttps } from "@/lib/form";
import { Avatar } from "./avatar";
import { Icon } from "./icon";

export const Status = ({ value }: { value: string }) => <span className={`chip s-${value}`}>{STATUS[value] ?? value}</span>;
const STARS: Record<string, number> = { Critical: 3, High: 2, Medium: 1 };
export const Priority = ({ value }: { value: string | null }) => {
  const n = STARS[value ?? ""] ?? 0;
  return (
    <span className={`prio p-${value ?? "None"}`} title={value ?? "Unprioritised"}>
      <span aria-hidden className="stars">{"★".repeat(n)}<i>{"☆".repeat(3 - n)}</i></span> {value ?? <span className="sr-only">Unprioritised</span>}
    </span>
  );
};

export function Head({ title, sub, children }: { title: React.ReactNode; sub?: string; children?: React.ReactNode }) {
  return <header className="head"><div><h1>{title}</h1>{sub && <p className="muted">{sub}</p>}</div>{children && <div className="row">{children}</div>}</header>;
}
export function Section({ title, count, children, id, dark }: { title: string; count?: number; children: React.ReactNode; id?: string; dark?: boolean }) {
  return <section className={dark ? "section dark" : "section"} id={id}><h2>{title}{count !== undefined && <span className="count">{count}</span>}</h2>{children}</section>;
}
export const Empty = ({ children }: { children: React.ReactNode }) => <p className="empty">{children}</p>;

/** Project first, because "Poster design" opens half the titles. One-off tasks keep their own title. */
export const TaskName = ({ task: t }: { task: Row }) => (t.project ? <>{t.project}<span className="muted"> · {t.title.split(":")[0]}</span></> : <>{t.title}</>);

/** Free text or a link; only https values become clickable. */
export const Value = ({ v }: { v: string }) =>
  isHttps(v) ? <a href={v} target="_blank" rel="noreferrer" className="break">{v}</a> : <span className="break pre">{v}</span>;

export function TaskList({ tasks, empty, showOwner = true, showSkill = false, inProject = false }: { tasks: Row[]; empty: string; showOwner?: boolean; showSkill?: boolean; inProject?: boolean }) {
  if (!tasks.length) return <Empty>{empty}</Empty>;
  const today = istDate();
  return (
    <ul className="tasks">
      {tasks.map((t) => (
        <li key={t.id} className={`p-${t.priority ?? "None"}`}>
          <span className={`tile s-${t.status}`}><Icon name={t.stage_type} /></span>
          <div className="grow">
            <Link href={`/tasks/${t.id}`} className="title">{inProject ? t.title.split(":")[0] : <TaskName task={t} />}</Link>
            <div className="meta">
              {t.focus_date === today && <b className="focus">Top Focus</b>}
              {showSkill && SKILL_TAG[t.stage_type] && <span className="tag">{SKILL_TAG[t.stage_type]}</span>}
              <span>{t.branch}</span>
              {showOwner && <span>{t.owner && <Avatar name={t.owner} />}{t.owner ?? "No owner"}{t.owner_on_leave && " (on leave)"}</span>}
              {t.due_at && t.status !== "completed" && <span className={t.overdue ? "late" : ""}>{t.overdue ? "Overdue since" : "Due"} {fmtDateTime(t.due_at)}</span>}
              {t.sla_breached && <b className="late">Waiting {ago(t.tier_since)}</b>}
            </div>
          </div>
          <Priority value={t.priority} />
          <Status value={t.status} />
        </li>
      ))}
    </ul>
  );
}

const TIERS = [[1, "Shehshadi"], [2, "Basil"], [3, "Mishal Sir"]] as const;
/** The sign-off chain for one version. A skipped tier stays visible, struck through. */
export function ApprovalChain({ task, version, approvals, finalTier }: { task: Row; version: Row; approvals: Row[]; finalTier: number }) {
  const mine = approvals.filter((a) => a.version_id === version.id);
  return (
    <ol className="chain">
      {TIERS.filter(([n]) => n <= finalTier || mine.some((a) => a.tier_level === n)).map(([n, name]) => {
        const a = mine.filter((x) => x.tier_level === n).at(-1);
        const waiting = task.status === "pending_approval" && task.approval_tier === n;
        const cls = a ? { Approved: "ok", Bypassed: "skip", "Changes requested": "no", Revoked: "no" }[a.decision as string] : waiting ? "wait" : "";
        return (
          <li key={n} className={cls}>
            <b>{a?.approver ?? name}</b>
            <span>{a ? (a.decision === "Bypassed" ? `Skipped by ${a.bypasser}` : a.decision) : waiting ? `Waiting ${ago(task.tier_since)}` : "Not yet"}</span>
            {a && <time>{fmtDateTime(a.decided_at)}</time>}
          </li>
        );
      })}
    </ol>
  );
}

/** The project's steps in order; steps that run in parallel share a column. */
export function Pipeline({ steps, current }: { steps: Row[]; current?: number }) {
  const cols = [...new Set(steps.map((s) => s.step_order))].sort((a, b) => a - b);
  return (
    <ol className="pipeline">
      {cols.map((c) => (
        <li key={c}>
          {steps.filter((s) => s.step_order === c).map((s) => (
            <Link key={s.id} href={`/tasks/${s.id}`} className={`step s-${s.status}`} aria-current={s.id === current ? "step" : undefined}>
              <b>{s.title.split(":")[0]}</b>
              <span>{STATUS[s.status]}</span>
              <span>{s.owner ?? (s.stage_type === "approval" ? "Approvers" : "No owner")}</span>
            </Link>
          ))}
        </li>
      ))}
    </ol>
  );
}

export function History({ events }: { events: Row[] }) {
  return (
    <ul className="history">
      {events.map((e) => (
        <li key={e.id}>
          <Avatar name={e.actor ?? "System"} />
          <div>
            <p className="who"><b>{e.actor ?? "System"}</b> <time>{fmtDateTime(e.at)}</time></p>
            {e.action}
            {e.before?.priority !== undefined && <span>: {e.before.priority ?? "none"} to {e.after?.priority ?? `${e.after?.requested} (request)`}</span>}
            {e.before?.owner !== undefined && <span>: {e.before.owner ?? "no owner"} to {e.after.owner}</span>}
            {e.detail && <p>{e.detail}</p>}
            {(e.action === "Copy saved" || e.action === "Brief edited" || e.action === "Proof corrected") && (
              <details><summary>Previous version</summary>
                <dl className="kv">{Object.entries(e.before ?? {}).filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k.replaceAll("_", " ")}</dt><dd className="pre">{String(v)}</dd></div>)}</dl>
              </details>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
