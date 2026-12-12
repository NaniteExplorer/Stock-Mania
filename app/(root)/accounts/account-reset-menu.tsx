"use client";

import * as React from "react";
import { Eraser, MoreHorizontal, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import styles from "@/ui/accounts/accounts.module.css";
import { AccountResetDialog, type AccountResetMode, type AccountResetTarget } from "./account-reset-dialog";

/** The account page header's ⋯: Clear imported data / Delete account. */
export function AccountResetMenu({ target }: { target: AccountResetTarget }) {
  const [mode, setMode] = React.useState<AccountResetMode | null>(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={`More actions for ${target.name}`}>
            <MoreHorizontal aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className={styles.rowMenu}>
          <AccountResetMenuItems onChoose={setMode} />
        </DropdownMenuContent>
      </DropdownMenu>
      {mode && (
        <AccountResetDialog
          mode={mode}
          target={target}
          open
          onOpenChange={(open) => !open && setMode(null)}
          from="detail"
        />
      )}
    </>
  );
}

/** The two danger items, shared by the list row menu and the header menu. */
export function AccountResetMenuItems({ onChoose }: { onChoose: (mode: AccountResetMode) => void }) {
  // After the menu closes and returns focus, so the dialog takes it next.
  const choose = (mode: AccountResetMode) => window.setTimeout(() => onChoose(mode), 0);
  return (
    <>
      <DropdownMenuItem className={styles.rowMenuItem} variant="destructive" onSelect={() => choose("clear")}>
        <Eraser aria-hidden />
        Clear imported data
      </DropdownMenuItem>
      <DropdownMenuItem className={styles.rowMenuItem} variant="destructive" onSelect={() => choose("delete")}>
        <Trash2 aria-hidden />
        Delete account
      </DropdownMenuItem>
    </>
  );
}
