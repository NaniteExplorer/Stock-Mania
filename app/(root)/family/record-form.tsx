"use client";

import * as React from "react";
import { DatePicker } from "@/ui/date-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { ActionState } from "@/ui/action-state";
import { recordFamilyAction } from "./actions";
import styles from "./family.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
type Option = { value: string; label: string };
export type PayingAccount = { id: string; name: string; side: "ASSET" | "LIABILITY" };
const MINOR_OK = new Set(["CHILD", "GRANDCHILD", "SIBLING"]);
const ITEM_KINDS = new Set(["GOLD", "SILVER", "LAND", "PROPERTY", "VEHICLE", "OTHER"]);

/**
 * Record a family spend, a family-held asset or a liability taken for family.
 * Client only for useActionState and the type-dependent fields. The idempotency key
 * is minted once per form mount, so a double submit returns the same record.
 */
export default function RecordForm({ today, relations, kinds, names, accounts }: {
  today: string; relations: readonly Option[]; kinds: readonly Option[]; names: readonly string[]; accounts: readonly PayingAccount[];
}) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(recordFamilyAction, null);
  const actionKept = useKeptForm(action, state);
  const [key] = React.useState(() => crypto.randomUUID());
  const [type, setType] = React.useState<"SPEND" | "ASSET" | "LIABILITY">("SPEND");
  const [treatment, setTreatment] = React.useState<"GIFT" | "LOAN">("GIFT");
  const [relation, setRelation] = React.useState("PARENT");
  const [kind, setKind] = React.useState(type === "SPEND" ? "MEDICAL" : "GOLD");
  const [valuation, setValuation] = React.useState("NONE");
  const [cost, setCost] = React.useState("");
  const [charges, setCharges] = React.useState("");
  const [account, setAccount] = React.useState("");
  const errors = state?.fieldErrors ?? {};
  const isLoan = treatment === "LOAN" && type !== "LIABILITY";
  const usable = accounts.filter((a) => (type === "LIABILITY" ? a.side === "LIABILITY" : isLoan ? a.side === "ASSET" : true));
  const kindOptions = type === "ASSET" ? kinds.filter((k) => ITEM_KINDS.has(k.value)) : kinds;
  const chosen = usable.find((a) => a.id === account)?.name ?? "the account you choose";
  const total = (() => {
    const c = /^\d+(\.\d{1,2})?$/.test(cost) ? cost : "0", x = /^\d+(\.\d{1,2})?$/.test(charges) ? charges : "0";
    const paise = (v: string) => { const [w, d = ""] = v.split("."); return BigInt(w) * 100n + BigInt((d + "00").slice(0, 2)); };
    const t = paise(c) + paise(x);
    return `₹${(t / 100n).toLocaleString("en-IN")}.${(t % 100n).toString().padStart(2, "0")}`;
  })();

  return <form {...actionKept} className={styles.form} aria-describedby="family-summary">
    <input type="hidden" name="idempotencyKey" value={key} />
    <input type="hidden" name="recordType" value={type} />
    <input type="hidden" name="treatment" value={type === "LIABILITY" ? "GIFT" : treatment} />
    <div className={styles.full}>
      <SegmentedControl aria-label="What kind of record" value={type}
        onValueChange={(v: string) => { const next = v === "ASSET" ? "ASSET" : v === "LIABILITY" ? "LIABILITY" : "SPEND"; setType(next); if (next === "LIABILITY") setTreatment("GIFT"); setKind(next === "ASSET" ? "GOLD" : next === "LIABILITY" ? "LOAN_EMI" : "MEDICAL"); setValuation("NONE"); }}
        options={[{ value: "SPEND", label: "Spend" }, { value: "ASSET", label: "Asset they hold" }, { value: "LIABILITY", label: "Liability for them" }]} />
    </div>

    <fieldset className={styles.fieldset}>
      <legend className={styles.legend}>For whom</legend>
      <Field name="beneficiaryName" label="Name" required error={errors.beneficiaryName?.[0]}>{(p) => <Input {...p} name="beneficiaryName" maxLength={80} list="family-names" required autoComplete="off" />}</Field>
      <datalist id="family-names">{names.map((n) => <option key={n} value={n} />)}</datalist>
      <Field name="relation" label="Relation" required error={errors.relation?.[0]}>{(p) => <NativeSelect {...p} name="relation" value={relation} onChange={(e) => setRelation(e.target.value)}>
        {relations.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
      </NativeSelect>}</Field>
      {MINOR_OK.has(relation) && <Field name="minor" label="Under 18?">{(p) => <NativeSelect {...p} name="minor" defaultValue="no"><option value="no">No</option><option value="yes">Yes</option></NativeSelect>}</Field>}
    </fieldset>

    <fieldset className={styles.fieldset}>
      <legend className={styles.legend}>What</legend>
      <Field name="kind" label="Category" required error={errors.kind?.[0]}>{(p) => <NativeSelect {...p} name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
        {kindOptions.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
      </NativeSelect>}</Field>
      <Field name="description" label="Description" required error={errors.description?.[0]}>{(p) => <Input {...p} name="description" maxLength={120} placeholder={type === "ASSET" ? "22K chain" : type === "LIABILITY" ? "Card EMI for surgery" : "Hospital bill"} required />}</Field>
      {type === "ASSET" && <>
        <Field name="quantity" label="Quantity" hint="Grams, sq ft…" error={errors.quantity?.[0]}>{(p) => <Input {...p} name="quantity" inputMode="decimal" />}</Field>
        <Field name="unit" label="Unit">{(p) => <NativeSelect {...p} name="unit" defaultValue=""><option value="">—</option><option value="GRAM">Grams</option><option value="SQFT">Sq ft</option><option value="SQM">Sq m</option><option value="ACRE">Acre</option><option value="UNIT">Units</option></NativeSelect>}</Field>
        {(kind === "GOLD" || kind === "SILVER") && <Field name="purity" label="Purity (per 1000)" hint="999, 916, 750…" error={errors.purity?.[0]}>{(p) => <Input {...p} name="purity" inputMode="numeric" maxLength={4} />}</Field>}
      </>}
    </fieldset>

    <fieldset className={styles.fieldset}>
      <legend className={styles.legend}>Payment</legend>
      <Field name="purchaseDate" label="Date" required error={errors.purchaseDate?.[0]}>{(p) => <DatePicker {...p} name="purchaseDate" defaultValue={today} max={today} required />}</Field>
      <Field name="cost" label="Amount paid (₹)" required error={errors.cost?.[0]}>{(p) => <Input {...p} name="cost" inputMode="decimal" required value={cost} onChange={(e) => setCost(e.target.value)} />}</Field>
      <Field name="charges" label="Charges (₹)" hint="Stamp duty, GST, making charges" error={errors.charges?.[0]}>{(p) => <Input {...p} name="charges" inputMode="decimal" value={charges} onChange={(e) => setCharges(e.target.value)} />}</Field>
      <Field name="fundingAccountId" label={type === "LIABILITY" ? "Owed on (card or loan)" : "Paid from"} required error={errors.fundingAccountId?.[0]}>{(p) => <NativeSelect {...p} name="fundingAccountId" value={account} onChange={(e) => setAccount(e.target.value)} required>
        <option value="">Choose…</option>
        {usable.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </NativeSelect>}</Field>
      {type !== "LIABILITY" && <div className={styles.full}>
        <SegmentedControl aria-label="Gift or loan" value={treatment} onValueChange={(v: string) => setTreatment(v === "LOAN" ? "LOAN" : "GIFT")}
          options={[{ value: "GIFT", label: "Given (family expense)" }, { value: "LOAN", label: "Lent (they will repay)" }]} />
      </div>}
      {!isLoan && <Field name="expenseAccount" label="Book as">{(p) => <NativeSelect {...p} name="expenseAccount" defaultValue="Expenses:Family"><option value="Expenses:Family">Family</option><option value="Expenses:Gifts">Gifts</option></NativeSelect>}</Field>}
    </fieldset>

    <details className={styles.drawer + " " + styles.full}>
      <summary>Proof, estimate and note</summary>
      <div className={styles.form}>
        <Field name="documentRef" label="Invoice / deed number" hint="Masked on screen" error={errors.documentRef?.[0]}>{(p) => <Input {...p} name="documentRef" maxLength={64} autoComplete="off" />}</Field>
        {type === "ASSET" && <Field name="valuationMode" label="Estimate">{(p) => <NativeSelect {...p} name="valuationMode" value={valuation} onChange={(e) => setValuation(e.target.value)}>
          <option value="NONE">None</option><option value="MANUAL">My estimate</option>{(kind === "GOLD" || kind === "SILVER") && <option value="METAL_FEED">Today&apos;s metal price</option>}
        </NativeSelect>}</Field>}
        {type === "ASSET" && valuation === "MANUAL" && <>
          <Field name="manualValue" label="Estimated value (₹)" required error={errors.manualValue?.[0]}>{(p) => <Input {...p} name="manualValue" inputMode="decimal" required />}</Field>
          <Field name="manualValuedOn" label="Valued on" required>{(p) => <DatePicker {...p} name="manualValuedOn" defaultValue={today} max={today} required />}</Field>
        </>}
        <Field name="note" label="Note" error={errors.note?.[0]}>{(p) => <Input {...p} name="note" maxLength={500} />}</Field>
      </div>
    </details>

    <p id="family-summary" className={styles.summary}>
      {type === "LIABILITY"
        ? `This posts ${total} as a family expense owed on ${chosen}. It stays in your net worth as a liability.`
        : isLoan
          ? `This posts ${total} from ${chosen} as money owed to you. Repayments go through Money Owed to Me.`
          : `This posts ${total} as a family expense from ${chosen}.`}
      {type === "ASSET" ? " The item itself is never counted in your net worth." : ""}
    </p>
    <div className={styles.actions + " " + styles.full}>
      <Button type="submit" loading={pending} disabled={pending}>Record</Button>
      <p role="status" aria-live="polite" className={state ? (state.ok ? styles.ok : styles.error) : undefined}>{state?.message}</p>
    </div>
  </form>;
}
