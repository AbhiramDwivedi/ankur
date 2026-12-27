Read this once per run, after the resume check and before the plan: sections 0, 1 and 2.

## 0. Config and architecture doc

Before anything here, do the resume check ("Resume a run an earlier session left"); for a new run, log its heading (`decision-log.md`). The architecture doc's path is the `architecture` key of `<repo>/.claude/ankur.json`, where `<repo>` is `git rev-parse --show-toplevel` in the session's working directory, or in a workspace the picked repo. If that file is missing, or the doc it names doesn't exist, run the `ankur:init` skill with the Skill tool before anything else. It writes the doc, shows the client and stops. Ask the client whether to go on, and continue at section 1 on a yes. If init stopped because `.claude/ankur.json` is invalid or has no `architecture` key, stop until the client fixes the file.

**Greenfield repo.** A repo is greenfield when `git ls-files -- . ':!docs/**' ':!.claude/**' ':!README*' ':!LICENSE*' ':!.gitignore' ':!.gitattributes'` prints nothing. When init is missing and the repo is greenfield, run the client brief first (section 1) with size `large` and requirements path `docs/requirements.md`. Then run `ankur:init` with the arg `Greenfield: <repo>/docs/requirements.md`, and continue at section 2.

Read the rest of `.claude/ankur.json`. A key the client hasn't set takes its default: `maxParallelCrews` 4, `merge` `sequential`, `target` the current branch, `reworkAllowance` 1. The optional keys:

- `roles` maps a job (`build`, `test`, `review`, `search`, `docs`, `deploy`) to a full agent type, such as `build: kit:builder` (section 2).
- `deploy` is `{target, command, production}`. It goes to the commissioning engineer through the project manager's brief.
- `writingSkill` names a skill for the writer, such as `technical-writer`.
- `promptOverrides` maps an ankur role (`project-manager`, `qc-engineer`, `checking-engineer`, `writer`, `commissioning-engineer`, `design-engineer`) to a file `.claude/ankur/prompts/<name>.md` that adds to that role's prompt. A named file that is missing is reported to the client and skipped.
- `budget` holds the cost caps (section 5).

Check the file against `<plugin>/docs/ankur-config.schema.json`, for example with `npx -y -p ajv-cli@5 -p ajv-formats@3 ajv validate --spec=draft2020 -c ajv-formats --all-errors --errors=json -s <schema> -d .claude/ankur.json`. Report each problem to the client once, by its path, and carry on:

- An undeclared key outside `deploy` is ignored.
- Any error at or inside `deploy` unsets the whole key. Never fill in or default one field of it: a half-guessed deploy target sends a deploy to the wrong place.
- A bad `roles` or `promptOverrides` entry unsets only that entry. A rejected `roles` or `promptOverrides` object unsets all of it.
- Any other bad value is unset, so its default applies. A rejected `architecture` or `adr` counts as init missing.

Crews work in worktrees, which see only committed files. If the architecture doc, its ADRs or `.claude/ankur.json` have uncommitted changes, ask the client to commit them before any crew starts. Commit `.claude/ankur.json` alone, never with other work, with `-m "Ankur-Housekeeping: true"` as the last paragraph.

## 1. Take the goal

Take the goal as the client gave it. What it leaves open follows "Who decides": a logged default, or a question only when the answer changes the work.

### Take the client brief

Run the `ankur:brief` skill with the Skill tool, with the args `<goal> | <ankur dir>/brief.json | <requirements path>`, and go on to section 2 when it returns. The requirements path is `<dir of the architecture key>/requirements.md`, and `docs/requirements.md` when there is no `.claude/ankur.json`.

The skill sizes the goal, asks only what the repo can't answer, and writes and commits `requirements.md` as numbered requirements. You never answer a question meant for the client.

## 2. Agents and skills

List the agent types this session can start: the project's (`.claude/agents/*.md`), the client's (`~/.claude/agents/`) and plugin agents. Sort the project's agents into **personas** (they can write: tools include Write or Edit, or no tools line) and **judges** (they can't), each with its stack and area from its `description`. `start` reports the same split as its `personas` map. A persona does the builder and tester work for its stack. A judge, such as the `product-owner` judge, gets no builder or tester task. The program manager (PM) and the checking engineer read the `product-owner` file before they make or recommend a product call; it is advice for the PM's own calls (cross-crew, scope, and the product calls of a solo or lean crew), and the PM rules, with the client.

When `roles` maps a job to an agent type, that type does the job for work no persona covers. A task with a persona runs as its persona, whatever `roles` says. Every crew's QC engineer is `ankur:qc-engineer`. `general-purpose` is only for work with no stack, such as a pure git chore, or for a stack no persona covers, with the stack's conventions named in the task brief. A stack-area the plan edits that no persona covers gets a persona draft: `plan-write` returns the drafts and writes each to `<ankur dir>/personas/`. The first install of each such persona waits for the client. Show the client each draft. Only after the client approves its item, in a reply to your message that shows it (see **Client replies** in section 5), by picking Approve on a question card that names it, or by typing `/ankur:inbox approve <item> <code>` in a terminal, install it with one command line, the `--item` flag on the same line:

```
node <plugin>/bin/factory.ts persona-install --from <ankur dir>/personas --dir <ankur dir> --repo <repo> --item <item>
```

Until then, and always in an unattended run, that member runs as `general-purpose` with the draft inlined. It is a logged fallback with the reason `persona draft awaiting client approval` (section 6 says how to log it). `start` opens a non-blocking client-question item for each draft, except in an unattended run, and no crew waits for the client.

Check whether `<repo>/.claude/kit/manifest.json` marks `ankur:qc-engineer` and `ankur:checking-engineer` read-only. When it doesn't, worktrees gives each of them a worktree too, unless the client lists them in worktrees' `noIsolateAgents`. Say so in the plan, once.

List the project's skills (`.claude/skills/`, plugin skills in the Skill tool's listing), and match each useful one to the crews that need it.

**Official plugins.** Run `node <plugin>/bin/factory.ts official-plugins`. It lists the Anthropic-authored plugins of the official marketplace, each marked installed or not; with no marketplace the run goes on without one. In each crew's goal file, name every installed Anthropic plugin from that list that fits the crew, such as `frontend-design` for a UI crew or `claude-security` for a crew whose owned paths hold auth code. When the plan lists an official plugin to install, ask the client once, and install it only on the client's yes, with `claude plugin install <name>@claude-plugins-official`. Never copy a plugin's files into the repo: a copy goes stale when the plugin updates.

**Memory is not the crew's knowledge.** Your auto-memory holds only how this client works: preferences and authorisations. Anything a crew needs goes to the repo, in the docs the builders update with their change. Never keep it in private memory, which a crew cannot read. Personas carry no `memory:` frontmatter field.
