/**
 * Reads the plan (Direct/Regular) and option (Growth/IDCW) from the stored scheme
 * name — AMFI names carry both. Null parts when the name says neither; null overall
 * when it says nothing. Nothing is invented.
 */
export interface FundPlan {
  readonly direct: boolean | null;
  readonly growth: boolean | null;
}

export class FundPlanReader {
  read(schemeName: string): FundPlan | null {
    const name = schemeName.toLowerCase();
    const direct = /\bdirect\b/.test(name) ? true : /\bregular\b/.test(name) ? false : null;
    // Option comes only from explicit option markers — never a name word such as
    // "Dividend Yield". "- Dividend" counts only as a trailing plan suffix.
    const idcw = /\bidcw\b/.test(name)
      || /\bdividend\s+(option|payout|re-?invest(ment)?)\b/.test(name)
      || /-\s*dividend\s*$/.test(name);
    const growth = /\bgrowth\s+(option|plan)\b|-\s*growth\b|\bgrowth\s*$/.test(name) ? true : idcw ? false : null;
    return direct === null && growth === null ? null : Object.freeze({ direct, growth });
  }
}
