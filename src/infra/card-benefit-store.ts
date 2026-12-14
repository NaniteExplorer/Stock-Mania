/**
 * Drizzle adapters for card catalog links and logged benefit uses (class B;
 * card-benefits.md). Reads are user-scoped and skip tombstones. Writes re-check card
 * ownership and kind inside the transaction and commit with their audit event, the
 * same way card-minimum-due-store.ts does.
 */
import { and, eq, gte, inArray, isNull } from "drizzle-orm";
import { newUuid } from "@/core/kernel";
import { CalendarDate } from "@/core/time";
import type { BenefitUse, CardBenefitReader, CardBenefitWriter } from "@/domain/card-catalog";
import type { Database } from "./db/client";
import { cardBenefitUses, cardProductLinks, ledgerAccounts } from "./db/schema";
import { UnitOfWork, type RequestContext, type TransactionExecutor } from "./unit-of-work";

type Owner = { value: string };

export class CardBenefitRefusedError extends Error {
  constructor(readonly code: "NOT_OWNER" | "NOT_A_CARD" | "NOT_FOUND", message: string) {
    super(message);
    this.name = "CardBenefitRefusedError";
  }
}

async function assertCard(tx: TransactionExecutor, userId: string, accountId: string): Promise<void> {
  const [account] = await tx
    .select({ userId: ledgerAccounts.userId, type: ledgerAccounts.type, subtype: ledgerAccounts.subtype, deletedAt: ledgerAccounts.deletedAt })
    .from(ledgerAccounts).where(eq(ledgerAccounts.id, accountId)).limit(1);
  if (!account || account.userId !== userId || account.deletedAt !== null) throw new CardBenefitRefusedError("NOT_OWNER", "That card is not one of yours.");
  if (account.type !== "LIABILITY" || account.subtype !== "CREDIT_CARD") throw new CardBenefitRefusedError("NOT_A_CARD", "Benefits can only be tracked on a credit card.");
}

export class DrizzleCardBenefitReader implements CardBenefitReader {
  constructor(private readonly db: Database) {}

  async linksFor(userId: Owner, accountIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (accountIds.length === 0) return new Map();
    const rows = await this.db
      .select({ accountId: cardProductLinks.accountId, productId: cardProductLinks.productId })
      .from(cardProductLinks)
      .where(and(eq(cardProductLinks.userId, userId.value), inArray(cardProductLinks.accountId, [...accountIds]), isNull(cardProductLinks.deletedAt)));
    return new Map(rows.map((row) => [row.accountId, row.productId]));
  }

  async usesFor(userId: Owner, accountId: string, since: CalendarDate): Promise<readonly BenefitUse[]> {
    const rows = await this.db
      .select({ id: cardBenefitUses.id, accountId: cardBenefitUses.accountId, benefitKey: cardBenefitUses.benefitKey, usedOn: cardBenefitUses.usedOn, quantity: cardBenefitUses.quantity, note: cardBenefitUses.note })
      .from(cardBenefitUses)
      .where(and(eq(cardBenefitUses.userId, userId.value), eq(cardBenefitUses.accountId, accountId), gte(cardBenefitUses.usedOn, since.toString()), isNull(cardBenefitUses.deletedAt)));
    return rows
      .map((row) => Object.freeze({ ...row, usedOn: CalendarDate.parse(row.usedOn) }))
      .sort((a, b) => b.usedOn.compareTo(a.usedOn));
  }
}

export class DrizzleCardBenefitWriter implements CardBenefitWriter {
  constructor(
    private readonly db: Database,
    private readonly context: RequestContext,
  ) {}

  private assertOwner(userId: Owner): void {
    if (this.context.userId !== userId.value) throw new Error("Card benefit owner does not match the request context.");
  }

  private uow() {
    return new UnitOfWork(this.db, this.context);
  }

  async link(userId: Owner, accountId: string, productId: string): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    await this.uow().mutateAtomic({
      action: "CREATE",
      entityType: "card_product_links",
      entityId: accountId,
      before: null,
      touchedAccountIds: [],
      event: { type: "card_product.linked", aggregateType: "card_product_links", aggregateId: accountId, payload: { productId }, effectiveOn: null },
      apply: async (tx) => {
        await assertCard(tx, userId.value, accountId);
        const [existing] = await tx.select({ productId: cardProductLinks.productId, deletedAt: cardProductLinks.deletedAt }).from(cardProductLinks).where(eq(cardProductLinks.accountId, accountId)).limit(1);
        await tx
          .insert(cardProductLinks)
          .values({ id: newUuid(), userId: userId.value, accountId, productId, createdAt: now, updatedAt: now })
          .onConflictDoUpdate({ target: [cardProductLinks.accountId], set: { productId, deletedAt: null, updatedAt: now } });
        const live = existing && existing.deletedAt === null;
        return {
          result: undefined,
          action: existing === undefined ? "CREATE" : live ? "UPDATE" : "RESTORE",
          before: live ? { accountId, productId: existing.productId } : null,
          after: { accountId, productId },
        };
      },
    });
  }

  async unlink(userId: Owner, accountId: string): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    await this.uow().mutateAtomic({
      action: "SOFT_DELETE",
      entityType: "card_product_links",
      entityId: accountId,
      before: null,
      touchedAccountIds: [],
      event: { type: "card_product.unlinked", aggregateType: "card_product_links", aggregateId: accountId, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        const [existing] = await tx.select({ userId: cardProductLinks.userId, productId: cardProductLinks.productId, deletedAt: cardProductLinks.deletedAt }).from(cardProductLinks).where(eq(cardProductLinks.accountId, accountId)).limit(1);
        if (!existing || existing.userId !== userId.value || existing.deletedAt !== null) throw new CardBenefitRefusedError("NOT_FOUND", "This card is not matched to a catalog card.");
        await tx.update(cardProductLinks).set({ deletedAt: now, updatedAt: now }).where(eq(cardProductLinks.accountId, accountId));
        return { result: undefined, before: { accountId, productId: existing.productId }, after: null };
      },
    });
  }

  async logUse(userId: Owner, use: Omit<BenefitUse, "id">): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    const id = newUuid();
    const image = { accountId: use.accountId, benefitKey: use.benefitKey, usedOn: use.usedOn.toString(), quantity: use.quantity, note: use.note };
    await this.uow().mutateAtomic({
      action: "CREATE",
      entityType: "card_benefit_uses",
      entityId: id,
      before: null,
      touchedAccountIds: [],
      event: { type: "card_benefit.used", aggregateType: "card_benefit_uses", aggregateId: use.accountId, payload: image, effectiveOn: null },
      apply: async (tx) => {
        await assertCard(tx, userId.value, use.accountId);
        await tx.insert(cardBenefitUses).values({ id, userId: userId.value, ...image, createdAt: now, updatedAt: now });
        return { result: undefined, before: null, after: image };
      },
    });
  }

  async removeUse(userId: Owner, useId: string): Promise<void> {
    this.assertOwner(userId);
    const now = this.context.clock.now();
    await this.uow().mutateAtomic({
      action: "SOFT_DELETE",
      entityType: "card_benefit_uses",
      entityId: useId,
      before: null,
      touchedAccountIds: [],
      event: { type: "card_benefit.use_removed", aggregateType: "card_benefit_uses", aggregateId: useId, payload: {}, effectiveOn: null },
      apply: async (tx) => {
        const [existing] = await tx
          .select({ userId: cardBenefitUses.userId, accountId: cardBenefitUses.accountId, benefitKey: cardBenefitUses.benefitKey, usedOn: cardBenefitUses.usedOn, quantity: cardBenefitUses.quantity, deletedAt: cardBenefitUses.deletedAt })
          .from(cardBenefitUses).where(eq(cardBenefitUses.id, useId)).limit(1);
        if (!existing || existing.userId !== userId.value || existing.deletedAt !== null) throw new CardBenefitRefusedError("NOT_FOUND", "That visit is not logged.");
        await tx.update(cardBenefitUses).set({ deletedAt: now, updatedAt: now }).where(eq(cardBenefitUses.id, useId));
        const before = { accountId: existing.accountId, benefitKey: existing.benefitKey, usedOn: existing.usedOn, quantity: existing.quantity };
        return { result: undefined, before, after: null };
      },
    });
  }
}
