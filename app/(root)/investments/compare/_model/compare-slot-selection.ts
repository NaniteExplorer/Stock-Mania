import type { CalendarDate } from "@/core/time";

export type ComparisonRangeKey = "held" | "1y" | "5y";

/** The chart window. `held` starts at the latest first bar (the common start). */
export class ComparisonRange {
  static readonly ALL: readonly ComparisonRange[] = [
    new ComparisonRange("1y", "1Y", 1),
    new ComparisonRange("held", "Since held", null),
    new ComparisonRange("5y", "5Y", 5),
  ];

  private constructor(
    readonly key: ComparisonRangeKey,
    readonly label: string,
    private readonly years: number | null,
  ) {}

  static parse(raw: string | null): ComparisonRange {
    return ComparisonRange.ALL.find((one) => one.key === raw) ?? ComparisonRange.ALL[1];
  }

  /** First date bars are read from; `null` means "from the earliest stored bar". */
  startFrom(asOf: CalendarDate): CalendarDate | null {
    return this.years === null ? null : asOf.plusYears(-this.years);
  }
}

export type ComparisonViewKey = "returns" | "market";

/** The "Your returns / Market data" toggle: which table sections are shown. */
export class ComparisonViewMode {
  static readonly ALL: readonly ComparisonViewMode[] = [
    new ComparisonViewMode("returns", "Your returns", null),
    new ComparisonViewMode("market", "Market data", ["Risk"]),
  ];

  private constructor(
    readonly key: ComparisonViewKey,
    readonly label: string,
    /** Section titles shown; null = every section. */
    private readonly sections: readonly string[] | null,
  ) {}

  static parse(raw: string | null): ComparisonViewMode {
    return ComparisonViewMode.ALL.find((one) => one.key === raw) ?? ComparisonViewMode.ALL[0];
  }

  shows(sectionTitle: string): boolean {
    return this.sections === null || this.sections.includes(sectionTitle);
  }
}

/**
 * The slots in the URL (`?ids=a,b&range=1y`). The URL is the only state, so a
 * comparison is a link the owner can keep and the page stays a server component.
 */
export class CompareSlotSelection {
  static readonly MAX_SLOTS = 4;
  static readonly MIN_SLOTS = 2;

  readonly ids: readonly string[];
  readonly range: ComparisonRange;
  readonly view: ComparisonViewMode;

  constructor(params: { ids?: string | string[]; range?: string | string[]; view?: string | string[] }) {
    const raw = params.ids === undefined ? [] : Array.isArray(params.ids) ? params.ids : [params.ids];
    const unique: string[] = [];
    for (const id of raw.flatMap((one) => one.split(",")).map((one) => one.trim()).filter(Boolean)) {
      if (!unique.includes(id)) unique.push(id);
    }
    this.ids = Object.freeze(unique);
    const range = Array.isArray(params.range) ? params.range[0] : params.range;
    this.range = ComparisonRange.parse(range ?? null);
    const view = Array.isArray(params.view) ? params.view[0] : params.view;
    this.view = ComparisonViewMode.parse(view ?? null);
  }

  /** Keeps only ids the owner actually has, in chosen order, then caps at MAX_SLOTS. */
  restrictTo(known: ReadonlySet<string>): readonly string[] {
    return this.ids.filter((id) => known.has(id)).slice(0, CompareSlotSelection.MAX_SLOTS);
  }

  /** Query string for a selection with `id` added or removed. */
  hrefWith(ids: readonly string[], range: ComparisonRangeKey = this.range.key, view: ComparisonViewKey = this.view.key): string {
    const query = new URLSearchParams();
    if (ids.length > 0) query.set("ids", ids.join(","));
    if (range !== "held") query.set("range", range);
    if (view !== "returns") query.set("view", view);
    const text = query.toString();
    return text ? `?${text}` : "?";
  }
}
