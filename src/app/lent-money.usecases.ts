/** Lent money (lent-money-and-gadgets.md): journal entries tagged `lent` only; reads nothing else. */
import type { UserId } from "@/core/kernel";
import { lentBook, type LentBook } from "@/domain/lent-money";
import type { MoneyJournalRepository } from "@/domain/money-journal";

export class LentMoneyQuery {
  constructor(private readonly repository: MoneyJournalRepository) {}
  async execute({ userId }: { userId: UserId }): Promise<LentBook> {
    return lentBook(await this.repository.list(userId));
  }
}
