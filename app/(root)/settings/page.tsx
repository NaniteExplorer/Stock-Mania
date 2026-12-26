import { rupee } from "@/core/format";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentSession } from "@/infra/auth/session";
import { Currency } from "@/core/money";
import { FinancialYear } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { Masthead, Page, Panel } from "@/components/ui/page-shell";
import { FormModal } from "@/components/ui/form-modal";
import { StatusBadge } from "@/components/ui/status-badge";
import { Banner } from "@/components/ui/banner";
import TaxSettingsForm from "./tax-settings-form";
import DateOfBirthForm from "./dob-form";
import { Suspense } from "react";
import WalletSyncPanel, { WalletSyncPanelLoading } from "./wallet/wallet-sync-panel";

export const metadata: Metadata = { title: "Settings" };

/** SET-002: one percent format for stored and default rates — "30", "12.5", never "30.00". */
const percentText = (fixed: string): string => fixed.replace(/\.?0+$/, "");

/**
 * Mostly read-only, and the one editable thing is the one the reports need.
 *
 * The reporting currency still reports rather than offers, because changing it
 * needs a preferences table and an FX rate book. The **tax settings** are
 * different: they are facts about the person that no ledger can derive, and
 * without them the history screen's tax panel ran every assessment at the top
 * slab. That was honest — it said so — and wrong for most people by a wide
 * margin, which is a poor trade for a form with four fields.
 */
export default async function SettingsPage() {
  const session = await getCurrentSession();
  if (!session?.user) redirect("/sign-in");
  const { name, email } = session.user;
  const reporting = Currency.reporting;

  const userId = await currentUserId();
  await ensureSeeded(userId);
  const today = todayInIST();
  const financialYear = FinancialYear.containing(today);
  const stored = await services().repositories.taxSettings.findFor(userId, financialYear);
  const projection = await services().projection();
  const profile = await projection.load.execute({ userId: projection.userId });
  const bornOn = profile.ok ? profile.value.bornOn : null;

  return (
    <Page>
      <Masthead
        title="Settings"
        side={<StatusBadge tone="accent">{financialYear.label}</StatusBadge>}
      />

      <Panel title="Account">
        <dl className="grid grid-cols-[8rem_1fr] gap-y-3 text-sm">
          <dt className="text-(--fg-muted)">Name</dt>
          <dd>{name}</dd>
          <dt className="text-(--fg-muted)">Email</dt>
          <dd>{email}</dd>
          <dt className="text-(--fg-muted)">Date of birth</dt>
          <dd>{bornOn?.toString() ?? "Not entered"}</dd>
        </dl>
        <div className="mt-4">
          <FormModal label={bornOn ? "Edit date of birth" : "Add date of birth"} title="Date of birth" description="Optional. Used only to show your age on charts.">
            <DateOfBirthForm bornOn={bornOn?.toString() ?? ""} />
          </FormModal>
        </div>
      </Panel>

      <Panel title="Reporting currency">
        <p className="text-sm tabular-nums">
          {reporting.symbol} · {reporting.code}
        </p>
        <p className="mt-2 text-xs text-(--fg-muted)">
          This can&apos;t be changed yet.
        </p>
      </Panel>

      <Panel title="Tax settings" info="Stored per financial year, so changing this year never changes what last year's report said."
        actions={
          <FormModal label="Edit tax settings" title="Tax settings">
            <TaxSettingsForm
              financialYear={stored?.financialYear ?? financialYear.label}
              marginalSlabPercent={stored ? percentText(stored.marginalSlabRate.toFixed(2)) : "30"}
              ltcgExemption={stored ? stored.ltcgExemption.toDecimalString() : "125000.00"}
              regimeKey={stored?.regimeKey ?? "india-fy2025"}
              usesNewRegime={stored?.usesNewRegime ?? true}
              isAssumed={stored === null}
            />
          </FormModal>
        }>
        {stored ? (
          <dl className="grid grid-cols-[8rem_1fr] gap-y-3 text-sm">
            <dt className="text-(--fg-muted)">Year</dt>
            <dd>{stored.financialYear}</dd>
            <dt className="text-(--fg-muted)">Slab rate</dt>
            <dd className="tabular-nums">{percentText(stored.marginalSlabRate.toFixed(2))}%</dd>
            <dt className="text-(--fg-muted)">LTCG exemption</dt>
            <dd className="tabular-nums">{rupee(stored.ltcgExemption)}</dd>
            <dt className="text-(--fg-muted)">Tax regime</dt>
            <dd>{stored.usesNewRegime ? "New" : "Old"}</dd>
          </dl>
        ) : (
          <p className="text-sm text-(--warn)">Not set for this year. Tax is worked out at 30%, the highest slab.</p>
        )}
      </Panel>

      {/* Anchor kept for older "/settings#wallet-sync" links (DUI.5); the console is at /settings/integrations/wallet. */}
      <div id="wallet-sync" className="scroll-mt-6">
        <Panel title="Integrations" description="Optional.">
          <Suspense fallback={<WalletSyncPanelLoading />}>
            <WalletSyncPanel />
          </Suspense>
        </Panel>
      </div>

      <Banner title="Manual mode is active.">
        <p>Nothing else is connected. Wallet sync is optional.</p>
      </Banner>
    </Page>
  );
}
