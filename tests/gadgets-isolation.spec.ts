/** Gadgets are an island (owner, 2026-12-27): no gadget module imports ledger, Wallet, net-worth or journal code, and only the composition root, schema and its own route import gadget modules. */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { check, done, section } from "./harness";

const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n).split("\\").join("/"); return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : []; });
const specs = (src: string) => [...src.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]!);
const GADGET = ["src/domain/gadgets.ts", "src/infra/gadgets-store.ts", "src/infra/gadgets-table.ts", "src/app/gadgets.usecases.ts", ...walk("app/(root)/gadgets")];
const FORBIDDEN = /ledger|wallet|balance|net-worth|networth|worth|money-journal|normal-spend|salary-cycles|postings|transactions|repositories|lent-money/i;

section("gadget modules import nothing outside the island");
check("forbidden imports", GADGET.flatMap((f) => specs(readFileSync(f, "utf8")).filter((s) => FORBIDDEN.test(s)).map((s) => `${f} → ${s}`)).join(", "), "");

section("only the composition root, schema and the gadgets route import gadget modules");
const ALLOWED = (f: string) => GADGET.includes(f) || f === "src/infra/container.ts" || f === "src/infra/db/schema.ts";
const importers = [...walk("src"), ...walk("app")].filter((f) => !ALLOWED(f) && specs(readFileSync(f, "utf8")).some((s) => /(^|\/)gadgets(-store|-table|\.usecases)?$/.test(s) && !s.startsWith("./")));
check("outside importers", importers.join(", "), "");
done();
