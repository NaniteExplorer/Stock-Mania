import { Info, KeyRound } from "lucide-react";
import StatementPasswordForm from "./statement-password-form";
import type { StatementPasswordInfo } from "@/infra/statement-passwords";

/**
 * The account's ⓘ button: the note on how the bank builds its statement
 * password, and the password itself (saved encrypted, never shown again).
 * A plain <details> so it opens without client JS.
 */
export default function StatementPassword({
  accountId,
  info,
}: {
  accountId: string;
  info: StatementPasswordInfo;
}) {
  const status = info.hasPassword
    ? `Password saved${info.updatedAt ? ` · updated ${info.updatedAt.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}` : ""}`
    : "No password saved";
  return (
    <details className="group relative">
      <summary
        className="flex h-7 w-7 cursor-pointer list-none items-center justify-center border border-(--border) text-(--fg-secondary) hover:text-(--fg) focus-visible:outline-2 focus-visible:outline-(--pop-accent) [&::-webkit-details-marker]:hidden"
        aria-label="Statement password"
        title="Statement password"
      >
        <Info className="h-3.5 w-3.5" aria-hidden />
      </summary>
      <div className="absolute left-0 top-9 z-20 w-[min(92vw,26rem)] border border-(--border) bg-(--pop-menu,var(--bg-surface)) p-4 shadow-xl">
        <p className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-(--fg)">
          <KeyRound className="h-3.5 w-3.5" aria-hidden /> Statement password
        </p>
        <p className="mb-3 text-xs text-(--fg-muted)">
          {status}. Imports try the file unlocked first, then this password.
        </p>
        <StatementPasswordForm accountId={accountId} hint={info.hint} hasPassword={info.hasPassword} />
      </div>
    </details>
  );
}
