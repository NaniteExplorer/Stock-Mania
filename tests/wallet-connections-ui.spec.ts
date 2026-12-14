import { strict as assert } from "node:assert";
import { initialConnections, connectionPayload, connectionTotal, exactWalletMoney, connectionIneligibility } from "../src/ui/wallet/connection-draft";
const accounts = [
  { walletAccountId: "bank", koshAccountId: "bank-target", walletBalanceExactMinor: "125000", currency: "INR", type: "General", archived: false },
  { walletAccountId: "a", koshAccountId: null, walletBalanceExactMinor: "-9007199254740993", currency: "INR", type: "CreditCard", archived: false },
  { walletAccountId: "b", koshAccountId: null, walletBalanceExactMinor: "93", currency: "INR", type: "Loan", archived: false },
];
const initial = initialConnections(accounts);
const draft = { ...initial, a: "debt", b: "debt" };
assert.equal(initial.a, null, "draft cannot mutate persisted selections");
assert.equal(connectionTotal(accounts, draft, "debt", "INR"), "-9007199254740900", "exact signed sum beyond safe Number range");
assert.deepEqual(connectionPayload(accounts, draft)[0], { walletAccountId: "bank", koshAccountId: "bank-target" }, "hidden bank links survive complete save");
assert.equal(connectionPayload(accounts, { ...draft, a: null })[1].koshAccountId, null, "explicit deselection is retained");
assert.equal(connectionTotal([...accounts, { ...accounts[2], walletAccountId: "foreign", currency: "USD" }], { ...draft, foreign: "debt" }, "debt", "INR"), null, "no mixed currency total");
assert.match(exactWalletMoney("100", "EUR"), /Unavailable.*EUR/, "unsupported currency doesn't crash the settings screen");
assert.equal(exactWalletMoney("12500", "INR"), "\u20b9125.00");
const liability = { id: "debt", currency: "INR", liability: true, kind: "OTHER" };
assert.equal(connectionIneligibility(accounts[2], liability, [accounts[1]]), null);
assert.match(connectionIneligibility(accounts[0], liability, [])!, /bank or asset/);
assert.match(connectionIneligibility(accounts[1], { ...liability, liability: false }, [accounts[0]])!, /one account/);
assert.match(connectionIneligibility(accounts[1], { ...liability, kind: "CREDIT_CARD", hasTerms: true }, [accounts[2]])!, /one account/);
assert.equal(connectionIneligibility(accounts[1], { ...liability, kind: "CREDIT_CARD" }, [accounts[2]]), null);
assert.match(connectionIneligibility({ ...accounts[1], currency: "EUR" }, liability, [])!, /unsupported currency/);
console.log("Wallet connection draft PASS");
