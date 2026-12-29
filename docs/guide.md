# Elenchus: the full guide

A tutor that asks instead of telling, for anything you want to learn over weeks and months. It runs on this computer, on your own Claude, Codex, Antigravity and OMP Pass accounts. It needs no API key.

*Elenchus* is the name for Socrates' way of questioning.

## Start

Double-click **Start Elenchus.cmd**, or run `npm start`. The app opens in its own window at `http://127.0.0.1:4317`. Close the black console window to stop it.

You need [Node](https://nodejs.org) 24 or newer and at least one of the command line tools, signed in: `claude`, `codex`, `agy` (Antigravity) or `omp` (OMP Pass). [Git](https://git-scm.com) is needed only for the workshop.

## How learning works here

1. **Name a topic.** Say what you want to be able to do with it, and add books, files or links if you have material.
2. **Learning plan.** A planner asks you what it needs to know, as much as you like, looks at how the subject is really taught and sets out the whole way to your goal. You look it over and change what doesn't fit.
3. **Diagnostic.** A few questions find the place in the plan where you should start.
4. **Lessons.** One question at a time. The tutor explains only after two misses, when you ask it to, or when something can't be derived.
5. **Reviews.** A skill comes back after 1, 3, 7, 16, 35, 75 and 150 days.
6. **Checkpoints and final assessment.** A stage has a checkpoint, which opens when its skills have reached your goal and held through a review. When every stage is passed, the final assessment opens.

The goal is that you could teach it to someone else, unless you set another one. So every skill ends with an edge case and an explanation from memory. You can also practise teaching: in a chat of its own the tutor plays someone who doesn't know the subject yet, and you explain.

For something small you can also start right away, without a plan. The tutor then sketches a short map of skills.

## Learning a textbook

Attach a book and write "Teach me this textbook". The planner takes the book's own order and exercises, and every chapter becomes part of the plan. If it leaves one out, the plan says which and why. You read a section, work out the ideas with the tutor and solve the book's exercises.

It works with EPUB, PDF, Word, web pages and text. You can also do it from a book you are reading ("Learn all of it"), or ask for it in a chat. If the tutor or the planner wants a book you don't have yet, it asks for it and says what for.

## Topics and chats

The topics you have open are tabs at the top of the window. On the left are the chats of the topic in view: its **lessons**, and any others you open beside them, for example to ask something without disturbing the lesson. A chat knows the plan and your answers. It won't give away a question that is waiting in the lessons.

**Today** puts together what is worth doing now, in the time you have: reviews, reading, cards and the next lesson.

## The plan

A plan has stages, units, skills and steps, as many as the goal needs. One theorem may take a single stage with a handful of skills. A field learned from the ground up can take a dozen stages, hundreds of skills and thousands of steps, and years of work.

- The planner first asks you questions, from a few up to several rounds with small tasks. You choose how much it may ask, and you can stop at any time. Then it writes the outline to the very end of the goal, and the units one after the other. You can start as soon as the first stage is written.
- Of a very long plan, the units furthest away stay outlined. The planner writes them when you get closer, using what is known about you by then. It does that by itself after a session, and it uses your account like a lesson does.
- **Question the plan** opens a chat about the plan as a whole, before you agree to it or at any time later. Ask why it goes in this order, what is missing, where it stays on the surface, or how it compares with a good course. Talking changes nothing. If something should be different, you get it as a proposal that says what would change, what it costs in hours and what builds on it. Only what you agree to is changed, and the rest of the plan stays as it is.
- You can edit stages, units, skills and steps yourself. For something larger, **Have it revised**: the planner then goes over the whole plan by what you say. What you have worked on stays.
- "What builds on what" shows the skills of a stage as a drawing.
- With a date and hours a week, the plan says whether both can be kept.
- You can take units in another order, or press **Test me on it** for something you already know.
- If the planner is interrupted, it goes on where it stopped, with any of your accounts.

The hours and dates are estimates. After two weeks of work they follow your own pace.

## Levels

Levels move only on evidence. The tutor grades single answers and has to quote your words. The app works out the level from the grades:

| Level | Meaning | What it takes |
|---|---|---|
| 1 | Heard of it | A first answer |
| 2 | Can follow along | Two right answers, one without help |
| 3 | Can do with help | Also one where you use the idea |
| 4 | Can do independently | Three right answers without help, of two kinds, one from memory, and every step of the skill shown |
| 5 | Can teach it | Also an edge case and an explanation, both from memory |

Only right answers since your last wrong one count. Missing a review costs a level.

Think a grade is wrong? Press **Contest** below it and say why. The tutor judges the answer again, and if you are right, the level is worked out anew from there. Until an answer is graded, you can take it back.

## Writing

Every place to write in takes as many lines as you need and shows Markdown while you write, the way Obsidian does: headings, lists, tasks, tables, code, `$formulas$`, `==highlights==`, `> [!note]` boxes, footnotes, mermaid diagrams, `[[links]]` and `#tags`. **Enter** starts a new line and **Ctrl+Enter** sends. If you prefer it the other way round, change it in the settings.

Type `[[` to link, `/` at the start of a line for commands, and `\` inside a formula for its signs. Press `?` anywhere for all shortcuts and **Ctrl+K** to find or do anything.

## Notebook and memory cards

The **notebook** holds your notes in all topics. They link to each other and to sources, skills and units. You can take in Markdown files, and write everything out as a folder that Obsidian opens (`data/vault`).

**Memory cards** are for what simply has to be known: words, names, symbols, dates. A line `front :: back` in a note is a card, `:::` makes one for each direction. The tutor may offer cards, and you choose which to keep. They come back shortly before you would forget them. They don't count for the level of a skill. You can type the answers, and bring decks in from Anki or take your cards there (`.apkg`).

**Progress** shows your hours, what comes back in the next weeks, and what you have reached. There are no points and no streaks.

## Reading

Each topic has a library for books (EPUB, PDF, Word), web pages, arXiv papers, videos, Markdown files and pasted text. Everything opens beside the lesson and remembers where you were. Select some text to mark it in one of four colours, write beside it, ask about it, make a card of it or have it read out. The tutor can write in the margin too, and assigns passages to read when they are due.

You can attach files and pictures to any message, and draw or speak an answer.

**Find material** lets an agent search the web, and every link is opened before you see it. While a question is waiting, sources and notes are covered. You can open them, and that answer then doesn't count as known from memory. A review soon after reading counts as helped, so the skill stays due.

## Which model does what

The app chooses the account, the model and the effort for every turn: by how hard the turn is, by what is left of each plan, and by how often a model had to be corrected here. A quick question gets a quick model, and a plan or a contested grade a strong one. If an account runs out, the next one goes on. Beside every reply stands who gave it and why.

You can choose for yourself at any time, for one topic below the conversation or for all under **Who does what** in the settings. There you also set what each model may be used for, and whether the choice leans towards the best or towards saving. The builder in the workshop is Claude Opus 5.6 at high effort until you choose another.

**Jev** is a small model that comes with OMP Pass and judges in under a second. If OMP Pass is signed in, the app lets it check whether a reply gives the answer away, whether an answer takes care to grade, and whether what you typed on a card is right. It gets the text in question, with keys, mail addresses and your user name taken out. You can switch it off in the settings.

## Making it your own

Say in the workshop what should be different, in your own words. What fits one of these is made at once, usually in under a minute:

- **Looks** change colours, type and spacing.
- **Commands** are requests to the tutor that you make again and again. They stand above the answer field and behind `/`.
- **Tools** are small things to work with beside a lesson, such as a function plotter or a piano keyboard. They run closed off, without access to the internet or your data.
- **How you want to be taught**, for all topics or one: language, pace, tone, where examples come from.

You can edit each by hand, go back to an earlier version, switch it off or delete it. If a look makes the app unusable, open `http://127.0.0.1:4317/?plain`.

## Workshop

Everything else needs a change to the app itself, and it can make that too. Ideas come from you, from the tutor when something gets in the way, and from an agent that looks at how the app is used. When you press **Build it**, an agent makes the change in a copy of the app. The app then runs its tests, builds the page and starts the changed version once. You can try it, read what changed, apply it, and undo it later. If a new version doesn't start, the launcher undoes the change by itself.

The first build turns this folder into a git repository, so that every change can be undone.

## Your data

Everything is in the folder `data`. A backup is made every day and before each update, in `data/backups`. What you write, and the parts of your sources that the tutor reads, go to the provider of the account you chose.

## Settings in files

`config.json` holds the port and extra folders in which to look for the command line tools. Put what is only true for your computer into a file `config.local.json` beside it, in the same form. Git ignores that file, and what it says goes first.

## Credits

The teaching method follows the [Socratic tutor skill by Jane Street](https://github.com/janestreet/agent_skills), MIT licence. The original text and licence are in `prompts/janestreet`. `AGENTS.md` explains the code.
