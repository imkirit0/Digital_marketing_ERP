import { chooseBranch, logout } from "@/app/actions";
import { BranchSwitcher, Toaster } from "@/components/form";
import { Nav } from "@/components/nav";
import { branchScope, requireUser, visibleBranches } from "@/lib/auth";
import { q } from "@/lib/db";
import { approvalQueue } from "@/lib/queries";
import { canAudit } from "@/lib/services";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const u = await requireUser(0, { passwordPage: true });
  const { scope, selected } = await branchScope(u);
  const [branches, [{ n }], queue] = await Promise.all([
    visibleBranches(u),
    q(`SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND NOT is_read`, [u.id]),
    u.approval_tier ? approvalQueue(q, u.approval_tier, scope) : [],
  ]);
  const t = u.approval_tier;
  const links = [
    t === 3 && { group: "", href: "/executive", label: "Executive view" },
    t >= 2 && { group: "", href: "/control", label: "Control Tower" },
    { group: "", href: "/today", label: "My Today" },
    t >= 1 && { group: "Work", href: "/approvals", label: "Approvals", count: queue.filter((x) => x.approval_tier === t).length },
    { group: "Work", href: "/projects", label: "Projects" },
    t >= 1 && { group: "Work", href: "/tasks", label: "All tasks" },
    (t >= 1 || ["video", "allrounder"].includes(u.role)) && { group: "Field", href: "/shoots", label: "Shoots" },
    u.role !== "video" && { group: "Field", href: "/meetings", label: "Meetings" },
    canAudit(u) && { group: "Field", href: "/market", label: "Market audits" },
    { group: "Manage", href: "/branches", label: "Branches & vault" },
    t >= 2 && { group: "Manage", href: "/team", label: "Team" },
    t >= 2 && { group: "Manage", href: "/reports", label: "Reports" },
  ].filter((x) => !!x);

  return (
    <div className="shell">
      <Nav links={links} name={u.full_name} role={u.role_title} unread={n} canCreate={t >= 1} logout={logout}>
        <BranchSwitcher branches={branches} selected={selected} action={chooseBranch} />
      </Nav>
      <main className="main">{children}</main>
      <Toaster />
    </div>
  );
}
