"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Dropdown } from "@/components/ui/dropdown";
import {
  ACTIVE_ALTERNATIVE_CAP_BPS,
  ACTIVE_EQUITY_CAP_BPS,
  ACTIVE_EQUITY_CAP_TIER_II_BPS,
  DEFAULT_NPS_RETURNS_BPS,
  NPS_CHOICES,
  NPS_SUBSCRIBERS,
  type NpsChoice,
  type NpsSubscriber,
} from "@/domain/nps-projection";
import { setNpsPlanAction, type DepositActionState } from "./actions";
import { NPS_CHOICE_LABEL, NPS_CLASSES, NPS_CLASS_LABEL, NPS_SUBSCRIBER_LABEL, bpsToPercent, percentToBps, type NpsClass } from "./nps-plan-schema";
import styles from "@/ui/deposits/deposit-lifecycle.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
/** Serializable plan for the sheet; shares and returns as percent text. */
export interface NpsPlanView {
  readonly tier: "TIER_I" | "TIER_II";
  readonly choice: NpsChoice | null;
  readonly allocation: Record<NpsClass, string> | null;
  /** Null = the defaults. */
  readonly returns: Record<NpsClass, string> | null;
  readonly targetDate: string | null;
  readonly subscriber: NpsSubscriber;
}

const EMPTY: Record<NpsClass, string> = { E: "", C: "", G: "", A: "" };

/** The "Investment plan" sheet body for one NPS account. */
export function NpsPlanForm({ accountId, plan }: { accountId: string; plan: NpsPlanView }) {
  const [state, formAction, pending] = React.useActionState<DepositActionState | null, FormData>(setNpsPlanAction, null);
  const formActionKept = useKeptForm(formAction, state);
  const [choice, setChoice] = React.useState<string>(plan.choice ?? "");
  const [alloc, setAlloc] = React.useState<Record<NpsClass, string>>(plan.allocation ?? EMPTY);
  const error = (field: string) => state?.fieldErrors?.[field]?.[0];
  const id = (name: string) => `${name}-${accountId}`;
  const equityCap = plan.tier === "TIER_I" ? ACTIVE_EQUITY_CAP_BPS : ACTIVE_EQUITY_CAP_TIER_II_BPS;
  const cap: Record<NpsClass, number> = { E: equityCap, C: 10000, G: 10000, A: ACTIVE_ALTERNATIVE_CAP_BPS };
  const sum = NPS_CLASSES.reduce((total, c) => total + (percentToBps(alloc[c]) ?? 0), 0);

  return (
    <form {...formActionKept} className={styles.body} aria-busy={pending || undefined}>
      <input type="hidden" name="accountId" value={accountId} />
      <p className={styles.lede}>
        Used only to estimate this account&apos;s value at exit. It changes no balance and nothing in net worth.
      </p>
      <Field name="choice" id={id("choice")} label="Investment choice" required error={error("choice")}>
        {(p) => (
          <Dropdown
            {...p}
            name="choice"
            value={choice}
            onValueChange={setChoice}
            options={[{ value: "", label: "Choose…" }, ...NPS_CHOICES.map((c) => ({ value: c, label: NPS_CHOICE_LABEL[c] }))]}
          />
        )}
      </Field>
      {choice && choice !== "ACTIVE" && (
        <p className={styles.lede}>Auto choice shifts from equity to debt as you age, so the projection needs your date of birth.</p>
      )}

      {choice === "ACTIVE" && (
        <fieldset className={styles.toggles} aria-describedby={id("alloc-sum")}>
          <legend className={styles.legend}>Allocation (must total 100%)</legend>
          <div className={styles.grid2}>
            {NPS_CLASSES.map((c) => (
              <Field key={c} name={`alloc${c}`} id={id(`alloc${c}`)} label={`${NPS_CLASS_LABEL[c]} %`} hint={`Up to ${bpsToPercent(cap[c])}%`} error={error(`allocation.${c}`)}>
                {(p) => (
                  <Input {...p} name={`alloc${c}`} inputMode="decimal" value={alloc[c]} onChange={(e) => setAlloc({ ...alloc, [c]: e.target.value })} />
                )}
              </Field>
            ))}
          </div>
          <p id={id("alloc-sum")} className={sum === 10000 ? styles.ok : styles.warn} aria-live="polite">
            Total {bpsToPercent(sum)}%{sum === 10000 ? "" : " — must be 100%"}
          </p>
          {error("allocation") && <p className={styles.error} role="alert">{error("allocation")}</p>}
        </fieldset>
      )}

      <fieldset className={styles.toggles}>
        <legend className={styles.legend}>Expected return a year, per class (optional — blank uses the default)</legend>
        <div className={styles.grid2}>
          {NPS_CLASSES.map((c) => (
            <Field key={c} name={`ret${c}`} id={id(`ret${c}`)} label={`${NPS_CLASS_LABEL[c]} %`} error={error(`returns.${c}`)}>
              {(p) => <Input {...p} name={`ret${c}`} inputMode="decimal" placeholder={bpsToPercent(DEFAULT_NPS_RETURNS_BPS[c])} defaultValue={plan.returns?.[c] ?? ""} />}
            </Field>
          ))}
        </div>
      </fieldset>

      {plan.tier === "TIER_II" && (
        <Field name="targetDate" id={id("targetDate")} label="Target date" hint="Optional. Blank projects to your 60th birthday." error={error("targetDate")}>
          {(p) => <Input {...p} type="date" name="targetDate" defaultValue={plan.targetDate ?? ""} />}
        </Field>
      )}

      <Field name="subscriber" id={id("subscriber")} label="Subscriber type" hint="Sets the Tier I exit split." error={error("subscriber")}>
        {(p) => <Dropdown {...p} name="subscriber" defaultValue={plan.subscriber} options={NPS_SUBSCRIBERS.map((s) => ({ value: s, label: NPS_SUBSCRIBER_LABEL[s] }))} />}
      </Field>

      <div aria-live="polite">
        {state && <p className={state.ok ? styles.ok : styles.error} role={state.ok ? "status" : "alert"}>{state.message}</p>}
      </div>
      <div className={styles.footer}>
        <Button type="submit" loading={pending}>Save plan</Button>
        {plan.choice && (
          <Button type="submit" name="clear" value="1" variant="ghost" disabled={pending}>Clear plan</Button>
        )}
      </div>
    </form>
  );
}
