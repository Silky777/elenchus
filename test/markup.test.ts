import "./helpers.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { cardsIn, calloutKind, linksIn, noteTitle, renameLinks, tagsIn } from "../shared/markup.ts";
import { choices, dayOf, interval, plan, recallable, remember } from "../shared/cards.ts";
import { obsidian, prepare, type Node } from "../web/src/obsidian.ts";

const { unified } = await import("unified");
const [parse, gfm, math, rehype] = (await Promise.all([import("remark-parse"), import("remark-gfm"), import("remark-math"), import("remark-rehype")])).map((m) => m.default) as any[];
/** A short picture of what the page would build. */
function draw(text: string): string {
  const run = unified().use(parse).use(gfm).use(math).use(obsidian as any).use(rehype), file = { value: prepare(text) };
  const show = (n: Node): string => {
    if (n.type === "text") return n.value!;
    const inner = (n.children ?? []).map(show).join("").replace(/\n+/g, "\n");
    if (n.type === "root") return inner.trim();
    const p = n.properties ?? {}, more = [(p.className as string[] | undefined)?.join("."), p.dataKind, p.dataTarget, p.dataHeading, p.dataEmbed && "embed", p.open !== undefined && "open"].filter(Boolean).join(" ");
    return `<${n.tagName}${more ? ` ${more}` : ""}>${inner}</${n.tagName}>`;
  };
  return show(run.runSync(run.parse(file.value), file as any) as unknown as Node);
}

test("links, embeds and tags", () => {
  assert.equal(draw("See [[Residue theorem]] and [[Notes#Proof|the proof]]."), "<p>See <wiki-link Residue theorem>Residue theorem</wiki-link> and <wiki-link Notes Proof>the proof</wiki-link>.</p>");
  assert.equal(draw("![[plot.png]]"), "<p><wiki-link plot.png embed>plot.png</wiki-link></p>");
  assert.equal(draw("In C#, #5 is no #tag/deep one"), "<p>In C#, #5 is no <tag-link>#tag/deep</tag-link> one</p>");
  assert.equal(draw("`[[no]] #no ==no==`"), "<p><code>[[no]] #no ==no==</code></p>");
  assert.equal(draw("| a |\n|-|\n| [[Note\\|shown]] |").includes("<wiki-link Note>shown</wiki-link>"), true);
});
test("highlights, also around other marks, and lines that break where they were broken", () => {
  assert.equal(draw("a ==b **c** d== e"), "<p>a <mark>b <strong>c</strong> d</mark> e</p>");
  assert.equal(draw("if a == b and b == c"), "<p>if a == b and b == c</p>");
  assert.equal(draw("x==y and z==w"), "<p>x==y and z==w</p>");
  assert.equal(draw("one\ntwo"), "<p>one<br></br>\ntwo</p>");
});
test("comments are left out and formulas are kept", () => {
  assert.equal(draw("a%% not for others %%b"), "<p>ab</p>");
  assert.equal(draw("costs $5 and $10"), "<p>costs $5 and $10</p>");
  assert.match(draw("so $x^2$"), /<code language-math\.math-inline>x\^2<\/code>/);
  assert.match(draw("$$x^2$$"), /<code language-math\.math-display>x\^2<\/code>/);
  assert.match(draw("then \\(y\\)"), /math-inline>y</);
});
test("callouts with a title, without one, folded and nested", () => {
  assert.equal(draw("> [!tip] Look **here**\n> body"), "<div callout tip>\n<div callout-title tip>Look <strong>here</strong></div>\n<p>body</p>\n</div>");
  assert.equal(draw("> [!warning]\n> body"), "<div callout warning>\n<div callout-title warning>Warning</div>\n<p>body</p>\n</div>");
  assert.match(draw("> [!faq]- Why?\n> because"), /^<details callout question>\n<summary callout-title question>Why\?<\/summary>\n<p>because<\/p>/);
  assert.match(draw("> [!note]+ Open\n> x"), /^<details callout note open>/);
  assert.match(draw("> [!note] A\n> > [!bug] B\n> > x"), /<div callout danger>/);
  assert.equal(draw("> plain"), "<blockquote>\n<p>plain</p>\n</blockquote>");
  assert.equal(calloutKind("something-new"), "note");
});

test("what a note links to, and its tags", () => {
  const text = "[[A]] and ![[B#Part|c]] but not `[[C]]`\n```\n[[D]] #no\n```\n#Maths/analysis #maths/analysis";
  assert.deepEqual(linksIn(text).map((l) => [l.target, l.heading, l.label, l.embed]), [["A", "", "", false], ["B", "Part", "c", true]]);
  assert.deepEqual(tagsIn(text), ["Maths/analysis"]);
});
test("a new title is followed by the links to it", () => {
  assert.equal(renameLinks("[[old]] ![[Old#x|y]] [[older]] `[[Old]]`", "Old", "New name"), "[[New name]] ![[New name#x|y]] [[older]] `[[Old]]`");
});
test("a note without a title is called by its first line", () => {
  assert.equal(noteTitle({ title: "", text: "\n## The **big** idea [[X|here]]\nmore" }), "The big idea here");
  assert.equal(noteTitle({ title: " Given ", text: "x" }), "Given");
  assert.equal(noteTitle({ text: "---", quote: "What it says" }), "What it says");
  assert.equal(noteTitle({ text: "" }), "Untitled");
});
test("cards written in a note", () => {
  assert.deepEqual(cardsIn("- **Haus** :: house\nstd::vector\n`a :: b`"), [{ front: "**Haus**", back: "house" }]);
  assert.deepEqual(cardsIn("dog ::: Hund"), [{ front: "dog", back: "Hund" }, { front: "Hund", back: "dog" }]);
  assert.deepEqual(cardsIn("What is\nit?\n?\nThis\nand that\n\nrest"), [{ front: "What is\nit?", back: "This\nand that" }]);
  assert.deepEqual(cardsIn("a :: b\na :: c"), [{ front: "a", back: "b" }]);
});

test("a card stays away longer the better it was known", () => {
  assert.ok(Math.abs(recallable(10, 10) - 0.9) < 1e-9);
  assert.equal(interval(10), 10);
  assert.ok(interval(10, 0.8) > 10);
  const now = new Date(2026, 5, 10, 12), fresh = { stability: null, difficulty: null, lastAt: null };
  assert.deepEqual(choices(fresh, now).map((c) => c.days), [0, 1, 2, 8]);
  let c: { stability: number | null; difficulty: number | null; lastAt: string | null } = fresh, at = now;
  const gaps: number[] = [];
  for (let i = 0; i < 6; i++) { const p = plan(c, 3, at); gaps.push(p.days); c = { ...p, lastAt: at.toISOString() }; at = new Date(p.dueAt); }
  assert.ok(gaps.every((g, i) => !i || g > gaps[i - 1]), gaps.join());
  assert.ok(gaps[5] > 90, gaps.join());
  const miss = plan(c, 1, at);
  assert.equal(miss.days, 0);
  assert.ok(miss.stability < c.stability! && miss.difficulty > c.difficulty!);
});
test("known values of the schedule", () => {
  const first = remember(null, 3, 0);
  assert.equal(first.stability, 2.3065);
  assert.ok(Math.abs(first.difficulty - 2.1181) < 1e-3, String(first.difficulty));
  assert.ok(remember(first, 3, 0).stability >= first.stability);
});
test("a day begins at four in the morning", () => {
  assert.equal(dayOf(new Date(2026, 5, 10, 3)), new Date(2026, 5, 9, 4).getTime());
  assert.equal(dayOf(new Date(2026, 5, 10, 5)), new Date(2026, 5, 10, 4).getTime());
});

test("pasted text and Markdown files are read as Markdown, and nothing in them runs", async () => {
  const { extract } = await import("../server/sources/extract.ts");
  const of = (text: string) => extract({ kind: "text", text });
  const doc = await of("---\ntags: a\n---\n# One\n\nFirst\nsecond $a<b$ <script>alert(1)</script>\n\n$$\nx^2\n$$\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[x](javascript:alert(1))\n\n## Two\n\nEnd");
  assert.deepEqual(doc.sections.map((s) => s.heading), ["One", "Two"]);
  assert.match(doc.html, /First<br>\nsecond/);
  assert.match(doc.html, /<td>1<\/td>/);
  assert.match(doc.html, /data-tex="x\^2" data-block="1"/);
  assert.doesNotMatch(doc.html, /<script|javascript:|tags: a/);
  const wide = await of(Array.from({ length: 6 }, () => "This line was cut at a fixed width by the program that wrote it, not by hand.").join("\n"));
  assert.doesNotMatch(wide.html, /<br>/);
});
