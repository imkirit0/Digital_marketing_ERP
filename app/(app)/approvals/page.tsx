import Link from "next/link";
import { redirect } from "next/navigation";
import { GateCard } from "@/components/gate-card";
import { Empty, Head, Section } from "@/components/ui";
import { branchScope, requireUser } from "@/lib/auth";
import { GATE_NAMES } from "@/lib/config";
import { q } from "@/lib/db";
import { gateDecisions, gateQueue } from "@/lib/queries";
import { isApprover } from "@/lib/services";
import { fmtDateTime } from "@/lib/time";

const DECISION: Record<string, string> = { approved: "Approved", rejected: "Not approved", auto: "Auto-Go-Ahead" };

export default async function Approvals() {
  const u = await requireUser();
  const { scope } = await branchScope(u);
  const [queue, past] = await Promise.all([gateQueue(q, scope), gateDecisions(q, scope)]);
  const forwarded = queue.filter((t) => t.gate === "creative" && t.forwarded_to.includes(u.id));
  if (!isApprover(u) && !forwarded.length) redirect("/");
  const gate1 = queue.filter((t) => t.gate === "scope");
  const gate2 = queue.filter((t) => t.gate === "creative" && !t.forwarded_to.includes(u.id));
  const cards = (list: typeof queue, empty: string) => list.length ? list.map((t) => <GateCard key={t.id} task={t} user={u} />) : <Empty>{empty}</Empty>;
  return (
    <>
      <Head title="Approvals" sub="Gate 1 · Scope / Go-Ahead (Basil) → work → Gate 2 · Creative QA (Shehshadi) → Final approved" />
      {forwarded.length > 0 && <Section title="Forwarded to you for review" count={forwarded.length}>{cards(forwarded, "")}</Section>}
      {u.can_scope_approve && <Section title="Awaiting your go-ahead (Gate 1)" count={gate1.length}>{cards(gate1, "Nothing is waiting for the go-ahead.")}</Section>}
      {u.can_creative_approve && <Section title="Waiting for your Creative QA (Gate 2)" count={gate2.length}>{cards(gate2, "Nothing is waiting for Creative QA.")}</Section>}
      {u.can_scope_approve && !u.can_creative_approve && (
        <Section title="Pending with Shehshadi (Gate 2)" count={gate2.length}>
          <p className="muted mb-3">You can approve any of these directly. It is recorded as a management intervention with you as the approver.</p>
          {cards(gate2, "Nothing is pending with Shehshadi.")}
        </Section>
      )}
      {u.can_override && !u.can_scope_approve && (
        <Section title="Pending at a gate" count={gate1.length + gate2.length}>
          <p className="muted mb-3">For monitoring. Use the urgent override only when it can&apos;t wait for the normal gate.</p>
          {cards([...gate1, ...gate2], "Nothing is pending.")}
        </Section>
      )}
      <Section title="Recent gate decisions">
        {past.length ? (
          <div className="table-wrap"><table>
            <thead><tr><th>When (IST)</th><th>Work</th><th>Gate</th><th>Decision</th><th>By</th><th>Note</th></tr></thead>
            <tbody>{past.map((g) => (
              <tr key={g.id}><td data-label="When" className="whitespace-nowrap">{fmtDateTime(g.decided_at)}</td>
                <td data-label="Work"><Link href={`/tasks/${g.task_id}`}>{g.title}</Link>{g.label && `, ${g.label}`}</td>
                <td data-label="Gate">{GATE_NAMES[g.gate_type]}{g.overridden_gate && ` (${g.overridden_gate === "scope" ? "Gate 1" : "Gate 2"})`}</td>
                <td data-label="Decision">{DECISION[g.decision]}{g.reject_reason_tag && `: ${g.reject_reason_tag}`}</td>
                <td data-label="By">{g.actor ?? "Pre-approved routine"}{g.is_intervention && <span className="muted"> (intervention{g.pending_name ? `, pending with ${g.pending_name}` : ""})</span>}</td>
                <td data-label="Note">{g.note}</td></tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>No decisions yet.</Empty>}
      </Section>
    </>
  );
}
