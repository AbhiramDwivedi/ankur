# ankur

![A young seedling with two staggered leaves growing out of dark soil](plugins/ankur/docs/ankur.webp)

A Claude Code plugin that grows a project-specific software factory, then uses it to ship production-grade code. It builds the agents, skills, architecture doc, ADRs and quality gates the project needs, then uses them to build goals in parallel crews, each in its own worktree, checked by tests and a QC engineer.

## What the name means

Ankur (अंकुर) is Sanskrit for "sprout". A sprout starts small and grows into a plant shaped by its own soil, and ankur grows the same way inside each project. It starts small, with nothing tied to one stack or domain, and that is why it works across domains. Every domain and every project needs its own way of building software, so ankur grows into the one that fits yours: your business domain, your codebase and your conventions. `/ankur:init` plants it with your architecture doc, your ADRs and agents for your stack, and after every run the retro proposes changes to your config from what the run learned, so it keeps growing with the project.

## Why ankur beats a plain Claude Code session

Hand plain Claude Code a big goal and you get one agent, one context window and one opinion: it writes the code, writes the tests after, and tells you it's done. ankur turns the same goal into a team that plans, builds in parallel and proves every change before it lands.

- **Parallel crews, real speed.** The goal splits into crews that build at the same time, each in its own git worktree on the files it owns, up to 4 at once by default. Merges land one at a time, and each later crew pulls in the target and re-runs its checks first, so parallel work never tramples itself.
- **Proof, not promises.** Tests are written first, from your requirements, and must fail before the builder starts; the builder can't touch them. A QC engineer that never saw the build rules `PASS` or `FAIL` from the diff and the test output, and a hook blocks every merge without a `PASS`. No agent grades its own work.
- **A factory built for your project.** `/ankur:init` writes your architecture doc and ADRs from the code you already have, and proposes persona agents for your stack, each with standards QC can check. Every plan is drafted against that architecture, and a change that breaks an interface gets an ADR before anyone builds on it.
- **A fresh context for every job.** Each crew starts clean, sized to one job, and the run's state lives on disk (`plan.json`, goal files, `decisions.md`), so nothing is lost to compaction halfway through.
- **It keeps going without you.** A hook catches a stalled agent within 15 minutes, crews wait for free memory instead of overloading the machine, and the run wakes itself after a usage limit resets (built and tested, not yet seen after a real limit stop). `/ankur:run --next` runs a queued item with nobody at the keyboard and saves every call that's yours for your inbox.
- **It asks you only what matters.** Questions come in one round, and only the ones whose answer changes the work: a stored data shape, an external service, a user-facing surface, security or a recurring cost. It settles everything else from the repo or a sensible default, and logs the call.
- **It gets better every run.** Every stall, rejection and spawn is logged, and the retro turns those counts into proposed changes to your ankur config.

## How a run works

You give your Claude Code session a goal with `/ankur:run`. That session becomes the program manager (PM): it sizes the goal, asks you only what the repo can't answer, and logs every decision it makes.

1. **Plan.** A design engineer splits the goal into crews and stages against your architecture doc and ADRs, and runs each crew's acceptance test once to prove it works. A plan that changes the design waits for your approval.
2. **Build.** Each crew works in its own git worktree, on the files the plan gives it. A test-writer goes first, and its tests must fail before the builder starts. A larger crew is led by its own project manager; a crew of one or two members can run without one.
3. **Check.** A read-only QC engineer that never saw the build rules `PASS` or `FAIL` from the diff and the test output. High-risk work, such as auth, money or a data migration, gets one stress-test round first.
4. **Merge.** Crews that pass merge one at a time, and a hook blocks any merge without a `PASS`.
5. **Retro.** Every run end counts stalls, rejections and spawns. Every fifth run, or sooner when a fixed problem comes back, a full retro turns those counts into config changes.

### Keeping a long run going

- **Machine capacity.** Before a crew member starts, ankur checks free memory (2 GB by default, set with `ANKUR_MIN_FREE_MB`) and holds the crew if there isn't enough. `maxParallelCrews` (4 by default) caps how many crews run at once, and `heavySlots` caps how many test suites run together.
- **Stalled agents.** Every minute, a hook looks for crew agents that have made no tool call or model request for 15 minutes and wakes the PM about each one. This check is a script, so it costs no tokens.
- **Usage limits.** When the five-hour usage window runs out mid-run, the plugin wakes the PM two minutes after the reset. This wake hasn't yet been seen after a real limit stop.

The manual's [Who calls whom](plugins/ankur/README.md#who-calls-whom), [Roles](plugins/ankur/README.md#roles) and [What the hooks do](plugins/ankur/README.md#what-the-hooks-do) sections have the details.

## Built to spend tokens where they count

Several agents working at once spend more tokens in total than one session, and finish sooner. ankur makes each of those tokens earn its place:

- **The right model for each job.** Every agent starts with an explicit model and effort, and the hooks refuse a spawn inside a crew that leaves either out. In plain Claude Code a subagent inherits your main model, often the costliest. In ankur the cheaper Sonnet writes all the code, Opus only plans and judges, and the lightest model, Haiku, is called in only to advise on machine capacity when a crew is held.
- **Medium effort by default.** QC engineers, stress tests and writers run at medium effort; high effort needs your explicit call.
- **No process a job doesn't need.** A crew of one or two members runs with no project manager, and the stress test runs only for high-risk work.
- **No endless loops.** A crew gets one repair round after a QC `FAIL` by default (`reworkAllowance`). A builder gets two tries at a failing check, then an Opus agent finds the root cause, writing no code, and a fresh builder starts from it. If that builder fails twice too, the crew reports `BLOCKED:` instead of burning tokens.
- **Review that ends.** The QC engineer fails a crew only for broken behaviour, a security problem, a data loss risk, a missed goal or work outside the goal. Style and opinions go in its notes and never trigger a rebuild.

### Spend you can see and cap

ankur states no price of its own. `factory cost` reads the token counts of a run and turns them into dollars with a price table that you supply in the `pricing` key of `.claude/ankur.json`. A model with no entry in your price table shows as unpriced, never as zero. The run total counts spend since the plan was approved; before approval, or when a model is unpriced, it is missing, never 0.

To cap spend, set the `budget` key in `.claude/ankur.json`: `runUsd`, `crewUsd`, `sessionUsd` and a per-work-type `crewUsd`, all in dollars from your price table. ankur checks the run and crew caps before each crew member starts, so a crew can go over by one member's spend. A crew at a cap is held and asks you to raise it, and so is a crew whose spend can't be priced, so give every model the run uses a `pricing` entry. Planning spend counts only against `sessionUsd`. The caps are in dollars, so they don't track a Claude subscription's usage window.

## Status: alpha

ankur is in alpha. The engine works: you can install the plugin and run goals from the Claude Code CLI with `/ankur:run`. The factory floor (the optional status view of a run inside Claude Code: a band above the prompt and the `/floor` pane) is a work in progress, so expect rough edges in how it looks and what it shows.

## Install

There are two ways in. Option 1 is the plugin alone. Option 2 adds the ankur UI, which runs on top of the plugin. Run each command on its own line, in any shell on macOS, Linux or Windows.

### Option 1: the engine alone

The engine is the ankur plugin, which you drive from Claude Code. Add the claude-ops marketplace first. ankur depends on three claude-ops plugins, and `claude plugin install ankur@ankur` installs them with it. One of them is kit, which builds the project's team of agents, and `/ankur:init` runs kit's set-up for you.

```sh
claude plugin marketplace add AbhiramDwivedi/claude-ops
claude plugin marketplace add AbhiramDwivedi/ankur
claude plugin install ankur@ankur
```

Without the claude-ops marketplace, ankur fails to load. To fix it, add that marketplace, then reinstall ankur.

### Option 2: the ankur UI on top of the engine

The ankur UI is a local web page that runs on top of the engine. One Node process on your machine hosts a Claude Code session with the ankur plugin loaded, and the page shows the run live: your conversation with the project manager, the crews at work, and what needs you. It listens on `127.0.0.1` only and asks for no API key of its own.

It needs Node 24 or later, a git repo to run ankur in, and a logged-in Claude Code, because it drives your local Claude Code on your existing login. The UI is not part of the plugin install, so clone this repo, then install, build and start it from the repo root:

```sh
git clone -b main https://github.com/AbhiramDwivedi/ankur.git
cd ankur
npm --prefix ui ci
npm --prefix ui run build
npm --prefix ui start
```

The server prints one line, `ankur-ui listening on http://127.0.0.1:<port>/?token=<token>`. Open that whole URL in your browser. The page starts with no repo open: type the full path of a git repo into its "Repo path" field, or pick it with "Browse…", and open it. To start from a repo you don't have yet, use "Or clone a repository": give its URL and, if you like, the folder to clone into, and the page clones it with your own git and opens it. A private repo needs an SSH key or a git credential helper that is already set up, because git is never asked to prompt for a password. You can open several repos, one workspace each, and switch between them in the page. A workspace with no session going can resume one of the repo's earlier Claude Code sessions from "Resume an earlier session" in its Conversation tab, and "Copy resume command" gives the command that resumes it in a terminal. After you stop a session, the workspace row's "Resume session" button continues the newest earlier one. A request that waits for you is approved by clicking Approve on a question card, in the UI and in the terminal.

![The ankur page with two open workspaces in the left rail, the conversation with the project manager, a card waiting on your answer, and the crews at work](plugins/ankur/docs/ankur-ui.webp)

[ui/README.md](ui/README.md) has the flags and how to stop it.

## Update

To move an existing install to a new version, update the marketplace, then the plugin. Installing again does not do this: it reports that ankur is already installed and leaves the old version in place.

```sh
claude plugin marketplace update ankur
claude plugin update ankur@ankur
```

Then restart Claude Code. The new version loads on the restart.

## The factory floor: watch your crews at work

"Floor" is short for factory floor, the part of a factory where you walk the lines and see what each one is doing. In ankur it is an optional status view inside Claude Code: it shows where the run stands, how each crew is doing and what is waiting on you. You don't need it to run ankur. The run works the same whether you look at it or not, and a `claude -p` run never shows it. It ships inside the plugin, so Option 1 is enough and there is nothing extra to install.

- **The band.** While a repo holds a run, one line above the prompt shows the goal, the stage timeline, how many crews are running or stuck, how many items need you, and an `f: Floor` button.
- **The pane.** Type `/floor` to open it beside the chat. Its tabs are Crews, Your move, Decisions, ADRs and Design. Every tab and action is a button you can click or press by the key drawn beside it.
- **Acting from Your move.** Approve or reject a plan, answer a question in your own words, or restart, re-plan or ask about a stuck crew. Each action first shows the exact line it will use. Confirm puts that line in your prompt box and sends nothing: you press Enter yourself.

The floor only reads the run. It never writes to the run folder or the inbox. It starts only in a session with a person at the prompt, so a `claude -p` run shows no band. What tests cannot check, such as the desktop app, remote control, macOS and Windows, is in the hand checklist [plugins/ankur/docs/floor-verify.md](plugins/ankur/docs/floor-verify.md).

## When not to use ankur

ankur is the wrong tool for a small change. A one-file edit, a typo, a rename or a quick fix is faster and cheaper in a plain Claude Code session: ankur would plan it, start a crew and run a QC check for a change you can read in a minute. It also does not fit work with no tests to run, because the crews prove their work with tests.

Use ankur for a goal big enough to split into parts that can be built at the same time.

## Future enhancements

1. **Make it look good in Claude Code.** Polish the factory floor's band and pane so a run reads well beside the chat.
2. **Prompt tuning and more testing.** Tune the agents' prompts against real runs, and test the paths that haven't yet run live.
3. **Run on other harnesses.** Run ankur on agy, Codex and Cursor as well as Claude Code.
4. **Run through the API.** Run ankur against the API directly, without an interactive harness.

## Read more

The manual is [plugins/ankur/README.md](plugins/ankur/README.md). The release history is in [CHANGELOG.md](CHANGELOG.md). The UI source is in `ui/`, and its setup is in [ui/README.md](ui/README.md).

ankur is released under the license in [LICENSE](LICENSE).
