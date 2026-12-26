"use client";

import { DatePicker } from "@/ui/date-picker";
import * as React from "react";
import { useFormStatus } from "react-dom";
import { ActionForm } from "@/ui/action-form";
import { Field } from "@/components/ui/field";
import { Input } from "../../../components/ui/input";
import { Dropdown } from "../../../components/ui/dropdown";
import { ProviderPicker } from "@/ui/provider-picker";
import {
  accrueLeaseAction,
  openLeaseAction,
  settleLeaseAction,
  type LeasingActionState,
} from "./leasing-actions";
import { deleteLeaseAction, updateLeaseAction } from "./admin-actions";
import type { InvestingActionState } from "./actions";
import { Button } from "@/components/ui/button";

import { useKeptForm } from "@/ui/use-kept-form";
/** A gram-denominated holding a lease can be opened against. */
export interface LeasableHolding {
  id: string;
  label: string;
  held: string;
}

function Result({ state }: { state: LeasingActionState | null }) {
  if (!state) return null;
  return (
    <p className={state.ok ? "text-sm text-(--gain)" : "text-sm text-(--loss)"} role="status">
      {state.message}
    </p>
  );
}

/**
 * Open a lease.
 *
 * The holding is a `<select>` of gram-measured instruments only, because the use
 * case refuses anything else — leasing shares is a different product with
 * different tax, and offering it here would only produce a rejection.
 */
export function OpenLeaseForm({
  holdings,
  accounts = [],
  defaultDate,
}: {
  holdings: readonly LeasableHolding[];
  /** Cash accounts a rupee payout can land in. */
  accounts?: readonly { id: string; label: string }[];
  defaultDate: string;
}) {
  const [state, action, pending] = React.useActionState<LeasingActionState | null, FormData>(
    openLeaseAction,
    null,
  );
  const actionKept = useKeptForm(action, state);
  const errors = state?.fieldErrors ?? {};
  const [payoutMode, setPayoutMode] = React.useState<"GRAMS" | "CASH">("GRAMS");
  const [tenure, setTenure] = React.useState("12");
  const [startOn, setStartOn] = React.useState(defaultDate);

  /*
   * The closing date is derived from a tenure, because that is how the product
   * is sold — "a six-month lease", never "a lease closing on the 14th of
   * August". The date stays editable underneath for the lease that does not fit
   * a preset.
   */
  const closesOn = React.useMemo(() => {
    if (tenure === "CUSTOM") return "";
    const start = new Date(`${startOn}T00:00:00Z`);
    if (Number.isNaN(start.getTime())) return "";
    start.setUTCMonth(start.getUTCMonth() + Number(tenure));
    return start.toISOString().slice(0, 10);
  }, [startOn, tenure]);

  if (holdings.length === 0) {
    return (
      <p className="text-sm text-(--fg-secondary)">
        Add a digital-gold holding and record what you bought first — a lease is gold you already own
        put out to earn, so there has to be gold to lease.
      </p>
    );
  }

  return (
    <form {...actionKept} className="grid gap-4 md:grid-cols-3">
      <Field name="instrumentId" label="Gold holding" required error={errors.instrumentId?.[0]}>
        {(props) => (
          <Dropdown {...props} name="instrumentId" required defaultValue="" options={[
            ...holdings.map((holding) => ({ value: holding.id, label: `${holding.label} — ${holding.held}g held`, })),
          ]} placeholder={"Choose a holding"} />
        )}
      </Field>

      <Field name="platform" label="Platform" required error={errors.platform?.[0]}>
        {(props) => (
          <ProviderPicker
            {...props}
            name="platform"
            kinds={["BULLION", "WALLET", "BROKER"]}
            placeholder="Where the lease sits"
          />
        )}
      </Field>

      <Field
        name="quantity"
        label="Grams leased"
        required
        hint="Grams, not rupees — the interest is paid in gold."
        error={errors.quantity?.[0]}
      >
        {(props) => (
          <Input
            {...props}
            name="quantity"
            className="tnum"
            inputMode="decimal"
            placeholder="8.5"
            required
          />
        )}
      </Field>

      <Field name="startOn" label="Started on" required error={errors.startOn?.[0]}>
        {(props) => (
          <DatePicker
            {...props}
            name="startOn"
            value={startOn}
            onChange={(event) => setStartOn(event.target.value)}
            required
          />
        )}
      </Field>

      <Field name="tenure" label="Tenure" hint="The way the product is sold. Sets the closing date.">
        {(props) => (
          <Dropdown
            {...props}
            value={tenure}
            onChange={(event) => setTenure(event.target.value)}
            options={[
            { value: "3", label: "3 months", },
            { value: "6", label: "6 months", },
            { value: "12", label: "12 months", },
            { value: "18", label: "18 months", },
            { value: "24", label: "24 months", },
            { value: "36", label: "36 months", },
            { value: "CUSTOM", label: "Custom — pick a date", },
          ]} />
        )}
      </Field>

      <Field
        name="closesOn"
        label="Closes on"
        required
        hint="Interest stops here even if nobody closes it."
        error={errors.closesOn?.[0]}
      >
        {(props) => (
          <DatePicker
            {...props}
            name="closesOn"
            key={closesOn}
            defaultValue={closesOn}
            required
          />
        )}
      </Field>

      <Field
        name="annualRate"
        label="Annual rate %"
        required
        hint="On the grams leased, per year."
        error={errors.annualRate?.[0]}
      >
        {(props) => (
          <Input {...props} name="annualRate" className="tnum" inputMode="decimal" placeholder="4" required />
        )}
      </Field>

      <Field
        name="payoutFrequency"
        label="Interest paid"
        required
        hint="When a gram is actually earned — nothing is credited between payout dates."
        error={errors.payoutFrequency?.[0]}
      >
        {(props) => (
          <Dropdown {...props} name="payoutFrequency" defaultValue="MONTHLY" options={[
            { value: "MONTHLY", label: "Monthly", },
            { value: "QUARTERLY", label: "Quarterly", },
            { value: "HALF_YEARLY", label: "Every six months", },
            { value: "ANNUAL", label: "Yearly", },
            { value: "ON_MATURITY", label: "Once, at maturity", },
          ]} />
        )}
      </Field>

      <Field
        name="payoutMode"
        label="Paid in"
        required
        hint="Grams make the holding grow. Rupees leave the leased gold exactly as it is."
        error={errors.payoutMode?.[0]}
      >
        {(props) => (
          <Dropdown
            {...props}
            name="payoutMode"
            value={payoutMode}
            onChange={(event) => setPayoutMode(event.target.value as "GRAMS" | "CASH")}
            options={[
            { value: "GRAMS", label: "More gold — grams into the holding", },
            { value: "CASH", label: "Rupees — into an account", },
          ]} />
        )}
      </Field>

      {payoutMode === "CASH" && (
        <Field
          name="payoutAccountId"
          label="Paid into"
          required
          hint="Where the rent lands. Booking it to the gold holding would say you received grams you did not."
          error={errors.payoutAccountId?.[0]}
        >
          {(props) => (
            <Dropdown {...props} name="payoutAccountId" required defaultValue="" options={[
              ...accounts.map((account) => ({ value: account.id, label: account.label, })),
            ]} placeholder={"Choose an account"} />
          )}
        </Field>
      )}

      <Field
        name="tdsRate"
        label="TDS %"
        hint="Blank means no TDS withheld, which is what most digital-gold platforms do. Set a rate only if yours deducts one."
        error={errors.tdsRate?.[0]}
      >
        {(props) => (
          <Input {...props} name="tdsRate" className="tnum" inputMode="decimal" placeholder="0" />
        )}
      </Field>

      <Field name="reference" label="Reference" hint="Blank numbers it for you." error={errors.reference?.[0]}>
        {(props) => <Input {...props} name="reference" placeholder="LEASE-0001" />}
      </Field>

      <Field
        name="sourceReference"
        label="Platform reference"
        hint="Their own id, for reconciliation."
        error={errors.sourceReference?.[0]}
      >
        {(props) => <Input {...props} name="sourceReference" />}
      </Field>

      <div className="md:col-span-3 flex flex-wrap items-center gap-3">
        <Button type="submit" variant="default" disabled={pending}>
          {pending ? "Opening…" : "Open lease"}
        </Button>
        <Result state={state} />
      </div>
    </form>
  );
}

/**
 * Add due gold interest into the holding, and close the lease.
 *
 * Two forms, not one button: adding due grams and closing are separate events,
 * and a screen that did both at once would leave no way to book the last month's
 * grams after a lease had already been settled.
 */
export function LeaseRowActions({
  leaseId,
  reference,
  defaultDate,
  isActive,
  platform,
  quantity,
  startOn,
  closesOn,
  annualRate,
  tdsRate,
  hasBookedInterest,
  autoAccrue = false,
}: {
  leaseId: string;
  reference: string;
  defaultDate: string;
  isActive: boolean;
  platform: string;
  quantity: string;
  startOn: string;
  closesOn: string;
  annualRate: string;
  tdsRate: string;
  /**
   * Whether grams have already been credited into the ledger.
   *
   * Decides which fields the edit form offers. Once interest is booked, the terms
   * that produced it are frozen — the postings were computed from them — so the
   * form shows only the descriptive fields rather than presenting inputs whose
   * only outcome is a refusal.
   */
  hasBookedInterest: boolean;
  /** Adds newly completed monthly payouts when this holding is visited. */
  autoAccrue?: boolean;
}) {
  const [editing, setEditing] = React.useState(false);
  const [updateState, update, saving] = React.useActionState<InvestingActionState | null, FormData>(
    updateLeaseAction,
    null,
  );
  const updateKept = useKeptForm(update, updateState);
  const [deleteState, remove, removing] = React.useActionState<
    InvestingActionState | null,
    FormData
  >(deleteLeaseAction, null);
  const removeKept = useKeptForm(remove, deleteState);
  const [accrueState, accrue, accruing] = React.useActionState<LeasingActionState | null, FormData>(
    accrueLeaseAction,
    null,
  );
  const accrueKept = useKeptForm(accrue, accrueState);
  const [settleState, setSettleState] = React.useState<LeasingActionState | null>(null);

  React.useEffect(() => {
    if (!autoAccrue || !isActive) return;
    const storageKey = `gold-lease-accrual:${leaseId}:${defaultDate}`;
    if (window.sessionStorage.getItem(storageKey)) return;
    window.sessionStorage.setItem(storageKey, "1");
    const data = new FormData();
    data.set("leaseId", leaseId);
    data.set("asOf", defaultDate);
    React.startTransition(() => accrue(data));
  }, [accrue, autoAccrue, defaultDate, isActive, leaseId]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <form {...accrueKept}>
          <input type="hidden" name="leaseId" value={leaseId} />
          <input type="hidden" name="asOf" value={defaultDate} />
          <Button type="submit" variant="outline" size="xs" disabled={accruing}>
            {accruing ? "Booking…" : "Add due grams"}
          </Button>
        </form>

        {isActive && (
          <ActionForm
            action={settleLeaseAction}
            fields={{ leaseId, endedOn: defaultDate }}
            className="flex items-center gap-2"
            quiet
            onResult={setSettleState}
            confirm={{
              title: `Close ${reference}?`,
              body: "This ends the lease as of today with the outcome you chose. No more payouts will be added to it.",
              confirmLabel: "Close lease",
              tone: "danger",
            }}
          >
            <Dropdown
              name="outcome"
              className="h-8 w-auto py-0 text-xs"
              defaultValue="MATURED"
              aria-label={`How ${reference} ended`}
              options={[
              { value: "MATURED", label: "Matured", },
              { value: "CANCELLED", label: "Cancelled early", },
            ]} />
            <CloseLeaseButton />
          </ActionForm>
        )}

        <Button
          type="button"
          variant="outline" size="xs"
          onClick={() => setEditing((open) => !open)}
          aria-expanded={editing}
        >
          {editing ? "Cancel" : "Edit"}
        </Button>

        {!hasBookedInterest && (
          <form {...removeKept}>
            <input type="hidden" name="leaseId" value={leaseId} />
            <Button
              type="submit"
              variant="outline" size="xs" className="text-(--loss)"
              disabled={removing}
              title={`Remove ${reference}. Only possible because it has earned nothing yet.`}
            >
              {removing ? "Removing…" : "Remove"}
            </Button>
          </form>
        )}
      </div>

      {editing && (
        <form {...updateKept} className="grid gap-3 border border-(--border) p-3 md:grid-cols-3">
          <input type="hidden" name="leaseId" value={leaseId} />

          <Field name={`platform-${leaseId}`} label="Platform">
            {(props) => (
              <ProviderPicker
                {...props}
                name="platform"
                defaultValue={platform}
                kinds={["BULLION", "WALLET", "BROKER"]}
              />
            )}
          </Field>

          <Field name={`ref-${leaseId}`} label="Their reference">
            {(props) => (
              <Input {...props} name="sourceReference" maxLength={120} />
            )}
          </Field>

          <Field name={`notes-${leaseId}`} label="Notes">
            {(props) => <Input {...props} name="notes" maxLength={500} />}
          </Field>

          {hasBookedInterest ? (
            <p className="md:col-span-3 text-xs text-(--warn)">
              Interest has already been booked into the ledger from these terms, so the grams, rate
              and dates are fixed — changing them would leave those postings claiming an accrual
              this lease no longer says it earned. Close it and open a corrected one instead.
            </p>
          ) : (
            <>
              <Field name={`qty-${leaseId}`} label="Grams">
                {(props) => (
                  <Input
                    {...props}
                    name="quantity"
                    className="tnum"
                    inputMode="decimal"
                    defaultValue={quantity}
                  />
                )}
              </Field>

              <Field name={`rate-${leaseId}`} label="Rate % a year">
                {(props) => (
                  <Input
                    {...props}
                    name="annualRate"
                    className="tnum"
                    inputMode="decimal"
                    defaultValue={annualRate}
                  />
                )}
              </Field>

              <Field name={`tds-${leaseId}`} label="TDS %">
                {(props) => (
                  <Input
                    {...props}
                    name="tdsRate"
                    className="tnum"
                    inputMode="decimal"
                    defaultValue={tdsRate}
                  />
                )}
              </Field>

              <Field name={`start-${leaseId}`} label="Starts">
                {(props) => (
                  <DatePicker {...props} name="startOn" defaultValue={startOn} />
                )}
              </Field>

              <Field name={`close-${leaseId}`} label="Closes">
                {(props) => (
                  <DatePicker {...props} name="closesOn" defaultValue={closesOn} />
                )}
              </Field>
            </>
          )}

          <div className="md:col-span-3">
            <Button type="submit" variant="default" size="sm" disabled={saving}>
              {saving ? "Saving…" : "Save the lease"}
            </Button>
          </div>
        </form>
      )}

      <Result state={accrueState} />
      <Result state={settleState} />
      {updateState && (
        <p
          className={updateState.ok ? "text-xs text-(--gain)" : "max-w-md text-xs text-(--loss)"}
          role="status"
        >
          {updateState.message}
        </p>
      )}
      {deleteState && (
        <p
          className={deleteState.ok ? "text-xs text-(--gain)" : "max-w-md text-xs text-(--loss)"}
          role="status"
        >
          {deleteState.message}
        </p>
      )}
    </div>
  );
}

/** The lease Close submit button; reads its own form's pending state. */
function CloseLeaseButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="outline" size="xs" disabled={pending}>
      {pending ? "Closing…" : "Close"}
    </Button>
  );
}
