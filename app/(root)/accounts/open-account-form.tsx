"use client";

import { DatePicker } from "@/ui/date-picker";
import * as React from "react";
import Link from "next/link";
import { ProviderPicker } from "@/ui/provider-picker";
import { findFinancialProvider } from "@/ui/providers";
import styles from "@/ui/accounts/accounts.module.css";
import { PopSelect } from "./pop-select";
import { openCashAccountAction, type ActionState } from "./actions";
import { ACCOUNT_KINDS } from "./kinds";
import { suggestAccountName } from "./accounts-view";

import { useKeptForm } from "@/ui/use-kept-form";
const CURRENCIES = [
  { value: "INR", label: "INR — Indian rupee" },
  { value: "USD", label: "USD — US dollar" },
] as const;

/**
 * The open-an-account form, shown inside the add-account sheet.
 *
 * Every field is a plain `<input name>` posting to `openCashAccountAction` with
 * the same names as before; the amount is submitted as text and parsed by
 * `Money.fromRupees` on the server, so no float exists at any point.
 *
 * Native `<select>`s rather than the library Dropdown: the sheet is a modal
 * `<dialog>` in the browser's top layer, and the Dropdown's popover portals to
 * `<body>`, underneath it.
 */
export default function OpenAccountForm({
  today,
  onCancel,
  onOpened,
}: {
  /** Today in India as `YYYY-MM-DD`, computed on the server. */
  today: string;
  onCancel?: () => void;
  onOpened?: (message: string) => void;
}) {
  const [formKey, setFormKey] = React.useState(0);
  const [bank, setBank] = React.useState("");
  const [kind, setKind] = React.useState<string>("BANK");
  const [currency, setCurrency] = React.useState("INR");
  const [name, setName] = React.useState("");
  const [nameTouched, setNameTouched] = React.useState(false);

  const isCash = kind === "CASH";
  const shortName = isCash ? "" : (findFinancialProvider(bank)?.shortName ?? bank.trim());
  const suggested = suggestAccountName(shortName, kind);
  const shownName = nameTouched ? name : isCash ? (name || "Cash") : bank.trim() ? suggested : name;

  /*
   * The same server action, wrapped so a success resets the form and closes the
   * sheet in the action's own transition rather than in an effect.
   */
  const submit = async (previous: ActionState | null, formData: FormData): Promise<ActionState> => {
    const result = await openCashAccountAction(previous, formData);
    if (result.ok) {
      setBank("");
      setKind("BANK");
      setCurrency("INR");
      setName("");
      setNameTouched(false);
      setFormKey((key) => key + 1);
      // The action names the ledger code ("opened as Assets:Bank:…"); keep that out of the UI.
      {
        // Keep the minimum-balance warning the action may append after the code sentence.
        const [head, ...warning] = result.message.split(" Its minimum balance");
        onOpened?.(head.replace(/ opened as .*$/, " added.") + (warning.length ? ` Its minimum balance${warning.join("")}` : ""));
      }
    }
    return result;
  };
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(submit, null);
  const actionKept = useKeptForm(action, state);
  const errors = state?.fieldErrors ?? {};

  return (
    <form key={formKey} {...actionKept} className={styles.form}>
      <div className={styles.formBody}>
        {/* Cash in hand lives at home: no bank, no statement, every entry is manual. */}
        {kind !== "CASH" && (
        <PopField name="institution" label="Bank or provider" error={errors.institution?.[0]}>
          {(props) => (
            <div className={styles.picker}>
              <ProviderPicker
                {...props}
                name="institution"
                kinds={["BANK", "WALLET"]}
                placeholder="Search banks and wallets"
                onValueChange={setBank}
              />
            </div>
          )}
        </PopField>
        )}

        <PopField
          name="name"
          label="Account name"
          hint={isCash ? "Cash kept at home. No bank or statement; add each entry by hand from the account page." : !nameTouched && bank.trim() ? "Filled in from the bank; change it if you like." : undefined}
          error={errors.name?.[0]}
        >
          {(props) => (
            <input
              {...props}
              name="name"
              className={styles.input}
              value={shownName}
              onChange={(event) => {
                setNameTouched(true);
                setName(event.target.value);
              }}
              placeholder="HDFC Savings"
              required
              autoComplete="off"
            />
          )}
        </PopField>

        <PopField name="subtype" label="Kind" error={errors.subtype?.[0]}>
          {(props) => (
            <KindSelect {...props} name="subtype" value={kind} onChange={(next: string) => { if ((next === "CASH") !== (kind === "CASH")) setBank(""); setKind(next); }} options={ACCOUNT_KINDS} />
          )}
        </PopField>

        <div className={styles.two}>
          <PopField
            name="openingBalance"
            label="Balance today"
            hint="Becomes the starting point; earlier history is optional."
            error={errors.openingBalance?.[0]}
          >
            {(props) => (
              <input
                {...props}
                name="openingBalance"
                className={`${styles.input} ${styles.num}`}
                inputMode="decimal"
                placeholder="2,00,000.00"
                autoComplete="off"
              />
            )}
          </PopField>
          <PopField name="openingBalanceOn" label="As on" error={errors.openingBalanceOn?.[0]}>
            {(props) => (
              <DatePicker
                {...props}
                name="openingBalanceOn"
                className={styles.input}
                defaultValue={today}
                max={today}
              />
            )}
          </PopField>
        </div>

        <details className={styles.more} open={Boolean(errors.currency || errors.accountNumberSuffix || errors.minBalance) || undefined}>
          <summary>More options</summary>
          <div className={styles.moreBody}>
            <PopField name="currency" label="Currency" error={errors.currency?.[0]}>
              {(props) => (
                <PopSelect
                  id={props.id}
                  label="Currency"
                  name="currency"
                  options={CURRENCIES}
                  value={currency}
                  onChange={setCurrency}
                />
              )}
            </PopField>
            <PopField
              name="accountNumberSuffix"
              label="Last four digits"
              hint="Only the last four are ever stored."
              error={errors.accountNumberSuffix?.[0]}
            >
              {(props) => (
                <input
                  {...props}
                  name="accountNumberSuffix"
                  className={`${styles.input} ${styles.num}`}
                  inputMode="numeric"
                  pattern="\d{4}"
                  maxLength={4}
                  title="Four digits"
                  autoComplete="off"
                />
              )}
            </PopField>
            {kind !== "CASH" && (
              <PopField
                name="minBalance"
                label="Minimum balance"
                hint="The monthly average your bank asks for. Leave blank if none."
                error={errors.minBalance?.[0]}
              >
                {(props) => (
                  <input
                    {...props}
                    name="minBalance"
                    className={`${styles.input} ${styles.num}`}
                    inputMode="decimal"
                    placeholder="10,000.00"
                    autoComplete="off"
                  />
                )}
              </PopField>
            )}
          </div>
        </details>

        {state && !state.ok && (
          <p className={styles.error} role="alert">
            {state.message}
          </p>
        )}
      </div>

      <div className={styles.formFoot}>
        {onCancel ? (
          <button type="button" className={styles.linkBtn} onClick={onCancel}>
            Cancel
          </button>
        ) : (
          <Link href="/imports" className={styles.linkBtn}>
            Import a statement
          </Link>
        )}
        <button type="submit" className={styles.cta} disabled={pending} aria-busy={pending || undefined}>
          {pending ? "Adding…" : "Add account"}
        </button>
      </div>
    </form>
  );
}

type FieldProps = { id: string; "aria-invalid": boolean; "aria-describedby": string | undefined };

/** Caps label + control + hint/error, wired by id like the library Field. */
function PopField({
  name,
  label,
  hint,
  error,
  children,
}: {
  name: string;
  label: string;
  hint?: string;
  error?: string;
  children: (props: FieldProps) => React.ReactNode;
}) {
  const id = `add-account-${name}`;
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      {children({ id, "aria-invalid": Boolean(error), "aria-describedby": describedBy })}
      {error ? (
        <p id={`${id}-error`} className={styles.error}>
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className={styles.hint}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function KindSelect({
  options,
  value,
  onChange,
  name,
  id,
}: FieldProps & {
  name: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
}) {
  return <PopSelect id={id} label="Kind" name={name} value={value} onChange={onChange} options={options} />;
}
