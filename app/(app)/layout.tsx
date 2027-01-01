import { chooseBranch, logout } from "@/app/actions";
import { BranchSwitcher, Toaster } from "@/components/form";
import { Nav } from "@/components/nav";
import { branchScope, requireUser, visibleBranches } from "@/lib/auth";
import { q } from "@/lib/db";
import { gateQueue, mine } from "@/lib/queries";
import { canAudit, isApprover } from "@/lib/services";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const u = await requireUser(0, { passwordPage: true });
  const { scope, selected } = await branchScope(u);
  const [branches, [{ n }], queue] = await Promise.all([
    visibleBranches(u),
    q(`SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND NOT is_read`, [u.id]),
    gateQueue(q, scope),
  ]);
  const t = u.approval_tier;
  const waiting = mine(queue, u).length;
  const links = [
    t === 3 && { group: "", href: "/executive", label: "Executive view" },
    t >= 2 && { group: "", href: "/control", label: "Control Tower" },
    { group: "", href: "/today", label: "My Today" },
    { group: "", href: "/tasks/new", label: "New task" },
    (isApprover(u) || waiting > 0) && { group: "Work", href: "/approvals", label: "Approvals", count: waiting },
    { group: "Work", href: "/projects", label: "Projects" },
    t >= 1 && { group: "Work", href: "/tasks", label: "All tasks" },
    { group: "Work", href: "/routines", label: "Routines" },
    (t >= 1 || ["video", "allrounder"].includes(u.role)) && { group: "Field", href: "/shoots", label: "Shoots" },
    u.role !== "video" && { group: "Field", href: "/meetings", label: "Meetings" },
    canAudit(u) && { group: "Field", href: "/market", label: "Market audits" },
    { group: "Manage", href: "/branches", label: "Branches & vault" },
    t >= 2 && { group: "Manage", href: "/team", label: "Team" },
    t >= 2 && { group: "Manage", href: "/reports", label: "Reports" },
  ].filter((x) => !!x);

  return (
    <div className="shell">
      <Nav links={links} name={u.full_name} role={u.role_title} unread={n} canCreate logout={logout}>
        <BranchSwitcher branches={branches} selected={selected} action={chooseBranch} />
      </Nav>
      <main className="main">{children}</main>
      <Toaster />
    </div>
  );
}
