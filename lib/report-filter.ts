import type { ReportFilter } from "./queries";
import { canSeeBranch, type User } from "./services";
import { istDate } from "./time";

/** The report page and the Excel export read the same query string, so they always cover the same records. */
export function reportFilter(u: User, p: { month?: string | null; branch?: string | null; employee?: string | null }): ReportFilter {
  const branch = Number(p.branch) || 0;
  return {
    month: /^20\d{2}-(0[1-9]|1[0-2])$/.test(p.month ?? "") ? p.month! : istDate().slice(0, 7),
    branches: branch && canSeeBranch(u, branch) ? [branch] : u.branch_ids,
    employee: Number(p.employee) || null,
  };
}
