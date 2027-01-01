export class UserError extends Error {}
/** Permission failure: refused, and recorded as a security event. */
export class Denied extends UserError {}

export const isHttps = (v: string) => {
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.hostname.includes(".") && !u.username && !u.password;
  } catch {
    return false;
  }
};

/** Reads and validates untrusted form values. */
export class Input {
  constructor(private data: FormData) {}
  static from(o: Record<string, unknown>) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(o))
      if (v != null) for (const x of Array.isArray(v) ? v : [v]) fd.append(k, String(x));
    return new Input(fd);
  }
  str(name: string, max = 5000) {
    const v = this.data.get(name);
    const s = typeof v === "string" ? v.trim() : "";
    if (s.length > max) throw new UserError(`${name.replaceAll("_", " ")} is too long (limit ${max} characters).`);
    return s;
  }
  req(name: string, label: string, max?: number) {
    const s = this.str(name, max);
    if (!s) throw new UserError(`${label} is required.`);
    return s;
  }
  oneOf<T extends string>(name: string, label: string, options: readonly T[]) {
    const s = this.req(name, label);
    if (!options.includes(s as T)) throw new UserError(`Choose a valid ${label.toLowerCase()}.`);
    return s as T;
  }
  int(name: string, label: string, min = 1) {
    const n = this.optInt(name, label, min);
    if (n === null) throw new UserError(`${label} is required.`);
    return n;
  }
  optInt(name: string, label: string, min = 1) {
    const s = this.str(name);
    if (!s) return null;
    if (!/^\d{1,9}$/.test(s) || Number(s) < min) throw new UserError(`${label} must be a whole number of at least ${min}.`);
    return Number(s);
  }
  /** Every text field, for saving a form to replay later. */
  entries(skip: string[] = []) {
    const out: Record<string, string[]> = {};
    for (const [k, v] of this.data.entries()) if (typeof v === "string" && !skip.includes(k)) (out[k] ??= []).push(v);
    return out;
  }
  list(name: string) {
    return this.data.getAll(name).filter((v): v is string => typeof v === "string" && v !== "");
  }
  ints(name: string) {
    return this.list(name).filter((s) => /^\d{1,9}$/.test(s)).map(Number);
  }
  bool(name: string) {
    return this.list(name).length > 0;
  }
  url(name: string, label: string) {
    const s = this.req(name, label, 2000);
    if (!isHttps(s)) throw new UserError(`${label} must be a full link starting with https://`);
    return s;
  }
  optUrl(name: string, label: string) {
    return this.str(name) ? this.url(name, label) : "";
  }
  date(name: string, label: string) {
    const s = this.req(name, label);
    const d = new Date(s + "T00:00:00Z");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(+d) || d.toISOString().slice(0, 10) !== s)
      throw new UserError(`${label} is not a valid date.`);
    return s;
  }
  /** A datetime-local value, read as India time. */
  ist(name: string, label: string) {
    const s = this.req(name, label);
    const d = new Date(s + ":00+05:30");
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) || isNaN(+d)) throw new UserError(`${label} is not a valid date and time.`);
    return d;
  }
}
