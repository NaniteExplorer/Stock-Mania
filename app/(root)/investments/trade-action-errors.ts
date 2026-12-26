/**
 * Puts a use case's refusal on the field the person has to change (F11).
 *
 * The trade use cases name their fields after their own inputs (`fromAccountId`,
 * `toAccountId`, `tradedOn`, `pricePerUnit`, `quantity`). The forms name them
 * after what they post. The message shown on the field is the use case's whole
 * plain-English sentence, not its terse tag, because that sentence says what to do.
 */

export interface FieldErrorState {
  ok: false;
  message: string;
  fieldErrors?: Record<string, string[]>;
}

export type FormFieldMap = Readonly<Record<string, string>>;

/** The buy/sell forms post `accountId` for both directions. */
export const TRADE_FORM_FIELDS: FormFieldMap = {
  fromAccountId: "accountId",
  toAccountId: "accountId",
};

/** The metal purchase form posts `fundingAccountId`, `grams` and `recordedOn`. */
export const METAL_FORM_FIELDS: FormFieldMap = {
  fromAccountId: "fundingAccountId",
  tradedOn: "recordedOn",
  quantity: "grams",
  pricePerUnit: "invested",
};

export function refusalState(
  error: { message: string; fieldErrors?: Readonly<Record<string, readonly string[]>> },
  map: FormFieldMap,
): FieldErrorState {
  const source = error.fieldErrors ?? {};
  const keys = Object.keys(source);
  if (keys.length === 0) return { ok: false, message: error.message };
  const fieldErrors: Record<string, string[]> = {};
  for (const key of keys) fieldErrors[map[key] ?? key] = [error.message];
  return { ok: false, message: error.message, fieldErrors };
}

/** zod's flattened field errors, kept to their first plain message per field. */
export function parseFailureState(
  fieldErrors: Readonly<Record<string, readonly string[] | undefined>>,
  message = "Some fields need another look.",
): FieldErrorState {
  const out: Record<string, string[]> = {};
  for (const [key, messages] of Object.entries(fieldErrors)) {
    if (messages && messages.length > 0) out[key] = [messages[0]!];
  }
  return { ok: false, message, fieldErrors: out };
}
