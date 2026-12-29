// Starts the app, opens its window and keeps it running. After the app has changed itself it
// starts the new version, and undoes the change when that version doesn't come up.
//   --no-open   don't open a window
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = resolve(process.env.ELENCHUS_DATA || join(ROOT, "data"));
const read = (name) => (existsSync(join(ROOT, name)) ? JSON.parse(readFileSync(join(ROOT, name), "utf8")) : {});
const config = { ...read("config.json"), ...read("config.local.json") };
const PORT = Number(process.env.ELENCHUS_PORT || config.port || 4317);
const URL_ = `http://127.0.0.1:${PORT}`;
const RESTART = 75;
const note = join(DATA, "run", "update.json");

const say = (s) => console.log(s);
const stop = (s) => { console.error(`\n${s}\n`); process.exit(1); };
if (Number(process.versions.node.split(".")[0]) < 24) stop(`Elenchus needs Node 24 or newer. This is ${process.version}. Get it from https://nodejs.org`);

const node = (args) => spawnSync(process.execPath, args, { cwd: ROOT, stdio: "inherit", windowsHide: true }).status === 0;
const npm = join(process.execPath, "..", "node_modules", "npm", "bin", "npm-cli.js");
const build = () => node([join(ROOT, "node_modules", "vite", "bin", "vite.js"), "build", "--logLevel", "warn"]);

function newest(dir) {
  let t = 0;
  for (const f of readdirSync(dir, { withFileTypes: true })) t = Math.max(t, f.isDirectory() ? newest(join(dir, f.name)) : statSync(join(dir, f.name)).mtimeMs);
  return t;
}
async function health() {
  try {
    const r = await fetch(`${URL_}/api/health`, { signal: AbortSignal.timeout(1500) });
    const j = await r.json();
    return j.app === "elenchus" ? j : null;
  } catch { return null; }
}

function open() {
  if (process.argv.includes("--no-open")) return;
  if (process.platform !== "win32") return void spawn(process.platform === "darwin" ? "open" : "xdg-open", [URL_], { stdio: "ignore", detached: true }).unref();
  // Edge and Chrome can show a page as a window of its own, without tabs and address bar.
  const dirs = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const app = ["Microsoft\\Edge\\Application\\msedge.exe", "Google\\Chrome\\Application\\chrome.exe"].flatMap((p) => dirs.map((d) => join(d, p))).find((p) => existsSync(p));
  if (app) spawn(app, [`--app=${URL_}`, "--window-size=1500,940"], { stdio: "ignore", detached: true }).unref();
  else spawn("rundll32", ["url.dll,FileProtocolHandler", URL_], { stdio: "ignore", detached: true }).unref();
}

if (await health()) { say(`Elenchus is already running at ${URL_}`); open(); process.exit(0); }
// An update that was pulled or unpacked can need a library that isn't here yet.
const { dependencies, devDependencies } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
if (Object.keys({ ...dependencies, ...devDependencies }).some((name) => !existsSync(join(ROOT, "node_modules", name)))) {
  say("Installing libraries. This happens once, and after an update that needs new ones.");
  if (!node([npm, "install", "--ignore-scripts", "--no-audit", "--no-fund"])) stop("The libraries couldn't be installed. Is there an internet connection?");
}
const page = join(ROOT, "dist", "index.html");
if (!existsSync(page) || Math.max(newest(join(ROOT, "web")), newest(join(ROOT, "shared"))) > statSync(page).mtimeMs) {
  say("Building the interface…");
  if (!build()) stop("The interface couldn't be built. The messages above say why.");
}

let child, closing = false, crashes = [];
const quit = () => { closing = true; child?.kill(); setTimeout(() => process.exit(0), 3000).unref(); };
process.on("SIGINT", quit);
process.on("SIGTERM", quit);

/** The server ends by itself when this pipe closes, so it can't outlive its launcher. */
function start() {
  let tail = "";
  const c = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", join(ROOT, "server", "main.ts")], {
    cwd: ROOT, windowsHide: true, stdio: ["pipe", "inherit", "pipe"], env: { ...process.env, ELENCHUS_LAUNCHED: "1" },
  });
  c.stderr.on("data", (b) => { process.stderr.write(b); tail = (tail + b).slice(-2000); });
  c.stdin.on("error", () => {});
  const ended = new Promise((done) => c.on("close", (code) => done(code)));
  return { c, ended, tail: () => tail };
}

function undo(update, message) {
  say("The new version doesn't start. Going back to the one before.");
  const git = (...a) => spawnSync("git", ["-c", "user.name=Elenchus workshop", "-c", "user.email=workshop@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...a], { cwd: ROOT, encoding: "utf8", windowsHide: true });
  const merge = (git("rev-list", "--parents", "-n", "1", update.commit).stdout ?? "").trim().split(" ").length > 2;
  const r = git("revert", ...(merge ? ["-m", "1"] : []), "--no-edit", update.commit);
  if (r.status !== 0) { git("revert", "--abort"); stop(`The change couldn't be undone automatically: ${r.stderr}\nThe commit is ${update.commit}. Your learning data is safe in ${DATA}.`); }
  if ((git("diff", "--name-only", "HEAD~1", "HEAD").stdout ?? "").includes("package-lock.json")) node([npm, "install", "--ignore-scripts", "--no-audit", "--no-fund"]);
  build();
  mkdirSync(dirname(note), { recursive: true });
  writeFileSync(join(DATA, "run", "update-result.json"), JSON.stringify({ ok: false, proposalId: update.proposalId, was: update.was, message: (/^\w*Error\b.*$/m.exec(message)?.[0] ?? message.trim().split("\n").slice(-3).join(" ")).slice(0, 600) }));
}

let first = true;
while (!closing) {
  const update = existsSync(note) ? JSON.parse(readFileSync(note, "utf8")) : null;
  const s = start();
  child = s.c;
  let code = null, up = false;
  s.ended.then((c) => { code = c ?? -1; });
  for (let i = 0; i < 160 && code === null && !up; i++) { await new Promise((r) => setTimeout(r, 250)); up = !!(await health()); }
  if (up) {
    if (update) { rmSync(note, { force: true }); say("The new version is running."); }
    if (first) { say(`\n  Elenchus is running at ${URL_}\n  Close this window to stop it.\n`); open(); first = false; }
  } else if (!closing) {
    if (code === null) s.c.kill();
    await s.ended;
    if (update) { rmSync(note, { force: true }); undo(update, s.tail()); continue; }
    stop(`Elenchus didn't start. The messages above say why. Your learning data is in ${DATA}.`);
  }
  await s.ended;
  if (closing) break;
  if (code === RESTART) continue;
  if (code === 0) process.exit(0);
  crashes = [...crashes, Date.now()].filter((t) => Date.now() - t < 60_000);
  if (crashes.length > 3) stop("Elenchus stopped several times in a row. The messages above say why.");
  say("Elenchus stopped unexpectedly. Starting it again.");
}
process.exit(0);
