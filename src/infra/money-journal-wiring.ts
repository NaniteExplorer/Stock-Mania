/**
 * Composition for the money journal (Phase B): a thin view over
 * `services().moneyJournal` so callers get the session owner and clock in one call.
 * The owner always comes from the session, never from input.
 */
import { services } from "./container";

export async function moneyJournalServices() {
  const { clock, moneyJournal } = services();
  const { userId, create, update, remove, restore } = await moneyJournal.writes();
  return { userId, clock, overview: moneyJournal.overview, cycles: moneyJournal.cycles, lent: moneyJournal.lent, beneficiaries: moneyJournal.beneficiaries, create, update, remove, restore };
}
