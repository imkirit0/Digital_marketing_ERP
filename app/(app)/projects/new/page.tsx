import Link from "next/link";
import { BriefBuilder } from "@/components/brief-builder";
import { Empty, Head, Section } from "@/components/ui";
import { activeUsers, branchScope, requireUser, visibleBranches } from "@/lib/auth";
import { q } from "@/lib/db";
import { canSeeBranch } from "@/lib/services";
import { istDate } from "@/lib/time";

export default async function NewProject({ searchParams }: { searchParams: Promise<{ audit?: string }> }) {
  const u = await requireUser();
  const auditId = Number((await searchParams).audit) || 0;
  const [{ selected }, all, people, [audit]] = await Promise.all([
    branchScope(u), visibleBranches(u), activeUsers(), q(`SELECT * FROM market_audits WHERE id=$1`, [auditId]),
  ]);
  const branches = all.filter((b) => b.is_active);
  const a = audit && canSeeBranch(u, audit.branch_id) ? audit : null;
  if (!branches.length) return <><Head title="New project" /><Empty>There is no active branch yet. {u.approval_tier >= 2 ? <Link href="/branches">Add a branch first.</Link> : "Ask Basil to add one."}</Empty></>;
  return (
    <div className="max-w-4xl">
      <Head title="New project" />
      <Section title="Brief builder">
        <BriefBuilder
          canPreApprove={u.can_scope_approve} passesGate1={u.can_scope_approve || u.can_override}
          branches={branches.map(({ id, name, default_lang }) => ({ id, name, default_lang }))}
          people={people.map(({ id, full_name, role, branch_ids, is_on_leave }) => ({ id, full_name, role, branch_ids, is_on_leave }))}
          initial={{
            branch: a?.branch_id ?? branches.find((b) => b.id === selected)?.id ?? null, auditId: a?.id ?? null, start: istDate(), end: istDate(new Date(Date.now() + 7 * 86_400_000)), source: a ? "Market audit" : "",
            insight: a ? `${a.source_tag} leads dropping on ${a.dropoff}: ${a.feedback}${a.suggested_action ? ` Suggested: ${a.suggested_action}` : ""}` : "",
          }}
        />
      </Section>
    </div>
  );
}
