"use client";

import * as React from "react";
import { useFormStatus } from "react-dom";
import { ActionForm } from "@/ui/action-form";
import { INSTITUTION_KINDS, institutionKindLabel, type InstitutionKind } from "@/domain/institutions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dropdown } from "@/components/ui/dropdown";
import {
  archivePlatformAction,
  deletePlatformAction,
  updatePlatformAction,
  type PlatformActionState,
} from "./actions";

import { useKeptForm } from "@/ui/use-kept-form";
/**
 * Rename, archive, restore, remove.
 *
 * `Remove` is offered only when the platform holds nothing, because the use case
 * refuses otherwise — showing a button whose only outcome is a refusal teaches
 * people to ignore the refusals that matter. When it holds something, archiving
 * is the whole answer and the only control shown.
 */
export default function PlatformRowActions({
  platformId,
  name,
  kind,
  sellSpread,
  isArchived,
  canDelete,
  compact = false,
}: {
  platformId: string;
  name: string;
  /**
   * The platform's current kind, so editing the name does not silently change it.
   *
   * The select used to default to `BROKER` for every row, which meant saving a
   * rename on a bullion vault quietly demoted it — and the vault kind is what
   * decides whether a platform is offered for digital gold at all.
   */
  kind: InstitutionKind;
  /** Percent under the benchmark this platform buys back at. "0" means not told. */
  sellSpread: string;
  isArchived: boolean;
  canDelete: boolean;
  compact?: boolean;
}) {
  const [editing, setEditing] = React.useState(false);
  const [updateState, update, updating] = React.useActionState<PlatformActionState | null, FormData>(
    updatePlatformAction,
    null,
  );
  const updateKept = useKeptForm(update, updateState);
  const [archiveState, archive, archiving] = React.useActionState<
    PlatformActionState | null,
    FormData
  >(archivePlatformAction, null);
  const archiveKept = useKeptForm(archive, archiveState);
  const state = updateState ?? archiveState;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {!isArchived && (
          <Button
            variant="outline"
            type="button"
            size="sm"
            onClick={() => setEditing((open) => !open)}
            aria-expanded={editing}
          >
            {editing ? "Cancel" : "Edit"}
          </Button>
        )}

        <form {...archiveKept}>
          <input type="hidden" name="platformId" value={platformId} />
          {isArchived && <input type="hidden" name="restore" value="on" />}
          <Button variant="outline" type="submit" size="sm" disabled={archiving}>
            {archiving ? "Saving…" : isArchived ? "Restore" : "Archive"}
          </Button>
        </form>

        {canDelete && (
          <ActionForm
            action={deletePlatformAction}
            fields={{ platformId }}
            confirm={{
              title: `Remove ${name}?`,
              body: "It holds nothing, so no holdings or history are affected. It will no longer appear in any picker.",
              confirmLabel: "Remove",
              tone: "danger",
            }}
          >
            <RemoveButton name={name} />
          </ActionForm>
        )}
      </div>

      {editing && (
        <form {...updateKept} className={compact ? "space-y-2" : "flex flex-wrap items-center gap-2"}>
          <input type="hidden" name="platformId" value={platformId} />
          <Input
            name="name"
            defaultValue={name}
            className="h-8 w-44 py-0 text-xs"
            maxLength={120}
            required
            aria-label={`Name for ${name}`}
          />
          <Dropdown
            name="kind"
            className="h-8 w-auto py-0 text-xs"
            defaultValue={kind}
            aria-label={`What sort of platform ${name} is`}
            size="sm"
            options={INSTITUTION_KINDS.map((k) => ({ value: k, label: institutionKindLabel(k) }))}
          />
          <label className="flex items-center gap-1.5 text-xs text-(--fg-secondary)">
            <span className="whitespace-nowrap">Buys back</span>
            <Input
              name="sellSpread"
              defaultValue={sellSpread}
              className="tabular-nums h-8 w-16 py-0 text-xs"
              inputMode="decimal"
              aria-label={`Percent below the benchmark ${name} buys back at`}
            />
            <span className="whitespace-nowrap">% under benchmark</span>
          </label>
          <Button variant="outline" type="submit" size="sm" disabled={updating}>
            {updating ? "Saving…" : "Save"}
          </Button>
        </form>
      )}

      {state && (
        <p className={state.ok ? "text-xs text-(--gain)" : "text-xs text-(--loss)"} role="status">
          {state.message}
        </p>
      )}
    </div>
  );
}

/** The Remove submit button; reads its own form's pending state. */
function RemoveButton({ name }: { name: string }) {
  const { pending } = useFormStatus();
  return (
    <Button
      variant="outline"
      type="submit"
      size="sm" className="text-(--loss)"
      disabled={pending}
      title={`Remove ${name}. Only possible because it holds nothing.`}
    >
      {pending ? "Removing…" : "Remove"}
    </Button>
  );
}
