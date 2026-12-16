import type { Claim, ClaimStatus } from "./domain.js";
import { readJson, writeJsonAtomic } from "./fsutil.js";

export interface ListQuery {
  status?: ClaimStatus;
  department?: string;
  limit: number;
  /** Opaque cursor: index of the next item. */
  cursor?: string;
}

/**
 * File-backed claim store. Reads the file on every call so changes made by another
 * process (e.g. the approvals CLI) are always visible. Good enough for a demo;
 * a real deployment would point this interface at the system of record.
 */
export class ClaimStore {
  constructor(private readonly path: string) {}

  all(): Claim[] {
    return readJson<Claim[]>(this.path, []);
  }

  get(id: string): Claim | undefined {
    return this.all().find((c) => c.id === id);
  }

  list(q: ListQuery): { items: Claim[]; nextCursor?: string; total: number } {
    const filtered = this.all()
      .filter((c) => (q.status ? c.status === q.status : true))
      .filter((c) => (q.department ? c.employee.department.toLowerCase() === q.department.toLowerCase() : true))
      .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
    const start = q.cursor ? Number.parseInt(q.cursor, 10) : 0;
    if (!Number.isInteger(start) || start < 0) throw new Error(`Invalid cursor "${q.cursor}"`);
    const items = filtered.slice(start, start + q.limit);
    const next = start + q.limit;
    return { items, total: filtered.length, ...(next < filtered.length ? { nextCursor: String(next) } : {}) };
  }

  search(query: string, limit: number): Claim[] {
    const needle = query.toLowerCase();
    return this.all()
      .filter((c) =>
        [c.id, c.employee.name, c.employee.department, c.category, c.description].some((f) =>
          f.toLowerCase().includes(needle),
        ),
      )
      .slice(0, limit);
  }

  /** Read-modify-write of one claim. Throws if the claim is missing. */
  update(id: string, change: (c: Claim) => void): Claim {
    const claims = this.all();
    const claim = claims.find((c) => c.id === id);
    if (!claim) throw new Error(`Claim ${id} not found`);
    change(claim);
    writeJsonAtomic(this.path, claims);
    return claim;
  }

  replaceAll(claims: Claim[]): void {
    writeJsonAtomic(this.path, claims);
  }
}
