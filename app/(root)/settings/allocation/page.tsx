import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { CalendarDate } from "@/core/time";
import { currentUserId, services } from "@/infra/container";
import { Page as Shell, Masthead, Panel, Section } from "../../../../components/ui/page-shell";
import { FormModal } from "@/components/ui/form-modal";
import { Banner } from "../../../../components/ui/banner";
import { AllocationForm, BandForm } from "./allocation-form";
import { recordAllocationAction, recordBandAction, removeAllocationAction, removeBandAction } from "./actions";
import { buildSleeveRows, formatScaled } from "./allocation-model";
import styles from "./allocation.module.css";

export const metadata: Metadata = { title: "Target allocation" };

/**
 * Owner entry for the target allocation and rebalancing band (financial-health-scoring.md
 * § 3.6 follow-up). Neither has a default; until both are stored the signals board is UNKNOWN.
 * A failed read throws to this segment's error.tsx.
 */
export default async function Page() {
  await connection();
  const userId = await currentUserId();
  const { clock, investing, targetAllocation, rebalancingBand } = services();
  const [stored, band, valuation] = await Promise.all([
    targetAllocation.load.execute({ userId }),
    rebalancingBand.load.execute({ userId }),
    investing.valuePortfolio.execute({ userId, asOf: CalendarDate.parse(clock.today()) }),
  ]);
  if (!stored.ok) throw new Error(stored.error.message);
  if (!band.ok) throw new Error(band.error.message);
  if (!valuation.ok) throw new Error(valuation.error.message);

  const storedShares = (stored.value?.shares ?? []).map((s) => ({ id: s.id, share: formatScaled(s.share.scaled) }));
  const holdings = valuation.value.valued.map((p) => ({ id: p.instrumentId.value, name: p.label }));
  const rows = buildSleeveRows(holdings, storedShares);
  const initialBand = band.value ? { absolute: formatScaled(band.value.absolute.scaled), relative: formatScaled(band.value.relative.scaled) } : null;

  return <Shell>
    <Masthead title="Target allocation" />
    <p className={styles.note}>
      Set both to see drift on <Link href="/signals">Signals</Link>.
    </p>
    <Section heading="Target shares" />
    {rows.length === 0
      ? <Banner title="No holdings yet"><p>Add holdings under <Link href="/investments">Investments</Link>; each one appears here to receive a target share.</p></Banner>
      : <Panel title="Target allocation" actions={
        <FormModal label={stored.value ? "Edit shares" : "Set shares"} title="Target shares" description="Must add up to exactly 100%.">
          <AllocationForm rows={rows} action={recordAllocationAction} removeAction={removeAllocationAction} hasStored={stored.value !== null} />
        </FormModal>}>
        {rows.some((row) => row.share)
          ? <dl className="grid gap-3 text-sm">{rows.filter((row) => row.share).map((row) => <div key={row.id} className="flex items-baseline justify-between gap-3"><dt>{row.name}</dt><dd className="tabular-nums">{row.share}%</dd></div>)}</dl>
          : <p className={styles.note}>No target set.</p>}
      </Panel>}
    <Section heading="Rebalancing band" />
    <Panel title="Rebalancing band" info="How far a holding may move from its target before Signals mentions it. The narrower of the two limits applies." actions={
      <FormModal label={initialBand ? "Edit band" : "Set band"} title="Rebalancing band">
        <BandForm initial={initialBand} action={recordBandAction} removeAction={removeBandAction} />
      </FormModal>}>
      <p className="text-sm tabular-nums">{initialBand ? `${initialBand.absolute} points, or ${initialBand.relative}% of the target` : "No band set."}</p>
    </Panel>
  </Shell>;
}
