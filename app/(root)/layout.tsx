import * as React from "react";
import Header from "@/components/Header";
import Sidebar from "@/components/Sidebar";
import MobileNav from "@/components/MobileNav";
import { getCurrentSession, AuthUnavailableError } from "@/infra/auth/session";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { User } from "better-auth";
import { connection } from "next/server";
import ServiceUnavailable from "@/components/ServiceUnavailable";
import { todayInIST } from "@/core/time/today";
import { currentUserId, services } from "@/infra/container";
import { debtHeaderFigures, type DebtHeaderFigures } from "@/ui/debt-header";
import { Fraunces } from "next/font/google";
import styles from "@/ui/shell/shell.module.css";
import { AMOUNTS_COOKIE } from "@/ui/amount-mask";
import { AccountType } from "@/domain/accounts";
import { NavigationProgress } from "@/ui/states/NavigationProgress";
import HeaderSyncButton, { type HeaderSyncState } from "./header-sync-button";

/** NeoPOP display serif — shell wordmark and page heroes (e.g. Accounts) read --font-pop-display. */
const display = Fraunces({ subsets: ["latin"], variable: "--font-pop-display", display: "swap" });

/** §9c Debt header: from the existing card and loan usecases; any failure hides it. */
async function loadDebtHeader(): Promise<DebtHeaderFigures | null> {
  try {
    const userId = await currentUserId();
    const asOf = todayInIST();
    const [cards, loans, accounts] = await Promise.all([
      services().cards.list.execute({ userId, asOf }),
      services().lending.listLoans.execute({ userId, asOf }),
      services().repositories.accounts.list(userId, { includeClosed: false }),
    ]);
    const represented = new Set([
      ...(cards.ok ? cards.value.cards.map((summary) => summary.card.account.id.value) : []),
      ...(loans.ok ? loans.value.loans.map((summary) => summary.loan.account.id.value) : []),
    ]);
    // General debt groups have no physical-card/loan terms. Count their ledger
    // balance once, including after a Wallet disconnect, without inventing terms.
    const additionalLiabilities = await Promise.all(accounts
      .filter((account) => account.acceptsPostings && account.type === AccountType.LIABILITY && !represented.has(account.id.value))
      .map((account) => services().repositories.balances.balanceOf(userId, account.id, asOf)));
    return debtHeaderFigures(
      cards.ok ? cards.value.cards.map((summary) => summary.owed) : null,
      loans.ok ? loans.value.loans.map((summary) => summary.bookedOutstanding) : null,
      loans.ok
        ? loans.value.loans.map((summary) => ({
            outstanding: summary.bookedOutstanding,
            annualRate: summary.loan.terms.annualRate.percent,
            instalment: summary.instalment,
          }))
        : null,
      additionalLiabilities,
    );
  } catch {
    return null;
  }
}

/** Wallet sync in the header. A failed status read still leaves a way to the console. */
async function HeaderSync() {
  let status: HeaderSyncState;
  try {
    const read = await services().wallet.status.execute({ userId: await currentUserId() });
    status = read.state === "ready"
      ? { state: "ready", lastSyncAt: read.lastSyncAt?.toISOString() ?? null }
      : read;
  } catch {
    status = { state: "unavailable" };
  }
  return <HeaderSyncButton status={status} />;
}

const Layout = async ({ children }: { children: React.ReactNode }) => {
  await connection();

  let session;
  try {
    session = await getCurrentSession();
  } catch (error) {
    // DB outage — show a proper status screen instead of pretending the
    // user is logged out (redirecting to /sign-in would fail there too).
    if (error instanceof AuthUnavailableError) return <ServiceUnavailable />;
    throw error;
  }

  if (!session?.user) redirect("/sign-in");
  const user = session.user as User;
  const debt = await loadDebtHeader();
  const amountsHidden = (await cookies()).get(AMOUNTS_COOKIE)?.value === "1";

  return (
    <div className={`${styles.shell} ${display.variable}`}>
      <NavigationProgress />
      <Sidebar debt={debt} />
      <div className={styles.column}>
        <Header user={user} amountsHidden={amountsHidden} sync={<React.Suspense fallback={null}><HeaderSync /></React.Suspense>} />
        <main className="flex-1 px-4 pb-24 pt-6 md:px-6 md:pb-10 lg:px-8 lg:pb-12">
          <div className="mx-auto w-full max-w-[1440px]">{children}</div>
        </main>
      </div>
      <MobileNav />
    </div>
  );
};

export default Layout;
