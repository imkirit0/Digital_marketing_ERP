const IST = "Asia/Kolkata";
const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { timeZone: IST, ...o });
const dt = f({ day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const d = f({ day: "numeric", month: "short", year: "numeric" });
const t = f({ hour: "numeric", minute: "2-digit" });
export const fmtDateTime = (v: Date | null) => (v ? dt.format(v) : "Not set");
export const fmtDate = (v: Date | string) => d.format(typeof v === "string" ? new Date(v + "T00:00:00+05:30") : v);
export const fmtTime = (v: Date) => t.format(v);
/** YYYY-MM-DD in IST */
export const istDate = (v = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: IST }).format(v);
/** Value for <input type="datetime-local">, in IST */
export const istInput = (v: Date | null) =>
  v ? new Date(v.getTime() + 330 * 60_000).toISOString().slice(0, 16) : "";
export const hours = (mins: number) => (mins / 60).toFixed(1);
export function ago(v: Date) {
  const h = Math.floor((Date.now() - v.getTime()) / 3_600_000);
  return h < 1 ? "under an hour" : h < 48 ? `${h} h` : `${Math.floor(h / 24)} days`;
}
export const greeting = () => {
  const h = Number(istInput(new Date()).slice(11, 13));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
};
