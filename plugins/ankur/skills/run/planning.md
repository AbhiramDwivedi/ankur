Read this when the goal is taken and no approved plan covers it, and again when a plan is sent back.

## 4. Have the design engineer draft the plan

### Size each task

Size each task of the goal as `solo`, `lean` or `full`: the crew's `process` in `plan.json`, `full` when unset.

- `solo`: one agent, with no QC engineer and no red-then-green test.
- `lean`: one or two members, with two required booleans: `qc` (it has a QC engineer) and `red` (it has a red record before its builder starts).
- `full`: a planner, members, a red record, a QC engineer, and opt-in roles below.

The size is your call, one task at a time; the brief's size only sets how deep the brief goes. A design crew may be `lean`.

When you can't size the goal at a glance, start the sizing engineer: `Agent({ subagent_type: "ankur:sizing-engineer", name: "sizing", model: "sonnet", effort: "low", description: "Size the goal's tasks", prompt: "<the goal, <repo>>" })`. It returns one `TASK: <name> | solo|lean|full | <reason>` line per task. Log every size:

```
node <plugin>/bin/factory.ts decide --dir <ankur dir> --line 'size <task> <process>[ qc <true|false> red <true|false>] | <one-line reason>; sizing-engineer <solo|lean|full|none> | none | <followed|overruled>'
```

When every task is `solo`, take the all-solo path below; every other goal goes to "Draft the plan".

### Review each goal item's worth

Before either path, send every goal item the client did not type in this session (from another program manager, a handoff, an earlier report or a queue) to a fresh checking engineer, with a brief whose first line is `Worth review.`. It returns `RECOMMEND: worth | trim | drop` per item, with a reason and the cost. Log each with `decide --checker <n> --recommend <worth|trim|drop>` (`decision-log.md`). A trim or drop that changes the client's goal goes to the client. When the client typed every goal item this session, log `decide --line 'worth review none: <evidence> | <reason> | none | followed'` instead, citing the prompts. `plan-args` refuses until the current run section of `decisions.md` holds one of these lines.

### Run an all-solo goal

An all-solo goal skips plan.js and writes no `plan.json`; the size lines are its approved scope. (In a workspace session, plan it as `full` Workflow crews instead: `workspace.md`, step 6.) For each task:

1. Start one Sonnet agent in its own worktree (`isolation: "worktree"`). Its brief cites the approved scope word for word and carries the shell rules of section 6.
2. Review its diff and its own proof, such as a checker's `OK:` line. This is the task's only gate.
3. Merge the task branch into the target under the merge mode `node <plugin>/bin/factory.ts settings --repo <repo>` prints. In `sequential` mode, have the agent run `git merge <target>` into its branch (never rebase: a rebase rewrites the commits the review saw), then run `node <plugin>/bin/factory.ts gated-merge --repo <repo> --branch <task branch> --ff-only`, never a raw `git merge`, which skips the merge gate. In `single` mode the integrator merges it (section 9).
4. Log the merge with `decide --line`, naming the task, the target and the merged head.

### Draft the plan

The design engineer splits the work into crews; you don't.

**Workflow path.** Use it whenever the session has the Workflow tool, without asking; only the client's own opt-out for this run puts the run on the project manager path.

1. Write the brief below, first line `Mode: plan`, to `<ankur dir>/plan-brief.md`.
2. Run `node <plugin>/bin/factory.ts plan-args --dir <ankur dir> --repo <repo> --brief-file <ankur dir>/plan-brief.md`. Never pass `--type builder=kit:builder --type tester=kit:test-writer` by default: a builder or tester task runs as the persona whose area its files fall in, and a `--type` or a `roles` mapping only hosts a logged fallback for a task no persona covers. It prints `scriptPath`, its copy of `plan.js` in the session scripts dir; `--scripts-dir <dir>` puts the copy elsewhere.
3. Run `Workflow({ scriptPath: <scriptPath>, args: <that output> })`, the `Workflow(plan.js)` call. It runs the design engineer and, when a crew has a `change` or `design` verdict or `approval` is `client`, the checking engineer's verdict review. It returns `designerLabel`, the `REVIEW:` lines, the `Client:` items, `stillDisagree` and `productOwner`. `productOwner` is `{skipped}` or `{judge, verdict: ACCEPT|REVISE|UNCLEAR, revised, open, advice}`. `advice` lists the product judge's advisory lines (overlap with an existing feature, requirements that contradict each other): act on one only by your own ruling logged with `decide`, and never send the plan back for advice alone. An `UNCLEAR` verdict is never read as `ACCEPT`: re-run the review or rule on it. When the revision changes slugs, verdicts, owns or modules, `plan.js` re-runs the checking engineer on the revised plan and returns `recheck`; then copy `recheck.reviews` into `decisions.md` instead of the top-level `reviews`. A gameable acceptance test, or a spelling pin (a test that greps the literal text of a source file instead of pinning a test's title and outcome), sends you back to step 2 with the findings. An `uncovered` result means an extend pass first (below), then step 2.
4. Run `plan-write --dir <ankur dir> --transcript <the plan.js run's transcript dir> --label <designerLabel>`. It writes `plan.json` (with `approvedAt: null`) and `plan.md`. When it refuses because a crew of an earlier plan is `running` or `planned`, finish or drop that crew first.
5. Run `plan-check --dir <ankur dir>`. On a failed `plan-check`, resume once: rerun `plan-args` with `--fix <file holding the errors>`, then `Workflow(plan.js)`, `plan-write` and `plan-check`. A second failure goes to the client with the errors.

**Project manager path.** Start the design engineer in the foreground and read its hand-back directly:

```
Agent({
  subagent_type: "ankur:design-engineer",
  name: "designer-plan",
  model: "opus",
  effort: "medium",
  description: "Draft the run's plan",
  prompt: "<the brief below>"
})
```

The brief's first line is exactly `Mode: plan`: only then does the hook write `<ankur dir>/plan.json` and `plan.md` from the hand-back, with `approvedAt: null`. Create a marker with `mktemp "<ankur dir>/plan-mark.XXXXXX"` before each plan design engineer, and after its hand-back check with `find "<ankur dir>/plan.json" "<ankur dir>/plan.md" -newer "<marker path>"` that both files are new; if not, check the hand-back's two blocks yourself and start a fresh one. To send a plan back, start a fresh design engineer under the next unused name (`designer-plan-2`, then `-3`) with the same brief plus what's wrong.

The brief gives, in either path:

- the shell rules (hard rail 3), because the worktrees plugin gives the design engineer a worktree although the call names none;
- the goal, with no crew or stage count: the design engineer splits by need;
- the context checkpoint: subagent-limits' `nudgeAtK` under `pluginConfigs` in `~/.claude/settings.json` when you can read it, else 300K. The design engineer plans each project manager for at most half of it;
- the persona inventory from section 2, and whether the project has a `product-owner` judge;
- when the brief ran: the requirements path (`requirements.md`) and the R-ids this run accepted (`requirements` in `<ankur dir>/brief.json`);
- the ankur dir, the architecture doc's path, `maxParallelCrews`, `reworkAllowance`, and the plan schema `<plugin>/docs/plan.schema.json`;
- the promptOverrides line, when a design-engineer file is set.

Send the plan back if:

- `approval` is wrong: it must be `"client"` when a client trigger (below) applies, a `LONG-TERM-COST` line is open, or your brief said so, and `"auto"` otherwise;
- a stage after the first has no `Why stage <n>: <crew> needs <crew>'s merged <what>` line in `plan.md`, or names no real dependency. `plan-check` lists such stages under `warnings`;
- a crew's estimated project-manager context is over half the checkpoint, or crews could merge and stay within it;
- a crew has an acceptance test it can game: it must run code the crew doesn't own, or tests a test-writer writes before the builder starts, which the builder may not edit;
- a crew can't run its acceptance test with its own access (`acceptanceTestProved` is false; `plan-check` lists it under `unproved`);
- an R-id of this run is neither served by a crew in the `Requirements` column nor listed under `Unserved:` in `plan.md`.

### Extend the doc for uncovered domains

A design engineer that finds a domain no doc section covers hands back `UNCOVERED: <domain> | <why>` lines and no plan. Log each line, then for each domain:

1. Start the design engineer in the foreground as `designer-extend` (then `-2`, `-3`), Opus at effort `medium`, with first line `Mode: init`, then `Extend pass.`, the domain and its reason, `<repo>`, and the architecture doc and ADR directory.
2. Commit the pass on its own on the target: `git switch <target>` if needed, `git add` only the doc and the ADR paths its report lists, check `git status --porcelain`, and `git commit -m "docs(arch): extend <domain>"`. Never mix an extend pass into crew work.

Then start a fresh plan design engineer with the same brief.

### Client triggers

Put the plan to the client, in section 5, only when:

- the checking engineer disagrees with a verdict and the design engineer's reason doesn't settle it;
- a change breaks a declared principle;
- a change adds an external service or a recurring cost;
- a change alters a stored data shape in a way that's hard to undo.

The checking engineer's `Client:` line says whether one applies. A `REVIEW: disagree` alone does not send the plan back. On the project manager path, run the verdict review yourself only when a crew has a `change` or `design` verdict or `approval` is `client`: a fresh checking engineer gets the goal, `plan.json`, `plan.md` and the architecture doc, and answers each verdict with `DESIGNER:`, `REVIEW: agree | disagree`, `Reason:` and `Client:` lines. Log them. This checker review runs in parallel with plan approval and is not a gate. Send the plan back only for a gameable acceptance test the design engineer missed, a spelling pin it missed, or a crew contract with a requirement that no Requirement line covers or that no assertion of the acceptance test proves.

### Have the product owner review the acceptance criteria

This runs only when the project has its own `product-owner` persona; `plan.js` runs it on the Workflow path and you run it on the project manager path. A loaded product-owner persona judges a plan only when it is read-only. An inlined read-only persona always runs as `ankur:judge`, a read-only host agent (declared read-only to kit's manifest), with the persona body inlined; it never runs as `general-purpose`. Bash can still write, as for every read-only ankur agent. The review is skipped when the checking engineer already disagrees. Its brief's first line is `Plan review:`, followed by `plan.json`, `plan.md`, the requirements path and the feature map path when the file exists. It returns `PO: ACCEPT` or `PO: REVISE` with numbered findings, each `<n>. <crew>: <what>. Fix: <fix>`. It rejects acceptance criteria that only prove the code runs: no realistic data, no automated grader for AI output, no check a user would recognise, or a requirement with no acceptance test. On `REVISE`, start a fresh plan design engineer with the findings, once. A second `REVISE` is not sent back: you rule on its findings and log them, and in a client run they go to the client with the plan.

### Decide the rest of each crew

`plan.md` proposes each crew's high-impact paths, stress test and resource slice; you decide those, and they go in the goal file. For each crew, decide:

- **process**: log one size line per crew, as in "Size each task".
- **members**: role, agent type, model and effort. Builders and test-writers run on Sonnet, at effort `low` for lookups and mechanical edits and `medium` for well-specified work. QC engineers, stress tests, writers and the design engineer run on Opus at effort `medium`. When a Sonnet builder fails twice on one check, an Opus agent finds the root cause without writing code and a fresh Sonnet builder gets its analysis. Commands, not members, run checkouts, merges, patch-id comparisons and test runs. Every member brief names the exact files and functions. No member runs at `high` or `xhigh` unless the client asks for it. A full crew, and a lean crew whose `qc` is true, has one QC engineer (`ankur:qc-engineer`); the QC engineer is the review.
- **opt-in roles**: each joins a crew only on its trigger. A crew gets a stress test (`ankur:stress-engineer`, `agents/stress-engineer.md`, whose job is to break the crew's work) only when its owned paths include auth or permission code, money or payment code, a stored data migration or schema change, code that deletes stored data, CI or deploy config, or a lockfile, or its work type is `migration`, or the client asks. A crew on those paths gets one only when a named high-risk behaviour there is not covered by its pinned tests: the goal file's `## Stress test` section names that behaviour, or says `no` and why the pins cover it. A `migration` work type and the client's ask need no named gap. A UX engineer joins a crew that adds a new user-facing screen, page or flow. A writer (`ankur:writer`) is the builder of a crew whose deliverable is documentation. A commissioning engineer (`ankur:commissioning-engineer`, Sonnet, `medium`) joins a crew whose goal includes a deploy when `deploy` is set. A design crew exists only for an open design question two or more crews depend on.
- **high-impact paths**: the auth, money, stored-data, CI and lockfile paths the crew touches. The client reads them in the report.
- **resources**: a database or temp directory of its own, and its ports as exactly one of two lines. With a `.claude/worktree-setup.*` in the repo: `ports: the crew's worktree slot (PORT_BASE to PORT_BASE+9, from .claude/worktree-setup.*)`. Without one: `ports: none (no .claude/worktree-setup.*; worktrees gives no PORT_BASE)`. Never invent a port range: two crews on one invented range collide.
