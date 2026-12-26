/**
 * Money display in the investments area (F12): no float round-trip and no
 * hardcoded two decimals — JPY has zero, BHD three.
 */
import { check, done, section } from "./harness";
import { currencyExponent, formatDecimalCurrency, minorToDecimalText } from "../app/(root)/investments/display-format";

section("currency exponents");
check("INR from the Money registry", currencyExponent("INR"), 2);
check("JPY has no minor unit", currencyExponent("JPY"), 0);
check("BHD has three decimals", currencyExponent("BHD"), 3);

section("minor units to exact text");
check("INR paise", minorToDecimalText(123456, "INR"), "1234.56");
check("INR negative", minorToDecimalText(-5, "INR"), "-0.05");
check("JPY is not divided by 100", minorToDecimalText(1234, "JPY"), "1234");
check("BHD fils divide by 1000", minorToDecimalText(1234567, "BHD"), "1234.567");
check("bigint beyond double precision stays exact", minorToDecimalText(123456789012345678901n, "INR"), "1234567890123456789.01");
check("a non-integer minor count is refused, not guessed", minorToDecimalText(10.5, "INR"), "—");

section("decimal strings formatted without Number()");
check("JPY shows no decimals", formatDecimalCurrency("1500", "JPY", 0), "JP¥1,500");
check("BHD keeps three", formatDecimalCurrency("1.5", "BHD").endsWith("1.500"), true);
check(
  "a long INR value keeps every digit",
  formatDecimalCurrency("12345678901234567.25", "INR"),
  "₹12,34,56,78,90,12,34,567.25",
);

done();
