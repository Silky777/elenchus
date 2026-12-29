// Fetches real pages. Needs the internet, no account.
import { load } from "../../server/sources/library.ts";
import { searchArxiv, searchWikipedia } from "../../server/sources/search.ts";
const asked = process.argv.slice(2);
if (!asked.length) {
  for (const [name, f] of [["wikipedia", searchWikipedia], ["arxiv", searchArxiv]] as const) {
    try { const h = await f("bayesian inference"); console.log(name, h.length, "hits:", h.slice(0, 2)); } catch (e) { console.log(name, "FAILED", String(e)); }
  }
}
for (const url of asked.length ? asked : ["https://en.wikipedia.org/wiki/Bayes%27_theorem", "https://arxiv.org/abs/1706.03762", "https://arxiv.org/abs/math/0309136", "https://paulgraham.com/think.html",
  "https://www.youtube.com/watch?v=WUvTyaaNkzM", "http://127.0.0.1:4317/", "http://localhost/", "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Closures", "https://example.com/nope"]) {
  const t = Date.now();
  try {
    const l = await load(url);
    console.log(`\n${url}\n  ${l.kind} "${l.doc.title}" by "${l.doc.byline}" ${l.doc.words} words, ${l.doc.sections.length} sections, ${l.doc.passages.length} passages, ${l.doc.html.length} html, file ${l.file}, ${Date.now() - t} ms`);
    console.log("  sections:", l.doc.sections.slice(0, 7).map((s) => `${s.anchor}:${s.heading}`).join(" | "));
    console.log("  math:", (l.doc.html.match(/data-tex="[^"]{0,60}/g) ?? []).length, (l.doc.html.match(/data-tex="[^"]{0,60}/g) ?? []).slice(0, 2));
    console.log("  text:", l.doc.passages[1]?.text.slice(0, 200).replace(/\n/g, " / "));
  } catch (e) { console.log(`\n${url}\n  refused: ${(e as Error).message} (${Date.now() - t} ms)`); }
}
