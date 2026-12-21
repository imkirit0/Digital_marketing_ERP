import Link from "next/link";
import { Form, Submit } from "@/components/form";
import { Empty, Head, Section } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { q } from "@/lib/db";
import { fmtDateTime } from "@/lib/time";

export default async function Notifications() {
  const u = await requireUser();
  const rows = await q(`SELECT * FROM notifications WHERE user_id=$1 ORDER BY is_read, id DESC LIMIT 100`, [u.id]);
  const unread = rows.filter((n) => !n.is_read).length;
  return (
    <div className="max-w-3xl">
      <Head title="Alerts">{unread > 0 && <Form op="markRead" className=""><Submit kind="quiet">Mark all as read</Submit></Form>}</Head>
      <Section title="Unread" count={unread}>
        {rows.length ? <ul className="tasks">{rows.map((n) => (
          <li key={n.id}>
            <div className="grow"><Link href={n.link} className={n.is_read ? "" : "title"}>{n.message}</Link><div className="meta">{fmtDateTime(n.created_at)}</div></div>
            {n.is_read ? <span className="muted">Read</span> : <Form op="markRead" hidden={{ notif_id: n.id }} className=""><Submit kind="quiet">Mark as read</Submit></Form>}
          </li>
        ))}</ul> : <Empty>No alerts. You only get one when something needs you.</Empty>}
      </Section>
    </div>
  );
}
