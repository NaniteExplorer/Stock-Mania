import { strict as assert } from "node:assert";
import { isListedAccount } from "../src/ui/accounts/visible-accounts";
assert.equal(isListedAccount("Assets:Cash", 0), false, "empty bucket hidden");
assert.equal(isListedAccount("Assets:Cash", 31), true, "bucket holding entries is listed");
assert.equal(isListedAccount("Assets:Bank", 0), false);
assert.equal(isListedAccount("Assets:Cash 2", 0), true, "real account listed even when empty");
assert.equal(isListedAccount("Assets:Bank:Axis", 5), true);
assert.equal(isListedAccount("Assets:Transfers in Transit", 117), false, "transit is never listed (owner 2026-12-13)");
console.log("ALL PASS");
