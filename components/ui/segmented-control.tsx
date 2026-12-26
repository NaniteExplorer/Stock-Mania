"use client";

import * as React from "react";
import { cn } from "../../lib/utils";
import styles from "./controls.module.css";

type Segment = { value: string; label: React.ReactNode; disabled?: boolean };
type SegmentedControlProps = Omit<React.ComponentProps<"div">, "onChange" | "defaultValue"> & {
  options: readonly Segment[];
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
  variant?: "raised" | "flush";
  size?: "default" | "sm";
  /**
   * `toggle` (default): native toggle buttons. `radio`: one-of-N choice exposed as a
   * `radiogroup` — a single tab stop, Arrow keys move and select (WAI-ARIA radio pattern).
   */
  mode?: "toggle" | "radio";
};

/** A group of native toggle buttons; Tab/Space/Enter retain browser semantics. */
function SegmentedControl({ options, value, onValueChange, disabled = false,
  variant = "raised", size = "default", mode = "toggle", className, ...props }: SegmentedControlProps) {
  if (mode === "radio") return <RadioSegments {...props} options={options} value={value} onValueChange={onValueChange}
    disabled={disabled} variant={variant} size={size} className={className} />;
  return <div {...props} role="group" data-slot="segmented-control" data-variant={variant}
    data-size={size} className={cn(styles.segmented, className)}>
    {options.map((option) => <button key={option.value} type="button" disabled={disabled || option.disabled}
      aria-pressed={value === option.value} onClick={() => onValueChange(option.value)}>{option.label}</button>)}
  </div>;
}

function RadioSegments({ options, value, onValueChange, disabled, variant, size, className, ...props }:
  Omit<SegmentedControlProps, "mode">) {
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const enabled = options.map((option, index) => ({ option, index })).filter(({ option }) => !disabled && !option.disabled);
  const move = (from: number, step: number) => {
    if (enabled.length === 0) return;
    const at = enabled.findIndex(({ index }) => index === from);
    const next = enabled[(at + step + enabled.length) % enabled.length];
    onValueChange(next.option.value);
    refs.current[next.index]?.focus();
  };
  return <div {...props} role="radiogroup" data-slot="segmented-control" data-variant={variant}
    data-size={size} className={cn(styles.segmented, className)}>
    {options.map((option, index) => {
      const checked = value === option.value;
      return <button key={option.value} ref={(node) => { refs.current[index] = node; }} type="button" role="radio"
        aria-checked={checked} tabIndex={checked ? 0 : -1} disabled={disabled || option.disabled}
        onClick={() => onValueChange(option.value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight" || event.key === "ArrowDown") { event.preventDefault(); move(index, 1); }
          if (event.key === "ArrowLeft" || event.key === "ArrowUp") { event.preventDefault(); move(index, -1); }
        }}>{option.label}</button>;
    })}
  </div>;
}

export { SegmentedControl, type SegmentedControlProps, type Segment };
