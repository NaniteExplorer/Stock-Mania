"use client";

import * as React from "react";
import { MoreHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import styles from "@/ui/deposits/deposit-lifecycle.module.css";

/**
 * One "⋯" overflow menu per deposit row. The row's action components keep owning
 * their sheets and register their secondary actions here, so a row shows at most
 * one primary button plus this menu — the same shape on every row.
 */
export interface RowMenuItem {
  readonly id?: string;
  readonly label: string;
  /** Lower sorts first. Danger items always sit last, after a separator. */
  readonly order: number;
  readonly danger?: boolean;
  readonly onSelect: () => void;
}

type Register = (id: string, item: RowMenuItem | null) => void;
const RowMenuContext = React.createContext<Register | null>(null);

export function RowMenu({ name, children }: { name: string; children: React.ReactNode }) {
  const [items, setItems] = React.useState<ReadonlyMap<string, RowMenuItem>>(new Map());
  const register = React.useCallback<Register>((id, item) => {
    setItems((prev) => {
      if (!item && !prev.has(id)) return prev;
      const next = new Map(prev);
      if (item) next.set(id, { ...item, id });
      else next.delete(id);
      return next;
    });
  }, []);
  // Focus return: a sheet opened from the menu outlives the menu item that opened it,
  // so when any dialog in this row closes with focus lost, hand focus back to "⋯".
  const wrapper = React.useRef<HTMLDivElement>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    const node = wrapper.current;
    if (!node) return;
    const onClose = (event: Event) => {
      if (!(event.target instanceof HTMLDialogElement)) return;
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (!active || active === document.body) trigger.current?.focus();
      });
    };
    node.addEventListener("close", onClose, true);
    return () => node.removeEventListener("close", onClose, true);
  }, []);
  const sorted = [...items.values()].sort((a, b) => a.order - b.order);
  const safe = sorted.filter((item) => !item.danger);
  const danger = sorted.filter((item) => item.danger);
  return (
    <div ref={wrapper} className={styles.rowMenu}>
      <RowMenuContext.Provider value={register}>{children}</RowMenuContext.Provider>
      {sorted.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button ref={trigger} size="icon-sm" variant="ghost" aria-label={`More actions for ${name}`}>
              <MoreHorizontal aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {safe.map((item) => <DropdownMenuItem key={item.id} onSelect={item.onSelect}>{item.label}</DropdownMenuItem>)}
            {safe.length > 0 && danger.length > 0 && <DropdownMenuSeparator />}
            {danger.map((item) => <DropdownMenuItem key={item.id} className={styles.danger} onSelect={item.onSelect}>{item.label}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

/** True when rendered inside a RowMenu (callers fall back to inline buttons otherwise). */
export function useInRowMenu(): boolean {
  return React.useContext(RowMenuContext) !== null;
}

/** Registers one menu entry while `item` is non-null; pass null to hide it. */
export function useRowMenuItem(id: string, item: RowMenuItem | null): void {
  const register = React.useContext(RowMenuContext);
  const onSelect = React.useRef(item?.onSelect);
  const latest = item?.onSelect;
  React.useLayoutEffect(() => {
    onSelect.current = latest;
  });
  const label = item?.label;
  const order = item?.order;
  const danger = item?.danger;
  React.useEffect(() => {
    if (!register) return;
    if (label === undefined || order === undefined) {
      register(id, null);
      return;
    }
    register(id, { label, order, danger, onSelect: () => onSelect.current?.() });
    return () => register(id, null);
  }, [register, id, label, order, danger]);
}

/** "Open" entry for a deposit row: navigates to its detail page (audit D). */
export function OpenRowMenuItem({ href }: { href: string }) {
  const router = useRouter();
  useRowMenuItem("open", { label: "Open", order: 0, onSelect: () => router.push(href) });
  return null;
}
