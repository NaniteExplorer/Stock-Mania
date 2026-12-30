import { AccountClosure, AccountDetailsUpdate, AccountHistoryPurge, BulkAccountClosure, EmptyAccountRemoval } from "@/app/account-lifecycle.usecases";
import { AccountClosurePolicy, OpeningBalanceDatePolicy } from "@/domain/account-closure";
import { AccountFreshnessPolicy } from "@/domain/account-reset";
import { CoverageMonthClassifier } from "@/domain/banking";
import { DrizzleAccountLifecycleStore } from "./account-lifecycle-store";
import { LinkWalletDepositPayments, ListDepositSplits, ListDepositWalletStatus, SetDepositSplit } from "@/app/deposit-wallet-bridge.usecases";
import { GadgetCommands, GadgetsQuery } from "@/app/gadgets.usecases";
import { DrizzleGadgetRepository, DrizzleGadgetWriter } from "./gadgets-store";
import { LentMoneyQuery } from "@/app/lent-money.usecases";
import { DrizzleDepositWalletBridgeStore } from "@/infra/deposit-wallet-bridge-store";
import "server-only";

import { cache } from "react";
import { SystemClock, UserId } from "@/core/kernel";
import { AccountCode, AccountId, AccountType, SystemAccountCodes } from "@/domain/accounts";
import { NpsTrustNavSource } from "./nps-nav-source";
import {
  ConnectWallet,
  DisconnectWallet,
  SetWalletInterval,
  SetWalletMapping,
  SetWalletMappings,
  SyncDueWalletUsers,
  SyncWallet,
  ReadWalletSyncStatus, ViewWalletSettings,
  type WalletSyncDeps,
} from "@/app/wallet-sync.usecases";
import { DrizzleWalletLinkStore, PersonalTokenProvider, SecretBoxWalletTokens } from "@/infra/wallet/wallet-link-store";
import { HttpWalletApi } from "@/infra/wallet/wallet-client";
import { walletSource } from "@/infra/statement-readers/wallet-source";
import { Currency } from "@/core/money";
import { CalendarDate } from "@/core/time";
import { config } from "@/core/config";
import type { IdentifierType, PricedAssetClass, QuoteType } from "@/domain/pricing";
import { db, type Database } from "@/infra/db/client";
import {
  DrizzleAccountRepository,
  DrizzleAccountMovementQuery,
  DrizzleBalanceQuery,
  DrizzleBudgetRepository,
  DrizzleCardTermsRepository,
  DrizzleCategoryRuleRepository,
  DrizzleDepositRepository,
  DrizzleDepositEventRepository,
  DrizzleImportRepository,
  DrizzleInstrumentRepository,
  DrizzleInstrumentCatalogRepository,
  DrizzleInvestmentActivityQuery,
  DrizzleLotRepository,
  DrizzleCorporateActionRepository,
  DrizzleBarRepository,
  DrizzleGoldLeaseRepository,
  DrizzleInstitutionRepository,
  DrizzleFxRateRepository,
  DrizzleQuoteRepository,
  DrizzleSelfPayeeQuery,
  DrizzleTaxSettingsRepository,
  DrizzleTransactionRepository,
} from "@/infra/repositories";
import { OpenAccount, RecordTransaction, ReverseTransaction, SeedChartOfAccounts } from "@/app/ledger.usecases";
import { CreateCommitment, CreateIncomeStream, CreateInsurancePolicy, DeleteInsurancePolicy, LinkInsurancePremiums, UpdateInsurancePolicy } from "@/app/manual-finance.usecases";
import { DrizzleCommitmentRepository, DrizzleIncomeRepository, DrizzleInsuranceRepository } from "@/infra/manual-finance";
import { DrizzleWalletTrackedRecords } from "@/infra/wallet/tracked-records";
import { DrizzleTransitLedgerQuery } from "@/infra/wallet/transit-ledger-query";
import { ResolveTransitTransfers } from "@/app/transit-resolution.usecases";
import { DrizzleCommitmentWriter, DrizzleIncomeWriter, DrizzleInsurancePremiumLinkWriter, DrizzleInsuranceWriter } from "@/infra/manual-finance-writes";
import { newRequestContext } from "@/infra/unit-of-work";
import { DrizzleHorizonReader, DrizzleHorizonStateReader, DrizzleHorizonWriter, DrizzleScheduleReader, DrizzleScheduleWriter } from "@/infra/investment-plans";
import { ActOnSchedule, AutoPostDueInstalments, ConfirmInstalment, CreateSchedule, PreviewHorizonReallocation, SetHorizon, ViewSchedules, ViewWorth, WorthHistory } from "@/app/investment-plans.usecases";
import { LoadProjectionAssumptions, SaveProjectionAssumptions, SetDateOfBirth } from "@/app/projection.usecases";
import { DrizzleOwnerProfileStore, DrizzleProjectionAssumptionStore } from "@/infra/projection-store";
import { GetNpsProjections, SetNpsPlan, npsPositionsFrom } from "@/app/nps-projection.usecases";
import { DrizzleNpsPlanStore } from "@/infra/nps-plan-store";
import { AcquisitionCandidates, AssetAcquisitionFor, LinkAssetAcquisition, RestoreAssetAcquisition, UnlinkAssetAcquisition } from "@/app/asset-acquisition.usecases";
import { DrizzleAssetAcquisitionRepository, DrizzleAssetAcquisitionWriter } from "@/infra/asset-acquisition-store";
import { AssertPhysicalValuation, CreatePhysicalAsset, ListPhysicalAssets, RemovePhysicalAsset, ReplacePhysicalModel } from "@/app/physical-asset.usecases";
import { DrizzlePhysicalAssetRepository, DrizzlePhysicalAssetWriter } from "@/infra/physical-asset-store";
import { StandingMeasurements, standingSourcesFrom } from "@/app/standing.usecases";
import { RecordDailyStandingTier, RecordStandingTier } from "@/app/standing-tier.usecases";
import { RunDailyStandingSnapshots } from "@/app/daily-standing.usecases";
import { DrizzleStandingSnapshotOwners } from "./standing-snapshot-users";
import { DrizzleTierHistoryReader, DrizzleTierHistoryWriter } from "@/infra/tier-history-store";
import { LoadCpiSeries, RecordCpiPoint, RemoveCpiPoint } from "@/app/cpi-series.usecases";
import { LoadRebalancingBand, LoadTargetAllocation, RecordRebalancingBand, RecordTargetAllocation, RemoveRebalancingBand, RemoveTargetAllocation } from "@/app/target-allocation.usecases";
import { LoadCardMinimumDues, RecordCardMinimumDue, RemoveCardMinimumDue } from "@/app/card-minimum-due.usecases";
import { DrizzleCardMinimumDueReader, DrizzleCardMinimumDueWriter } from "@/infra/card-minimum-due-store";
import { LinkCardProduct, LogBenefitUse, ViewCardBenefits } from "@/app/card-benefits.usecases";
import { DrizzleCardBenefitReader, DrizzleCardBenefitWriter } from "@/infra/card-benefit-store";
import {
  AcceptLifecycleBackfill,
  EditCardLifecycleEvent,
  ExportCardLifecycle,
  ProposeLifecycleBackfill,
  RecordCardLifecycleEvent,
  RemoveCardLifecycleEvent,
  RestoreCardLifecycleEvent,
  UndoLifecycleBatch,
  ViewAccessTierHistory,
} from "@/app/access-tier-history.usecases";
import { DrizzleCardLifecycleReader, DrizzleCardLifecycleWriter } from "@/infra/db/card-lifecycle.repo";
import { catalogAt, catalogChoices, findCatalogCard, suggestCatalogCardFor } from "@/infra/card-catalog";
import { ClearAccountImports, DeleteAccount, PreviewAccountReset } from "@/app/account-reset.usecases";
import { DrizzleAccountResetStore } from "@/infra/account-reset-store";
import { DrizzleAccountAnalyticsQuery } from "@/infra/account-analytics";
import { AccountDetailInsights } from "@/app/account-detail-insights.usecases";
import { AccountLedgerFilter } from "@/domain/account-ledger-filter";
import { ChangeCareerRecordState, GetCareerTimeline, SaveEmployment, SaveRevision } from "@/app/compensation.usecases";
import { DrizzleCompensationRepository, DrizzleCompensationWriter } from "@/infra/compensation-store";
import { MoneyFlowQuery } from "@/app/money-flow.usecases";
import { DrizzleMoneyFlowLedgerReader } from "@/infra/money-flow-store";
import { CreateJournalEntry, JournalOverviewQuery, RemoveJournalEntry, RestoreJournalEntry, UpdateJournalEntry } from "@/app/money-journal.usecases";
import { DrizzleMoneyJournalRepository, DrizzleMoneyJournalWriter } from "@/infra/money-journal-store";
import { BeneficiarySuggestionsQuery, SalaryCyclesQuery, familyRegisterReaderFrom } from "@/app/money-journal.usecases";
import { DrizzleCycleNetWorthReader, DrizzleNormalSpendLedgerReader } from "@/infra/money-journal-readers";
import { DrizzleFamilyHeldRepository, DrizzleFamilyHeldWriter } from "@/infra/family-held-store";
import { FamilyHeldService } from "@/app/family-held.usecases";
import { DrizzleCreditHealthReader, DrizzleCreditHealthWriter } from "@/infra/credit-health-store";
import { DrizzleRebalancingBandReader, DrizzleRebalancingBandWriter, DrizzleTargetAllocationReader, DrizzleTargetAllocationWriter } from "@/infra/target-allocation-store";
import { DrizzleCpiSeriesReader, DrizzleCpiSeriesWriter } from "@/infra/cpi-series-store";
import {
  AccountCoverageGaps,
  CheckAccountHealth,
  RecomputeBalanceAdjustments,
  RemoveExtraCopy,
  AddRowFromStatement,
  SetBalanceAdjustment,
  RemoveBalanceAdjustment,
  UndoMismatchFix,
  AccrueCardCharges,
  ConfirmUnmatchedRows,
  ListCards,
  OpenCreditCard,
  PayCard,
  UpdateCardTerms,
  ViewCard,
  ListCashPositions,
  OpenCashAccount,
  PlanBudgets,
  PostAllRows,
  PostImportBatch,
  PostPullSource,
  ReconcileAccount,
  RecordAccountTransfer,
  RecordReceipt,
  RecordSpend,
  ReviewImportRow,
  SeedCategoryRules,
  SmartReviewImport,
  StageStatementImport,
  UndoImport,
  ReconcileBatch,
  FindBatchOverlap,
} from "@/app/banking.usecases";
import {
  BookAccruedInterest,
  CloseDepositEarly,
  ClosePpfEarly,
  ComparePayoff,
  MarkDepositMatured,
  MarkRdInstalmentMissed,
  PayRdInstalments,
  RemoveRdInstalmentRecord,
  EditDeposit,
  PayRdInstalment,
  RenewDeposit,
  ListDeposits,
  ListLoans,
  OpenDeposit,
  OpenLoan,
  RecordLoanInstalment,
  RecordPrepayment,
  RecordSchemeContribution,
  RecordSchemeContributions,
  RecordSchemeInterest,
  DeleteSchemeContribution,
  SkipSchemeSip,
  ConfigureSchemeSip,
  ListSchemeContributions,
  SetNpsUnits,
  SetNpsFundManager,
  ListNpsFundManagers,
  SetSchemeRate,
  ListSchemeRateRows,
  SetAccountSchemeRate,
  ListOfficialRates,
  AddOfficialRate,
  RemoveOfficialRate,
  ValueNps,
} from "@/app/lending.usecases";
import { CorrectTrade, VoidTrade, type CorrectionTransaction } from "@/app/trade-corrections.usecases";
import { RealisedGainsHistory } from "@/app/realised-history.usecases";
import { GoldHoldingAnalytics } from "@/app/gold-analytics.usecases";
import { ViewInvestmentReturns } from "@/app/investment-returns.usecases";
import { ActiveXirrFlowBuilder, BracketedXirrCalculator, PastHoldingSummariser, ReturnAttributionAggregator } from "@/domain/investment-returns";
import { DrizzleInvestmentIncomeReader } from "@/infra/investment-income-reader";
import { DrizzleLifetimeLotCostReader } from "@/infra/lifetime-lot-cost-reader";
import { GoldBenchmarkReplay } from "@/app/gold-benchmark.usecases";
import {
  CloseInstrument,
  DeleteInstrument,
  UpdateInstrument,
} from "@/app/instrument-admin.usecases";
import {
  ArchiveInstitution,
  DeleteInstitution,
  ListInstitutions,
  RegisterInstitution,
  UpdateInstitution,
} from "@/app/institutions.usecases";
import { InstitutionKind } from "@/domain/institutions";
import { FINANCIAL_PROVIDERS, type ProviderKind } from "@/ui/providers";
import {
  AddInstrument,
  ApplyCorporateAction,
  CompareDisposalMethods,
  InvestmentWorkspace,
  PortfolioReturns,
  RealisedGains,
  RecordBuy,
  RecordOpeningPosition,
  RecordSell,
  ValuePortfolio,
  type TradeTransaction,
} from "@/app/investing.usecases";
import {
  BuildStatements,
  NetWorthSeries,
  PersonalReport,
  SuggestHarvest,
  TaxReport,
} from "@/app/reports.usecases";
import {
  AccrueLeaseInterest,
  ActiveLeasedGrams,
  ListGoldLeases,
  OpenGoldLease,
  SettleGoldLease,
  UpdateGoldLease,
  DeleteGoldLease,
} from "@/app/leasing.usecases";
import { FxBook, PriceBook } from "@/domain/pricing";
import { BackfillInstrumentHistory, IngestInstrumentBars, RefreshPrices } from "@/app/pricing.usecases";
import {
  EngineFxProvider,
  EngineHistoryFeed,
  YahooQuoteKeyProber,
  buildMarketDataEngine,
} from "@/infra/market-data";
import {
  FetchHttpClient,
  ProviderBenchmarkFeed,
  shippedFxProviders,
  shippedQuoteProviders,
  systemRuntime,
} from "@/infra/providers";
import { getCurrentSession } from "@/infra/auth/session";
import { DrizzleActivityLog } from "@/infra/activity-log";
import { ListActivity, activityRedoCursors } from "@/app/activity.usecases";
import {
  LinkPortfolioInstrumentCatalog,
  RefreshInstrumentCatalog,
  SearchInstrumentCatalog,
} from "@/app/instrument-catalog.usecases";
import { ViewLiveDataCenter } from "@/app/live-data.usecases";
import { ViewSourceHealth } from "@/app/source-health.usecases";
import { FetchAttemptWriter, processFetchAttempts, withFetchRecording } from "@/infra/market-data/fetch-attempts";
import { ViewInvestmentAnalysis, ViewInvestmentTracker } from "@/app/investment-analysis.usecases";
import {
  AmfiMutualFundMaster,
  InstrumentQuoteKeyReconciler,
  MoneycontrolScIdHarvester,
  SecCompanyTickerMaster,
  UpstoxBsePublicInstrumentMaster,
  UpstoxPublicInstrumentMaster,
  ZerodhaInstrumentCsvMapping,
} from "@/infra/instrument-catalog";

/*
 * One NPS Trust NAV reader per server process, so its six-hour cache outlives a
 * request (`src/infra/nps-nav-source.ts`).
 */
let npsNavSource: NpsTrustNavSource | null = null;
const npsNavs = () => (npsNavSource ??= new NpsTrustNavSource(new FetchHttpClient()));

/**
 * How an instrument's own identifier vocabulary maps to a provider's.
 *
 * A `MarketInstrument` says `SYMBOL` and `SLUG`; the price ladder says `TICKER`,
 * `METAL` and `COIN`. Neither vocabulary is wrong for its side, so the translation
 * lives at the boundary rather than one side adopting the other's words.
 */
const IDENTIFIER_TYPES: Readonly<Record<string, IdentifierType>> = {
  SYMBOL: "TICKER",
  ISIN: "ISIN",
  SCHEME_CODE: "SCHEME_CODE",
  SLUG: "METAL",
};

/**
 * The composition root.
 *
 * Somebody has to know both the repositories and the use cases, and it cannot be
 * `src/app/`: a use case may not import infra, which `tests/layout.spec.ts`
 * enforces. So the wiring lives here, on the infra side of that arrow, and a
 * route imports this instead of constructing eight repositories itself.
 *
 * Built per request and memoised with React's `cache`, so a page and the server
 * actions it renders share one set of objects. There is no state to share — the
 * repositories hold only the `db` handle — but constructing them once keeps the
 * request cheap and makes it obvious where they come from.
 */
export const services = cache(() => {
  const clock = new SystemClock();

  const accounts = new DrizzleAccountRepository(db);
  const income = new DrizzleIncomeRepository(db);
  const insurance = new DrizzleInsuranceRepository(db);
  const commitments = new DrizzleCommitmentRepository(db);
  // Read-only: the previous tier for /standing hysteresis. Writes go through `standing.recordTier`.
  const tierHistory = new DrizzleTierHistoryReader(db);
  const assetAcquisitions = new DrizzleAssetAcquisitionRepository(db);
  const journal = new DrizzleTransactionRepository(db);
  const imports = new DrizzleImportRepository(db);
  const rules = new DrizzleCategoryRuleRepository(db);
  const selfPayees = new DrizzleSelfPayeeQuery(db);
  const budgets = new DrizzleBudgetRepository(db);
  const cardTerms = new DrizzleCardTermsRepository(db);
  const lending = new DrizzleDepositRepository(db);
  const depositEvents = new DrizzleDepositEventRepository(db);
  const instruments = new DrizzleInstrumentRepository(db);
  const lots = new DrizzleLotRepository(db);
  // A read model, not a repository: it only ever answers the holding screen.
  const investmentActivity = new DrizzleInvestmentActivityQuery(db);
  const quotes = new DrizzleQuoteRepository(db);
  const bars = new DrizzleBarRepository(db);
  const leases = new DrizzleGoldLeaseRepository(db);
  const platforms = new DrizzleInstitutionRepository(db);
  const taxSettings = new DrizzleTaxSettingsRepository(db);
  const fxRates = new DrizzleFxRateRepository(db);
  const instrumentCatalog = new DrizzleInstrumentCatalogRepository(db);
  // Read-only, owner-scoped view of `audit_events` for the Activity screen (2.7.b).
  const activityLog = new DrizzleActivityLog(db);

  /*
   * The price ladder, adapted to the one method an instrument needs.
   *
   * `PriceBook` takes an `InstrumentRef` with a provider-facing identifier type
   * (`TICKER`, `SCHEME_CODE`, `METAL`, …) while `MarketInstrument.quoteKey()`
   * speaks in its own terms (`SYMBOL`, `SLUG`). The mapping lives here, at the
   * boundary, so neither side has to know the other's vocabulary.
   */
  const http = new FetchHttpClient();
  const providerRuntime = systemRuntime(http);
  // 6.4: every provider call is timed and recorded for source health; recording never fails a fetch.
  const fetchAttempts = new FetchAttemptWriter(processFetchAttempts, () => clock.now());
  const marketDataConfig = config.marketData();
  const zerodhaAuthorization = marketDataConfig.zerodhaApiKey && marketDataConfig.zerodhaAccessToken
    ? `token ${marketDataConfig.zerodhaApiKey}:${marketDataConfig.zerodhaAccessToken}`
    : undefined;
  const priceBook = new PriceBook(
    shippedQuoteProviders(providerRuntime, new Map(), undefined, {
      finnhubToken: marketDataConfig.finnhubToken,
      zerodhaAuthorization,
      // D-4: a paid feed is opt-in, not "we happen to have a key".
      allowPaidQuoteProviders: marketDataConfig.allowPaidQuoteProviders,
    }).map((provider) => fetchAttempts.wrap(provider)),
    quotes,
  );

  /*
   * The market-data engine.
   *
   * Built once per request beside the price ladder, not instead of it: the ladder
   * still answers "what is this holding worth", and the engine answers the three
   * questions it never could — a full daily series for a chart, an FX rate that
   * says which date and which *kind* of rate it is, and whether a quote key
   * resolves at all.
   */
  const marketData = withFetchRecording(buildMarketDataEngine(providerRuntime), fetchAttempts);

  /*
   * Frankfurter first, then Exchangerate.dev and currency-api through the engine's
   * own chain, and `EcbFxProvider` last (D-5). The ECB file is ninety days and
   * EUR-only, which cannot value a 2019 purchase; it is kept as the final line
   * because it is the same *kind* of number as Frankfurter's, so falling back to
   * it never violates the no-mixed-rate-kinds rule.
   */
  const fxBook = new FxBook(
    shippedFxProviders(providerRuntime, [
      new EngineFxProvider(marketData.chain, marketData.registry, () => clock.now().getTime()),
    ]).map((provider) => fetchAttempts.wrap(provider)),
    fxRates,
    clock,
  );
  const balances = new DrizzleBalanceQuery(db, Currency.reporting, fxBook);
  const prices = {
    async priceOn(
      ref: {
        instrumentId: string;
        symbol: string;
        assetClass: PricedAssetClass;
        currency: Currency;
        identifierType: string;
        exchange?: string | null;
      },
      asOf: CalendarDate,
      quoteType?: QuoteType,
    ) {
      const resolution = await priceBook.priceOn(
        {
          instrumentId: ref.instrumentId,
          symbol: ref.symbol,
          assetClass: ref.assetClass,
          currency: ref.currency,
          identifierType: IDENTIFIER_TYPES[ref.identifierType] ?? "TICKER",
          exchange: ref.exchange ?? null,
        },
        asOf,
        quoteType,
      );
      return {
        price: resolution.price,
        pricedOn: resolution.pricedOn,
        isStale: resolution.isStale,
        rung: resolution.rung,
      };
    },
  };

  const record = new RecordTransaction(accounts, journal);
  const openAccount = new OpenAccount(accounts, journal, clock);
  const reverseTransaction = new ReverseTransaction(journal, clock);

  /*
   * Named rather than inlined because three things now share them: the investing
   * namespace, `CorrectTrade` (which composes the record use cases rather than
   * reimplementing them), and `VoidTrade` (which composes the reversal). Two
   * `RecordSell` instances would be two default lot-selection methods waiting to
   * diverge.
   */
  /*
   * F3/F2: trade writes run in one DB transaction. Repositories are rebuilt on the
   * transaction executor; their own inner `transaction()` calls become savepoints.
   */
  const tradeTransaction: TradeTransaction = (work) =>
    db.transaction((tx) => {
      const scoped = tx as unknown as Database;
      return work({ journal: new DrizzleTransactionRepository(scoped), lots: new DrizzleLotRepository(scoped), accounts: new DrizzleAccountRepository(scoped) });
    });
  // F26 (0050): a foreign lot's trade-date INR cost is stamped through the same FX book reports use.
  const recordBuy = new RecordBuy(accounts, instruments, journal, lots, { clock, transaction: tradeTransaction, fx: fxBook });
  const recordOpeningPosition = new RecordOpeningPosition(accounts, instruments, journal, lots, { clock, transaction: tradeTransaction });
  /* F36 / P10-4 (Batch J2): holding accounts that a schedule must not post cash into. */
  const scheduleHoldings = {
    holdingAccountIds: async (userId: UserId) =>
      new Set((await instruments.list(userId, { includeClosed: true })).map((i) => i.assetAccountId.value)) as ReadonlySet<string>,
  };
  const recordSell = new RecordSell(accounts, instruments, journal, lots, "FIFO", {
    clock,
    transaction: tradeTransaction,
    // F35: a sale may not take grams that are on an active lease.
    leasedGrams: new ActiveLeasedGrams(leases),
  });
  const correctionTransaction: CorrectionTransaction = (work) =>
    db.transaction((tx) => {
      const scoped = tx as unknown as Database;
      const txJournal = new DrizzleTransactionRepository(scoped);
      const txLots = new DrizzleLotRepository(scoped);
      const txAccounts = new DrizzleAccountRepository(scoped);
      const txInstruments = new DrizzleInstrumentRepository(scoped);
      const inTx = { clock, transaction: ((inner) => inner({ journal: txJournal, lots: txLots, accounts: txAccounts })) as TradeTransaction };
      return work({
        voidTrade: new VoidTrade(
          txJournal,
          txLots,
          (userId: UserId) => new DrizzleCorporateActionRepository(scoped, userId),
          new ReverseTransaction(txJournal, clock),
        ),
        recordBuy: new RecordBuy(txAccounts, txInstruments, txJournal, txLots, inTx),
        recordSell: new RecordSell(txAccounts, txInstruments, txJournal, txLots, "FIFO", inTx),
      });
    });
  const valuePortfolio = new ValuePortfolio(instruments, lots, prices, fxBook);
  /** The shared worth measure (worth-basis-consistency.md): Worth, Dashboard and readiness all read it. */
  const viewWorth = new ViewWorth(balances, valuePortfolio, new DrizzleHorizonReader(db), instruments);
  const portfolioReturns = new PortfolioReturns(accounts, instruments, journal, valuePortfolio);
  /** investments-v3 Phase 1: returns kept apart from worth (D1). Read-only. */
  const investmentReturns = new ViewInvestmentReturns(
    valuePortfolio,
    portfolioReturns,
    new DrizzleInvestmentIncomeReader(db),
    new DrizzleLifetimeLotCostReader(db),
    platforms,
    instruments,
    lots,
    new ReturnAttributionAggregator(),
    new ActiveXirrFlowBuilder(),
    new PastHoldingSummariser(),
    new BracketedXirrCalculator(),
  );
  const entitledQuoteProviders = [
    ...(zerodhaAuthorization && marketDataConfig.allowPaidQuoteProviders ? ["zerodha"] : []),
    ...(marketDataConfig.finnhubToken ? ["finnhub"] : []),
  ];
  const voidTrade = new VoidTrade(
    journal,
    lots,
    (userId: UserId) => new DrizzleCorporateActionRepository(db, userId),
    reverseTransaction,
  );
  const transfer = new RecordAccountTransfer(accounts, record);
  const movements = new DrizzleAccountMovementQuery(db);
  const recomputeAdjustments = new RecomputeBalanceAdjustments(accounts, imports, movements, journal, clock);
  const accountResetStore = new DrizzleAccountResetStore(db, clock);
  const lifecycleStore = new DrizzleAccountLifecycleStore(db, clock);
  const closurePolicy = new AccountClosurePolicy();
  const istToday = () => CalendarDate.parse(clock.today());
  const clearAccountImports = new ClearAccountImports(accounts, accountResetStore, new UndoImport(imports, journal, clock), recomputeAdjustments);
  const zerodhaCatalog = zerodhaAuthorization
    ? new ZerodhaInstrumentCsvMapping(http, () => clock.now(), {
        authorization: zerodhaAuthorization,
      })
    : null;

  /*
   * Wallet sync (wallet-sync.md). No posting path of its own: the Wallet source
   * feeds `PostPullSource`, which stages and posts through the same use cases
   * an uploaded statement uses.
   */
  const walletStore = new DrizzleWalletLinkStore(db);
  const personalToken = new PersonalTokenProvider(walletStore, new SecretBoxWalletTokens(config.auth().secret));
  const depositWalletBridge = new LinkWalletDepositPayments(
    accounts,
    lending,
    lending,
    depositEvents,
    new DrizzleDepositWalletBridgeStore(db),
    new RecordSchemeContributions(accounts, lending, lending, journal, record, clock),
    new DeleteSchemeContribution(accounts, lending, lending, journal, record, clock),
    clock,
  );
  const resolveTransitTransfers = new ResolveTransitTransfers(new DrizzleTransitLedgerQuery(db), accounts, journal, clock);
  const walletDeps: WalletSyncDeps = {
    afterPost: async (userId) => {
      const linked = await depositWalletBridge.execute({ userId });
      const bridged = linked.ok ? { linked: linked.value.linked, problems: linked.value.problems } : { linked: 0, problems: [linked.error.message] };
      // Transit legs pair themselves after every sync (amendment 2026-12-29); Kosh ledger only, never a Wallet write.
      let transitProblems: readonly string[] = [];
      try {
        const resolved = await resolveTransitTransfers.execute({ userId, mode: "apply" });
        transitProblems = resolved.ok ? resolved.value.problems : [resolved.error.message];
      } catch {
        transitProblems = ["Transfers in transit could not be paired; they will be tried again on the next sync."];
      }
      return { linked: bridged.linked, problems: [...bridged.problems, ...transitProblems] };
    },
    store: walletStore,
    // Only personal tokens exist today; an OAuth provider slots in here by kind.
    credentials: () => personalToken,
    personalToken,
    api: (tokens) => new HttpWalletApi(tokens),
    source: walletSource,
    tracked: new DrizzleWalletTrackedRecords(db),
    entries: journal,
    pipeline: new PostPullSource(
      journal,
      new StageStatementImport(accounts, journal, imports, rules, selfPayees, undefined, undefined, balances),
      new PostAllRows(
        imports,
        accounts,
        new SeedChartOfAccounts(accounts),
        new SmartReviewImport(imports, accounts, rules, selfPayees),
        new PostImportBatch(imports, accounts, record, clock, balances),
      ),
      clock,
    ),
    ledger: {
      openingAccountId: async (userId) => {
        await new SeedChartOfAccounts(accounts).execute({ userId });
        const found = await accounts.findByCode(userId, AccountCode.parse(SystemAccountCodes.openingBalances));
        return found?.id.value ?? null;
      },
      mappableAccounts: async (userId) => {
        const open = (await accounts.list(userId, { includeClosed: false }))
          .filter((account) => account.acceptsPostings && (account.type === AccountType.ASSET || account.type === AccountType.LIABILITY))
          .filter((account) => !Object.values(SystemAccountCodes).includes(account.code.toString() as never));
        const [cardTermsById, loans] = await Promise.all([
          cardTerms.findManyFor(userId, open.map((account) => account.id)),
          lending.loadLoans(userId, open),
        ]);
        const withTerms = new Set([...cardTermsById.keys(), ...loans.map((loan) => loan.account.id.value)]);
        return open.map((account) => ({
          id: account.id.value,
          name: account.displayName,
          kind: account.subtype ?? account.type.name,
          currency: account.currency.code,
          liability: account.type === AccountType.LIABILITY,
          hasTerms: withTerms.has(account.id.value),
        }));
      },
      balanceMinor: async (userId, accountId) =>
        (await balances.balanceOf(userId, AccountId.from(accountId), CalendarDate.parse(clock.today()))).minor,
      // Wallet category targets (earned-income-and-wallet-reclassification.md).
      accountIdsByCode: async (userId) =>
        new Map(
          (await accounts.list(userId, { includeClosed: false }))
            .filter((account) => account.acceptsPostings)
            .map((account) => [account.code.toString(), account.id.value] as const),
        ),
    },
    clock,
  };
  const walletSync = new SyncWallet(walletDeps);

  return {
    clock,
    repositories: { accounts, journal, balances, imports, rules, selfPayees, budgets, cardTerms, lending, instruments, instrumentCatalog, investmentActivity, lots, quotes, bars, taxSettings, leases, platforms, income, insurance, commitments, activityLog, tierHistory, assetAcquisitions },
    /** Resolve the owner from the session, never from action/form input. */
    /** Projection assumptions and the date of birth; the owner comes from the session. */
    projection: async () => {
      const userId = await currentUserId();
      const store = new DrizzleProjectionAssumptionStore(db);
      const profiles = new DrizzleOwnerProfileStore(db);
      return {
        userId,
        load: new LoadProjectionAssumptions(store, profiles, clock),
        save: new SaveProjectionAssumptions(store, profiles, clock),
        setDateOfBirth: new SetDateOfBirth(profiles, clock),
      };
    },
    /** Worth by horizon and contribution schedules (investments redesign, step 7). */
    plans: {
      worth: viewWorth,
      previewReallocation: new PreviewHorizonReallocation(viewWorth, new DrizzleHorizonStateReader(db)),
      worthHistory: new WorthHistory(viewWorth),
      schedules: new ViewSchedules(new DrizzleScheduleReader(db)),
      /** Daily job (`/api/cron/schedule-instalments`): posts due auto-confirm instalments. */
      autoPost: new AutoPostDueInstalments(
        new DrizzleStandingSnapshotOwners(db),
        new DrizzleScheduleReader(db),
        (userId) => new DrizzleScheduleWriter(db, newRequestContext(userId.value, clock)),
        record,
        clock,
        scheduleHoldings,
      ),
      writes: async () => {
        const userId = await currentUserId();
        const context = newRequestContext(userId.value, clock);
        const schedules = new DrizzleScheduleWriter(db, context);
        return {
          userId,
          setHorizon: new SetHorizon(new DrizzleHorizonWriter(db, context), new PreviewHorizonReallocation(viewWorth, new DrizzleHorizonStateReader(db))),
          createSchedule: new CreateSchedule(schedules),
          actOnSchedule: new ActOnSchedule(schedules),
          confirmInstalment: new ConfirmInstalment(new DrizzleScheduleReader(db), schedules, record, recordBuy, scheduleHoldings),
        };
      },
    },
    /** Physical assets (1.4): reads, and audited writes bound to the session owner. */
    physicalAssets: {
      list: new ListPhysicalAssets(new DrizzlePhysicalAssetRepository(db)),
      writes: async () => {
        const userId = await currentUserId();
        const writer = new DrizzlePhysicalAssetWriter(db, newRequestContext(userId.value, clock));
        return {
          userId,
          create: new CreatePhysicalAsset(openAccount, writer),
          assertValuation: new AssertPhysicalValuation(writer),
          replaceModel: new ReplacePhysicalModel(writer),
          remove: new RemovePhysicalAsset(writer),
        };
      },
    },
    /** Expense-to-asset-acquisition links (1.8); the owner comes from the session. */
    assetAcquisitions: async () => {
      const userId = await currentUserId();
      const writer = new DrizzleAssetAcquisitionWriter(db, newRequestContext(userId.value, clock));
      return {
        userId,
        link: new LinkAssetAcquisition(writer),
        unlink: new UnlinkAssetAcquisition(writer),
        restore: new RestoreAssetAcquisition(writer),
        forAsset: new AssetAcquisitionFor(assetAcquisitions),
        candidates: new AcquisitionCandidates(assetAcquisitions),
      };
    },
    /**
     * Tier history writes. Server-action-free: the caller names the owner, so a
     * system caller (the cron route's per-user loop) can record without a session.
     * Daily scheduled recording is separate from explicit repair/upsert recording.
     */
    standing: {
      runDaily: new RunDailyStandingSnapshots(
        new DrizzleStandingSnapshotOwners(db),
        (userId) => new RecordDailyStandingTier(
          new StandingMeasurements(standingSourcesFrom({ accounts, balances, cardTerms, lending, insurance, commitments, tierHistory, worth: viewWorth })),
          new DrizzleTierHistoryWriter(db, newRequestContext(userId.value, clock)),
          tierHistory,
        ),
        clock,
      ),
      recordTier: (userId: UserId) =>
        new RecordStandingTier(
          new StandingMeasurements(standingSourcesFrom({ accounts, balances, cardTerms, lending, insurance, commitments, tierHistory, worth: viewWorth })),
          new DrizzleTierHistoryWriter(db, newRequestContext(userId.value, clock)),
        ),
    },
    /**
     * Owner-entered CPI Urban (net-worth-age-chart.md § "CPI series"). `load` takes
     * the owner id (the dashboard loader already has it); writes resolve the owner
     * from the session. Entry screen: `/settings/cpi`.
     */
    cpiSeries: {
      load: new LoadCpiSeries(new DrizzleCpiSeriesReader(db)),
      writes: async () => {
        const userId = await currentUserId();
        const writer = new DrizzleCpiSeriesWriter(db, newRequestContext(userId.value, clock));
        return { userId, record: new RecordCpiPoint(writer), remove: new RemoveCpiPoint(writer) };
      },
    },
    /**
     * The owner's stored target allocation (financial-health-scoring.md § 3.6
     * persistence). Replaced as a whole; read by the signals board.
     */
    targetAllocation: {
      load: new LoadTargetAllocation(new DrizzleTargetAllocationReader(db)),
      writes: async () => {
        const userId = await currentUserId();
        const writer = new DrizzleTargetAllocationWriter(db, newRequestContext(userId.value, clock));
        return { userId, record: new RecordTargetAllocation(writer), remove: new RemoveTargetAllocation(writer) };
      },
    },
    /** Career compensation reference record (CC-4; never in net worth). Screen: `/earnings/career`. */
    compensation: {
      timeline: new GetCareerTimeline(new DrizzleCompensationRepository(db)),
      writes: async () => {
        const userId = await currentUserId();
        const writer = new DrizzleCompensationWriter(db, newRequestContext(userId.value, clock));
        return { userId, saveEmployment: new SaveEmployment(writer), saveRevision: new SaveRevision(writer), changeState: new ChangeCareerRecordState(writer) };
      },
    },
    /** Lifetime money journal reference record (D-MJ1; never in net worth). Screen: `/earnings/journal`. */
    /** Family register (family-held-assets-feasibility.md; class B, never in net worth). Screen: `/family`. */
    familyHeld: new FamilyHeldService(new DrizzleFamilyHeldRepository(db), accounts, journal, clock, (userId) => new DrizzleFamilyHeldWriter(db, newRequestContext(userId.value, clock))),
    /** Gadget register (lent-money-and-gadgets.md, 0054): an island; touches no ledger, Wallet or net-worth code. */
    gadgets: {
      query: new GadgetsQuery(new DrizzleGadgetRepository(db)),
      writes: async () => {
        const userId = await currentUserId();
        return { userId, commands: new GadgetCommands(new DrizzleGadgetWriter(db, newRequestContext(userId.value, clock))) };
      },
    },
    moneyJournal: {
      overview: new JournalOverviewQuery(new DrizzleMoneyJournalRepository(db)),
      /** Salary-to-salary cycles (P12): journal + book net worth (`balances.totals`) + family register, all read-only. */
      cycles: new SalaryCyclesQuery(new DrizzleMoneyJournalRepository(db), new DrizzleCycleNetWorthReader(db, balances), familyRegisterReaderFrom((userId) => new DrizzleFamilyHeldRepository(db).list(userId)), new DrizzleNormalSpendLedgerReader(db)),
      /** Lent money (lent-money-and-gadgets.md D-LG1): journal `lent` rows only. */
      lent: new LentMoneyQuery(new DrizzleMoneyJournalRepository(db)),
      beneficiaries: new BeneficiarySuggestionsQuery(new DrizzleMoneyJournalRepository(db), familyRegisterReaderFrom((userId) => new DrizzleFamilyHeldRepository(db).list(userId))),
      /** "Where it went" (earnings-money-flow.md D-MF2): read-only, Earnings Overview only. */
      flow: new MoneyFlowQuery(new DrizzleMoneyJournalRepository(db), new DrizzleMoneyFlowLedgerReader(db), insurance),
      writes: async () => {
        const userId = await currentUserId();
        const writer = new DrizzleMoneyJournalWriter(db, newRequestContext(userId.value, clock));
        return { userId, create: new CreateJournalEntry(writer), update: new UpdateJournalEntry(writer), remove: new RemoveJournalEntry(writer), restore: new RestoreJournalEntry(writer) };
      },
    },
    /**
     * Lifetime access-tier history (access-tier-history.md step 4; display-only, never
     * feeds Health). `view` takes the owner id; writes resolve the owner from the session.
     */
    accessTierHistory: {
      view: new ViewAccessTierHistory(new DrizzleCardLifecycleReader(db), catalogAt),
      proposeBackfill: new ProposeLifecycleBackfill(new DrizzleCardLifecycleReader(db)),
      export: new ExportCardLifecycle(new DrizzleCardLifecycleReader(db)),
      writes: async () => {
        const userId = await currentUserId();
        const reader = new DrizzleCardLifecycleReader(db);
        const writer = new DrizzleCardLifecycleWriter(db, newRequestContext(userId.value, clock));
        const exists = (productId: string) => findCatalogCard(productId) !== null;
        return {
          userId,
          record: new RecordCardLifecycleEvent(writer, exists),
          edit: new EditCardLifecycleEvent(reader, writer, exists),
          remove: new RemoveCardLifecycleEvent(writer),
          restore: new RestoreCardLifecycleEvent(writer),
          acceptBackfill: new AcceptLifecycleBackfill(reader, writer, exists),
          undoBackfill: new UndoLifecycleBatch(writer),
        };
      },
    },
    /** Credit health, supplementary inside Debt (credit-health.md CH.4). Screen: `/standing#credit-health`. */
    creditHealth: {
      reader: new DrizzleCreditHealthReader(db),
      writes: async () => {
        const userId = await currentUserId();
        return { userId, writer: new DrizzleCreditHealthWriter(db, newRequestContext(userId.value, clock)) };
      },
    },
    /** The owner's rebalancing band (one per user, no default). Entry screen: `/settings/allocation`. */
    rebalancingBand: {
      load: new LoadRebalancingBand(new DrizzleRebalancingBandReader(db)),
      writes: async () => {
        const userId = await currentUserId();
        const writer = new DrizzleRebalancingBandWriter(db, newRequestContext(userId.value, clock));
        return { userId, record: new RecordRebalancingBand(writer), remove: new RemoveRebalancingBand(writer) };
      },
    },
    manualFinance: async () => {
      const userId = await currentUserId();
      const context = newRequestContext(userId.value, clock);
      return {
        userId,
        createIncomeStream: new CreateIncomeStream(new DrizzleIncomeWriter(db, context)),
        createInsurancePolicy: new CreateInsurancePolicy(new DrizzleInsuranceWriter(db, context)),
        updateInsurancePolicy: new UpdateInsurancePolicy(new DrizzleInsuranceWriter(db, context)),
        deleteInsurancePolicy: new DeleteInsurancePolicy(new DrizzleInsuranceWriter(db, context)),
        linkInsurancePremiums: new LinkInsurancePremiums(new DrizzleInsurancePremiumLinkWriter(db, context)),
        createCommitment: new CreateCommitment(new DrizzleCommitmentWriter(db, context)),
      };
    },
    /** The Activity screen: audited changes in the D2 window, with Undo/Redo state. */
    activity: {
      list: new ListActivity(activityLog, journal, activityRedoCursors(), clock),
    },
    ledger: {
      seedChart: new SeedChartOfAccounts(accounts),
      openAccount,
      record,
      reverse: reverseTransaction,
    },
    /** Wallet (BudgetBakers) sync; the owner always comes from the session in actions. */
    wallet: {
      connect: new ConnectWallet(walletDeps),
      disconnect: new DisconnectWallet(walletDeps),
      setInterval: new SetWalletInterval(walletDeps),
      setMapping: new SetWalletMapping(walletDeps),
      setMappings: new SetWalletMappings(walletDeps),
      sync: walletSync,
      syncDue: new SyncDueWalletUsers(walletDeps, walletSync),
      view: new ViewWalletSettings(walletDeps),
      status: new ReadWalletSyncStatus(walletDeps),
      resolveTransit: resolveTransitTransfers,
    },
    banking: {
      openCashAccount: new OpenCashAccount(accounts, openAccount),
      listCashPositions: new ListCashPositions(accounts, balances),
      recordSpend: new RecordSpend(accounts, record),
      recordReceipt: new RecordReceipt(accounts, record),
      recordTransfer: transfer,
      stageImport: new StageStatementImport(
        accounts,
        journal,
        imports,
        rules,
        selfPayees,
        undefined,
        undefined,
        balances,
      ),
      confirmUnmatched: new ConfirmUnmatchedRows(imports),
      smartReview: new SmartReviewImport(imports, accounts, rules, selfPayees),
      reviewRow: new ReviewImportRow(imports, accounts),
      postBatch: new PostImportBatch(imports, accounts, record, clock, balances),
      /** "Add all N rows" on the import review screen (2026-12-12g). */
      postAll: new PostAllRows(
        imports,
        accounts,
        new SeedChartOfAccounts(accounts),
        new SmartReviewImport(imports, accounts, rules, selfPayees),
        new PostImportBatch(imports, accounts, record, clock, balances),
      ),
      undoImport: new UndoImport(imports, journal, clock),
      /** Import review: batch status against the live ledger, and cross-batch overlap (import-batch-reconciliation). */
      reconcileBatch: new ReconcileBatch(imports, clock),
      batchOverlap: new FindBatchOverlap(imports),
      reconcile: new ReconcileAccount(accounts, balances, imports),
      /** The account page's coverage gap notice and first-statement line (DESIGN.md §9a). */
      coverageGaps: new AccountCoverageGaps(accounts, imports, journal, balances),
      /** The account page health strip: first month off the bank's printed balance (2026-12-12d). */
      accountHealth: new CheckAccountHealth(accounts, imports, movements),
      /** Mismatch resolution (2026-12-12e): one-click fixes and the self-healing adjustment. */
      recomputeAdjustments,
      removeExtraCopy: new RemoveExtraCopy(accounts, imports, movements, journal, recomputeAdjustments, clock),
      addRowFromStatement: new AddRowFromStatement(accounts, imports, movements, journal, recomputeAdjustments, clock),
      setBalanceAdjustment: new SetBalanceAdjustment(accounts, imports, movements, journal, recomputeAdjustments, clock),
      removeBalanceAdjustment: new RemoveBalanceAdjustment(movements, journal, clock),
      undoMismatchFix: new UndoMismatchFix(journal, recomputeAdjustments, clock),
      planBudgets: new PlanBudgets(budgets, balances),
      seedRules: new SeedCategoryRules(accounts, rules),
    },
    /** Accounts-page analytics reads + owner-entered minimum balance (accounts-analytics.md). */
    accountAnalytics: new DrizzleAccountAnalyticsQuery(db),
    accountDetailInsights: new AccountDetailInsights(new DrizzleAccountAnalyticsQuery(db)),
    /** Clear imported data / delete account / import freshness (account-reset-and-import-freshness). */
    /** Account lifecycle writes, each one transaction with audit (money-pages-v3-redesign 1.1). */
    accountLifecycle: {
      closurePolicy,
      freshnessPolicy: new AccountFreshnessPolicy(),
      coverageMonths: new CoverageMonthClassifier(),
      ledgerFilter: new AccountLedgerFilter(),
      openingDatePolicy: new OpeningBalanceDatePolicy(),
      updateDetails: new AccountDetailsUpdate(lifecycleStore),
      closure: new AccountClosure(lifecycleStore, closurePolicy, istToday),
      bulkClosure: new BulkAccountClosure(lifecycleStore, closurePolicy, istToday),
      removeEmpty: new EmptyAccountRemoval(lifecycleStore, closurePolicy, () => clock.now()),
      purgeHistory: new AccountHistoryPurge(lifecycleStore, closurePolicy, () => clock.now()),
    },
    accountReset: {
      preview: new PreviewAccountReset(accounts, accountResetStore),
      clearImports: clearAccountImports,
      deleteAccount: new DeleteAccount(accounts, accountResetStore, clearAccountImports, () => clock.now()),
      summaries: (userId: UserId) => accountResetStore.summaries(userId),
    },
    cards: {
      open: new OpenCreditCard(openAccount, cardTerms),
      updateTerms: new UpdateCardTerms(accounts, cardTerms),
      list: new ListCards(accounts, journal, balances, cardTerms),
      view: new ViewCard(accounts, journal, balances, cardTerms),
      pay: new PayCard(accounts, transfer),
      accrueCharges: new AccrueCardCharges(accounts, journal, balances, cardTerms, record),
      /** Owner-typed minimum dues per statement (card-minimum-due.md); the card's rule applies otherwise. */
      minimumDues: {
        load: new LoadCardMinimumDues(new DrizzleCardMinimumDueReader(db)),
        writes: async () => {
          const userId = await currentUserId();
          const writer = new DrizzleCardMinimumDueWriter(db, newRequestContext(userId.value, clock));
          return {
            userId,
            record: new RecordCardMinimumDue(new ViewCard(accounts, journal, balances, cardTerms), writer),
            remove: new RemoveCardMinimumDue(writer),
          };
        },
      },
      /** Catalog match, benefit status and logged visits (card-benefits.md). */
      benefits: {
        view: new ViewCardBenefits(new ViewCard(accounts, journal, balances, cardTerms), new DrizzleCardBenefitReader(db), findCatalogCard),
        links: (userId: UserId, accountIds: readonly string[]) => new DrizzleCardBenefitReader(db).linksFor(userId, accountIds),
        catalog: { find: findCatalogCard, choices: catalogChoices, suggest: suggestCatalogCardFor },
        writes: async () => {
          const userId = await currentUserId();
          const writer = new DrizzleCardBenefitWriter(db, newRequestContext(userId.value, clock));
          return { userId, link: new LinkCardProduct(writer, findCatalogCard), log: new LogBenefitUse(writer), removeUse: (useId: string) => writer.removeUse(userId, useId) };
        },
      },
    },
    investing: {
      addInstrument: new AddInstrument(accounts, instruments, openAccount, platforms),
      recordBuy,
      recordOpeningPosition,
      recordSell,
      compareMethods: new CompareDisposalMethods(instruments, lots),
      valuePortfolio,
      workspace: new InvestmentWorkspace(valuePortfolio, portfolioReturns, platforms, investmentReturns),
      investmentReturns,
      analysis: new ViewInvestmentAnalysis(instruments, bars, clock),
      tracker: new ViewInvestmentTracker(instruments, quotes, clock, {
        providerIds: entitledQuoteProviders,
      }),
      realisedGains: new RealisedGains(lots, instruments, undefined, fxBook),
      realisedHistory: new RealisedGainsHistory(lots, instruments, platforms, fxBook),
      goldAnalytics: new GoldHoldingAnalytics(instruments, lots, leases, quotes, platforms),
      /*
       * The benchmark replay gets its own feed rather than the price ladder: the
       * ladder writes what it fetches into `quotes`, and a benchmark series is not
       * a price for anything the user holds. Storing GOLDBEES closes against a
       * digital-gold instrument would corrupt the very valuation this table is
       * comparing against.
       */
      goldBenchmark: new GoldBenchmarkReplay(
        instruments,
        lots,
        quotes,
        platforms,
        new ProviderBenchmarkFeed(providerRuntime),
      ),
      applyCorporateAction: (userId: UserId) =>
        new ApplyCorporateAction(
          accounts,
          instruments,
          lots,
          new DrizzleCorporateActionRepository(db, userId),
          clock,
          {
            journal,
            // F30: lots, ledger posting and action row commit together.
            transaction: (work) =>
              db.transaction((tx) => {
                const scoped = tx as unknown as Database;
                return work({
                  journal: new DrizzleTransactionRepository(scoped),
                  lots: new DrizzleLotRepository(scoped),
                  actions: new DrizzleCorporateActionRepository(scoped, userId),
                });
              }),
          },
        ),
      corporateActions: (userId: UserId) => new DrizzleCorporateActionRepository(db, userId),
      voidTrade,
      correctTrade: new CorrectTrade(lots, instruments, voidTrade, recordBuy, recordSell, correctionTransaction),
      updateInstrument: new UpdateInstrument(instruments),
      closeInstrument: new CloseInstrument(instruments, lots),
      deleteInstrument: new DeleteInstrument(instruments, lots),
      returns: portfolioReturns,
    },
    platforms: {
      register: new RegisterInstitution(platforms),
      update: new UpdateInstitution(platforms),
      archive: new ArchiveInstitution(platforms),
      remove: new DeleteInstitution(platforms, instruments),
      list: new ListInstitutions(platforms),
    },
    pricing: {
      refresh: new RefreshPrices(priceBook, clock),
      /*
       * Written in Phase 8 and never constructed until now. Without it every
       * return figure silently starts at signup: a holding owned since 2019 would
       * report an XIRR computed from the day the app was installed, which is not
       * a smaller answer but a wrong one.
       */
      backfill: new BackfillInstrumentHistory(priceBook, quotes, clock),
      /*
       * The other half of a backfill, and a different table: `backfill` fills
       * `price_quotes` (the number a holding is valued at) through the price
       * ladder, this fills `price_bars` (the OHLC series a chart is drawn from)
       * through the engine's history chain. Each resumes from its own coverage.
       */
      ingestBars: new IngestInstrumentBars(new EngineHistoryFeed(marketData.chain), bars, clock),
      fx: fxBook,
    },
    marketData: {
      registry: marketData.registry,
      chain: marketData.chain,
      /** The documented fallback chain, rendered, for the operations surface. */
      describeChains: () => marketData.registry.describe(),
      /**
       * The priceability gate's offline sweep (C10). Resolves a first quote key,
       * re-confirms an existing one, and marks a dead one `quoteStale` without
       * ever deleting a row (C6). Never called under a user's cursor.
       */
      reconcileQuoteKeys: new InstrumentQuoteKeyReconciler(
        instrumentCatalog,
        new YahooQuoteKeyProber(marketData.yahoo),
        () => clock.now(),
      ),
      /** Offline `sc_id` harvesting for the Moneycontrol quote failover (C11). */
      moneycontrolScIds: new MoneycontrolScIdHarvester(http),
    },
    instrumentCatalog: {
      search: new SearchInstrumentCatalog(instrumentCatalog, clock),
      refresh: new RefreshInstrumentCatalog(
        instrumentCatalog,
        new UpstoxPublicInstrumentMaster(http, () => clock.now()),
        [
          // D-6: the BSE master, which was missing entirely. BSE-only scrips are
          // a full tier at 96% priceable, and 2 510 ISINs were unfindable without
          // it. Its row filter is on the BSE *group code*, never on "EQ" (C9).
          new UpstoxBsePublicInstrumentMaster(http, () => clock.now()),
          new AmfiMutualFundMaster(http, () => clock.now()),
          new SecCompanyTickerMaster(http, () => clock.now()),
          ...(zerodhaCatalog ? [zerodhaCatalog] : []),
        ],
        clock,
      ),
      link: new LinkPortfolioInstrumentCatalog(instrumentCatalog, clock),
    },
    sourceHealth: { view: new ViewSourceHealth(processFetchAttempts) },
    liveData: {
      view: new ViewLiveDataCenter(instruments, instrumentCatalog, clock, {
        finnhubConfigured: Boolean(marketDataConfig.finnhubToken),
        zerodhaConfigured: Boolean(zerodhaAuthorization),
      }),
    },
    leasing: {
      open: new OpenGoldLease(instruments, leases, lots),
      accrue: new AccrueLeaseInterest(accounts, instruments, leases, journal, lots, prices),
      settle: new SettleGoldLease(leases),
      update: new UpdateGoldLease(leases),
      remove: new DeleteGoldLease(leases),
      list: new ListGoldLeases(instruments, leases, lots, prices),
    },
    reports: {
      statements: new BuildStatements(balances),
      netWorthSeries: new NetWorthSeries(balances),
      personal: new PersonalReport(accounts, balances, cardTerms, lending),
      tax: new TaxReport(lots, instruments, undefined, undefined, fxBook),
      harvest: new SuggestHarvest(instruments, lots, prices),
    },
    lending: {
      openDeposit: new OpenDeposit(openAccount, lending, record),
      listDeposits: new ListDeposits(accounts, lending, balances, depositEvents, lending, npsNavs()),
      setNpsFundManager: new SetNpsFundManager(accounts, lending, npsNavs()),
      listNpsFundManagers: new ListNpsFundManagers(npsNavs()),
      closeDepositEarly: new CloseDepositEarly(accounts, lending, depositEvents, balances, record, clock),
      closePpfEarly: new ClosePpfEarly(accounts, lending, depositEvents, balances, record, clock),
      markDepositMatured: new MarkDepositMatured(accounts, lending, depositEvents, balances, record, clock),
      renewDeposit: new RenewDeposit(accounts, lending, depositEvents, balances, record, clock, new OpenDeposit(openAccount, lending, record)),
      payRdInstalment: new PayRdInstalment(accounts, lending, depositEvents, balances, record, clock),
      markRdInstalmentMissed: new MarkRdInstalmentMissed(accounts, lending, depositEvents, balances, record, clock),
      payRdInstalments: new PayRdInstalments(accounts, lending, depositEvents, balances, record, clock),
      removeRdInstalmentRecord: new RemoveRdInstalmentRecord(accounts, lending, depositEvents, balances, record, clock, reverseTransaction),
      editDeposit: new EditDeposit(accounts, lending, depositEvents),
      valueNps: new ValueNps(accounts, lending),
      bookAccruedInterest: new BookAccruedInterest(accounts, lending, balances, record),
      recordContribution: new RecordSchemeContribution(new RecordSchemeContributions(accounts, lending, lending, journal, record, clock)),
      recordContributions: new RecordSchemeContributions(accounts, lending, lending, journal, record, clock),
      deleteContribution: new DeleteSchemeContribution(accounts, lending, lending, journal, record, clock),
      linkWalletPayments: depositWalletBridge,
      setDepositSplit: new SetDepositSplit(accounts, lending, new DrizzleDepositWalletBridgeStore(db)),
      listDepositSplits: new ListDepositSplits(new DrizzleDepositWalletBridgeStore(db)),
      listDepositWalletStatus: new ListDepositWalletStatus(accounts, lending, new DrizzleDepositWalletBridgeStore(db), depositWalletBridge, clock),
      recordSchemeInterest: new RecordSchemeInterest(accounts, lending, lending, journal, record, clock),
      skipSip: new SkipSchemeSip(accounts, lending, lending, journal, record, clock),
      configureSip: new ConfigureSchemeSip(accounts, lending, lending, journal, record, clock),
      listContributions: new ListSchemeContributions(accounts, lending, lending, journal, record, clock),
      /** NPS choice/allocation/returns and the corpus estimate (nps-projection.md). DOB: container.projection().setDateOfBirth. */
      setNpsPlan: new SetNpsPlan(new DrizzleNpsPlanStore(db)),
      npsProjections: new GetNpsProjections(
        npsPositionsFrom(new ListDeposits(accounts, lending, balances, depositEvents, lending)),
        new DrizzleNpsPlanStore(db),
        new DrizzleOwnerProfileStore(db),
      ),
      setSchemeRate: new SetSchemeRate(lending),
      listSchemeRateRows: new ListSchemeRateRows(lending),
      setAccountSchemeRate: new SetAccountSchemeRate(accounts, lending, clock),
      listOfficialRates: new ListOfficialRates(lending),
      addOfficialRate: new AddOfficialRate(lending, clock),
      removeOfficialRate: new RemoveOfficialRate(lending),
      setNpsUnits: new SetNpsUnits(lending),
      openLoan: new OpenLoan(accounts, openAccount, lending, record),
      listLoans: new ListLoans(accounts, lending, balances),
      recordInstalment: new RecordLoanInstalment(accounts, lending, record),
      recordPrepayment: new RecordPrepayment(accounts, lending, record),
      comparePayoff: new ComparePayoff(accounts, lending, balances),
    },
  };
});

/**
 * The signed-in user, as a `UserId`.
 *
 * Every route and action needs this and none of them should reach for the raw
 * session shape: a repository takes `UserId`, so converting once here is what
 * keeps a bare string out of every query. Throws rather than returning null —
 * the `(root)` layout has already redirected an unauthenticated visitor, so a
 * missing session here is a bug, not a state to render.
 */
export async function currentUserId(): Promise<UserId> {
  const session = await getCurrentSession();
  const id = session?.user?.id;
  if (!id) throw new Error("No signed-in user; the route should have redirected.");
  return UserId.from(id);
}

/**
 * Makes sure a signed-in user has a chart of accounts and keyword rules.
 *
 * Both seeders are idempotent, so this is safe to call from any page that needs
 * the chart to exist. It runs here rather than at sign-up because a user created
 * before this code shipped would otherwise never get one, and "the accounts
 * screen is empty and every import fails" is not a state worth supporting.
 */
export async function ensureSeeded(userId: UserId): Promise<void> {
  const { ledger, banking } = services();
  await ledger.seedChart.execute({ userId });
  await banking.seedRules.execute({ userId });
  await seedPlatforms(userId);
}

/**
 * Gives a new user the platforms an Indian portfolio is actually spread across.
 *
 * Seeded rather than left empty because "which platform" is a question with no
 * useful blank state: a picker with nothing in it teaches the user to skip the
 * field, and a portfolio with no platform attributed is the state this whole
 * dimension exists to end. The list is the shipped catalogue's brokers, bullion
 * vaults and wallets — the kinds an investment sits on — and every one of them
 * is archivable, so a user who holds nothing at Upstox hides it in one click.
 *
 * Idempotent through `RegisterInstitution`, which matches on the normalised
 * name: a re-run finds the existing row, and a user who renamed "Groww" to
 * "Groww (family)" does not get a second one.
 */
async function seedPlatforms(userId: UserId): Promise<void> {
  const { platforms, repositories } = services();
  // Cheap guard so the common path is one query rather than thirty upserts.
  const existing = await repositories.platforms.list(userId, { includeArchived: true });
  if (existing.length > 0) return;

  for (const provider of FINANCIAL_PROVIDERS) {
    const kind = SEEDED_PLATFORM_KINDS[provider.kind];
    if (!kind) continue;
    await platforms.register.execute({
      userId,
      name: provider.name,
      kind,
      providerId: provider.id,
      country: provider.country,
    });
  }
}

/**
 * Which catalogue kinds become platforms, and as what.
 *
 * Banks are excluded on purpose: a savings account is not a platform a holding
 * sits on, and seeding forty of them would bury the six brokers the picker
 * exists to offer. A user who does hold investments at a bank adds it by hand.
 */
const SEEDED_PLATFORM_KINDS: Readonly<Partial<Record<ProviderKind, InstitutionKind>>> = {
  BROKER: "BROKER",
  BULLION: "BULLION",
  WALLET: "WALLET",
  RETIREMENT: "SCHEME",
  SAVINGS: "SCHEME",
};
