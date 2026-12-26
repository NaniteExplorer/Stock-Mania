import Link from "next/link";
import type { Metadata } from "next";
import { connection } from "next/server";
import { todayInIST } from "@/core/time/today";
import { BudgetLedger } from "@/domain/banking";
import type { Money } from "@/core/money";
import { count, rupee } from "@/core/format";
import { categoryLabel } from "./category-label";
import { Kpi, KpiStrip, Masthead, Page as PageShell, Panel } from "@/components/ui/page-shell";
import { FormModal } from "@/components/ui/form-modal";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FigureCell, TextCell } from "@/components/ui/data-cell";
import { Banner } from "@/components/ui/banner";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import BudgetForm, { type CategoryOption } from "./budget-form";
import { formatIsoMonth } from "../investments/display-format";

export const metadata: Metadata = { title: "Budgets" };

/** Three months: the one being spent, and the two behind it for context. */
const MONTHS_SHOWN = 3;

/**
 * Budgets, in envelope form.
 *
 * The number that makes this an envelope budget rather than a spending report is
 * `carriedIn`: last month's leftover, or last month's overspend when the category
 * carries over. Both are shown, because "you have ₹257 left" and "you have ₹257
 * left, ₹1,000 of which is this month's and −₹743 came from last month" are
 * different facts and the second is the one that changes behaviour.
 */
export default async function Page() {
  await connection();

  const userId = await currentUserId();
  await ensureSeeded(userId);

  const { banking, repositories } = services();
  const today = todayInIST();
  const months = Array.from({ length: MONTHS_SHOWN }, (_unused, index) =>
    today.plusMonths(index - (MONTHS_SHOWN - 1)).toMonthKey(),
  );

  const [plan, accounts] = await Promise.all([
    banking.planBudgets.execute({ userId, months }),
    repositories.accounts.list(userId),
  ]);
  if (!plan.ok) throw new Error(plan.error.message);

  const byId = new Map(accounts.map((account) => [account.id.value, account]));
  const current = plan.value.months[plan.value.months.length - 1];
  const options: CategoryOption[] = accounts
    .filter((account) => account.type.isIncomeStatement && account.type.name === "EXPENSE")
    .map((account) => ({ id: account.id.value, label: categoryLabel(account) }));

  return (
    <PageShell>
      <Masthead
        title="Budgets"
        subtitle={`Left to budget · ${formatIsoMonth(current.month)}`}
        hero={rupee(current.toBudget)}
        side={
          <FormModal label="Set budget" add variant="default" id="set-budget" title="Set a budget" description="Leave the month blank to repeat it every month.">
            <BudgetForm categories={options} defaultMonth={current.month} />
          </FormModal>
        }
      />
      <p className="text-sm text-(--fg-secondary)"><Link href="/family" className="hover:underline">Family spending, by person, category and month →</Link></p>

      <KpiStrip>
        <Kpi label="Budgeted" value={rupee(current.totalBudgeted)} detail={formatIsoMonth(current.month)} />
        <Kpi label="Last month's overspend" value={rupee(current.lastMonthOverspent)} detail="Charged to this month" info="Money left in a category carries forward. An overspend is charged to the next month, unless the category is set to carry its own." />
        <Kpi label="Envelopes" value={count(current.envelopes.length)} detail="Categories with a limit" />
      </KpiStrip>

      {current.warnings.length > 0 && (
        <Panel title="Over-allocated">
          <ul className="space-y-1 text-sm text-(--warn)">
            {current.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </Panel>
      )}

      {plan.value.months.map((month) =>
        month.envelopes.length === 0 ? (
          <Panel key={month.month} title={formatIsoMonth(month.month)} description={`to budget ${rupee(month.toBudget)}`}>
            <Banner title="No budgets for this month">
              <p>Set a limit on a category to start.</p>
            </Banner>
          </Panel>
        ) : (
          <Panel key={month.month} title={formatIsoMonth(month.month)} description={`to budget ${rupee(month.toBudget)}`} flush>
            <Table aria-label={`Envelopes for ${formatIsoMonth(month.month)} with budgeted, spent, carried in and left`}>
              <TableHeader>
                <TableRow>
                  <TableHead>Category</TableHead>
                  <TableHead className="text-right">Budgeted</TableHead>
                  <TableHead className="text-right">Spent</TableHead>
                  <TableHead className="text-right">Carried in</TableHead>
                  <TableHead className="text-right">Left</TableHead>
                  <TableHead className="text-right">Used</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {month.envelopes.map((envelope) => {
                  const used = BudgetLedger.utilisationBasisPoints(envelope.spent, envelope.budgeted);
                  return (
                    <TableRow key={envelope.accountId.value}>
                      <TextCell>{categoryLabel(byId.get(envelope.accountId.value))}</TextCell>
                      <FigureCell value={envelope.budgeted} />
                      <FigureCell value={envelope.spent.abs()} />
                      <FigureCell value={envelope.carriedIn} className={signTone(envelope.carriedIn)} />
                      <FigureCell value={envelope.leftover} className={signTone(envelope.leftover)} />
                      <TextCell className="text-right tabular-nums">
                        {used === null ? "—" : `${Number(used) / 100}%`}
                      </TextCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Panel>
        ),
      )}
    </PageShell>
  );
}

/**
 * Library gap (F.7 Recompose A): FigureCell has no gain/loss tone, which the old
 * MoneyText derived from the sign. The tone is applied here with token utilities.
 */
function signTone(value: Money): string | undefined {
  return value.isNegative ? "text-(--loss)" : value.isPositive ? "text-(--gain)" : undefined;
}
