/**
 * Staged import rows nobody posted, worded by where they came from. A Wallet sync
 * and an uploaded file need different words; one batch links straight to it.
 */
import { count } from "@/core/format";
import type { PendingImportBatch } from "@/domain/banking";

/** One line of text that needs the owner, and where to act on it. */
export interface ActionPrompt {
  readonly text: string;
  readonly href: string;
}

export class PendingReconciliationItem {
  readonly rows: number;

  constructor(private readonly batches: readonly PendingImportBatch[]) {
    this.rows = batches.reduce((total, batch) => total + batch.rows, 0);
  }

  get href(): string {
    return this.batches.length === 1 ? `/imports/${encodeURIComponent(this.batches[0]!.batchId)}` : "/imports";
  }

  prompt(): ActionPrompt | null {
    return this.rows > 0 ? { text: this.promptText(), href: this.href } : null;
  }

  /** Banner sentence: "N … not counted yet." */
  bannerText(): string {
    const one = this.rows === 1;
    switch (this.mix()) {
      case "WALLET": return `${count(this.rows, one ? "synced transaction is" : "synced transactions are")} not counted yet.`;
      case "FILE": return `${count(this.rows, one ? "imported row is" : "imported rows are")} not counted yet.`;
      default: return `${count(this.rows, one ? "imported or synced row is" : "imported or synced rows are")} not counted yet.`;
    }
  }

  private promptText(): string {
    const one = this.rows === 1;
    switch (this.mix()) {
      case "WALLET": return `Review ${count(this.rows, one ? "synced transaction" : "synced transactions")} Wallet couldn't post`;
      case "FILE": return `Finish reviewing ${count(this.rows, one ? "imported row" : "imported rows")}`;
      default: return `Review ${count(this.rows, one ? "imported or synced row" : "imported or synced rows")}`;
    }
  }

  private mix(): "WALLET" | "FILE" | "MIXED" {
    const sources = new Set(this.batches.filter((batch) => batch.rows > 0).map((batch) => batch.source));
    return sources.size === 1 ? [...sources][0]! : "MIXED";
  }
}
