/** fill() must render user-supplied values as plain text in emails. */
import assert from "node:assert/strict";
import { fill, escapeHtml } from "../lib/nodemailer/fill";

assert.equal(escapeHtml(`<b>"Tom" & 'Jerry'</b>`), "&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/b&gt;");
assert.equal(fill("Hi {{name}}", { name: "<img src=x onerror=alert(1)>" }), "Hi &lt;img src=x onerror=alert(1)&gt;");
assert.equal(fill('<a href="{{url}}">{{url}}</a>', { url: "https://x.test/r?a=1&b=2" }),
  '<a href="https://x.test/r?a=1&amp;b=2">https://x.test/r?a=1&amp;b=2</a>');
assert.equal(fill("{{name}}", { name: "$& $1" }), "$&amp; $1");
assert.equal(fill("{{a}}-{{a}}", { a: "x" }), "x-x");
console.log("ALL PASS");
