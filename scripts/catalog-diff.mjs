#!/usr/bin/env node
/**
 * Summarises how the card catalog changed, as Markdown for the refresh pull request
 * (.github/workflows/card-catalog-refresh.yml). Compares two catalog.json files:
 *
 *   node scripts/catalog-diff.mjs <old-catalog.json> <new-catalog.json>
 *
 * Lists added and removed cards, and for each changed card the top-level fields that
 * changed (fees, lounges, rewards...) with before/after, so a reviewer sees "lounges"
 * moved on Axis Atlas without reading a 1 MB JSON diff.
 */
import { readFileSync } from "node:fs";

const [oldPath, newPath] = process.argv.slice(2);
if (!oldPath || !newPath) {
  console.error("usage: node scripts/catalog-diff.mjs <old> <new>");
  process.exit(2);
}
const load = (path) => {
  try {
    return new Map(JSON.parse(readFileSync(path, "utf8")).cards.map((card) => [card.id, card]));
  } catch {
    return new Map();
  }
};
const before = load(oldPath);
const after = load(newPath);
const clip = (value) => {
  const text = JSON.stringify(value) ?? "null";
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
};

const added = [...after.keys()].filter((id) => !before.has(id));
const removed = [...before.keys()].filter((id) => !after.has(id));
const changed = [];
for (const [id, card] of after) {
  const old = before.get(id);
  if (!old) continue;
  const fields = Object.keys({ ...old, ...card }).filter((key) => JSON.stringify(old[key]) !== JSON.stringify(card[key]));
  if (fields.length > 0) changed.push({ card, old, fields });
}

const lines = [`**${added.length} added, ${removed.length} removed, ${changed.length} changed.**`, ""];
if (added.length) lines.push("### Added", ...added.map((id) => `- \`${id}\` ${after.get(id).name}`), "");
if (removed.length) lines.push("### Removed", ...removed.map((id) => `- \`${id}\` ${before.get(id).name}`), "");
if (changed.length) {
  lines.push("### Changed");
  for (const { card, old, fields } of changed) {
    lines.push(`- **${card.name}** (\`${card.id}\`)`);
    for (const field of fields) lines.push(`  - \`${field}\`: ${clip(old[field])} → ${clip(card[field])}`);
  }
}
process.stdout.write(`${lines.join("\n")}\n`);
