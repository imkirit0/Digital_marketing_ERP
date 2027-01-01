"use client";
import Image from "next/image";
import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { Avatar } from "./avatar";
import { Form } from "./form";
import { Icon } from "./icon";
import { Search } from "./search";
import type { Reply } from "@/app/actions";

/** A dot that appears if the next page is slow to arrive. */
const Hint = () => <i aria-hidden className={useLinkStatus().pending ? "hint on" : "hint"} />;

export const Logo = () => <Image src="/gtec-logo.png" alt="G-TEC Education" width={331} height={200} className="logo" loading="eager" />;

type NavLink = { href: string; label: string; group: string; count?: number };
export function Nav({ links, name, role, unread, canCreate, logout, children }: {
  links: NavLink[]; name: string; role: string; unread: number; canCreate: boolean; logout: () => Promise<Reply>; children: React.ReactNode;
}) {
  const path = usePathname();
  // The longest matching link is the current page, so /tasks/new doesn't also mark "All tasks".
  const current = links.map((l) => l.href).filter((h) => path === h || path.startsWith(h + "/")).sort((a, b) => b.length - a.length)[0];
  const items = [...new Set(links.map((l) => l.group))].map((g) => (
    <div key={g}>
      {g && <p>{g}</p>}
      {links.filter((l) => l.group === g).map((l) => (
        <Link key={l.href} href={l.href} aria-current={l.href === current ? "page" : undefined}>
          <Icon name={l.href.slice(1)} />{l.label}{l.count ? <span className="badge tnum">{l.count}</span> : <Hint />}
        </Link>
      ))}
    </div>
  ));
  const brand = <Link href="/" className="brand"><Logo /><span>Marketing Ops</span></Link>;
  return (
    <>
      <aside className="side">{brand}<nav aria-label="Main" className="links">{items}</nav></aside>
      <header className="topbar">
        {/* Remounting on navigation closes the menus. */}
        <details key={`menu${path}`} className="drop burger">
          <summary aria-label="Menu"><Icon name="menu" /></summary>
          <nav aria-label="Main menu" className="links">{brand}{items}</nav>
        </details>
        <Search pages={[
          ...links.map((l) => ({ kind: l.href.slice(1), title: l.label, sub: "Page", href: l.href })),
          ...(canCreate ? [{ kind: "plus", title: "New project", sub: "Start a brief", href: "/projects/new" }] : []),
          // The board is the All tasks page, so only offer it to people who can open that page.
          ...(links.some((l) => l.href === "/tasks") ? [{ kind: "reports", title: "Pipeline board", sub: "All tasks by status", href: "/tasks?view=board" }] : []),
        ]} />
        {children}
        <Link href="/notifications" className="bell" aria-label={unread ? `Alerts, ${unread} unread` : "Alerts"} title="Alerts">
          <Icon name="bell" />
          {unread > 0 && <span className="badge tnum">{unread}</span>}
        </Link>
        <details key={`user${path}`} className="drop user">
          <summary aria-label={`Account: ${name}`}><Avatar name={name} /><span><b>{name}</b><small>{role}</small></span></summary>
          <div className="links"><Link href="/me">My account</Link><Form action={logout} className=""><button>Sign out</button></Form></div>
        </details>
      </header>
    </>
  );
}
