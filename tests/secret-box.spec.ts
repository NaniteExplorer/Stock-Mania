import assert from "node:assert/strict";
import { deriveBoxKey, openSecret, sealSecret } from "../src/infra/secret-box";

const key = deriveBoxKey("test-secret", "kosh/statement-password/v1");
const other = deriveBoxKey("test-secret", "another-purpose");
const sealed = sealSecret(key, "abcd1505", "u1:a1");

assert.ok(sealed.startsWith("v1."));
assert.ok(!sealed.includes("abcd1505"));
assert.equal(openSecret(key, sealed, "u1:a1"), "abcd1505");
assert.equal(openSecret(key, sealed, "u1:a2"), null, "bound to its account");
assert.equal(openSecret(other, sealed, "u1:a1"), null, "bound to its key");
const raw = Buffer.from(sealed.slice(3), "base64"); raw[raw.length - 1] ^= 1;
assert.equal(openSecret(key, "v1." + raw.toString("base64"), "u1:a1"), null, "tamper fails");
assert.equal(openSecret(key, "garbage", "u1:a1"), null);
assert.notEqual(sealSecret(key, "abcd1505", "u1:a1"), sealed, "fresh nonce each time");
assert.equal(openSecret(key, sealSecret(key, "", "c"), "c"), "");
console.log("ALL PASS");
