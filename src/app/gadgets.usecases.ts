/** Gadget register use cases (lent-money-and-gadgets.md). Island: reads and writes only gadget tables. */
import { AppError, Err, Ok, ValidationError, type Result, type UserId } from "@/core/kernel";
import type { CalendarDate } from "@/core/time";
import { gadgetFund, gadgetHealth, type Gadget, type GadgetCostInput, type GadgetFund, type GadgetHealth, type GadgetInput, type GadgetRepository, type GadgetWriter } from "@/domain/gadgets";

async function guarded<T>(work: () => Promise<T>): Promise<Result<T>> {
  try {
    return Ok(await work());
  } catch (error) {
    if (error instanceof AppError) return Err(error);
    if (error instanceof RangeError || error instanceof TypeError) return Err(new ValidationError(error.message));
    throw error;
  }
}

export interface GadgetsView {
  readonly asOf: CalendarDate;
  readonly items: readonly { readonly gadget: Gadget; readonly health: GadgetHealth }[];
  readonly fund: GadgetFund;
}

export class GadgetsQuery {
  constructor(private readonly repository: GadgetRepository) {}
  async execute({ userId, asOf }: { userId: UserId; asOf: CalendarDate }): Promise<GadgetsView> {
    const gadgets = await this.repository.list(userId);
    return Object.freeze({ asOf, items: gadgets.map((gadget) => ({ gadget, health: gadgetHealth(gadget, asOf) })), fund: gadgetFund(gadgets, asOf) });
  }
}

export class GadgetCommands {
  constructor(private readonly writer: GadgetWriter) {}
  create = (userId: UserId, input: GadgetInput) => guarded(() => this.writer.create(userId, input));
  update = (userId: UserId, id: string, input: GadgetInput) => guarded(() => this.writer.update(userId, id, input));
  remove = (userId: UserId, id: string) => guarded(() => this.writer.remove(userId, id));
  addCost = (userId: UserId, gadgetId: string, input: GadgetCostInput) => guarded(() => this.writer.addCost(userId, gadgetId, input));
  removeCost = (userId: UserId, costId: string) => guarded(() => this.writer.removeCost(userId, costId));
}
