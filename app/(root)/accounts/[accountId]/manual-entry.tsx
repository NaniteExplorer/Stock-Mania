"use client";

import * as React from "react";
import { ArrowDownLeft, ArrowUpRight, ArrowLeftRight, Plus } from "lucide-react";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { DatePicker } from "@/ui/date-picker";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import { addManualEntryAction } from "../actions";

export type EntryOption = { id: string; label: string };
type Kind = "out" | "in" | "move";

const KINDS: { value: Kind; label: string; icon: React.ReactNode; other: string }[] = [
  { value: "out", label: "Money out", icon: <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />, other: "Spent on" },
  { value: "in", label: "Money in", icon: <ArrowDownLeft className="h-3.5 w-3.5" aria-hidden />, other: "Came from" },
  { value: "move", label: "Move to my account", icon: <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden />, other: "Moved to" },
];

/** Hand entry for accounts with no statement to import, e.g. Cash. */
export default function ManualEntry({
  accountId,
  today,
  expenses,
  incomes,
  ownAccounts,
}: {
  accountId: string;
  today: string;
  expenses: EntryOption[];
  incomes: EntryOption[];
  ownAccounts: EntryOption[];
}) {
  const [kind, setKind] = React.useState<Kind>("out");
  const options = kind === "out" ? expenses : kind === "in" ? incomes : ownAccounts;
  const current = KINDS.find((k) => k.value === kind)!;
  // The server's "today" is IST; a browser ahead of it near midnight may already
  // be on the next day, so allow whichever date is later.
  const [maxDay, setMaxDay] = React.useState(today);
  React.useEffect(() => {
    const d = new Date();
    const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (local > today) setMaxDay(local);
  }, [today]);
  const radios = React.useRef<(HTMLButtonElement | null)[]>([]);
  const onRadioKey = (e: React.KeyboardEvent, i: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    const jump = e.key === "Home" ? 0 : e.key === "End" ? KINDS.length - 1 : -1;
    if (!step && jump < 0) return;
    e.preventDefault();
    const next = jump >= 0 ? jump : (i + step + KINDS.length) % KINDS.length;
    setKind(KINDS[next].value);
    radios.current[next]?.focus();
  };

  return (
    <ActionForm
      action={addManualEntryAction}
      fields={{ accountId, kind }}
      className="grid gap-4 md:grid-cols-2 xl:grid-cols-4"
    >
      <>
        <div role="radiogroup" aria-label="Kind of entry" className="flex flex-wrap gap-2 md:col-span-2 xl:col-span-4">
          {KINDS.map((k, i) => {
            const active = k.value === kind;
            return (
              <button
                key={k.value}
                type="button"
                role="radio"
                aria-checked={active}
                tabIndex={active ? 0 : -1}
                ref={(el) => { radios.current[i] = el; }}
                onKeyDown={(e) => onRadioKey(e, i)}
                onClick={() => setKind(k.value)}
                className={
                  "flex h-9 items-center gap-2 border px-3 text-xs font-semibold uppercase tracking-[0.1em] focus-visible:outline-2 focus-visible:outline-(--pop-accent) " +
                  (active
                    ? "border-(--pop-accent) bg-(--pop-accent) text-(--pop-on-accent)"
                    : "border-(--border) text-(--fg-secondary) hover:text-(--fg)")
                }
              >
                {k.icon}
                {k.label}
              </button>
            );
          })}
        </div>

        <Field name="amount" label="Amount (₹)" required>
          {(props) => (
            <Input {...props} name="amount" inputMode="decimal" placeholder="250.00" className="tabular-nums" required />
          )}
        </Field>
        <Field name="postedOn" label="Date" required>
          {(props) => <DatePicker {...props} name="postedOn" defaultValue={today} max={maxDay} required />}
        </Field>
        <Field name="otherAccountId" label={current.other} required>
          {(props) => (
            <NativeSelect {...props} key={kind} name="otherAccountId" defaultValue="" required>
              <option value="" disabled>
                {options.length ? "Choose…" : "Nothing to choose yet"}
              </option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <Field name="narration" label="Description" required>
          {(props) => <Input {...props} name="narration" maxLength={200} placeholder="Groceries, auto fare…" required />}
        </Field>
        <div className="flex items-end md:col-span-2 xl:col-span-4">
          <SubmitButton icon={<Plus aria-hidden />} className="h-11 px-5 text-xs">
            Add entry
          </SubmitButton>
        </div>
      </>
    </ActionForm>
  );
}
