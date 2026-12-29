import { rupee } from "@/core/format";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getCurrentSession } from "@/infra/auth/session";
import { Currency } from "@/core/money";
import { FinancialYear } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { FormModal } from "@/components/ui/form-modal";
import TaxSettingsForm from "./tax-settings-form";
import DateOfBirthForm from "./dob-form";
import SettingsSectionNav from "./_components/settings-section-nav";
import WalletSourceCard, { WalletSourceCardLoading } from "./_components/wallet-source-card";
import styles from "./_components/settings.module.css";

export const metadata: Metadata = { title: "Settings" };

/** SET-002: one percent format for stored and default rates — "30", "12.5", never "30.00". */
const percentText = (fixed: string): string => fixed.replace(/\.?0+$/, "");

const SECTIONS = [
  { id: "profile", label: "Profile" },
  { id: "wallet-sync", label: "Connected sources" },
  { id: "tax", label: "Tax" },
  { id: "currency", label: "Currency" },
  { id: "planning", label: "Planning" },
] as const;

/**
 * Settings landing (wallet-lock-and-settings-history-activity-redesign.md, step 6).
 * Facts about the owner that no ledger can derive; the edit forms are the existing ones.
 */
export default async function SettingsPage() {
  const session = await getCurrentSession();
  if (!session?.user) redirect("/sign-in");
  const { name, email } = session.user;
  const reporting = Currency.reporting;

  const userId = await currentUserId();
  await ensureSeeded(userId);
  const financialYear = FinancialYear.containing(todayInIST());
  const stored = await services().repositories.taxSettings.findFor(userId, financialYear);
  const projection = await services().projection();
  const profile = await projection.load.execute({ userId: projection.userId });
  const bornOn = profile.ok ? profile.value.bornOn : null;
  const slab = stored ? percentText(stored.marginalSlabRate.toFixed(2)) : "30";

  return (
    <div className={styles.root}>
      <header>
        <p className={styles.eyebrow}>Settings · {financialYear.label}</p>
        <h1 className={styles.headline}>Your Kosh, your rules</h1>
        <p className={styles.lead}>Facts only you know, the sources Kosh reads from, and how reports are worked out.</p>
      </header>

      <div className={styles.layout}>
        <SettingsSectionNav sections={SECTIONS} current="profile" />

        <div className={styles.main}>
          <section id="profile" className={styles.section} aria-labelledby="profile-title">
            <div><p className={styles.eyebrow}>Profile</p><h2 id="profile-title" className={styles.sectionTitle}>Account</h2></div>
            <div className={styles.profile}>
              <span className={styles.tile} aria-hidden="true">{(name ?? email ?? "K").slice(0, 1).toUpperCase()}</span>
              <div className={styles.profileText}>
                <p className={styles.profileName}>{name}</p>
                <p className={styles.profileMeta}>{email}</p>
                <p className={`${styles.profileMeta} ${styles.num}`}>Born {bornOn?.toString() ?? "— not entered"}</p>
              </div>
              <div className={styles.modalSlot}>
                <FormModal label={bornOn ? "Edit" : "Add date of birth"} triggerLabel={bornOn ? "Edit date of birth" : undefined} title="Date of birth" description="Optional. Used only to show your age on charts.">
                  <DateOfBirthForm bornOn={bornOn?.toString() ?? ""} />
                </FormModal>
              </div>
            </div>
          </section>

          {/* Anchor kept for older "/settings#wallet-sync" links (DUI.5). */}
          <section id="wallet-sync" className={styles.section} aria-labelledby="sources-title">
            <div><p className={styles.eyebrow}>Integrations · optional</p><h2 id="sources-title" className={styles.sectionTitle}>Connected sources</h2></div>
            <Suspense fallback={<WalletSourceCardLoading />}>
              <WalletSourceCard />
            </Suspense>
            <div className={styles.banner} role="note">
              <strong>Manual mode is active.</strong> Everything you record by hand stays editable. Wallet sync is optional.
            </div>
          </section>

          <section id="tax" className={styles.section} aria-labelledby="tax-title">
            <div className={styles.sectionHead}>
              <div><p className={styles.eyebrow}>Tax · {stored?.financialYear ?? financialYear.label}</p><h2 id="tax-title" className={styles.sectionTitle}>Tax settings</h2></div>
              <div className={styles.modalSlot}>
                <FormModal label="Edit tax settings" title="Tax settings">
                  <TaxSettingsForm
                    financialYear={stored?.financialYear ?? financialYear.label}
                    marginalSlabPercent={slab}
                    ltcgExemption={stored ? stored.ltcgExemption.toDecimalString() : "125000.00"}
                    regimeKey={stored?.regimeKey ?? "india-fy2025"}
                    usesNewRegime={stored?.usesNewRegime ?? true}
                    isAssumed={stored === null}
                  />
                </FormModal>
              </div>
            </div>
            <p className={styles.hint}>Stored per financial year, so changing this year never changes what last year&apos;s report said.</p>
            {stored ? (
              <dl className={styles.rows}>
                <div className={styles.row}><dt>Regime</dt><dd>{stored.usesNewRegime ? "New" : "Old"}</dd></div>
                <div className={styles.row}><dt>Slab rate</dt><dd className={styles.num}>{slab}%</dd></div>
                <div className={styles.row}><dt>LTCG exemption</dt><dd className={styles.num}>{rupee(stored.ltcgExemption)}</dd></div>
                <div className={styles.row}><dt>Financial year</dt><dd className={styles.num}>{stored.financialYear}</dd></div>
              </dl>
            ) : (
              <dl className={styles.rows}>
                <div className={styles.row}><dt>Status</dt><dd className={styles.warn}>Not set for this year. Tax is worked out at 30%, the highest slab.</dd></div>
              </dl>
            )}
          </section>

          <section id="currency" className={styles.section} aria-labelledby="currency-title">
            <div><p className={styles.eyebrow}>Reporting</p><h2 id="currency-title" className={styles.sectionTitle}>Currency</h2></div>
            <dl className={styles.rows}>
              <div className={styles.row}><dt>Reporting currency</dt><dd className={styles.num}>{reporting.symbol} · {reporting.code}</dd></div>
            </dl>
            <p className={styles.hint}>This can&apos;t be changed yet.</p>
          </section>

          <section id="planning" className={styles.section} aria-labelledby="planning-title">
            <div><p className={styles.eyebrow}>Planning</p><h2 id="planning-title" className={styles.sectionTitle}>Assumptions</h2></div>
            <nav aria-label="Planning settings">
              <Link href="/settings/allocation" className={styles.rowLink}><span>Target allocation</span><span>Open →</span></Link>
              <Link href="/settings/cpi" className={styles.rowLink}><span>Inflation (CPI)</span><span>Open →</span></Link>
            </nav>
          </section>
        </div>
      </div>
    </div>
  );
}
