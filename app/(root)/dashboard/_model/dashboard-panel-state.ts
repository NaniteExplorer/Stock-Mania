/**
 * The dashboard's detail-panel contract: what a panel shows, and the URL key
 * (`?panel=<key>`) that keeps an open panel across reload and Back.
 */
import type { Figure } from "@/core/format";

export interface PanelRow {
  readonly label: string;
  readonly note?: string;
  readonly value: Figure | string;
}

export interface PanelAction {
  readonly label: string;
  readonly href: string;
}

/** A calm aside under the rows, with one link (e.g. money still to categorise). */
export interface PanelNote {
  readonly text: string;
  readonly href: string;
  readonly linkLabel: string;
}

export interface PanelDetail {
  readonly title: string;
  readonly figure: Figure | string;
  readonly description: string;
  readonly rows: readonly PanelRow[];
  readonly note?: PanelNote;
  readonly primary?: PanelAction;
  readonly secondary?: PanelAction;
}

/** Parses and writes `?panel=`; only keys that exist on this render open. */
export class DashboardPanelState {
  static readonly PARAM = "panel";

  constructor(private readonly path: string, private readonly allowed: ReadonlySet<string>) {}

  /** The key when it names a known panel; anything else is null (closed). */
  parse(raw: string | string[] | undefined): string | null {
    const value = Array.isArray(raw) ? raw[0] : raw;
    return value !== undefined && this.allowed.has(value) ? value : null;
  }

  /** The href with `panel` set to `key`, or removed when `key` is null. Other params are kept. */
  href(params: Readonly<Record<string, string | string[] | undefined>>, key: string | null): string {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(params)) {
      if (name === DashboardPanelState.PARAM || value === undefined) continue;
      for (const v of Array.isArray(value) ? value : [value]) query.append(name, v);
    }
    if (key !== null) query.set(DashboardPanelState.PARAM, key);
    const text = query.toString();
    return text ? `${this.path}?${text}` : this.path;
  }
}
