"use client";

import { Input } from "../../components/ui/input";
import * as React from "react";
import { FINANCIAL_PROVIDERS, findFinancialProvider, type FinancialProvider, type ProviderKind } from "./providers";

/**
 * The institution field: a searchable list of banks, brokers and wallets with
 * their logos, over a plain text input.
 *
 * The registry and the logo proxy came across from v1 (`src/ui/providers.ts`
 * says so in its own header) but nothing consumed them, so every institution
 * field in v2 was a bare textbox — the same bank arriving as "HDFC", "hdfc bank"
 * and "HDFC Bank Ltd" in three places, with no logo anywhere.
 *
 * Deliberately still a **text input**, not a `<select>`. `institution` is stored
 * as a string and always has been; a select would force every bank not on the
 * list into an "Other" that loses the name. So the list narrows as you type and
 * picking one fills the name in, while typing your own co-operative bank works
 * exactly as before. No schema, action or domain change — this is a UI affordance
 * over a field that already existed.
 */
export function ProviderPicker({
  name,
  defaultValue = "",
  kinds,
  placeholder,
  id,
  onValueChange,
  ...aria
}: {
  name: string;
  defaultValue?: string;
  /** Which slice of the registry to offer. Omitted, all of it. */
  kinds?: readonly ProviderKind[];
  placeholder?: string;
  id?: string;
  /** Optional: told about every change, typed or picked. Omitted, nothing changes. */
  onValueChange?: (value: string) => void;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}) {
  const [value, setValue] = React.useState(defaultValue);
  const [open, setOpen] = React.useState(false);
  const [highlighted, setHighlighted] = React.useState(0);
  const box = React.useRef<HTMLDivElement>(null);
  const listId = `${id ?? name}-provider-list`;

  const catalogue = React.useMemo(
    // Insurers are offered only when asked for: an account or platform form must not list them.
    () => (kinds ? FINANCIAL_PROVIDERS.filter((provider) => kinds.includes(provider.kind)) : FINANCIAL_PROVIDERS.filter((provider) => provider.kind !== "INSURER")),
    [kinds],
  );

  /*
   * Matching is on name, short name and alias — so "uti" finds Axis and "kite"
   * finds Zerodha. The same three fields `findFinancialProvider` uses, because a
   * picker that finds a bank the resolver then cannot resolve is worse than no
   * picker.
   */
  const matches = React.useMemo(() => {
    const needle = value.trim().toLowerCase();
    if (!needle) return catalogue;
    return catalogue.filter(
      (provider) =>
        provider.name.toLowerCase().includes(needle) ||
        provider.shortName.toLowerCase().includes(needle) ||
        provider.aliases.some((alias) => alias.includes(needle)),
    );
  }, [catalogue, value]);

  // What the typed text currently resolves to, for the badge inside the input.
  const resolved = React.useMemo(() => findFinancialProvider(value), [value]);

  React.useEffect(() => {
    if (!open) return;
    const dismiss = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", dismiss);
    return () => document.removeEventListener("mousedown", dismiss);
  }, [open]);

  const choose = (provider: FinancialProvider) => {
    setValue(provider.name);
    onValueChange?.(provider.name);
    setOpen(false);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const step = event.key === "ArrowDown" ? 1 : -1;
      setHighlighted((current) => {
        const next = current + step;
        if (next < 0) return matches.length - 1;
        if (next >= matches.length) return 0;
        return next;
      });
      return;
    }
    // Enter picks the highlighted row, but only with the list open — otherwise it
    // must submit the form, which is what Enter in a text field means.
    if (event.key === "Enter" && open && matches[highlighted]) {
      event.preventDefault();
      choose(matches[highlighted]);
      return;
    }
  };

  return (
    <div ref={box} className="relative" onKeyDown={(event) => {
      // On the wrapper, so Escape also works from an option reached with Tab.
      if (event.key === "Escape" && open) {
        event.preventDefault();
        // Focus first: focusing the field opens the list.
        box.current?.querySelector("input")?.focus();
        setOpen(false);
      }
    }} onBlur={(event) => {
      // Tabbing away closes the list; a null target is a click on something unfocusable, handled by the outside press.
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <div className="relative">
        {resolved && (
          <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2">
            <ProviderMark provider={resolved} size={20} />
          </span>
        )}
        <Input
          {...aria}
          id={id}
          name={name}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            onValueChange?.(event.target.value);
            setOpen(true);
            setHighlighted(0);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          className={resolved ? "!pl-10" : undefined}
          placeholder={placeholder ?? "Search or type a name"}
          autoComplete="off"
          role="combobox"
          aria-controls={listId}
          aria-expanded={open}
          aria-autocomplete="list"
        />
      </div>

      {open && matches.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          className="absolute z-30 mt-1 max-h-64 w-full overflow-y-auto border border-(--border) bg-(--bg-raised) py-1 shadow-xl"
        >
          {matches.map((provider, index) => (
            <li key={provider.id}>
              <button
                type="button"
                role="option"
                aria-selected={index === highlighted}
                onMouseEnter={() => setHighlighted(index)}
                onClick={() => choose(provider)}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm ${
                  index === highlighted ? "bg-(--bg-hover) text-(--fg)" : "text-(--fg-secondary)"
                }`}
              >
                <ProviderMark provider={provider} size={22} />
                <span className="flex-1 truncate">{provider.name}</span>
                <span className="text-xs text-(--fg-muted)">{provider.shortName}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A provider's logo, or our own badge when there isn't one.
 *
 * The proxy returns 404 rather than a guess when it has no real logo, so the
 * fallback here is a neutral monogram in the same frame — never
 * some other bank's mark, and never a broken image.
 */
export function ProviderMark({ provider, size = 24 }: { provider: FinancialProvider; size?: number }) {
  const [failed, setFailed] = React.useState(false);
  const image = React.useRef<HTMLImageElement>(null);
  const box = { width: size, height: size };

  /*
   * The hydration race. The <img> is in the server HTML, so the browser can request
   * `/api/logo/<id>`, get the 404 and fire `error` before React has attached
   * `onError`. That event is gone, and the browser's broken-image box stays. So,
   * once mounted, look at the element itself: a request that already finished with
   * no pixels is the same 404. `onError` below still covers every later failure.
   */
  React.useEffect(() => {
    if (image.current && imageHasFailed(image.current)) setFailed(true);
  }, [provider.id]);

  if (failed || (!provider.logo && !provider.domain)) {
    // Same frame as the <img> below (size, square frame, subtle bg) so a monogram and
    // a real logo read as one system side by side (ACC-004). Neutral colours on
    // purpose: a brand-coloured tile next to real logos looked like a fake one.
    return (
      <span
        aria-hidden
        className="flex shrink-0 select-none items-center justify-center bg-(--bg-subtle) font-semibold uppercase leading-none text-(--fg-muted) ring-1 ring-inset ring-(--border-subtle)"
        style={{ ...box, fontSize: Math.max(8, Math.round(size * 0.4)) }}
      >
        {monogram(provider)}
      </span>
    );
  }

  return (
    // Plain <img>: the source is our own cached proxy route, which already
    // normalises to 128px and caches for a week, so next/image's optimiser would
    // be a second cache in front of a cache — and it cannot help here anyway,
    // because it has no build-time knowledge of a 24px runtime badge.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={image}
      src={`/api/logo/${provider.id}?v=6`}
      alt=""
      aria-hidden
      loading="lazy"
      onError={() => setFailed(true)}
      className="shrink-0 bg-(--bg-subtle) object-contain ring-1 ring-inset ring-(--border-subtle)"
      style={box}
    />
  );
}

/**
 * Whether an `<img>` has already failed: its request is finished (`complete`) and
 * it decoded no pixels (`naturalWidth === 0`). A lazy image that has not started
 * loading is not `complete`, so it is left for `onError` to catch later.
 *
 * Exported so the rule can be tested without a DOM.
 */
export function imageHasFailed(image: Pick<HTMLImageElement, "complete" | "naturalWidth">): boolean {
  return image.complete && image.naturalWidth === 0;
}

/**
 * A logo for a stored institution *name*, for lists and detail headers.
 *
 * Takes the string the account actually holds, because that is what we store —
 * resolution happens here rather than at write time, so an account saved before
 * this picker existed ("hdfc bank ltd") still gets its logo, and a name that
 * resolves to nothing renders nothing rather than a placeholder pretending to be
 * a bank.
 */
export function InstitutionMark({
  institution,
  size = 24,
}: {
  institution?: string | null;
  size?: number;
}) {
  const provider = findFinancialProvider(institution);
  if (!provider) return null;
  return <ProviderMark provider={provider} size={size} />;
}

/** One or two letters: initials of the first two words, else the short name's first letter. */
function monogram(provider: FinancialProvider): string {
  const words = provider.name.split(/\s+/).filter((word) => /^[A-Za-z]/.test(word));
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (provider.shortName || provider.name).slice(0, 1).toUpperCase();
}
