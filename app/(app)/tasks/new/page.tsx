import Link from "next/link";
import { Empty, Head, Section, TaskList } from "@/components/ui";
import { TaskForm } from "@/components/task-form";
import { activeUsers, branchScope, requireUser, visibleBranches } from "@/lib/auth";
import { q } from "@/lib/db";
import { myRequests } from "@/lib/queries";

export default async function NewTask() {
  const u = await requireUser();
  const [{ selected }, branches, people, requests] = await Promise.all([branchScope(u), visibleBranches(u), activeUsers(), myRequests(q, u.id)]);
  if (!branches.some((b) => b.is_active)) return <><Head title="New task" /><Empty>There is no active branch yet. Ask Basil to add one.</Empty></>;
  return (
    <div className="max-w-4xl">
      <Head title="New task"><Link href="/projects/new" className="btn btn-quiet">New project instead</Link></Head>
      <Section title="One-off task">
        <p className="muted mb-3">For work that isn&apos;t a full campaign. Posters, reels and blogs start as a <Link href="/projects/new">project</Link>, so they get copy, Creative QA and publishing steps.</p>
        <TaskForm user={u} branches={branches} people={people.filter((p) => !p.branch_ids || !selected || p.branch_ids.includes(selected))} selected={selected} />
      </Section>
      <Section title="Your requests at Gate 1" count={requests.length}>
        <TaskList tasks={requests} empty="Nothing you created is waiting for, or was refused at, the go-ahead." />
      </Section>
    </div>
  );
}
