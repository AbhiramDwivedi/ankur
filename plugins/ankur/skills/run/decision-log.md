Read this at the start of a new run and before you start a checking engineer.

## Decisions and the decision log

When a new run starts, log its heading first: after the resume check ("Resume a run an earlier session left") finds no run to resume or the client says to drop it, and before section 0's init, the client brief and the first decision line. Never log a heading in a session that resumes another session's run: the resumed run's folder already has its own. Log it with `node <plugin>/bin/factory.ts decide --dir <ankur dir> --run '<goal>'`, with the goal as the client gave it, on one line. It appends `## Run <start> | <goal>` to `<ankur dir>/decisions.md`. The `/floor` view counts the session as a run from this heading on.

Under it, log one line per decision with `decide --line` (the form is in "Who decides"). The recommendation is the checking engineer's, or `none`. The outcome is `followed`, `followed (deferred)` or `overruled: <reason>`. A decision is one line of four fields, so a longer note goes in a work file the line names. A checking engineer's recommendation is logged with `decide --dir <ankur dir> --checker <n> --recommend <value> --text '<item and reason>' --outcome '<outcome>'`, which appends `checker-<n> RECOMMEND <value>: <text> | <outcome>`.

`decisions.md` is written only through `factory.ts decide`, which stamps the time, never by hand through Edit, Write or a Bash redirect; the plugin refuses a hand write. Lines about a goal added mid-run (section 7) start their decision field with `[<id>] `.

## The checking engineer

A checking engineer runs only where this skill names one: the worth review (section 4), the verdict review of a plan with a `change` or `design` verdict or a `client` approval, and the gate of an unattended run. Start a fresh one for each batch, numbered `checker-1`, `checker-2` and so on:

```
Agent({
  subagent_type: "ankur:checking-engineer",
  name: "checker-<n>",
  model: "opus",
  effort: "medium",
  description: "<what it reviews>",
  prompt: "<the items, fenced>. Plan: <ankur dir>/plan.md. Decision log: <ankur dir>/decisions.md."
})
```

It runs outside every crew, so the plugin doesn't save its report: read its hand-back directly and log each recommendation with `decide --checker`. When `promptOverrides` sets a checking-engineer file, every checking engineer brief adds: "Read `<path>` before you start; it adds to your instructions. Your report format and the hooks' rules still hold."
