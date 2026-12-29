# Elenchus

An AI tutor that asks instead of telling. Name something you want to learn, and it plans the whole way there, then teaches you by asking questions until you can show that you know it.

There are no streaks and no points. The conversation is the reward.

![Elenchus with several example topics, long and short](docs/today.png)

## Set it up

You need:

- [Node](https://nodejs.org) 24 or newer
- At least one of these command line tools, installed and signed in: Claude Code (`claude`), Codex (`codex`), Antigravity (`agy`) or OMP Pass (`omp`). You don't need an API key.
- [Git](https://git-scm.com), only if you want the app to be able to change its own code

Then:

1. Download the ZIP from the [latest release](https://github.com/Silky777/elenchus/releases/latest) and unpack it, or clone this repository.
2. On Windows, double-click **Start Elenchus.cmd**. On Mac or Linux, run `npm start` in the folder.
3. The first start installs what it needs. Then the app opens at `http://127.0.0.1:4317`.

Elenchus has only been tested on Windows so far. If something breaks on Mac or Linux, please open an issue.

**If it says a tool isn't installed,** but you have it, make a file called `config.local.json` next to `config.json` with the folder it is in, and start again:

```json
{ "toolDirs": ["C:\\path\\to\\the\\folder"] }
```

## What it does

- **Plans to the size of your goal.** One theorem gets a handful of skills. A whole field can get hundreds, each broken into steps.
- **Teaches whole books.** Attach a textbook and write "Teach me this textbook". You read it in the app, mark it and write in the margin, and the plan follows it chapter by chapter.
- **Asks one question at a time.** It explains only after two misses, when you ask it to, or when something can't be worked out.
- **Makes you earn it.** The AI judges single answers and has to quote your own words. The app works out your level from the evidence, so the AI can't just hand you one.
- **Brings things back** after 1, 3, 7, 16, 35, 75 and 150 days.
- **Picks the model.** Each turn gets the account, model and effort that fit it, and you can always choose yourself.
- **Changes itself.** Ask for a different look, a small tool or a new feature in plain words. Nothing is applied until you say so, and you can undo it.

![A learning plan with 12 stages and 657 skills](docs/plan.png)

The [full guide](docs/guide.md) explains everything else, and [AGENTS.md](AGENTS.md) explains the code.

## Your data

Everything you write is stored in the `data` folder on your computer. What you write, and the parts of your sources that the tutor reads, are sent to the AI provider whose account you use.

## Updating

If you cloned it, run `git pull`. If you downloaded the ZIP, unpack the new version and move your `data` folder into it. If your copy has changed its own code, an update can conflict with those changes.

## Credits

The teaching method comes from the [Socratic tutor skill by Jane Street](https://github.com/janestreet/agent_skills), used under the MIT license. Their original text and license are in `prompts/janestreet`.

Elenchus is released under the [MIT license](LICENSE).
