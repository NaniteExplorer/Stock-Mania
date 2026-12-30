/**
 * Display atoms for sourced figures: a value, or UNAVAILABLE with its reason
 * (visible on hover and to assistive tech). Never a zero in place of a gap.
 */
import type { ReactNode } from "react";
import type { Money } from "@/core/money";
import type { Percentage } from "@/core/numeric";
import type { CalendarDate } from "@/core/time";
import { compact, percentage, rupee, signed } from "@/core/format";
import type { Sourced } from "./platform-ports";
import s from "./platform.module.css";

export function Unavailable({ reason, showReason = false }: { reason: string; showReason?: boolean }) {
  return (
    <>
      <span className={s.na} title={reason}>Unavailable<span className={s.srOnly}>: {reason}</span></span>
      {showReason && <span className={s.reason} aria-hidden>{reason}</span>}
    </>
  );
}

export function SourcedValue<T>({ value, render, showReason = false }: { value: Sourced<T>; render: (v: T) => ReactNode; showReason?: boolean }) {
  return value.ok ? <span title={`Rule: ${value.rule}`}>{render(value.value)}</span> : <Unavailable reason={value.reason} showReason={showReason} />;
}

export function MoneyText({ value, digits = 0, compactForm = false }: { value: Money; digits?: number; compactForm?: boolean }) {
  return <span className={s.num}>{compactForm ? compact(value, 2) : rupee(value, digits)}</span>;
}

export function SignedMoney({ value, rate }: { value: Money; rate?: Percentage | null }) {
  const tone = value.isNegative ? s.down : value.isPositive ? s.up : undefined;
  return (
    <span className={`${s.num} ${tone ?? ""}`}>
      {signed(value)}
      {rate ? ` (${percentage(rate, 1)})` : ""}
    </span>
  );
}

/** ₹5,62,310<small>.00</small> — the hero split used across the live theme. */
export function HeroMoney({ value }: { value: Money }) {
  const text = rupee(value, 2);
  const dot = text.lastIndexOf(".");
  return dot < 0 ? <>{text}</> : <>{text.slice(0, dot)}<span className={s.paise}>{text.slice(dot)}</span></>;
}

export function DateText({ value }: { value: CalendarDate }) {
  return <time dateTime={value.toISO()}>{DATE.format(value.toUtcInstant())}</time>;
}

export function HeldFor({ months }: { months: number }) {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return <>{years > 0 ? `${years} y ${rest} m` : `${rest} m`}</>;
}

const DATE = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
