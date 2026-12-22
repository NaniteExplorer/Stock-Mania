"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { setLineHorizon } from "../worth/actions";
import { Sheet } from "./deposit-lifecycle";
import { useRowMenuItem } from "./row-menu";
import styles from "@/ui/deposits/deposit-lifecycle.module.css";

type H = "SHORT" | "MID" | "LONG";
const LABEL: Record<H, string> = { SHORT: "Short", MID: "Mid", LONG: "Long" };
const SUB: Record<H, string> = {
  SHORT: "Under 1 year · counts in Net worth",
  MID: "1–5 years · counts in Net worth",
  LONG: "Retirement · counts only in Total worth",
};

/**
 * "Horizon" in a deposit's ⋯ menu: the same Short / Mid / Long choice as the
 * Worth page, saved through the same action, so the two can never disagree.
 */
export function DepositHorizon({ accountId, name, horizon, source }: {
  accountId: string;
  name: string;
  horizon: H | null;
  source: "OWNER" | "DEFAULT" | "NONE";
}) {
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);
  useRowMenuItem("horizon", { label: horizon ? `Horizon: ${LABEL[horizon]}` : "Set horizon", order: 70, onSelect: () => setOpen(true) });

  const save = (value: H | "DEFAULT") => {
    const form = new FormData();
    form.set("kind", "ACCOUNT");
    form.set("id", accountId);
    form.set("horizon", value);
    setError(null);
    startTransition(async () => {
      try {
        await setLineHorizon(form);
        setOpen(false);
      } catch {
        setError("The horizon could not be saved. Try again.");
      }
    });
  };

  return (
    <Sheet open={open} onClose={() => setOpen(false)} eyebrow="Horizon" title={name}>
      <div className={styles.body} aria-busy={pending || undefined}>
        <p className={styles.lede}>
          When you mean to use this money. Short and Mid count in Net worth; Long counts only in Total worth.
          {" "}{source === "OWNER" ? "This is your choice." : source === "DEFAULT" ? "This is the default." : "No horizon yet, so it is left out of both."}
        </p>
        <div className="grid gap-2">
          {(["SHORT", "MID", "LONG"] as const).map((value) => (
            <Button
              key={value}
              type="button"
              variant={horizon === value ? "default" : "outline"}
              aria-pressed={horizon === value}
              disabled={pending}
              onClick={() => save(value)}
              className="h-auto justify-start py-2 text-left"
            >
              <span className="flex flex-col items-start">
                <span>{LABEL[value]}</span>
                <span className="text-xs font-normal opacity-70">{SUB[value]}</span>
              </span>
            </Button>
          ))}
        </div>
        {source === "OWNER" && (
          <Button type="button" variant="link" size="xs" disabled={pending} onClick={() => save("DEFAULT")}>Reset to default</Button>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
    </Sheet>
  );
}
