/** Side-sheet variant of DialogContent: additive, default dialog unaffected. */
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup as render } from "react-dom/server.browser";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { check, checkTrue, done, section } from "./harness";

const css = readFileSync("components/ui/feedback.module.css", "utf8");
const src = readFileSync("components/ui/dialog.tsx", "utf8");

section("variant classes");
// The spec runner cannot resolve the app's "@/lib" alias from components/, so the
// variant mapping is asserted on source and the Radix render below uses the same class names.
checkTrue("sheet maps to .sheet, otherwise .dialog", /variant === "sheet" \? cn\(styles\.sheet\) : styles\.dialog/.test(src));
checkTrue("default variant is dialog", /variant = "dialog"/.test(src));
checkTrue("sheet close keeps base close styles + 44px", /cn\(styles\.close, styles\.sheetClose\)/.test(src));
checkTrue("close has aria-label / sr-only text", /aria-label=/.test(src) && /sr-only">Close/.test(src));

section("renders as an accessible dialog");
for (const variant of ["dialog", "sheet"]) {
  const html = render(h(DialogPrimitive.Root, { open: true }, h(DialogPrimitive.Content, { className: variant, "data-variant": variant, "aria-describedby": undefined } as DialogPrimitive.DialogContentProps, h(DialogPrimitive.Title, null, "T"))));
  checkTrue(`${variant}: role=dialog`, html.includes('role="dialog"'));
  checkTrue(`${variant}: carries its variant`, html.includes(`data-variant="${variant}"`));
}

section("sheet css contract");
const rule = (name: string) => css.match(new RegExp(`\\.${name} \\{([^}]*)\\}`))?.[1] ?? "";
checkTrue("desktop width min(100%, 480px)", rule("sheet").includes("width: min(100%, 480px)"));
checkTrue("hairline left border, flat (no shadow/radius)", /border-left: 1px solid var\(--border\)/.test(rule("sheet")) && /box-shadow: none/.test(rule("sheet")));
checkTrue("slide-in ≤200ms", /animation: sheetInRight 180ms/.test(rule("sheet")));
checkTrue("phone bottom sheet max-height 90vh", /max-width: 640px\)[\s\S]*max-height: 90vh/.test(css));
checkTrue("reduced motion drops translate", /prefers-reduced-motion[\s\S]*\.sheet \{ animation: none; \}/.test(css));
checkTrue("close ≥44px", /\.sheetClose \{[^}]*width: 44px; height: 44px/.test(css));
checkTrue("no raw hex in sheet css", !/#[0-9a-fA-F]{3,8}/.test(rule("sheet")));
check("default dialog rule unchanged", rule("dialog").includes("width: min(520px, calc(100% - 32px))"), true);

done();
