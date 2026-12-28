/**
 * Action items: facts about the owner's records that need an action, as summary
 * cards with a detail panel, in a fixed order of urgency. Pure, no I/O, no clock;
 * never advice about what the market will do. Nothing here invents a number.
 */
import { count, rupee, type Figure } from "@/core/format";
import { PILLAR_LABEL } from "../../standing/standing-model";
import type { PanelDetail } from "./dashboard-panel-state";
import { waitingPillar } from "./financial-health-triage";
import type { DashboardInputs } from "./net-worth-summary-builder";

export const NO_ACTION_ITEMS = "Nothing needs you right now.";

export interface ActionItem {
  /** Also the `?panel=` key. */
  readonly key: string;
  readonly eyebrow: string;
  /** The count (or amount) on the card. */
  readonly count: Figure | string;
  readonly line: string;
  readonly panel: PanelDetail;
}

/** Where each item's action goes; injected so routes are not hard-wired into the logic. */
export interface ActionItemRoutes {
  readonly walletConnections: string;
  readonly transactions: string;
  readonly accounts: string;
  readonly horizons: string;
  readonly standing: string;
}

export const DEFAULT_ACTION_ITEM_ROUTES: ActionItemRoutes = Object.freeze({
  walletConnections: "/settings/integrations/wallet",
  transactions: "/transactions",
  accounts: "/accounts",
  horizons: "/investments",
  standing: "/standing",
});

export class ActionItemBuilder {
  constructor(private readonly routes: ActionItemRoutes) {}

  build(input: DashboardInputs): readonly ActionItem[] {
    const out: ActionItem[] = [];
    const imports = input.pendingImports.prompt();
    if (imports !== null) {
      out.push({
        key: "reconcile-imports", eyebrow: "Imports to review", count: String(input.pendingImports.rows), line: imports.text,
        panel: {
          title: "Imports to review", figure: String(input.pendingImports.rows),
          description: `${input.pendingImports.bannerText()} Net worth leaves them out until each row is posted or discarded.`,
          rows: [], primary: { label: "Review rows", href: imports.href },
        },
      });
    }
    const transit = this.transitItem(input);
    if (transit) out.push(transit);
    if (input.liquidShortfall !== null) {
      out.push({
        key: "liquidity-shortfall", eyebrow: "Short of what you owe", count: rupee(input.liquidShortfall, 0), line: "Easy-to-reach money is below what you owe",
        panel: {
          title: "Short of what you owe", figure: rupee(input.liquidShortfall, 0),
          description: "Easy-to-reach money would not cover what you owe today.",
          rows: [{ label: "Liquid", note: "Spendable today", value: rupee(input.liquid, 0) }, { label: "Shortfall", value: rupee(input.liquidShortfall, 0) }],
          primary: { label: "Open accounts", href: this.routes.accounts },
        },
      });
    }
    const unknown = input.card.composite.pillars.filter((p) => p.state === "unknown");
    if (unknown.length > 0) {
      out.push({
        key: "pillar-data", eyebrow: "Pillars need data", count: String(unknown.length), line: `${count(unknown.length, unknown.length === 1 ? "pillar can't" : "pillars can't")} be scored yet`,
        panel: {
          title: "Pillars need data", figure: String(unknown.length),
          description: "These pillars stay unscored until what they need is recorded. An unknown is never counted as zero.",
          rows: unknown.map((p) => {
            const w = waitingPillar(PILLAR_LABEL[p.pillar], p.state === "unknown" ? p.missing : []);
            return { label: w.name, note: w.eta ?? undefined, value: w.progress };
          }),
          primary: { label: "See what's needed", href: this.routes.standing },
        },
      });
    }
    if (input.breakdown.unclassifiedCount > 0) {
      const n = input.breakdown.unclassifiedCount;
      out.push({
        key: "unassigned-horizons", eyebrow: "No horizon yet", count: String(n), line: `Choose a horizon for ${count(n, n === 1 ? "asset" : "assets")}`,
        panel: {
          title: "No horizon yet", figure: String(n),
          description: "An asset without a horizon is not guessed into Short, Mid or Long. Choose one so Net worth is complete.",
          rows: [], primary: { label: "Choose horizons", href: this.routes.horizons },
        },
      });
    }
    return out;
  }

  /**
   * Only legs Kosh could not pair (amendment 2026-12-29): every counterpart is a linked
   * account, so never "an account Kosh doesn't know". Kosh reads Wallet only; nothing here
   * asks the owner to change Wallet.
   */
  private transitItem(input: DashboardInputs): ActionItem | null {
    const unpaired = input.unpairedTransfers;
    if (!unpaired) {
      if (input.unmatchedTransfers.isZero) return null;
      return {
        key: "reconcile-transfers", eyebrow: "Transfers to pair", count: rupee(input.unmatchedTransfers, 0), line: "Transfers between your accounts not yet paired",
        panel: {
          title: "Transfers to pair", figure: rupee(input.unmatchedTransfers, 0),
          description: "Money moved between your own accounts with only one side recorded so far. Kosh pairs them by itself after each sync.",
          rows: [{ label: "Not yet paired", value: rupee(input.unmatchedTransfers, 0) }],
          primary: { label: "Review in Transactions", href: this.routes.transactions },
        },
      };
    }
    if (unpaired.count === 0) return null;
    const n = unpaired.count;
    const shown = unpaired.legs.slice(0, ActionItemBuilder.MAX_TRANSIT_ROWS);
    return {
      key: "reconcile-transfers", eyebrow: "Transfers to pair", count: rupee(unpaired.net, 0),
      line: `${count(n, n === 1 ? "transfer" : "transfers")} Kosh couldn't pair`,
      panel: {
        title: "Transfers Kosh couldn't pair", figure: rupee(unpaired.net, 0),
        description:
          "Each moved money in or out of one of your linked accounts, but no matching other side was found within five days. " +
          "Kosh pairs new ones by itself after every sync; these stay out of net worth until paired.",
        rows: [
          ...shown.map((leg) => ({ label: leg.account, note: `${leg.date} · ${leg.description}`, value: rupee(leg.amount, 0) })),
          ...(n > shown.length ? [{ label: `${count(n - shown.length)} more`, value: "" }] : []),
        ],
        primary: { label: "Review in Transactions", href: this.routes.transactions },
      },
    };
  }

  private static readonly MAX_TRANSIT_ROWS = 25;
}
