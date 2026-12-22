/**
 * NPS Trust daily NAV file, fetched over HTTP with a timeout and kept in memory.
 *
 * The file changes once a day, so one fetch per server process every six hours
 * is plenty; a failure is remembered for ten minutes so a down site does not
 * slow every page. Returns null on any failure: callers then value NPS at cost,
 * never at an invented price. The NAV is not stored (`nps_holdings` doc comment).
 */

import { parseNpsTrustNav, type NpsNavRow } from "@/domain/nps-nav";
import type { NpsNavSource } from "@/app/lending.usecases";
import type { HttpClient } from "./providers";

export const NPS_TRUST_NAV_URL = "https://npstrust.org.in/nav-report-excel";
const FRESH_MS = 6 * 60 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;

export class NpsTrustNavSource implements NpsNavSource {
  private cached: { at: number; rows: readonly NpsNavRow[] | null } | null = null;
  private inflight: Promise<readonly NpsNavRow[] | null> | null = null;

  constructor(
    private readonly http: HttpClient,
    private readonly now: () => number = Date.now,
  ) {}

  async latest(): Promise<readonly NpsNavRow[] | null> {
    const cached = this.cached;
    if (cached && this.now() - cached.at < (cached.rows ? FRESH_MS : RETRY_MS)) return cached.rows;
    this.inflight ??= this.fetch().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async fetch(): Promise<readonly NpsNavRow[] | null> {
    let rows: readonly NpsNavRow[] | null = null;
    try {
      const response = await this.http.get(NPS_TRUST_NAV_URL, { timeoutMs: 8_000, headers: { accept: "*/*" } });
      if (response.status === 200) {
        const parsed = parseNpsTrustNav(response.body);
        rows = parsed.length > 0 ? parsed : null;
      }
    } catch {
      rows = null;
    }
    if (!rows) console.error("NPS NAV: the NPS Trust file could not be read; NPS stays valued at cost.");
    this.cached = { at: this.now(), rows };
    return rows;
  }
}
