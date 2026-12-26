/**
 * Batch D: typed-amount parsing (F33) and mapping refusals onto form fields (F11).
 */
import { check, done, section } from "./harness";
import { indiaToday, isPositiveDecimal, parseAmountText } from "../app/(root)/investments/amount-input";
import {
  METAL_FORM_FIELDS,
  parseFailureState,
  refusalState,
  TRADE_FORM_FIELDS,
} from "../app/(root)/investments/trade-action-errors";

const value = (text: string, decimals = 2) => {
  const parsed = parseAmountText(text, { decimals });
  return parsed.ok ? parsed.value : `ERR:${parsed.message}`;
};
const refused = (text: string, decimals = 2) => !parseAmountText(text, { decimals }).ok;

section("amounts people copy off receipts");
check("plain", value("1500"), "1500");
check("paise", value("1234.50"), "1234.50");
check("Western grouping", value("1,234.50"), "1234.50");
check("Indian grouping", value("1,23,456.78"), "123456.78");
check("long Indian grouping", value("12,34,56,789"), "123456789");
check("rupee sign and spaces", value(" ₹ 1,245.00 "), "1245.00");
check("leading zeros dropped", value("0007.5"), "7.5");
check("zero stays zero", value("0"), "0");

section("refused, never treated as zero");
check("empty", refused(""), true);
check("letters", refused("abc"), true);
check("misplaced commas", refused("1,2,3"), true);
check("comma after four digits", refused("1234,567"), true);
check("two decimal points", refused("1.2.3"), true);
check("three decimals for rupees", refused("12.345"), true);
check("negative", refused("-5"), true);
check("comma in the fraction", refused("12.3,4"), true);
check("units allow eight decimals", value("12.54321234", 8), "12.54321234");
check("units refuse nine", refused("1.123456789", 8), true);
check("message names the problem", value("1,2,3").includes("commas"), true);

section("positivity on decimal strings");
check("0.00 is not positive", isPositiveDecimal("0.00"), false);
check("0.01 is positive", isPositiveDecimal("0.01"), true);

section("India date");
check("18:31 UTC is already the next day in India", indiaToday(new Date("2026-12-25T18:31:00Z")), "2026-12-26");
check("18:29 UTC is still the same day", indiaToday(new Date("2026-12-25T18:29:00Z")), "2026-12-25");

section("use-case refusals land on the form's field");
const wrongAccount = refusalState(
  { message: '"Card" is not a bank, wallet or cash account, so it cannot pay for this purchase.', fieldErrors: { fromAccountId: ["Choose a bank, wallet or cash account"] } },
  TRADE_FORM_FIELDS,
);
check("funding account maps to accountId", wrongAccount.fieldErrors?.accountId?.[0]?.startsWith('"Card"'), true);
const proceeds = refusalState({ message: "closed", fieldErrors: { toAccountId: ["x"] } }, TRADE_FORM_FIELDS);
check("proceeds account maps to accountId", proceeds.fieldErrors?.accountId?.[0], "closed");
const future = refusalState({ message: "The trade date is in the future.", fieldErrors: { tradedOn: ["Cannot be after today"] } }, TRADE_FORM_FIELDS);
check("future date stays on tradedOn with the full sentence", future.fieldErrors?.tradedOn?.[0], "The trade date is in the future.");
const locked = refusalState({ message: "Still in lock-in.", fieldErrors: { quantity: ["Locked in"] } }, TRADE_FORM_FIELDS);
check("locked ELSS lands on quantity", locked.fieldErrors?.quantity?.[0], "Still in lock-in.");
const metal = refusalState({ message: "Future.", fieldErrors: { tradedOn: ["x"], fromAccountId: ["y"], pricePerUnit: ["z"] } }, METAL_FORM_FIELDS);
check("metal date maps to recordedOn", metal.fieldErrors?.recordedOn?.[0], "Future.");
check("metal funding maps to fundingAccountId", metal.fieldErrors?.fundingAccountId?.[0], "Future.");
check("metal price maps to invested", metal.fieldErrors?.invested?.[0], "Future.");
const plain = refusalState({ message: "No units to sell." }, TRADE_FORM_FIELDS);
check("a refusal with no field keeps only the message", plain.fieldErrors, undefined);
check("and the message", plain.message, "No units to sell.");

section("parse failures");
const parse = parseFailureState({ quantity: ["Enter more than zero units.", "second"], charges: undefined, tradedOn: [] });
check("first message per field", parse.fieldErrors?.quantity, ["Enter more than zero units."]);
check("empty entries dropped", Object.keys(parse.fieldErrors ?? {}), ["quantity"]);

done();
