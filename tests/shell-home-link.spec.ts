import { readFileSync } from "node:fs";
import { checkTrue, done, section } from "./harness";

// Dashboard → public home traversal (landing-cred-markets step 6). The shell is a
// client tree with hooks, so these assertions read the source rather than render.
section("dashboard shell links back to the public home page");
const sidebar = readFileSync("components/Sidebar.tsx", "utf8");
const menu = readFileSync("components/UserDropdown.tsx", "utf8");
const css = readFileSync("src/ui/shell/shell.module.css", "utf8");
checkTrue("sidebar has a Back to home link to /", /<Link href="\/" className=\{styles\.backHome\}>[\s\S]*?Back to home/.test(sidebar));
checkTrue("sidebar logo opens the public home page (owner 2026-12-12)", /<Link href="\/" className=\{styles\.sidebarBrand\}/.test(sidebar));
checkTrue("user menu has a Home item linking to /", /<Link href="\/">[\s\S]{0,80}Home\s*<\/Link>/.test(menu));
checkTrue("back-home target is at least 44px", /\.backHome \{[^}]*min-height: 44px/.test(css));
checkTrue("back-home has a visible focus style", css.includes(".backHome:focus-visible"));
done();
