import * as React from "react";
import { cn } from "../../lib/utils";
import { Icon } from "../icons";
import { Input } from "./input";
import styles from "./search-input.module.css";

/**
 * The app's one search field: a leading magnifier inside the standard `Input`.
 * Server-safe (no client JavaScript of its own) so it works in GET filter forms;
 * pass `value`/`onChange` from a client component for live filtering.
 *
 *   <SearchInput name="q" defaultValue={q} aria-label="Search holdings" />
 */
type SearchInputProps = Omit<React.ComponentProps<"input">, "type"> & {
  /** Classes for the wrapping element (width, layout). `className` styles the input. */
  wrapperClassName?: string;
};

function SearchInput({ className, wrapperClassName, ...props }: SearchInputProps) {
  return (
    <span className={cn(styles.root, wrapperClassName)} data-slot="search-input">
      <Icon name="search" size={16} className={styles.icon} aria-hidden />
      <Input {...props} type="search" className={cn(styles.input, className)} />
    </span>
  );
}

export { SearchInput, type SearchInputProps };
