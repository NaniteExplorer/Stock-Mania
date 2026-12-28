/**
 * The mutation-class registry (task 2.0) — which verbs each table admits.
 *
 * `ARCHITECTURE.md` §10: full CRUD verbs sit over an append-only ledger without
 * weakening it, because the verbs are a *presentation* over three storage
 * disciplines, and **every table belongs to exactly one class**:
 *
 * - **A — ledger**, append-only: post / reverse / tombstone / restore. An edit is
 *   a reversal plus a new posting, never an UPDATE (RULES §2.2).
 * - **B — reference**, mutable in place: create / update / tombstone / restore.
 * - **C — system**, derived or ingested: no user verbs at all.
 *
 * The registry is a `Record` over `TableName`, so a name without an entry does not
 * compile; `tests/mutation-classes.spec.ts` compares `TableName` with the actual
 * Drizzle schema, so a new table nobody classified fails the suite. The domain
 * cannot import the schema (layout rule), which is why the list lives here.
 */

export type MutationClass = "A" | "B" | "C";
export type Verb = "post" | "reverse" | "create" | "update" | "tombstone" | "restore";

export const VERBS_BY_CLASS: Readonly<Record<MutationClass, readonly Verb[]>> = Object.freeze({
  A: Object.freeze(["post", "reverse", "tombstone", "restore"] as const),
  B: Object.freeze(["create", "update", "tombstone", "restore"] as const),
  C: Object.freeze([] as const),
});

export const TABLE_NAMES = Object.freeze([
  "account", "asset_acquisitions", "audit_events", "budgets", "category_rules", "charge_rates", "commitment_price_steps", "contribution_schedule_actions", "contribution_schedules", "holding_horizons",
  "corporate_actions", "cost_inflation_index", "counterparties", "cover_absence_declarations", "cpi_series",
  "card_minimum_dues", "credit_card_terms", "deposit_contributions", "deposit_terms", "documents", "fx_rates", "gold_leases",
  "import_batches", "import_rows", "income_price_steps", "income_receipts", "income_streams", "institutions",
  "instrument_catalog", "instrument_catalog_fetches", "instrument_catalog_links", "instrument_catalog_listings",
  "instrument_incomes", "instrument_provider_mappings", "instruments", "insurance_policies",
  "insurance_price_steps", "ledger_accounts", "ledger_events", "loan_prepayments", "loan_terms", "lot_matches",
  "lots", "market_holidays", "net_worth_snapshots", "nps_holdings", "owner_profiles", "postings", "price_bars",
  "price_divergences", "price_quotes", "projection_assumptions", "projection_cache", "provider_fetch_log", "rebalancing_bands", "recurring_commitments",
  "physical_assets", "physical_asset_valuations", "scheme_rates", "session", "target_allocations", "tax_rules", "tax_settings", "tier_history", "trades", "transactions", "txn_type_legality",
  "user", "verification", "wallet_links", "wallet_account_map", "statement_passwords", "card_product_links", "card_benefit_uses", "insurance_wallet_records", "deposit_events", "scheme_contributions", "official_scheme_rates",
  "employments", "compensation_revisions", "compensation_components", "money_journal_entries",
  "credit_score_snapshots", "credit_events", "credit_attestations", "card_lifecycle_events", "family_held_items", "gadgets", "gadget_costs",
] as const);

export type TableName = (typeof TABLE_NAMES)[number];

export interface Classification {
  readonly class: MutationClass;
  /** Why, when ARCHITECTURE §10 does not name the table itself. */
  readonly reason?: string;
}

/** Every classification is frozen: a shared object mutated once would reclassify every table using it. */
const classed = (mutationClass: MutationClass, reason?: string): Classification =>
  Object.freeze(reason === undefined ? { class: mutationClass } : { class: mutationClass, reason });
const A = classed("A");
const B = classed("B");
const C = classed("C");
const AUTH = classed("C", "Better-Auth table: no finance verbs.");
const CATALOG = classed("C", "Ingested instrument catalogue, refreshed by the system.");

export const MUTATION_CLASSES: Readonly<Record<TableName, Classification>> = Object.freeze({
  // A — ledger (ARCHITECTURE §10)
  transactions: A, postings: A, trades: A, lots: A, lot_matches: A, corporate_actions: A,
  import_batches: A, import_rows: A, deposit_contributions: A, instrument_incomes: A,

  // B — reference (ARCHITECTURE §10)
  category_rules: B, budgets: B, instruments: B, deposit_terms: B, loan_terms: B, credit_card_terms: B,
  tax_settings: B, institutions: B, counterparties: B, documents: B,
  ledger_accounts: classed("B", "Account headers are reference data; their postings are A (the straddling rule)."),
  // B — the four manual domains (§10, "and the four new domains")
  insurance_policies: B, insurance_price_steps: B, cover_absence_declarations: B,
  income_streams: B, income_price_steps: B, income_receipts: classed("B", "A link to a posting the owner states; the posting itself is A."),
  recurring_commitments: B, commitment_price_steps: B,
  physical_assets: B, physical_asset_valuations: B,
  // B — not named in §10, classified here
  nps_holdings: classed("B", "Owner-entered units; value comes from the NAV, never stored."),
  gold_leases: classed("B", "Lease terms header; any postings it generates are A."),
  owner_profiles: classed("B", "Owner facts such as date of birth; no postings."),
  projection_assumptions: classed("B", "Owner-stated projection inputs; replaced rows are tombstoned, never posted."),
  loan_prepayments: classed("B", "An effective-dated borrower decision that changes the schedule and posts nothing itself."),
  cpi_series: classed("B", "Owner-entered CPI Urban reference figures; corrected in place, tombstoned, never posted."),
  holding_horizons: classed("B", "Owner-chosen worth horizon for one holding; replaced in place, tombstoned, never posted."),
  contribution_schedules: classed("B", "Owner-stated SIP/RD/autopay terms; derived state replays from actions; tombstoned, never posted."),
  contribution_schedule_actions: classed("B", "Append-only owner actions on a schedule; a PAID instalment posts through transactions (A), linked by posted_transaction_id."),
  target_allocations: classed("B", "Owner-stated target allocation; replaced as a whole, removed sleeves tombstoned, never posted."),
  rebalancing_bands: classed("B", "Owner-stated rebalancing band; one live row per user, replaced in place, tombstoned, never posted."),
  card_minimum_dues: classed("B", "Owner-typed minimum due from a card statement; corrected in place, tombstoned, never posted."),
  wallet_links: classed("B", "Owner config for Wallet sync (sealed credential, interval, last result); revoked/tombstoned, never posted. Its imports post through import_* (A)."),
  statement_passwords: classed("B", "Owner-typed, sealed PDF password per account; replaced or cleared in place, never posted. A secret is erased, not tombstoned."),
  card_product_links: classed("B", "Owner-stated link from a card account to a catalog product; replaced by tombstone + insert, never posted."),
  card_benefit_uses: classed("B", "Owner-logged benefit use (a lounge visit); tombstoned, never posted, never touches the ledger."),
  wallet_account_map: classed("B", "Owner-stated Wallet account -> Kosh account link; replaced by tombstone + insert, never posted."),
  deposit_events: classed("B", "Append-only owner lifecycle facts on a deposit (slice 2), like contribution_schedule_actions; never updated in place, corrected by tombstone; money moves only through linked transactions (A)."),
  scheme_contributions: classed("B", "Append-only dated PPF/EPF/NPS contribution facts (0040, slice 3), like deposit_events; never updated in place, corrected by tombstone plus a reversal of the linked transaction (A)."),
  official_scheme_rates: classed("B", "Official PPF/EPF dated rates (0042): global reference data, seeded, and owner-editable (Official rates editor: create a dated row, tombstone one; a correction is tombstone + insert). B, not C like scheme_rates, because it has owner verbs; never posted."),
  employments: classed("B", "Career reference record (D-CC1): owner-entered job history; tombstoned, never posted, never in net worth."),
  compensation_revisions: classed("B", "Career reference record (D-CC1): dated CTC rate and in-hand pay; tombstoned, never posted."),
  compensation_components: classed("B", "Career reference record (D-CC1): CTC breakdown lines of a revision; replaced by tombstone + insert, never posted."),
  money_journal_entries: classed("B", "Lifetime money journal (D-MJ1, 0045): owner-entered major money in/out; create, update, tombstone, restore; never posted, never in net worth."),
  credit_score_snapshots: classed("B", "Owner-entered bureau score (credit-health.md, 0046); create, tombstone, restore; never posted."),
  credit_events: classed("B", "Owner-entered late payment or hard enquiry (credit-health.md, 0046); display-only facts; tombstoned, never posted."),
  credit_attestations: classed("B", "Owner statement that an event list is complete (credit-health.md, 0046); tombstoned, never posted."),
  card_lifecycle_events: classed("B", "Owner assertions about a card's life (opened, product change, closed, inactive, add-on) for the display-only access-tier history (access-tier-history.md D4, 0049); create, update, tombstone, restore; never posted, never read by Health."),
  gadgets: classed("B", "Gadget register (lent-money-and-gadgets.md, 0054): owner-entered gadgets with expected life; create, update, tombstone. An island: never posted, never in net worth, Wallet sync or the journal."),
  gadget_costs: classed("B", "Gadget accessory and repair costs (0054): create, tombstone. Island, like gadgets."),
  family_held_items: classed("B", "Family register (family-held-assets-feasibility.md, 0052): owner-tagged family spend, family-held asset or liability taken for family; create, update, tombstone, restore. The money is an ordinary ledger transaction; the row is never summed into net worth."),
  asset_acquisitions: classed("B", "Owner-stated link from an acquisition posting to a physical asset (1.8); a side table so L12 holds. The posting itself is A."),

  // C — system (ARCHITECTURE §10)
  price_quotes: C, fx_rates: C, price_bars: C, audit_events: C, ledger_events: C, tax_rules: C,
  cost_inflation_index: C, net_worth_snapshots: C, projection_cache: C,
  // C — not named in §10, classified here
  charge_rates: classed("C", "Statutory charge rates, seeded."),
  scheme_rates: classed("C", "Published scheme rates, seeded."),
  market_holidays: classed("C", "Exchange calendar, ingested."),
  price_divergences: classed("C", "Derived from price comparisons."),
  provider_fetch_log: classed("C", "Operational fetch log."),
  tier_history: classed("C", "Tier shown per day, recorded by the system from the computed score for demotion hysteresis (3.4); no owner verbs."),
  instrument_provider_mappings: classed("C", "Maintained by the provider re-validation sweep."),
  insurance_wallet_records: classed("C", "Cache of Wallet insurance records (0037); replaced whole each sync in one transaction, never posted, no owner verbs (wallet-sync-partial-retry step 7)."),
  txn_type_legality: classed("C", "Seeded legality rules (L06/L07)."),
  instrument_catalog: CATALOG, instrument_catalog_fetches: CATALOG, instrument_catalog_links: CATALOG,
  instrument_catalog_listings: CATALOG,
  // C — authentication
  user: AUTH, session: AUTH, account: AUTH, verification: AUTH,
});

/** Whether `verb` is legal on `table`. Disabled verbs are shown with a reason (DESIGN §6.1), never hidden. */
export function allows(table: TableName, verb: Verb): boolean {
  return VERBS_BY_CLASS[MUTATION_CLASSES[table].class].includes(verb);
}
