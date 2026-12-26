/**
 * The calm pass (_architecture/requirements/calmer-ui-and-feature-gaps.md): entry forms
 * stay behind a button, a modal closes only on a clean save, and Sync is in the header.
 */
import { readFileSync, readdirSync } from "node:fs";
import { check, checkTrue, done, section } from "./harness";
import { savedResult } from "../src/ui/form-modal-context";
import { ReadWalletSyncStatus } from "../src/app/wallet-sync.usecases";

const read = (path: string) => readFileSync(path, "utf8");

section("a modal closes only on a clean save");
check("saved", savedResult({ ok: true, message: "Added" })?.message, "Added");
check("refused stays open", savedResult({ ok: false, message: "No" }), null);
check("a warning stays open to be read", savedResult({ ok: true, message: "Added", warning: "Check it" }), null);
check("no state yet", savedResult(null), null);
const modal = read("components/ui/form-modal.tsx");
checkTrue("a click outside never discards a draft", modal.includes("onInteractOutside={(event) => event.preventDefault()}"));
checkTrue("not dismissed while saving", modal.includes("else if (!busy.current) close()"));

section("no page renders an entry form in the open");
const FORMS = ["AddCardForm", "AddLoanForm", "AddDepositForm", "BudgetForm", "AddPlatformForm", "AddAssetForm", "ValuationForm", "ModelForm", "LinkAcquisitionForm",
  "MinimumDueForm", "PayCardForm", "LinkProductForm", "LogVisitForm", "LoanPaymentForms", "AddCommitmentForm", "AddStreamForm", "QuickAddForm", "CpiForm",
  "DateOfBirthForm", "TaxSettingsForm", "AllocationForm", "BandForm", "UploadForm", "ManualEntry", "ReconcilePanel", "DigitalGoldLeaseForm", "SplitForm",
  "BonusForm", "DividendForm", "EditDetailsForm", "AssumptionFields", "Connect", "RepostForm"];
const files = (readdirSync("app/(root)", { recursive: true }) as string[]).map((f) => f.replace(/\\/g, "/")).filter((f) => f.endsWith(".tsx"));
let uses = 0;
for (const file of files) {
  const source = read(`app/(root)/${file}`);
  for (const form of FORMS) {
    for (const match of source.matchAll(new RegExp(`<${form}[\\s/>]`, "g"))) {
      uses += 1;
      const before = source.slice(0, match.index);
      const inModal = before.lastIndexOf("<FormModal") > before.lastIndexOf("</FormModal>");
      const inSheet = before.lastIndexOf("<Sheet") > before.lastIndexOf("</Sheet>");
      checkTrue(`${form} in ${file} is behind a button`, inModal || inSheet);
    }
  }
}
checkTrue("the scan found the forms", uses >= FORMS.length);

section("forms in a modal can report to it and keep typed values");
for (const file of files) {
  const source = read(`app/(root)/${file}`);
  // One top-level component at a time: a hook beside <FormModal> sits outside its provider.
  for (const part of source.split(/^(?=(?:export default |export )?(?:async )?function )/m)) {
    const name = /function (\w+)/.exec(part)?.[1] ?? "module";
    for (const [body] of part.matchAll(/<FormModal[\s\S]*?<\/FormModal>/g)) {
      checkTrue(`${name} in ${file} submits from a child of the modal`, !/<form \{\.\.\./.test(body));
    }
  }
}
for (const file of ["cards/add-card-form.tsx", "cards/[accountId]/minimum-due-form.tsx", "cards/[accountId]/pay-card-form.tsx", "cards/[accountId]/benefit-forms.tsx", "deposits/add-deposit-form.tsx"]) {
  checkTrue(`${file} keeps typed values on a refusal`, !/<form[^>]*\saction=/.test(read(`app/(root)/${file}`)));
}
checkTrue("official rates never open a modal from a sheet", /eyebrow="Official rates"[^>]*>\s*<OfficialRates[^>]*\sinSheet\s*\/>/.test(read("app/(root)/deposits/scheme-contributions.tsx")));
checkTrue("Escape closes an open picker before the modal", modal.includes("if (pickerOpen(bodyRef.current)) event.preventDefault()"));
const review = read("app/(root)/standing/access-tier-history-forms.tsx");
checkTrue("reviewing dates locks the modal while saving", review.includes("<HoldModal pending={pending} />"));
checkTrue("its Undo is outside the modal", review.indexOf("Undo the ") < review.indexOf("<FormModal"));
checkTrue("its Undo outlives the last suggestion", read("app/(root)/standing/access-tier-history-section.tsx").includes("{!readOnly && <BackfillReview"));
checkTrue("one sheet can hand over to another", read("app/(root)/deposits/deposit-lifecycle.tsx").includes("onClose={() => { if (open) onClose(); }}"));
checkTrue("a hash opens its modal once", modal.includes("window.history.replaceState(null"));

section("header sync status");
const status = (link: unknown) => new ReadWalletSyncStatus({ store: { get: async () => link } as never }).execute({ userId: {} as never });
const at = new Date("2026-12-26T00:00:00Z");
check("no link", (await status(null)).state, "not-connected");
check("revoked", (await status({ status: "revoked" })).state, "not-connected");
check("rejected token", (await status({ status: "needs_reconnect" })).state, "needs-reconnect");
const ready = await status({ status: "active", lastSyncAt: at });
checkTrue("ready carries the last sync", ready.state === "ready" && ready.lastSyncAt === at);
checkTrue("the signed-in layout fills the header slot", read("app/(root)/layout.tsx").includes("<HeaderSync />") && read("components/Header.tsx").includes("{sync}"));
checkTrue("a sync refreshes every screen", read("app/(root)/settings/wallet/actions.ts").includes('revalidatePath("/", "layout")'));

done();
