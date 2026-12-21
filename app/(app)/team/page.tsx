import Link from "next/link";
import { Avatar } from "@/components/avatar";
import { Head, Section } from "@/components/ui";
import { UserForm } from "@/components/user-form";
import { activeUsers, requireUser, visibleBranches } from "@/lib/auth";
import { q } from "@/lib/db";
import { workload } from "@/lib/queries";

export default async function Team() {
  const u = await requireUser(2);
  const [team, people, branches, inactive] = await Promise.all([workload(q, u.branch_ids), activeUsers(), visibleBranches(u), q(`SELECT id, full_name, role_title FROM users WHERE NOT is_active ORDER BY full_name`)]);
  const name = (id: number) => people.find((p) => p.id === id)?.full_name;
  return (
    <>
      <Head title="Team" />
      <Section title="People" count={team.length}>
        <div className="table-wrap"><table>
          <thead><tr><th>Person</th><th>Role</th><th>Availability</th><th className="num">Open tasks</th><th>Backup</th></tr></thead>
          <tbody>{team.map((m) => (
            <tr key={m.id}><td data-label="Person"><Link href={`/team/${m.id}`} className="title"><Avatar name={m.full_name} />{m.full_name}</Link></td><td data-label="Role">{m.role_title}</td>
              <td data-label="Availability">{m.on_shoot && <span className="chip s-in_progress">On shoot</span>} {m.is_on_leave ? <span className="chip s-pending_approval">On leave</span> : !m.on_shoot && "Available"}</td>
              <td data-label="Open tasks" className="num">{m.open}</td><td data-label="Backup">{m.backup_ids.map(name).filter(Boolean).join(" or ") || "None"}</td></tr>
          ))}</tbody>
        </table></div>
        {inactive.length > 0 && <p className="split">Inactive: {inactive.map((x) => <Link key={x.id} href={`/team/${x.id}`} className="mr-3">{x.full_name}</Link>)}</p>}
      </Section>
      <Section title="Add someone"><UserForm people={people} branches={branches} viewerTier={u.approval_tier} /></Section>
    </>
  );
}
