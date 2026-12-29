# Elenchus: how the app is built

A long-horizon Socratic learning app. It runs on the user's own Claude, Codex, Antigravity and OMP Pass accounts by driving their command line tools, and it can change itself (see Workshop). One user, one computer, `http://127.0.0.1:4317`.

## Layout

| Path | What it does |
|---|---|
| `shared/rules.ts` | Pure functions: what evidence supports which level, the review ladder, quotes. Used by server and page. Covered by `test/rules.test.ts`. |
| `shared/markup.ts` | What the page and the server both read out of Markdown: `[[links]]`, `#tags`, callouts, titles, `front :: back` cards. |
| `shared/cards.ts` | When a memory card comes back (FSRS-6), and what a day is: it begins at four in the morning. |
| `shared/pick.ts` | Which model does which job: what a job demands, how the models are weighed against it, how much effort. |
| `shared/book.ts` | The chapters of a book, which of them a plan leaves out, and whether a wish means a book ("Teach me this textbook"). |
| `shared/anchor.ts` | Finds a marked passage again in a text that was laid out anew. |
| `shared/day.ts`, `shared/about.ts`, `shared/language.ts` | How a day's time is shared out, the questions about the learner, which language a text is in. |
| `server/main.ts` | Entry point: routes, server-sent events, start and stop. |
| `server/http.ts` | Router, the check that only the app's own page may call, file sending, CSP. |
| `server/db.ts` | SQLite through `node:sqlite`. Migrations, backups, small query helpers. |
| `server/app.ts` | What the parts share: database, event bus, `agent()` to start an agent with a set of tools. |
| `server/roster.ts` | What is known about each account (models, usage, how it has done) and the automatic choice from it. The table `runs` keeps who did what, and how it went. |
| `server/jev.ts` | Jev, a small judge that comes with OMP Pass: does a reply give the answer away, does an answer need care, does a typed card answer mean the same. Everything works without it. |
| `server/tools.ts` | Tool definitions with zod, argument checking, `Refused` for errors the caller can fix. |
| `server/providers/` | One adapter per command line tool behind `AgentProcess`. `locate.ts` finds the programs. OMP's usage is read with `--redact`: without it, it prints account details. |
| `mcp/bridge.mjs` | MCP server that the tools start. Forwards every call to the running app. No logic. |
| `server/tutor/tutor.ts` | Runs a topic's turns: takes what the learner did, writes it down, sends it to the agent, stores the reply. |
| `server/tutor/tools.ts` | The tutor's tools. **The teaching rules are enforced here**, not only asked for in the prompt. |
| `shared/plan.ts` | How big a plan is: questions, hours, when it is too coarse or too large, what a checkpoint samples. |
| `server/tutor/planner.ts` | Makes and revises learning plans. The code leads the planner agent through questions, outline, units and a check. Every part is saved at once, so any account can go on after an interruption. |
| `server/tutor/review.ts` | Talking the whole plan over (`chats.kind = 'plan'`): what whoever answers there reads, and the changes they can propose. `Planner.decide` makes one when the learner agrees. |
| `server/tutor/plan.ts` | Reading and writing plans: stages, units, skills, steps. Keeps history when a plan changes. Turns a plan into text for agents. |
| `server/tutor/state.ts` | Reads levels, steps, open questions and what a checkpoint or the final assessment still needs. |
| `server/tutor/brief.ts` | Text the tutor receives: the brief for a fresh conversation, and what happened in each turn. |
| `server/sources/` | Fetching (public addresses only), extraction in a worker, search, the library, the librarian agent. `books.ts` has files, places, marks and attachments, `zip.ts` reads EPUB, Word and Anki files. |
| `server/notes.ts` | The notebook: notes, links and backlinks, files from and for Obsidian (`data/vault`). |
| `server/cards.ts`, `server/anki.ts` | Memory cards, also those that stand in notes. Decks from and for Anki. |
| `server/today.ts` | What to do today: reviews, reading, cards and the next lesson in the time there is. |
| `server/about.ts` | What the learner says about themselves, for all topics. |
| `server/search.ts`, `server/progress.ts`, `server/prefs.ts` | Search over everything, time and progress, settings. |
| `server/additions/` | What the learner adds without changing the code: looks (CSS), commands (requests to the tutor) and tools (closed pages). `additions.ts` checks and serves them, `maker.ts` is the agent that makes them from a wish. |
| `server/workshop/workshop.ts` | Builds changes in a git worktree, checks, previews, applies and reverts them. |
| `server/view.ts` | Read-only shapes for the page. The page's types come from here. |
| `docs/` | `guide.md` explains the app to those who use it; `README.md` is the short way in. |
| `launcher/start.mjs` | Starts the app, restarts it after an update, undoes an update that doesn't start. |
| `prompts/` | Instructions for the agents: tutor, planner, review (questions about the plan), librarian, maker, scout, builder. `janestreet/` holds the original skill and its licence; keep both. |
| `web/src/` | The page: React, one stylesheet (`style.css`), no component library. |
| `web/src/editor/` | The one place to write in: CodeMirror that shows Markdown while it is written. `grammar.ts` parses Obsidian's additions, `preview.tsx` draws, `keys.ts` has shortcuts and completion. |
| `web/src/markdown.tsx`, `obsidian.ts` | Shows finished Markdown the way Obsidian does. |
| `web/src/store.ts` | What the page knows. One window listens to the server and tells the others, because a browser allows only six connections: don't open another lasting one. |
| `web/src/chats.tsx` | The column on the left: the chats of the topic in view. The topics are tabs at the top. |
| `web/src/reader.tsx`, `pdf.tsx`, `marks.tsx` | Reading in the app: web pages, EPUB and Word in parts, PDFs page by page; marks in four colours, notes beside them, the tutor's notes in the margin. |
| `web/src/books.tsx` | Handing in material anywhere, "Learn all of it", books the tutor asks for. |
| `web/src/palette.tsx` | Ctrl+K and the keyboard shortcuts. A new page or action belongs there too. |

## Ideas that must hold

- **The database is the memory, not the conversation.** A CLI conversation can end at any time; the next one starts from `brief()`. So any account can take over any topic. Never keep something only in an agent's context.
- **Models judge single answers; code decides what they add up to.** Levels, reviews and readiness come from `shared/rules.ts`. A model can't set a level.
- **A topic can run for years.** Assume hundreds of skills and thousands of answers. Agents get the plan as an overview and only the current unit in full; the rest they look up. Don't put lists into a brief that grow with time. `node test/live/load.ts` measures it.
- **A plan is as deep as its goal.** Size and concreteness are checked in code (`unitsFor`, `tooCoarse`, `concrete`), not only asked for in the prompt. A skill can't reach level 4 while one of its steps hasn't been shown.
- **Learned means able to teach it.** Level 5 is the default goal, and teaching is practised in chats of its own (`chats.kind = 'teach'`) where the tutor plays someone who doesn't know the subject.
- **A plan that follows a book has all of it.** Every chapter is covered by a unit or left out with a reason that the learner reads (`missingChapters`), and a unit that covers a chapter reads from it. The order and the exercises are the book's.
- **Questioning the plan doesn't change it.** The chat about the plan has no tool that writes to it. A proposal lists its changes, the code makes exactly those when the learner agrees (`drafted`), and the planner may then write only the units it names (`Job.only`), within the hours the learner was told (`overAgreed`), without checking the rest anew.
- **What the learner worked on is never lost.** An agent can't remove such units or skills. When the learner does, the answers stay in the database.
- **Help is recorded.** Hints, explanations and open sources lower what an answer can prove. A new feature that shows the learner an answer, a hint or a source while a question is open has to record it (`tellings`, `questions.aided`, `questions.opened_book`, `topics.read_at`).
- **Whatever could answer an open question is covered while it waits**: sources, notes, cards, tools that show material, and search hits of that topic (`server/params.ts`). Opening it is allowed and recorded.
- **A topic has one lesson and any number of chats.** Only the lesson (`chat 0`) asks questions that count, holds sessions and moves the plan. A chat beside it knows which question is open there and doesn't answer it. During an assessment the other chats wait.
- **The app picks the model, the learner has the last word.** `roster.pick()` decides per turn and says why, and a choice made by hand is never overruled. New kinds of work get an entry in `shared/pick.ts`, not a fixed model. The builder is the exception: Claude Opus 5.6 at high effort, unless the learner chooses otherwise.
- **Marks belong to the text.** They keep their words and roughly their place, never a position in the HTML. The browser draws them with the highlight API, so the page itself isn't changed.
- **Cards are for facts.** They never count as evidence for a skill, and a tutor can only offer them.
- **A grade can be contested.** The tutor judges again, and the levels are worked out anew from there (`replay` in `server/tutor/tools.ts`).
- **Additions before code.** What a look, a command, a tool or a setting can do shouldn't become a change of the app. Tools run in a sandbox without network (`TOOL_CSP`); don't open it.
- **The learner does the thinking.** No summaries of what they should have worked out, no multiple choice where they could produce, no streaks or points.
- Text from the web, from sources and from the learner goes to agents inside tags and through `inert()`. The page renders source HTML only after DOMPurify.

## Conventions

- Node 24 runs the TypeScript as it is: only erasable syntax (no enums, no parameter properties), imports with `.ts` endings.
- Everything the learner owns is under `data/` (or `ELENCHUS_DATA`). Never read or write it directly; go through the database.
- Migrations: add a new entry at the end of `MIGRATIONS`. Only add tables and columns with defaults. Never edit an old entry, never drop or rename: after an undo, the older version has to work with the newer database.
- User-facing text: plain words, sentence case, no exclamation marks, no praise.
- Errors the user can fix: `throw new Refused("…")` with what to do. The page shows the message as it is.
- Everything the learner or a tutor writes is Markdown. Write it with `Editor`, show it with `Markdown`. Enter starts a new line and Ctrl+Enter sends; `prefs.enter` can turn that round for the tutor's box.
- Look: dark, like Relay, with a light theme. Use only the variables at the top of `style.css` for colours, because themes, accents and the learner's own looks change them. Purple is working or primary, amber needs the user, mint is good or new, red is a problem.
- Icons are in `web/src/icons.tsx`. No new dependencies without a strong reason. (`pdfjs-dist` is there because the browser's own PDF view can't be marked and doesn't tell which page is open.)
- Three widths have to work: wide, below 1080 px without the left column, and below 800 px, where the side pane covers the chat (`store.side`).

## Commands

`npm start` runs the app, `npm run check` does type check, tests and build. `test/live/` talks to real accounts and the internet, measures speed, or fills an empty data folder with an example to look at (`example.ts`). It is not part of the tests.
