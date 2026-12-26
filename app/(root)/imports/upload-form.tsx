"use client";

import * as React from "react";
import { Eye, EyeOff, LockKeyhole } from "lucide-react";
import { InstitutionMark } from "@/ui/provider-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dropdown } from "@/components/ui/dropdown";
import { Checkbox } from "@/components/ui/checkbox";
import { stageStatementAction, type ImportActionState } from "./actions";

import { useKeptForm } from "@/ui/use-kept-form";
export interface AccountOption {
  id: string;
  label: string;
  /** The stored institution name, for the mark beside the chosen account (never inside an <option>). */
  institution?: string | null;
}

/** Roughly the server action body-size limit, checked before the upload starts. */
const MAX_BYTES = 3 * 1024 * 1024;

/**
 * Step one of the wizard: choose an account, choose a file.
 *
 * Deliberately does not post anything. Uploading stages rows for review, and the
 * copy says so — a user who expects an upload to have changed their balances
 * would not check the review screen, which is where the duplicate claims are.
 *
 * The size check is done here rather than left to the server: a 12 MB file that
 * is going to be rejected by the body-size limit should be rejected *before*
 * it is uploaded over a slow connection, not after.
 */
export default function UploadForm({
  accounts,
  defaultAccountId,
}: {
  accounts: readonly AccountOption[];
  /** `/imports?account=<id>` preselects the account ("Import next" from /accounts). */
  defaultAccountId?: string;
}) {
  const [state, action, pending] = React.useActionState<ImportActionState | null, FormData>(
    stageStatementAction,
    null,
  );
  const actionKept = useKeptForm(action, state);
  const [chosen, setChosen] = React.useState<File | null>(null);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const errors = state?.fieldErrors ?? {};
  const [accountId, setAccountId] = React.useState(
    () => accounts.find((account) => account.id === defaultAccountId)?.id ?? "",
  );
  const target = accounts.find((account) => account.id === accountId);

  const tooBig = chosen !== null && chosen.size > MAX_BYTES;
  // The server only reports a hash clash after the whole file has been read, so
  // the retry affordance appears once that has actually happened.
  const wasDuplicate = state?.ok === false && state.message.includes("already been imported");
  const locked = state?.needsPassword;
  const [showPassword, setShowPassword] = React.useState(false);
  const unreconciled = state?.needsOverride === true;

  /*
   * Put the chosen file back after a submit that asked for more information.
   *
   * React resets an uncontrolled form once its action resolves, which is right
   * for a form that succeeded and wrong for every one of ours that comes back
   * asking for a password or a re-import tick: the user answers the question,
   * presses the button, and is told to choose a file — the one still named on
   * screen. `chosen` already holds it, so the input can simply be refilled.
   *
   * Guarded on the input being empty, so if React ever stops resetting, this
   * quietly does nothing rather than fighting it.
   */
  React.useEffect(() => {
    const input = fileInput.current;
    if (!input || !chosen || input.files?.length) return;
    const transfer = new DataTransfer();
    transfer.items.add(chosen);
    input.files = transfer.files;
  }, [state, chosen]);

  return (
    <form {...actionKept} className="grid gap-4 md:grid-cols-2">
      <Field name="accountId" label="Account" required error={errors.accountId?.[0]}>
        {(props) => (
          <Dropdown
            {...props}
            name="accountId"
            required
            value={accountId}
            placeholder="Choose an account"
            onChange={(event) => setAccountId(event.target.value)}
            options={accounts.map((account) => ({ value: account.id, label: account.label }))}
          />
        )}
      </Field>

      {target?.institution && (
        <p className="md:col-span-2 -mt-2 flex items-center gap-2 text-xs text-(--fg-secondary)" data-testid="import-account-institution">
          <InstitutionMark institution={target.institution} size={20} />
          {target.institution}
        </p>
      )}

      <Field
        name="file"
        label="Statement file"
        hint="CSV, TSV, XLSX, XLS, PDF, OFX or QFX. A password-protected PDF is fine — you will be asked for the password. Amounts are read as exact decimals."
        required
        error={tooBig ? "That file is over 3 MB. Split it, or export a shorter date range." : errors.file?.[0]}
      >
        {(props) => (
          <Input
            {...props}
            ref={fileInput}
            name="file"
            type="file"
            accept=".csv,.tsv,.txt,.xlsx,.xls,.pdf,.ofx,.qfx"
            required
            onChange={(event) => setChosen(event.target.files?.[0] ?? null)}
          />
        )}
      </Field>

      {chosen && !tooBig && (
        <p className="text-xs text-(--fg-muted) md:col-span-2">
          {chosen.name} · {(chosen.size / 1024).toFixed(0)} KB
        </p>
      )}

      {locked && (
        <section
          aria-labelledby="pdf-lock-title"
          className="md:col-span-2 border border-(--pop-line,var(--border)) border-l-4 border-l-(--pop-accent) bg-(--pop-surface-2,var(--bg-surface)) p-4 shadow-[3px_3px_0_0_var(--pop-accent-edge,var(--pop-accent))]"
        >
          <p
            id="pdf-lock-title"
            className="mb-1 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-(--fg)"
          >
            <span className="flex h-5 w-5 items-center justify-center bg-(--pop-accent) text-(--pop-on-accent)">
              <LockKeyhole className="h-3 w-3" aria-hidden />
            </span>
            Statement is locked
          </p>
          <p className="mb-3 text-xs text-(--fg-muted)">
            {state?.savedPasswordFailed
              ? "The password saved on this account didn't open it. The bank may have changed its rule."
              : "Type the bank's password. It opens this file once and is not kept by the import."}
          </p>
          {state?.passwordHint && (
            <p className="mb-3 flex flex-wrap items-baseline gap-x-2 gap-y-1 border border-(--pop-hairline,var(--border)) bg-(--pop-menu,var(--bg-raised)) px-3 py-2 text-xs">
              <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-(--fg-muted)">
                Password rule
              </span>
              <span className="font-medium text-(--fg)">{state.passwordHint}</span>
            </p>
          )}
          <Field
            name="pdfPassword"
            label="PDF password"
            hint={
              state?.passwordHint
                ? undefined
                : "Tip: save it on the account (\u24d8 button) to skip this next time."
            }
            error={
              state?.savedPasswordFailed
                ? "The saved password did not open the file."
                : locked === "retry"
                  ? "That password did not open the file."
                  : undefined
            }
          >
            {(props) => (
              <div className="relative">
                <Input
                  {...props}
                  name="pdfPassword"
                  type={showPassword ? "text" : "password"}
                  autoComplete="off"
                  placeholder="The password the bank sent with the statement"
                  className="pr-11"
                  required
                  autoFocus
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  className="absolute inset-y-0 right-0 h-full w-11 rounded-none text-(--fg-muted) hover:text-(--fg)"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
                </Button>
              </div>
            )}
          </Field>
        </section>
      )}

      {unreconciled && (
        <div className="md:col-span-2 rounded-xl border border-(--loss)/30 bg-(--loss)/5 p-3">
          <Checkbox name="importAnyway" label={
            <span>
              <span className="font-medium text-(--fg)">Import it anyway.</span> The rows were
              read, but they do not add up to the balance the bank printed. Every row after the
              break is suspect. Tick this only if you know why the statement disagrees with itself
              &mdash; a reversal the bank printed oddly, or a genuine error on their side.
            </span>
          } />
          <Input
            name="overrideReason"
            type="text"
            className="mt-2"
            placeholder="Why is this statement safe to import?"
            maxLength={200}
          />
          <p className="mt-1.5 text-xs text-(--fg-muted)">
            The reason is kept with the import, so you can see later why it went in.
          </p>
        </div>
      )}

      {wasDuplicate && (
        <div className="md:col-span-2">
          <Checkbox name="allowReimport" label={<span>
            <span className="font-medium text-(--fg)">Import it anyway.</span> You have imported
            this exact file before. Tick this only if you meant to import it a second time — every
            transaction is still checked, so anything you already have is skipped.
          </span>} />
        </div>
      )}

      <div className="md:col-span-2 flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          loading={pending}
          disabled={pending || tooBig || accounts.length === 0}
        >
          Import statement
        </Button>
        <p className="text-xs text-(--fg-muted)">
          We check every transaction against the bank&apos;s balance before adding it.
        </p>
        {state && !state.ok && (
          <p className="text-sm text-(--loss)" role="status">
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}

/** A library Label over its control, with the hint or error the control is described by. */
function Field({
  name,
  label,
  hint,
  error,
  required = false,
  children,
}: {
  name: string;
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  children: (props: { id: string; "aria-invalid": boolean; "aria-describedby": string | undefined }) => React.ReactNode;
}) {
  const describedBy = error ? `${name}-error` : hint ? `${name}-hint` : undefined;
  return (
    <div className="space-y-2">
      <Label htmlFor={name}>
        {label}
        {required && <span className="text-(--loss)" aria-hidden>*</span>}
      </Label>
      {children({ id: name, "aria-invalid": Boolean(error), "aria-describedby": describedBy })}
      {error ? (
        <p id={`${name}-error`} className="text-sm text-(--loss)">{error}</p>
      ) : hint ? (
        <p id={`${name}-hint`} className="text-xs text-(--fg-muted)">{hint}</p>
      ) : null}
    </div>
  );
}
