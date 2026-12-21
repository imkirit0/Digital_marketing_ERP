import { Section } from "./ui";
import { Week } from "./week";
import type { finishedByDay, weekPlan } from "@/lib/queries";
import { fmtDate, fmtTime, istDate } from "@/lib/time";

const weekday = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });

export function WeekCard({ plan }: { plan: Awaited<ReturnType<typeof weekPlan>> }) {
  const days = plan.map((d) => ({
    date: d.date, name: weekday(d.date), full: fmtDate(d.date),
    items: d.items.map((x) => ({ kind: x.kind, title: x.title, href: x.href, sub: `${x.verb} ${fmtTime(x.at)}, ${x.branch}` })),
  }));
  return <Section title="This week"><Week days={days} today={istDate()} /></Section>;
}

export function FinishedCard({ data }: { data: Awaited<ReturnType<typeof finishedByDay>> }) {
  const total = data.days.reduce((s, d) => s + d.n, 0), top = Math.max(1, ...data.days.map((d) => d.n));
  const diff = total - data.before;
  return (
    <Section title="Steps finished">
      <p className="hero"><b className="tnum">{total}</b> <span className="muted">in the last 7 days, {diff ? `${Math.abs(diff)} ${diff > 0 ? "more" : "fewer"} than` : "the same as"} the 7 before</span></p>
      <ol className="bars">
        {data.days.map((d, i) => (
          <li key={d.date} tabIndex={0} aria-label={`${fmtDate(d.date)}: ${d.n} finished`} data-tip={`${fmtDate(d.date)}: ${d.n}`}>
            <span className="bar"><em className="tnum">{i === 6 ? d.n : ""}</em><i style={{ height: `${(d.n / top) * 100}%` }} /></span><small>{i === 6 ? "Today" : weekday(d.date)}</small>
          </li>
        ))}
      </ol>
    </Section>
  );
}
