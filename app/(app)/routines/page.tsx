import Link from "next/link";
import { Form, Submit } from "@/components/form";
import { Empty, Head, Section } from "@/components/ui";
import { branchScope, requireUser } from "@/lib/auth";
import { FREQUENCIES, WEEKDAYS } from "@/lib/config";
import { q } from "@/lib/db";
import { templates } from "@/lib/queries";
import { fmtDate, fmtDateTime } from "@/lib/time";

const when = (t: { frequency: string; run_day: number | null }) =>
  t.frequency === "weekly" ? `Every ${WEEKDAYS[t.run_day! - 1]}` : t.frequency === "monthly" ? `Day ${t.run_day} of every month` : FREQUENCIES.daily;

/** v5.2 §4: recurring routines and their Auto-Go-Ahead pre-approval. */
export default async function Routines() {
  const u = await requireUser();
  const { scope } = await branchScope(u);
  const rows = await templates(q, scope);
  return (
    <>
      <Head title="Routines"><Link href="/tasks/new" className="btn btn-primary">New routine task</Link><Link href="/projects/new" className="btn btn-quiet">New routine project</Link></Head>
      <p className="muted mb-5 max-w-3xl">
        A routine is saved from the task or project form with &ldquo;Repeat&rdquo; chosen, and creates its work on schedule (IST).
        Each run waits for Basil&apos;s go-ahead unless he has pre-approved the routine for Auto-Go-Ahead. Auto-Go-Ahead skips only that wait:
        creatives still go through Creative QA, and every run is logged and shown on Basil&apos;s dashboard. A routine can&apos;t be edited;
        pause it and create a new one, which then needs its own pre-approval.
      </p>
      <Section title="Routines" count={rows.length}>
        {rows.length ? (
          <div className="table-wrap"><table>
            <thead><tr><th>Routine</th><th>Branch</th><th>Schedule</th><th>Auto-Go-Ahead</th><th>Runs</th><th></th></tr></thead>
            <tbody>{rows.map((t) => (
              <tr key={t.id}>
                <td data-label="Routine"><b>{t.title}</b><br /><span className="muted">{t.kind === "project" ? "Project" : "Task"} · set up by {t.creator}</span>
                  {t.last_error && <p className="late">Last run failed: {t.last_error}</p>}</td>
                <td data-label="Branch">{t.branch}</td>
                <td data-label="Schedule">{t.is_active ? when(t) : <span className="muted">Paused</span>}</td>
                <td data-label="Auto-Go-Ahead">
                  {t.auto_go_ahead ? <>Pre-approved by {t.approver}<br /><span className="muted">{fmtDateTime(t.pre_approved_at)}</span></> : "Off: each run waits for the go-ahead"}
                  {u.can_scope_approve && (
                    <Form op="setAutoGoAhead" hidden={{ template_id: t.id, auto_go_ahead: t.auto_go_ahead ? null : 1 }} className="mt-2">
                      <Submit kind="quiet">{t.auto_go_ahead ? "Switch off" : "Pre-approve"}</Submit>
                    </Form>
                  )}
                </td>
                <td data-label="Runs">{t.runs}{t.last_run && <><br /><span className="muted">last {fmtDate(t.last_run)}</span></>}</td>
                <td>{(t.created_by === u.id || u.approval_tier >= 2 || u.can_scope_approve) && (
                  <Form op="toggleTemplate" hidden={{ template_id: t.id }} className=""><Submit kind="quiet">{t.is_active ? "Pause" : "Resume"}</Submit></Form>
                )}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>No routines yet. Choose &ldquo;Repeat&rdquo; when you create a task or project.</Empty>}
      </Section>
    </>
  );
}
