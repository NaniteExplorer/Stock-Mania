/**
 * CRED auth / 404 / error / loading / toaster + one canonical logo
 * (plan: _architecture/requirements/cred-auth-404-logo.md). Source-level guards.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { checkTrue, done, section } from "./harness";

const read = (p: string) => readFileSync(p, "utf8");
const walk = (dir: string, name: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p, name) : f === name ? [p] : [];
  });

section("one brand mark");
const logo = read("components/Logo.tsx");
checkTrue("classic variant removed", !logo.includes('"classic"') && !logo.includes("brand-mark") && !logo.includes("linearGradient"));
checkTrue("Wordmark renders BrandMark", read("components/landing/Wordmark.tsx").includes("<BrandMark"));
checkTrue("ServiceUnavailable uses BrandMark", read("components/ServiceUnavailable.tsx").includes("<BrandMark"));

const icon = read("app/icon.svg").toLowerCase();
checkTrue("icon.svg is the Kosh notch", icon.includes("#e5fe40") && icon.includes("m25 0h32v7z") && icon.includes("#0d0d0d"));
checkTrue("icon.svg has no violet, gradient or rounding", !/#9d90ff|#6d5cff|#5b50e8|gradient|rx=/.test(icon));
checkTrue("unreferenced violet logo assets removed", !existsSync("public/assets/icons/logo.svg") && !existsSync("public/assets/images/logo.png"));

section("no violet / aurora classes on CRED surfaces");
const surfaces = [
  "app/(auth)/layout.tsx",
  "app/(auth)/sign-in/page.tsx",
  "app/(auth)/sign-up/page.tsx",
  "app/(auth)/forgot-password/page.tsx",
  "app/(auth)/reset-password/reset-form.tsx",
  "components/forms/InputField.tsx",
  "components/forms/FooterLink.tsx",
  "components/forms/CountrySelectField.tsx",
  "app/not-found.tsx",
  "app/(root)/not-found.tsx",
  "app/(root)/error.tsx",
  "app/global-error.tsx",
  "app/(admin)/admin/page.tsx",
  "components/ServiceUnavailable.tsx",
  ...walk("app/(root)", "loading.tsx"),
];
const violet = /aurora-bg|gradient-text|btn-brand|text-brand-|bg-brand-|className="[^"]*\bpanel\b|form-title|form-input|rounded-|animate-pulse|text-gray-|bg-gray-|#[0-9a-fA-F]{6}\b/;
for (const f of surfaces) checkTrue(`${f} is on CRED tokens`, !violet.test(read(f)));

section("states");
for (const f of walk("app/(root)", "loading.tsx")) checkTrue(`${f} has no mojibake`, !read(f).includes("â€"));
checkTrue("global-error renders its own html/body", /<html[\s>]/.test(read("app/global-error.tsx")) && read("app/global-error.tsx").includes("<body"));
const css = read("src/ui/states/states.module.css");
checkTrue("shimmer disabled under reduced motion", /prefers-reduced-motion: reduce[\s\S]*\.bone::after[\s\S]*animation: none/.test(css));
checkTrue("focus is 2px accent", css.includes("outline: 2px solid var(--pop-accent)"));
checkTrue("states module has no raw hex", !/#[0-9a-fA-F]{3,6}\b/.test(css));
checkTrue("auth module has no raw hex", !/#[0-9a-fA-F]{3,6}\b/.test(read("app/(auth)/auth.module.css")));
checkTrue("forms module has no raw hex", !/#[0-9a-fA-F]{3,6}\b/.test(read("components/forms/forms.module.css")));

section("toaster");
const root = read("app/layout.tsx");
checkTrue("toaster themed from the mount point", root.includes('theme="dark"') && root.includes("states.toast") && root.includes("states.toastError"));

done();
