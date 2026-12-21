"use client";
import Link from "next/link";
import { useState } from "react";
import { Icon } from "./icon";

export type Day = { date: string; name: string; full: string; items: { kind: string; title: string; sub: string; href: string }[] };

/** Seven days as buttons; the chosen day's work is listed below. */
export function Week({ days, today }: { days: Day[]; today: string }) {
  const [date, setDate] = useState(today);
  const day = days.find((d) => d.date === date) ?? days[0];
  return (
    <>
      <div className="week">
        {days.map((d) => (
          <button key={d.date} type="button" aria-pressed={d === day} aria-label={`${d.full}${d.date === today ? ", today" : ""}: ${d.items.length} due or planned`} onClick={() => setDate(d.date)}>
            <span>{d.name}</span><b className="tnum">{Number(d.date.slice(8))}</b><i className={d.items.length ? "has" : ""} />
          </button>
        ))}
      </div>
      {day.items.length ? (
        <ul className="agenda">
          {day.items.map((x) => (
            <li key={x.kind + x.href}><Link href={x.href}><span className="tile"><Icon name={x.kind} /></span><span className="grow"><b>{x.title}</b><small>{x.sub}</small></span></Link></li>
          ))}
        </ul>
      ) : <p className="empty">Nothing due or planned on {day.full}.</p>}
    </>
  );
}
