import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import type * as TypeScript from "typescript";
import { check, checkDeep, checkTrue, section, done } from "./harness";

/**
 * Source-level guards for the invariants a schema cannot express.
 *
 * A03 says nothing is hard-deleted and A01 says the audit log has no update or
 * delete path. Neither is checkable by reading the schema — both are properties
 * of the *code*, and both fail silently: a stray `.delete()` works perfectly and
 * loses history.
 */

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = `${dir}/${entry}`;
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
    } else if (path.endsWith(".ts") || path.endsWith(".tsx")) {
      out.push(path);
    }
  }
  return out;
}

const files = sourceFiles("src");
const read = (path: string) => readFileSync(path, "utf8");

/** Comments are prose, not code — a mention of `.delete()` in a doc block is fine. */
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");

section("A03 — nothing is hard-deleted");

/*
 * Two legitimate exceptions, and both are narrow:
 *
 *   unit-of-work.ts   deletes from `projection_cache`, which is a cache. Every
 *                     row is derivable from the journal, so dropping one loses
 *                     nothing and tombstoning it would mean filtering it out of
 *                     every lookup forever.
 *
 *   wallet/tracked-records.ts  deletes from `insurance_wallet_records`, a class C
 *                     cache of Wallet insurance records (0037): replaced whole
 *                     each sync in one transaction, never posted, re-fetched
 *                     from Wallet on the next run (wallet-sync-partial-retry 7).
 *
 *   tier-history-store.ts  `dailyWriteQueues.delete(db)` removes an in-memory
 *                     Map entry (a per-database write queue), not a table row.
 *                     The `db` here is the Map key; no row is deleted.
 *
 * Anything else deleting rows is a bug, not a style choice.
 */
const DELETE_ALLOWED: Readonly<Record<string, readonly string[]>> = {
  "src/infra/unit-of-work.ts": ["projectionCache"],
  "src/infra/tier-history-store.ts": ["db"],
  "src/infra/wallet/tracked-records.ts": ["walletTrackedRecords"],
};

const offenders: string[] = [];
for (const path of files) {
  const code = stripComments(read(path));
  const deletes = [...code.matchAll(/\.delete\(\s*(\w+)?\s*\)/g)].map((m) => m[1] ?? "(unknown)");
  const rawSql = /DELETE\s+FROM/i.test(code);
  const allowed = DELETE_ALLOWED[path.replace(/\\/g, "/")] ?? [];
  for (const table of deletes) {
    if (!allowed.includes(table)) offenders.push(`${path}: .delete(${table})`);
  }
  if (rawSql) offenders.push(`${path}: raw DELETE FROM`);
}
checkDeep("no source file hard-deletes a user-facing row", offenders, []);

section("A01 — the audit trail and event log have no mutation path");

/*
 * An audit event that can be updated is not evidence. This looks for an update or
 * delete aimed at either log; the tables are append-only by construction, and
 * this is what keeps them that way as the code grows.
 */
const logOffenders: string[] = [];
for (const path of files) {
  const code = stripComments(read(path));
  for (const table of ["auditEvents", "ledgerEvents"]) {
    if (new RegExp(`\\.update\\(\\s*${table}\\s*\\)`).test(code)) {
      logOffenders.push(`${path}: .update(${table})`);
    }
    if (new RegExp(`\\.delete\\(\\s*${table}\\s*\\)`).test(code)) {
      logOffenders.push(`${path}: .delete(${table})`);
    }
  }
}
checkDeep("neither log is ever updated or deleted from", logOffenders, []);

section("the audit write is not optional");

// If AuditWriter were an optional collaborator, the first path in a hurry would
// omit it — so the unit of work writes the row, the audit event and the ledger
// event as one operation.
const uow = read("src/infra/unit-of-work.ts");
check("UnitOfWork.mutate writes an audit event", uow.includes("insert(auditEvents)"), true);
check("and a ledger event", uow.includes("insert(ledgerEvents)"), true);
check("and bumps revisions", uow.includes("bumpRevisions"), true);
check("and invalidates projections", uow.includes("invalidateProjections"), true);

section("the domain layer stays free of the driver and the framework");

// Restated here as well as in layout.spec.ts because this is the rule most likely
// to be broken by a well-meaning import that also happens to typecheck.
const FORBIDDEN = ["drizzle-orm", "next/", "@/infra/", "@/app/", "server-only", "react"];
const leaks: string[] = [];
for (const path of files.filter((f) => f.replace(/\\/g, "/").startsWith("src/domain/"))) {
  const imports = [...read(path).matchAll(/^import[^;]*from\s+"([^"]+)";/gm)].map((m) => m[1]);
  for (const specifier of imports) {
    if (FORBIDDEN.some((f) => specifier.startsWith(f))) leaks.push(`${path} -> ${specifier}`);
  }
}
checkDeep("domain/ imports only core/ and domain/", leaks, []);

section("a tombstoned row is invisible to reads");

/*
 * Soft delete is only worth anything if the reads honour it. A `deletedAt` column
 * that nothing filters on is worse than a hard delete: the row is still returned,
 * still counted, still summed into a total, and it now *looks* deleted in the UI.
 */
const repoSource = stripComments(read("src/infra/repositories.ts"));

/*
 * Checked per *statement*, not by counting adjacent substrings.
 *
 * The first version of this guard counted `eq(t.userId, …), isNull(t.deletedAt)`
 * as one contiguous string and subtracted a hardcoded `writers = 2`. Both halves
 * were brittle. Reformatting a guarded read across two lines made it look
 * unguarded, and adding a third legitimate writer (`softDeleteByAccount`, which
 * arrived with account deletion) failed the count while nothing was actually
 * leaking. A guard that cries wolf gets its constant bumped, and the next time it
 * is right nobody believes it.
 *
 * So: split the source at each query builder, keep the chunks that scope by user,
 * and require a `deletedAt` filter in every chunk that *reads*. A chunk that
 * writes (`.update(`, `.insert(`) is exempt by nature — a tombstoning update has
 * to reach the very row a read hides.
 */
/*
 * Split per *method*, so a failure names the method and a query cannot be judged
 * by a filter that belongs to its neighbour. Splitting on `this.db` — the obvious
 * choice — attributes each chunk to whichever signature happened to precede it,
 * which reported the wrong method by name and hid one real miss behind another's
 * pass.
 */
const methods = repoSource
  .split(/(?=\n {2}(?:private |public )?async \w+\()/)
  .map((chunk) => ({
    name: /async (\w+)\(/.exec(chunk)?.[1] ?? "(module scope)",
    body: chunk,
  }));

/*
 * Reads that must see tombstoned rows on purpose, by name. `externalIdsOf` decides
 * whether a row is owned by a Wallet sync: a row the sync itself removed is still
 * Wallet's, and undoing that removal must stay refused (RULES §11.5). It returns
 * only ids and external ids, never amounts or postings.
 */
const TOMBSTONE_AWARE_READS = new Set(["externalIdsOf"]);

for (const table of ["ledgerAccounts", "transactions"] as const) {
  const scoped = "eq(" + table + ".userId, userId.value)";
  const guard = "isNull(" + table + ".deletedAt)";

  const touching = methods.filter((method) => method.body.includes(scoped));
  const reads = touching.filter(
    (method) => !method.body.includes(".update(") && !method.body.includes(".insert("),
  );
  const leaking = reads.filter(
    (method) => !method.body.includes(guard) && !TOMBSTONE_AWARE_READS.has(method.name),
  );

  /*
   * The name of the offending method, not just a count — this found a real miss
   * on its first run (`earliestPostedOn` read unfiltered, so a tombstoned entry
   * could still set the start of the net-worth timeline) and the name is what made
   * it fixable in one look.
   */
  checkDeep(
    "every scoped " + table + " read filters tombstones",
    leaking.map((method) => method.name),
    [],
  );
  check("and " + table + " is read at all", reads.length > 0, true);
}

/*
 * Every balance aggregate honours *both* tombstones.
 *
 * This is the guard the previous one should have been. `balanceSheet` reached
 * postings through a `transaction_id IN (SELECT …)` subselect that filtered the
 * user and the date but not `deleted_at`, while `totals()` and `balanceOf()` —
 * which join `transactions` directly — always had. So two reads of one ledger
 * disagreed: a dashboard showed a ₹16.6L net worth composed entirely of deleted
 * transactions, and reported its own accounting identity broken beneath it.
 *
 * `SIGNED_AMOUNT` is the tell. Any statement that sums it is computing a balance,
 * and a balance that counts a tombstoned row is wrong by definition — so the rule
 * is checked against the fragment rather than against a list of method names that
 * would need extending every time an aggregate is added.
 */
// `SUM(${SIGNED_AMOUNT}` rather than the bare name: the fragment's own
// definition mentions it too, and checking that would report a phantom failure
// against the const rather than against a query.
for (const method of methods.filter((one) => one.body.includes("SUM(${SIGNED_AMOUNT}"))) {
  checkTrue(
    method.name + " excludes tombstoned postings",
    method.body.includes("isNull(postings.deletedAt)") ||
      method.body.includes("postings.deletedAt} IS NULL"),
  );
  checkTrue(
    method.name + " excludes postings of tombstoned transactions",
    method.body.includes("isNull(transactions.deletedAt)") ||
      method.body.includes("transactions.deletedAt} IS NULL"),
  );
}

section("money never crosses the driver boundary as a float");

// The schema stores minor units as INTEGER; a repository that wrote a decimal
// string or a float would typecheck and corrupt quietly.
const repositories = read("src/infra/repositories.ts");
const ts: typeof TypeScript = createRequire(import.meta.url)("typescript");
// A Percentage may cross its numeric SQL column as percent points. Resolve the
// receiver's declaration instead of allowing a field name or banning every
// approximate conversion. Casts cannot disguise a Money/unknown receiver.
const config = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
const options = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd()).options;
const probePath = resolve("tests/__driver_boundary_guard_probe.ts");
const probeSource = `
import { Percentage as Percent } from "@/core/numeric";
import { Money } from "@/core/money";
declare const percentage: Percent;
declare const money: Money;
declare const untyped: any;
declare const unknownValue: unknown;
declare const impostor: { toApproximateNumber(): number };
class Percentage { toApproximateNumber() { return 80; } }
declare const sameName: Percentage;
declare const mixed: Percent | Money;
percentage.toApproximateNumber();
money.toApproximateNumber();
untyped.toApproximateNumber();
unknownValue.toApproximateNumber();
impostor.toApproximateNumber();
(money as unknown as Percent).toApproximateNumber();
money["toApproximateNumber"]();
sameName.toApproximateNumber();
mixed.toApproximateNumber();
`;
const host = ts.createCompilerHost(options);
const originalGetSourceFile = host.getSourceFile.bind(host);
host.getSourceFile = (path, languageVersion, onError, shouldCreateNewSourceFile) =>
  resolve(path) === probePath
    ? ts.createSourceFile(path, probeSource, languageVersion, true)
    : originalGetSourceFile(path, languageVersion, onError, shouldCreateNewSourceFile);
const program = ts.createProgram([resolve("src/infra/repositories.ts"), probePath], options, host);
const checker = program.getTypeChecker();
const numericSource = program.getSourceFile(resolve("src/core/numeric.ts"))!;
const numericModule = checker.getSymbolAtLocation(numericSource)!;
const percentageSymbol = checker.getExportsOfModule(numericModule).find((symbol) => symbol.name === "Percentage")!;

function unsafeApproximateReceivers(source: TypeScript.SourceFile): string[] {
  const unsafe: string[] = [];
  function inspect(node: TypeScript.Node) {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "toApproximateNumber" ||
      ts.isElementAccessExpression(node) && node.argumentExpression && ts.isStringLiteral(node.argumentExpression) && node.argumentExpression.text === "toApproximateNumber") {
      let receiver: TypeScript.Expression = node.expression;
      while (ts.isParenthesizedExpression(receiver) || ts.isAsExpression(receiver) || ts.isTypeAssertionExpression(receiver) || ts.isNonNullExpression(receiver)) receiver = receiver.expression;
      const type = checker.getTypeAtLocation(receiver);
      if (type.getSymbol() !== percentageSymbol) unsafe.push(receiver.getText(source));
    }
    ts.forEachChild(node, inspect);
  }
  inspect(source);
  return unsafe;
}
checkDeep("repositories approximate only actual core Percentage values", unsafeApproximateReceivers(program.getSourceFile(resolve("src/infra/repositories.ts"))!), []);
checkDeep("Money, any, unknown, impostors, casts, bracket access and mixed unions cannot bypass the guard; Percentage aliases are allowed", unsafeApproximateReceivers(program.getSourceFile(probePath)!), ["money", "untyped", "unknownValue", "impostor", "money", "money", "sameName", "mixed"]);
check(
  "and never parseFloat",
  stripComments(repositories).includes("parseFloat"),
  false,
);

done();
