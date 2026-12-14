import assert from "node:assert/strict";
import { colourwayOf, shortCardName } from "../src/ui/cards/card-face";

// A colourway is stable for a seed and spread across seeds.
assert.equal(colourwayOf("82974461-aaaa"), colourwayOf("82974461-aaaa"));
const seen = new Set(Array.from({ length: 64 }, (_, i) => colourwayOf(`acct-${i}`)));
assert.ok(seen.size >= 6, `64 seeds should reach most of the 8 colourways, got ${seen.size}`);
assert.equal(shortCardName("ICICI Bank Sapphiro Credit Card", "ICICI"), "Sapphiro");
console.log("card-face: ok");
