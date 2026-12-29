import "./helpers.ts";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Stage } from "./stage.ts";

const { Db } = await import("../server/db.ts");
const { addAddition, additionBy, additionsOf, changeAddition, goBack, TOOL_CSP, toolPage } = await import("../server/additions/additions.ts");
const { Maker } = await import("../server/additions/maker.ts");
const { prefsOf, setPrefs } = await import("../server/prefs.ts");

let app: Stage;
beforeEach(() => { app = new Stage(new Db(":memory:")); });
const add = (kind: "look" | "command" | "tool", body: string) => addAddition(app.db, { kind, name: "Test", body });

test("a look can't reach outside, and its braces match", () => {
  assert.ok(add("look", ":root { --bg: #000; } /* { */ .md::before { content: \"}\"; }"));
  assert.throws(() => add("look", "@import 'x.css'; a { }"), /can't load other files/);
  assert.throws(() => add("look", "a { background: url(https://example.com/x.png); }"), /can't load pictures/);
  assert.throws(() => add("look", "a { color: red;"), /braces/);
  assert.throws(() => add("look", "<style>a{}</style>"), /without a style tag/);
});

test("a tool is one closed page whose script can be read", () => {
  assert.ok(add("tool", "<p>1</p><script>(async () => { const s = await elenchus.ready; })();</script>"));
  assert.throws(() => add("tool", "<script>let x = ;</script>"), /mistake/);
  assert.throws(() => add("tool", "<script src=\"https://cdn.example.com/x.js\"></script>"), /no connection/);
  assert.throws(() => add("tool", "<script>fetch('https://example.com')</script>"), /no connection/);
  assert.throws(() => add("tool", "<iframe></iframe>"), /can't contain/);
  assert.match(toolPage("<p>1</p>"), /<body><p>1<\/p><\/body>/);
  assert.match(TOOL_CSP, /^sandbox allow-scripts; default-src 'none'/);
  assert.doesNotMatch(TOOL_CSP, /connect-src|allow-same-origin/);
});

test("every change of the text can be taken back", () => {
  const id = add("command", "First version.");
  changeAddition(app.db, id, { body: "Second version.", name: "Other" });
  assert.equal(additionBy(app.db, id).body, "Second version.");
  assert.equal(additionsOf(app.db)[0].earlier, 1);
  goBack(app.db, id);
  assert.deepEqual([additionBy(app.db, id).body, additionBy(app.db, id).name], ["First version.", "Test"]);
  assert.throws(() => goBack(app.db, id), /no earlier version/);
});

test("the maker turns a wish into what it takes, and says what it did", async () => {
  const maker = new Maker(app);
  app.scripts.push(async ({ text, use, say }) => {
    assert.match(text, /<learner>\nWarmer colours, and let me ask for a counterexample\n<\/learner>/);
    assert.match(await use("stylesheet"), /--bg[\s\S]*Parts of the page/);
    assert.match(await use("save_look", { name: "Warm", description: "Warmer colours", css: ":root { --bg: #221f1c; }" }), /Saved as look/);
    assert.match(await use("save_look", { name: "Warm", description: "Warmer colours", css: ":root { --bg: " }), /REFUSED.*braces/);
    assert.match(await use("save_command", { name: "Counterexample", description: "Asks for one", text: "Ask me for a counterexample.", when: "question" }), /Saved as command/);
    assert.match(await use("change_settings", { size: 16, theme: "light" }), /"size":16/);
    assert.match(await use("set_manner", { text: "Short questions.", only_this_topic: true }), /REFUSED.*isn't in a topic/);
    assert.match(await use("file_idea", { title: "Read notes aloud", problem: "The app can't speak.", idea: "A button that reads a note aloud." }), /Filed/);
    say("You have a warmer look and a command.");
  });
  maker.start("Warmer colours, and let me ask for a counterexample");
  for (let i = 0; i < 200 && maker.busy(); i++) await new Promise((r) => setTimeout(r, 2));
  if (app.broken) throw app.broken;
  const v = maker.view();
  assert.deepEqual([v.problem, v.said, v.made.map((m) => m.what)], ["", "You have a warmer look and a command.", ["look", "command", "settings", "idea"]]);
  assert.deepEqual(additionsOf(app.db).map((a) => [a.kind, a.on, a.settings.when]), [["command", true, "question"], ["look", true, undefined]]);
  assert.equal(prefsOf(app.db).size, 16);
  assert.equal(app.db.get("SELECT count(*) n FROM proposals WHERE state='suggested'")!.n, 1);
});

test("settings take over what makes sense and leave out the rest", () => {
  const p = setPrefs(app.db, { size: 99, theme: "pink", enter: "send", wrong: 1, manner: "Be strict." });
  assert.deepEqual([p.size, p.theme, p.enter, p.manner, "wrong" in p], [20, "dark", "send", "Be strict.", false]);
});
