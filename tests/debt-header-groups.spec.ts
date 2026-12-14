import assert from "node:assert/strict";
import { Currency, Money } from "../src/core/money";
import { Percentage } from "../src/core/numeric";
import { debtHeaderFigures } from "../src/ui/debt-header";

const money = (value: string) => Money.fromRupees(value);
const group = debtHeaderFigures([], [], [], [money("1234.56"), money("65.44")]);
assert.ok(group);
assert.equal(group.totalOutstanding, debtHeaderFigures([money("1300")], [], [])?.totalOutstanding);
assert.equal(group.blendedRate, null);
assert.equal(group.monthlyOutgo, null);
assert.equal(group.outgoLoansOnly, true);

const loan = { outstanding: money("1000"), annualRate: Percentage.fromBasisPoints(1200), instalment: money("100") };
const combined = debtHeaderFigures([money("200")], [loan.outstanding], [loan], [money("300")]);
assert.equal(combined?.totalOutstanding, debtHeaderFigures([money("1500")], [], [])?.totalOutstanding);
assert.equal(combined?.blendedRate, debtHeaderFigures([], [loan.outstanding], [loan])?.blendedRate);
assert.equal(combined?.monthlyOutgo, debtHeaderFigures([], [loan.outstanding], [loan])?.monthlyOutgo);
assert.equal(combined?.outgoLoansOnly, true);
assert.equal(debtHeaderFigures([], [], [], [money("100"), Money.fromRupees("100", Currency.of("USD"))]), null);
assert.equal(debtHeaderFigures(null, [], [], [money("100")]), null);
assert.equal(debtHeaderFigures([], [], [], [money("100"), money("-20")])?.totalOutstanding,
  debtHeaderFigures([money("80")], [], [])?.totalOutstanding);
console.log("PASS grouped liabilities contribute exact debt without invented terms");
