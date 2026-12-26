"use client";

import { DatePicker } from "@/ui/date-picker";
import * as React from "react";
import { Field } from "@/components/ui/field";
import { Input } from "../../../components/ui/input";
import type { InstrumentKind } from "@/domain/instruments";
import { ASSET_GROUPS, groupBlurb, groupLabel, kindLabel, kindsIn, type AssetGroup } from "@/domain/asset-groups";
import { hintsFor } from "@/ui/instrument-hints";
import { addInstrumentAction, type InvestingActionState } from "./actions";
import { PlatformSelect, type PlatformOption } from "./platform-select";
import { Button } from "@/components/ui/button";
import { Dropdown } from "@/components/ui/dropdown";
import { Checkbox } from "@/components/ui/checkbox";

import { useKeptForm } from "@/ui/use-kept-form";
/**
 * Add an instrument.
 *
 * The kind list is the seventeen leaves, grouped into the categories a holder
 * thinks in — digital metals, not three unrelated rows for gold, silver and an
 * SGB — rather than a generic "stock / fund / other". The leaf is asked for
 * because it decides how the holding is taxed and whether it can be sold at all: a liquid fund is slab-taxed at any holding period, an ELSS is
 * locked for three years, an SGB is exempt at maturity, and F&O is not a capital
 * gain at all. Asking once, here, is what lets every later screen answer without
 * guessing.
 *
 * Some leaves carry facts of their own — an option's strike and expiry, what an
 * ETF holds — and those fields appear only for the kind that needs them. They are
 * not cosmetic: an option with no strike is refused by its own constructor,
 * because a half-specified derivative is not a derivative.
 */
export default function AddInstrumentForm({
  platforms = [],
}: {
  platforms?: readonly PlatformOption[];
}) {
  const [state, action, pending] = React.useActionState<InvestingActionState | null, FormData>(
    addInstrumentAction,
    null,
  );
  const actionKept = useKeptForm(action, state);
  const errors = state?.fieldErrors ?? {};
  const [category, setCategory] = React.useState<AssetGroup>("EQUITY");
  const [kind, setKind] = React.useState<InstrumentKind>("LISTED_EQUITY");
  const [platformName, setPlatformName] = React.useState("");
  const [symbol, setSymbol] = React.useState("");
  const [name, setName] = React.useState("");
  /*
   * Placeholders and hints follow the chosen kind. They used to be the equity
   * ones for all seventeen — so "Digital gold" suggested an NSE ticker, an ISIN
   * and an AMFI scheme code, none of which exist for grams in a vault. The price
   * code is the field that matters: get it wrong and the holding never prices.
   */
  const hint = hintsFor(kind);
  const isOption = kind === "OPTION";
  const isFuture = kind === "FUTURE";
  const isContract = isOption || isFuture;
  const isDigitalMetal = kind === "DIGITAL_GOLD" || kind === "DIGITAL_SILVER" || kind === "DIGITAL_PLATINUM";
  const metalName = kindLabel(kind);
  const platformSlug = platformName.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toUpperCase();
  const automaticSymbol = `${kind === "DIGITAL_GOLD" ? "GOLD" : kind === "DIGITAL_SILVER" ? "SILVER" : "PLATINUM"}-${platformSlug || "HOLDING"}`;
  const automaticName = `${metalName} - ${platformName || "Unassigned platform"}`;

  return (
    <form {...actionKept} className="grid gap-4 md:grid-cols-3">
      <div className="md:col-span-3 rounded-2xl border border-(--accent)/25 bg-(--accent)/[0.04] p-4">
        <div className="mb-4 flex items-center gap-3">
          <span className="flex size-8 items-center justify-center rounded-none bg-(--accent) text-sm font-bold text-(--fg)">1</span>
          <div><h3 className="font-semibold text-(--fg)">Choose the investment</h3><p className="text-xs text-(--fg-muted)">Start with a broad category, then choose the exact type.</p></div>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <Field name="category" label="Investment category" hint={groupBlurb(category)}>
            {(props) => (
              <Dropdown {...props} name="category" value={category} onChange={(event) => {
                const next = event.target.value as AssetGroup;
                setCategory(next);
                setKind(kindsIn(next)[0]);
              }}
                options={[
                ...ASSET_GROUPS.map((group) => ({ value: group, label: groupLabel(group), })),
              ]} />
            )}
          </Field>
          <Field name="kind" label="Investment type" required error={errors.kind?.[0]}>
            {(props) => (
              <Dropdown {...props} name="kind" value={kind} onChange={(event) => setKind(event.target.value as InstrumentKind)} options={[
                ...kindsIn(category).map((item) => ({ value: item, label: kindLabel(item), })),
              ]} />
            )}
          </Field>
        </div>
      </div>
      <div className="md:col-span-3 grid gap-4 rounded-2xl border border-(--border)/70 p-4 md:grid-cols-2">
        <div className="md:col-span-2"><h3 className="font-semibold text-(--fg)">2. Choose the platform</h3><p className="mt-1 text-xs text-(--fg-muted)">The app will create the holding name, symbol and pricing setup from this choice.</p></div>
        <PlatformSelect platforms={platforms} instrumentKind={kind} error={errors.institutionId?.[0] ?? errors.newPlatformName?.[0]} onPlatformNameChange={setPlatformName} />
      </div>
      <Field
        name="symbol"
        label="Symbol"
        required
        hint="Your own short name for it. The same asset on two platforms needs two — the app will qualify a clash for you."
        error={errors.symbol?.[0]}
      >
        {(props) => (
          <Input {...props} name="symbol" placeholder={hint.symbol} value={isDigitalMetal ? automaticSymbol : symbol} onChange={(event) => setSymbol(event.target.value)} readOnly={isDigitalMetal} required />
        )}
      </Field>

      <Field name="name" label="Name" required error={errors.name?.[0]}>
        {(props) => (
          <Input {...props} name="name" placeholder={hint.name} value={isDigitalMetal ? automaticName : name} onChange={(event) => setName(event.target.value)} readOnly={isDigitalMetal} required />
        )}
      </Field>

      <div className="hidden">
      <Field name="legacyKindPicker" label="Kind">
        {(props) => (
          <Dropdown
            {...props}
            name="legacyKindPicker"
            value={kind}
            onChange={(event) => setKind(event.target.value as InstrumentKind)}
          
            options={[
              { value: "LISTED_EQUITY", label: "Listed equity", group: "Equity" },
              { value: "ETF", label: "ETF", group: "Equity" },
              { value: "INDEX_FUND", label: "Index fund", group: "Mutual funds" },
              { value: "MUTUAL_FUND", label: "Mutual fund (equity)", group: "Mutual funds" },
              { value: "ELSS_FUND", label: "ELSS (3-year lock)", group: "Mutual funds" },
              { value: "LIQUID_FUND", label: "Liquid fund (slab-taxed)", group: "Mutual funds" },
              { value: "DEBT_FUND", label: "Debt fund (slab-taxed)", group: "Mutual funds" },
              { value: "DIGITAL_GOLD", label: "Digital gold (grams)", group: "Digital metals" },
              { value: "DIGITAL_SILVER", label: "Digital silver (grams)", group: "Digital metals" },
              { value: "DIGITAL_PLATINUM", label: "Digital platinum (grams)", group: "Digital metals" },
              { value: "SOVEREIGN_GOLD_BOND", label: "Sovereign gold bond", group: "Digital metals" },
              { value: "BOND", label: "Bond", group: "Fixed income" },
              { value: "GOVT_SECURITY", label: "Government security", group: "Fixed income" },
              { value: "REIT", label: "REIT", group: "Real estate" },
              { value: "CRYPTO", label: "Crypto (VDA)", group: "Crypto" },
              { value: "OPTION", label: "Option (F&O — business income)", group: "Derivatives" },
              { value: "FUTURE", label: "Future (F&O — business income)", group: "Derivatives" },
            ]}
          />
        )}
      </Field>
      </div>

      <Field
        name="currency"
        label="Trading currency"
        required
        hint="Indian assets and metals use INR. Foreign shares normally use USD."
        error={errors.currency?.[0]}
      >
        {(props) => (
          <Dropdown {...props} name="currency" defaultValue="INR" options={[
            { value: "INR", label: "INR — Indian rupee", },
            { value: "USD", label: "USD — US dollar", },
          ]} />
        )}
      </Field>

      {/*
        * ISIN and exchange are hidden rather than disabled where they do not
        * exist. A vault holding has no ISIN and trades on no exchange, and an
        * empty box invites someone to find something to put in it.
        */}
      {hint.hasIsin && (
        <Field name="isin" label="ISIN" error={errors.isin?.[0]}>
          {(props) => (
            <Input {...props} name="isin" maxLength={12} placeholder="INE009A01021" />
          )}
        </Field>
      )}

      {hint.hasExchange && (
        <Field name="exchange" label="Exchange" error={errors.exchange?.[0]}>
          {(props) => (
            <Input {...props} name="exchange" placeholder={hint.exchange} />
          )}
        </Field>
      )}

      <Field
        name="quoteRef"
        label={isDigitalMetal ? "Pricing standard" : "Price source code"}
        hint={isDigitalMetal ? "Used automatically to refresh the market value. You can change purity where applicable." : hint.quoteHint}
        error={errors.quoteRef?.[0]}
      >
        {(props) => isDigitalMetal ? (
          <Dropdown {...props} name="quoteRef" key={kind} defaultValue={hint.quoteRef} options={[
            ...(kind === "DIGITAL_GOLD" ? [{ value: "GOLD999", label: "24K gold (99.9% purity)", }] : []),
            ...(kind === "DIGITAL_GOLD" ? [{ value: "GOLD995", label: "22K gold (99.5% benchmark)", }] : []),
            ...(kind === "DIGITAL_SILVER" ? [{ value: "SILVER999", label: "Fine silver (99.9% purity)", }] : []),
            ...(kind === "DIGITAL_PLATINUM" ? [{ value: "PLATINUM999", label: "Fine platinum (99.9% purity)", }] : []),
          ]} />
        ) : (
          <Input
            {...props}
            name="quoteRef"
            key={kind}
            defaultValue={hint.quoteRef}
          />
        )}
      </Field>

      {hint.tax && (
        <p className="md:col-span-3 border border-(--border) px-3 py-2 text-xs text-(--fg-secondary)">
          <span className="font-medium text-(--fg-secondary)">How this is taxed. </span>
          {hint.tax}
        </p>
      )}

      {kind === "ETF" && (
        <Field
          name="underlying"
          label="What the ETF holds"
          hint="Gold ETFs changed tax class in the 2023 budget, so this is not cosmetic."
          error={errors.underlying?.[0]}
        >
          {(props) => (
            <Dropdown {...props} name="underlying" defaultValue="EQUITY" options={[
              { value: "EQUITY", label: "Equity", },
              { value: "DEBT", label: "Debt (slab-taxed)", },
              { value: "GOLD", label: "Gold", },
            ]} />
          )}
        </Field>
      )}

      {kind === "DEBT_FUND" && (
        <div className="md:col-span-3">
          <Checkbox name="legacyUnits" label="These units were bought before 1 April 2023 (they keep indexation and the 20% long-term rate)" />
        </div>
      )}

      {isContract && (
        <>
          <Field
            name="underlyingSymbol"
            label="Underlying"
            required
            hint="The index or share the contract is on."
            error={errors.underlyingSymbol?.[0]}
          >
            {(props) => (
              <Input {...props} name="underlyingSymbol" placeholder="NIFTY" required />
            )}
          </Field>

          <Field name="expiry" label="Expiry" required error={errors.expiry?.[0]}>
            {(props) => <DatePicker {...props} name="expiry" required />}
          </Field>

          <Field
            name="lotSize"
            label="Lot size"
            required
            hint="Units of the underlying per lot. A quantity of 1 is one lot, not one share."
            error={errors.lotSize?.[0]}
          >
            {(props) => (
              <Input
                {...props}
                name="lotSize"
                className="tnum"
                inputMode="numeric"
                placeholder="75"
                required
              />
            )}
          </Field>
        </>
      )}

      {isOption && (
        <>
          <Field name="right" label="Call or put" required error={errors.right?.[0]}>
            {(props) => (
              <Dropdown {...props} name="right" defaultValue="CALL" options={[
                { value: "CALL", label: "Call", },
                { value: "PUT", label: "Put", },
              ]} />
            )}
          </Field>

          <Field name="strike" label="Strike" required error={errors.strike?.[0]}>
            {(props) => (
              <Input
                {...props}
                name="strike"
                className="tnum"
                inputMode="decimal"
                placeholder="24000.00"
                required
              />
            )}
          </Field>
        </>
      )}

      {isFuture && (
        <Field
          name="contractMonth"
          label="Contract month"
          hint="Which monthly series, for rolling a position. Taken from the expiry when blank."
          error={errors.contractMonth?.[0]}
        >
          {(props) => (
            <Input {...props} name="contractMonth" className="tnum" placeholder="2026-09" />
          )}
        </Field>
      )}

      {isContract && (
        <p className="md:col-span-3 text-xs text-(--warn)">
          F&amp;O is taxed as non-speculative business income at your slab rate, and its
          losses cannot be set off against capital gains. Set your marginal rate on
          Settings, or the report assumes the top slab.
        </p>
      )}

      <div className="md:col-span-3 flex flex-wrap items-center gap-3">
        <Button type="submit" variant="default" disabled={pending}>
          {pending ? "Adding…" : "Add instrument"}
        </Button>
        {state && (
          <p className={state.ok ? "text-sm text-(--gain)" : "text-sm text-(--loss)"} role="status">
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}
