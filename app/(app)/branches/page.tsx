import Link from "next/link";
import { BranchForm } from "@/components/branch-form";
import { Empty, Head, Section } from "@/components/ui";
import { requireUser, visibleBranches } from "@/lib/auth";
import { LANGS } from "@/lib/config";

export default async function Branches() {
  const u = await requireUser();
  const rows = await visibleBranches(u);
  return (
    <>
      <Head title="Branches & vault" />
      <Section title="Branches" count={rows.length}>
        {rows.length ? <div className="table-wrap"><table>
          <thead><tr><th>Branch</th><th>City / region</th><th>Language</th><th>Status</th></tr></thead>
          <tbody>{rows.map((b) => <tr key={b.id}><td data-label="Branch"><Link href={`/branches/${b.id}`} className="title">{b.name}</Link></td><td data-label="City / region">{b.city}</td><td data-label="Language">{LANGS[b.default_lang as keyof typeof LANGS]}</td><td data-label="Status">{b.is_active ? "Active" : "Inactive"}</td></tr>)}</tbody>
        </table></div> : <Empty>No branches yet. {u.approval_tier >= 2 ? "Add the first one below; all work belongs to a branch." : "Ask Basil to add one."}</Empty>}
      </Section>
      {u.approval_tier >= 2 && <Section title="Add a branch"><BranchForm /></Section>}
    </>
  );
}
