/**
 * Display parsing of a bank's transaction description ("narration").
 *
 * Deterministic and keyword/regex only — no AI (product rule). It is a *display*
 * helper: categorisation keeps using `normalizeNarration` + keywords in
 * `banking.ts`, and nothing here changes what a row matches.
 *
 * The rules are an ordered table; the first rule whose pattern matches wins. A
 * bank-specific format is added as a new row with a test vector. Unknown formats
 * return channel `OTHER` with no counterparty, and the function never throws.
 */

export const CHANNELS = [
  "UPI", "IMPS", "NEFT", "RTGS", "SI", "NACH", "PPF", "ATM", "POS", "CARD", "INT", "CHQ", "OTHER",
] as const;
export type Channel = (typeof CHANNELS)[number];

export interface ParsedNarration {
  readonly channel: Channel;
  /** As printed — P2A, P2M, DR, CR — or null. */
  readonly subtype: string | null;
  /** Title-cased display name of the other party, or null when not found. */
  readonly counterparty: string | null;
  /** IFSC prefix (UTIB, HDFC, SBIN…) when the narration carries one. */
  readonly bankCode: string | null;
  /** UTR / RRN / cheque number / mandate reference. */
  readonly reference: string | null;
  /** Free remark the payer typed (UPI note) or a location. */
  readonly note: string | null;
  readonly raw: string;
}

type Found = Partial<Omit<ParsedNarration, "channel" | "raw">>;

interface Rule {
  readonly channel: Channel;
  readonly pattern: RegExp;
  readonly read: (match: RegExpMatchArray, text: string) => Found;
}

const clean = (value: string | undefined): string | null => {
  const trimmed = (value ?? "").replace(/[/\-\s]+$/u, "").replace(/^[/\-\s]+/u, "").trim();
  return trimmed.length > 0 ? trimmed : null;
};

/** `NIKHAR BE` -> `Nikhar Be`. */
export function titleCase(value: string | null): string | null {
  const text = clean(value ?? undefined);
  if (!text) return null;
  return text
    .toLowerCase()
    .split(" ")
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(" ");
}

const upper = (value: string | undefined): string | null => clean(value)?.toUpperCase() ?? null;

/** A 4-letter IFSC-style bank prefix at the start of a token, or null. */
const bankPrefix = (token: string | null): string | null => {
  const match = token ? /^([A-Z]{4})[A-Z0-9]/iu.exec(token) : null;
  return match ? match[1].toUpperCase() : null;
};

/** `UPI/P2A/660751820005/NIKHAR BE/UTIB/cadbury/` — split on slashes. */
const readUpiSlash = (_: RegExpMatchArray, text: string): Found => {
  const parts = text.split("/").map((part) => part.trim()).filter((part) => part.length > 0).slice(1);
  const subtype = parts[0] && /^(?:P2A|P2M|DR|CR)$/iu.test(parts[0]) ? upper(parts.shift()) : null;
  const reference = parts[0] && /^\d{9,12}$/u.test(parts[0]) ? clean(parts.shift()) : null;
  const counterparty = titleCase(parts.shift() ?? null);
  const bankToken = parts[0] && /^[A-Z]{4}\d*\w*$/u.test(parts[0]) ? parts.shift() ?? null : null;
  const bankCode = bankToken ? bankToken.slice(0, 4) : null;
  const note = clean(parts.join(" "));
  return { subtype, reference, counterparty, bankCode, note };
};

const RULES: readonly Rule[] = [
  { channel: "UPI", pattern: /^UPI\/(?:P2A|P2M|DR|CR)?\/?\d{9,12}\//iu, read: readUpiSlash },
  {
    channel: "UPI",
    pattern: /^UPI-([^-]+)-([^-@]+@[^-]+)-([A-Z]{4})\w*-(\d{9,12})-?(.*)$/iu,
    read: (m) => ({ counterparty: titleCase(m[1]), bankCode: upper(m[3]), reference: clean(m[4]), note: clean(m[5]) }),
  },
  {
    channel: "IMPS",
    pattern: /^(?:MMT\/)?IMPS[/-](?:(P2A)[/-])?(\d{9,12})[/-]([^/]+)(?:[/-]([A-Z]{4}))?/iu,
    read: (m) => ({ subtype: upper(m[1]), reference: clean(m[2]), counterparty: titleCase(m[3]), bankCode: upper(m[4]) }),
  },
  {
    channel: "NEFT",
    pattern: /^NEFT[/ -]+(?:(CR|DR)[/-])?([A-Z0-9]{6,})[/-]([^/]+)/iu,
    read: (m) => ({ subtype: upper(m[1]), reference: upper(m[2]), bankCode: bankPrefix(m[2]), counterparty: titleCase(m[3]) }),
  },
  {
    channel: "RTGS",
    pattern: /^RTGS[/ -]+(?:(CR|DR)[/-])?([A-Z0-9]{6,})[/-]([^/]+)/iu,
    read: (m) => ({ subtype: upper(m[1]), reference: upper(m[2]), bankCode: bankPrefix(m[2]), counterparty: titleCase(m[3]) }),
  },
  {
    channel: "SI",
    pattern: /^(?:BRN-)?S\.?I\.?[/ -]+(.+)$/iu,
    read: (m) => ({ counterparty: titleCase(m[1]) }),
  },
  {
    channel: "NACH",
    pattern: /^(?:NACH|ACH)[/ -]+(?:(DR|CR)[/ -]+)?([^/]+?)(?:[/ -]+([A-Z0-9]{6,}))?$/iu,
    read: (m) => ({ subtype: upper(m[1]), counterparty: titleCase(m[2]), reference: upper(m[3]) }),
  },
  { channel: "PPF", pattern: /\bPPF\b/iu, read: () => ({ counterparty: "PPF" }) },
  {
    channel: "ATM",
    pattern: /^(?:ATM|ATW|NWD|EAW)[/ -]+(?:CASH\s*)?(?:WDL)?[/ -]*([^/\s]+)?[/ -]*(.*)$/iu,
    read: (m) => ({ counterparty: "Cash withdrawal", reference: upper(m[1]), note: titleCase(m[2]) }),
  },
  {
    channel: "POS",
    pattern: /^(?:POS|PCD|VPS|IPS)[/ -]+(?:\d{4,}X*\d*[/ -]+)?([^/]+?)(?:[/ -]+\d{6,})?$/iu,
    read: (m) => ({ counterparty: titleCase(m[1]) }),
  },
  { channel: "INT", pattern: /\b(?:INT\.?\s*(?:PD|CR)|INTEREST)\b/iu, read: () => ({ counterparty: "Interest" }) },
  {
    channel: "CHQ",
    pattern: /^(?:CHQ|CLG|TO CLG)\b.*?(\d{6})/iu,
    read: (m) => ({ reference: clean(m[1]) }),
  },
];

const EMPTY: Omit<ParsedNarration, "channel" | "raw"> = {
  subtype: null,
  counterparty: null,
  bankCode: null,
  reference: null,
  note: null,
};

/** Parse a raw narration for display. Never throws. */
export function parseNarration(raw: string): ParsedNarration {
  const text = String(raw ?? "").replace(/\s+/gu, " ").trim();
  try {
    for (const rule of RULES) {
      const match = text.match(rule.pattern);
      if (match) return { ...EMPTY, ...rule.read(match, text), channel: rule.channel, raw: text };
    }
  } catch {
    // A malformed capture must never take the page down — fall through to OTHER.
  }
  return { ...EMPTY, channel: "OTHER", raw: text };
}

/** Plain-word label for how the money moved, or null when unknown. */
export const CHANNEL_LABELS: Readonly<Record<Channel, string | null>> = {
  UPI: "UPI",
  IMPS: "IMPS",
  NEFT: "NEFT",
  RTGS: "RTGS",
  SI: "Standing instruction",
  NACH: "Auto-debit",
  PPF: "PPF",
  ATM: "ATM",
  POS: "Card",
  CARD: "Card",
  INT: "Interest",
  CHQ: "Cheque",
  OTHER: null,
};

const FALLBACK_PAYEE: Readonly<Record<Channel, string | null>> = {
  ...Object.fromEntries(CHANNELS.map((channel) => [channel, null])) as Record<Channel, null>,
  ATM: "Cash withdrawal",
  INT: "Interest",
  CHQ: "Cheque",
  PPF: "PPF",
};

const MAX_LABEL = 60;

/** Who the money went to or came from, for the list row. */
export function payeeLabel(parsed: ParsedNarration): string {
  const named = parsed.counterparty ?? FALLBACK_PAYEE[parsed.channel];
  if (named) return named;
  if (!parsed.raw) return "Untitled entry";
  return parsed.raw.length > MAX_LABEL ? `${parsed.raw.slice(0, MAX_LABEL - 1)}…` : parsed.raw;
}

/** One or two capital letters for the initials tile. */
export function initialsOf(label: string): string {
  const words = String(label ?? "").match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0) return "#";
  const [first = "", second = ""] = words;
  const letters = second ? `${first.charAt(0)}${second.charAt(0)}` : first.slice(0, 2);
  return letters.toUpperCase();
}
