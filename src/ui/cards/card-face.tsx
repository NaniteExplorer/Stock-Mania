import styles from "./card-face.module.css";

/**
 * A rendered card face: issuer, tier, chip, contactless mark, card name and the network
 * as plain text. Original artwork only, never the issuer's card art, colours or a
 * network's logo (trademarks; card-benefits.md "Card faces"). Decorative: the card
 * name is also in the page text.
 *
 * The tier picks the material (metal, ink, matte); `seed` (the account id) picks one
 * of eight original colourways, so two cards of the same tier never look identical,
 * and an unmatched card still gets a distinct face rather than a grey tile.
 */
const NETWORK_TEXT: Record<string, string> = {
  visa: "VISA",
  mastercard: "mastercard",
  rupay: "RuPay",
  amex: "AMEX",
  diners: "Diners Club",
};

type Material = "metal" | "ink" | "matte";

const TIER: Record<string, { material: Material; label: string | null }> = {
  "invite-only": { material: "metal", label: "Invite only" },
  "super-premium": { material: "metal", label: "Super premium" },
  premium: { material: "ink", label: "Premium" },
  mid: { material: "matte", label: null },
  entry: { material: "matte", label: null },
};

const COLOURWAYS = ["navy", "oxblood", "forest", "plum", "teal", "graphite", "cobalt", "umber"] as const;
export type Colourway = (typeof COLOURWAYS)[number];

/** Stable, well-spread pick of a colourway from any string (FNV-1a). */
export function colourwayOf(seed: string): Colourway {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return COLOURWAYS[(hash >>> 0) % COLOURWAYS.length]!;
}

/** "ICICI Bank Sapphiro Credit Card" → "Sapphiro": the issuer is already on the face. */
export function shortCardName(name: string, issuerName: string): string {
  const short = name
    .replace(/\s*credit card$/i, "")
    .replace(new RegExp(`^${issuerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s+bank)?\\s+`, "i"), "")
    .trim();
  return short || name;
}

export default function CardFace({
  issuer,
  name,
  network,
  tier,
  seed,
  size = "small",
  raised = false,
}: {
  issuer: string | null;
  name: string;
  network: string | null;
  tier: string | null;
  /** Usually the account id: picks the colourway. */
  seed: string;
  size?: "small" | "large";
  raised?: boolean;
}) {
  const finish = TIER[tier ?? ""] ?? TIER.entry!;
  const classes = [
    styles.face,
    styles[finish.material],
    styles[colourwayOf(seed)],
    size === "small" ? styles.small : "",
    raised ? styles.raised : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={classes} aria-hidden="true" data-material={finish.material}>
      <div className={styles.top}>
        <span className={styles.issuer}>{issuer ?? ""}</span>
        {finish.label && <span className={styles.tier}>{finish.label}</span>}
      </div>
      <div className={styles.middle}>
        <div className={styles.chip} />
        <svg className={styles.contactless} viewBox="0 0 24 24" fill="none" strokeWidth="1.6" strokeLinecap="round">
          <path d="M8 8.5a5 5 0 0 1 0 7" />
          <path d="M11.5 6a8.5 8.5 0 0 1 0 12" />
          <path d="M15 3.5a12 12 0 0 1 0 17" />
        </svg>
      </div>
      <div className={styles.bottom}>
        <span className={styles.name}>{name}</span>
        {network && <span className={styles.network}>{NETWORK_TEXT[network] ?? network.toUpperCase()}</span>}
      </div>
    </div>
  );
}
