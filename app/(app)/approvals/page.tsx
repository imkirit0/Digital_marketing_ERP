import Link from "next/link";
import { QuickApprove } from "@/components/quick-approve";
import { Empty, Head, Section } from "@/components/ui";
import { branchScope, requireUser } from "@/lib/auth";
import { q } from "@/lib/db";
import { approvalQueue } from "@/lib/queries";
import { fmtDateTime } from "@/lib/time";

export default async function Approvals() {
  const u = await requireUser(1);
  const { scope } = await branchScope(u);
  const [queue, past] = await Promise.all([
    approvalQueue(q, u.approval_tier, scope),
    q(`SELECT a.*, t.title, v.label, u.full_name AS approver, x.full_name AS bypasser FROM approvals a JOIN tasks t ON t.id=a.task_id JOIN creative_versions v ON v.id=a.version_id
       LEFT JOIN users u ON u.id=a.approver_id LEFT JOIN users x ON x.id=a.auto_bypassed_by
       WHERE ($1::int[] IS NULL OR t.branch_id=ANY($1)) ORDER BY a.id DESC LIMIT 50`, [scope]),
  ]);
  const mine = queue.filter((t) => t.approval_tier === u.approval_tier), below = queue.filter((t) => t.approval_tier < u.approval_tier);
  return (
    <>
      <Head title="Approvals" />
      <Section title="Waiting for you" count={mine.length}>
        {mine.length ? mine.map((t) => <QuickApprove key={t.id} task={t} user={u} />) : <Empty>Nothing is waiting for you.</Empty>}
      </Section>
      {u.approval_tier > 1 && (
        <Section title="Still with a lower tier" count={below.length}>
          {below.length ? below.map((t) => <QuickApprove key={t.id} task={t} user={u} />) : <Empty>Nothing is waiting below you.</Empty>}
        </Section>
      )}
      <Section title="Recent decisions">
        {past.length ? (
          <div className="table-wrap"><table>
            <thead><tr><th>When</th><th>Creative</th><th>Tier</th><th>Decision</th><th>By</th><th>Note</th></tr></thead>
            <tbody>{past.map((a) => (
              <tr key={a.id}><td data-label="When" className="whitespace-nowrap">{fmtDateTime(a.decided_at)}</td><td data-label="Creative"><Link href={`/tasks/${a.task_id}`}>{a.title}</Link>, {a.label}</td><td data-label="Tier">{a.tier_level}</td>
                <td data-label="Decision">{a.decision}</td><td data-label="By">{a.approver ?? a.bypasser}</td><td data-label="Note">{a.reason_tag && <b>{a.reason_tag}: </b>}{a.note}</td></tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>No decisions yet.</Empty>}
      </Section>
    </>
  );
}
