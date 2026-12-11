"use client";

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import { cn } from "../../lib/utils";
import styles from "./controls.module.css";

const buttonVariants = cva(styles.button, {
  variants: {
    variant: {
      default: styles.primary, outline: styles.outline, secondary: styles.outline,
      ghost: styles.ghost, destructive: styles.danger, link: styles.link,
    },
    size: {
      default: styles.medium, xs: styles.extraSmall, sm: styles.small, lg: styles.large,
      icon: cn(styles.medium, styles.icon), "icon-xs": cn(styles.extraSmall, styles.icon),
      "icon-sm": cn(styles.small, styles.icon), "icon-lg": cn(styles.large, styles.icon),
    },
  },
  defaultVariants: { variant: "default", size: "default" },
});

type ButtonProps = React.ComponentProps<"button"> & VariantProps<typeof buttonVariants> & {
  asChild?: boolean;
  /** Retains the label's layout and accessible name while work is in flight. */
  loading?: boolean;
};

const LAZY = Symbol.for("react.lazy");
type Lazy = { $$typeof: symbol; _payload: unknown; _init: (payload: unknown) => React.ReactNode };
function resolveLazy(node: React.ReactNode): React.ReactNode {
  let current: unknown = node;
  while (current && typeof current === "object" && (current as Lazy).$$typeof === LAZY) {
    current = (current as Lazy)._init((current as Lazy)._payload);
  }
  return current as React.ReactNode;
}

function Button({ className, variant = "default", size = "default", asChild = false,
  loading = false, disabled, children, onClick, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button";
  const unavailable = disabled || loading || props["aria-disabled"] === true || props["aria-disabled"] === "true";
  const labelId = React.useId();
  const label = <span id={labelId} className={styles.buttonLabel}>{asChild && React.isValidElement<{ children?: React.ReactNode }>(children) ? children.props.children : children}</span>;
  // A child passed from a Server Component reaches SSR as a lazy reference, not an
  // element. Radix Slot 1.2.3 cannot read one and renders nothing on the server, while
  // the client renders the <a> — a hydration mismatch on every `asChild` link. Resolve
  // the lazy reference first (it suspends until ready), then slot the real element.
  const child = asChild ? resolveLazy(children) : children;
  const content = asChild ? child : label;
  return <Comp {...props} data-slot="button" data-variant={variant} data-size={size}
    data-loading={loading || undefined} aria-busy={loading || undefined}
    aria-disabled={unavailable || props["aria-disabled"]}
    aria-labelledby={props["aria-labelledby"] ?? (loading && !props["aria-label"] ? labelId : undefined)}
    disabled={asChild ? undefined : unavailable}
    tabIndex={asChild && unavailable ? -1 : props.tabIndex}
    onClick={asChild && unavailable ? (event) => event.preventDefault() : onClick}
    className={cn(buttonVariants({ variant, size, className }))}>
    {content}
  </Comp>;
}

export { Button, buttonVariants, type ButtonProps };
