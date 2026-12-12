/** HTML-escape a value before it goes into an email body or attribute. */
export const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/** Fill `{{key}}` slots; every value is escaped, so a user's name is always plain text. */
export const fill = (template: string, values: Record<string, string>): string =>
  Object.entries(values).reduce(
    // Function replacer: `$&`-style patterns in the value stay literal.
    (html, [key, value]) => html.replaceAll(`{{${key}}}`, () => escapeHtml(value)),
    template,
  );
