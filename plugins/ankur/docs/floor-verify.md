# Checking the factory floor by hand

The factory floor shows an ankur run inside Claude Code: a band above the prompt, and a pane you open with `/floor`. Tests cover its logic. These steps cover what a test cannot: the real app on your machine. Run them on each system you use (Linux, macOS, Windows) and on each surface (the terminal, the desktop app, and the Claude app over remote control).

The floor only reads. It never writes to a run folder or to your inbox, and it never sends anything to your session. An action in the Your move tab puts a line in your prompt box; only your own Enter sends it. Steps 1 to 8 and 22 to 33 change nothing. Steps 9 and 15 to 21 fill your prompt box. Steps 16 and 17 end with you pressing Enter, which decides a real inbox item: pick an item you mean to decide.

A crew that changes the floor is also checked by the engine, not only by hand: `factory.ts floor-captures --dir <ankur dir> --slug <slug>` opens `/floor` on the run's own data in a fresh `claude` inside tmux at 80x24, 120x40 and 200x50, and writes the three captures and a record under `<ankur dir>/captures/<slug>/`. `land` and `finish` refuse a QC PASS for such a crew unless the record names its head, the three widths and the run dir, and the QC report lists each capture under `## Live captures read`. Capture needs tmux (Linux, macOS, WSL); the gate itself runs everywhere.

The command is `/floor`. The engine serves a registered command as `/<name>`, with no plugin prefix, so it is never `/ankur:floor`.

The floor starts only in sessions the engine marks interactive (a person at the prompt). A `claude -p` run or the Agent SDK shows no band and has no `/floor`. Steps 13 (remote control) and 14 (the desktop app) are where this gets checked on those surfaces.

1. Open Claude Code in a repository whose `.git/ankur/` folder holds an ankur run, with the ankur plugin installed. Look above the prompt, before you type anything. In a repository with no run, look for an error.
   You should see: a band above the prompt with the goal, which stage the run is on in words (for example `stage 1 of 4`, or `stage 0 of 2, not started`; stages are numbered from 0, as in the plan and the pane), how many crews are running or stuck, how many need you, and a `/floor` button. The button has no letter: from the prompt, type `/floor`; or press ctrl+x tab to give the band the keys, then enter. In a repository with no run there is no band and no error.

2. Type `/floor` and press Enter.
   You should see: the transcript says `Factory floor opened: run <path>`, naming the newest run of this repository, and the pane opens on the dashboard (see [The dashboard](#the-dashboard)).

3. Press **c: Crews** to open the Crews tab, then press **f: Show finished stages**, then press a crew. Press the same crew again.
   You should see: every stage listed, finished ones marked ✓. The crew lists its members with their type, model, effort and state. Pressing it again folds it.

4. Open the Decisions tab.
   You should see: the newest decisions first, each as a time, the run and the decision text.

5. Open the ADRs tab.
   You should see: one row per decision record in the folder that `.claude/ankur.json` names, each with its status.

6. Open the Design tab, then press **j: ›** and **k: ‹**.
   You should see: the architecture doc's diagrams drawn as box art, with a counter such as `1/3` that goes up and down. A diagram wider than the pane is cut off at its edge.

7. While a run is live, watch the Crews tab for ten seconds.
   You should see: new crews, states and decisions appear within about five seconds, and nothing flickers when nothing changed.

8. Open the Your move tab on a run that has open questions in the inbox.
   You should see: each open item as its kind in words and its id (for example `Question  <id>` or `Plan approval  <id>`, never `client-question`), its title on the next line, and the band's `need you` count equal to the open items plus the stuck crews.

9. On a run with a stuck crew, press the crew, then press **Restart builder** (`r`, or the first button it shows), then **Confirm** (`o`).
   You should see: before the confirm, a preview that reads `Puts this line in your prompt box. Nothing is sent until you press Enter there.` above a line such as `Crew <name> is stuck: <what stalled>. Restart its builder.` After the confirm, the pane reads `In your prompt box:` and the line, a toast reads `Line put in your prompt box`, and the line sits in your prompt box, not sent. Clear the prompt box, or press Enter to send it.

10. In a linked worktree of the same repository (made with `git worktree add`), repeat steps 1 and 5.
    You should see: the same run and the same decision records as in the main checkout.

11. On Windows, type `/floor` followed by the run folder written with backslashes, for example `C:\path\to\repo\.git\ankur\<session>`.
    You should see: the same result as step 2, and the ADRs and Design tabs fill in, because they are found from the repository three folders up. On macOS, repeat step 2 from a repository under a symlinked folder such as `/var` or a folder with a space in its name, and see the same result.

12. Make the terminal about 120 columns wide.
    You should see: the pane gives way and the band still fits on one line, with the goal shortened.

13. Start Claude Code with remote control on, open that session in the Claude app, and type `/floor` in the app.
    You should see: the band above the prompt and the pane in the Claude app, showing the same run and the same counts as the terminal.

14. In the Claude desktop app, open a session in this repository with the ankur plugin installed.
    You should see: the band above the prompt, and `/floor` opens the pane.

15. Start a session in a repository whose own run for that session has finished (or that has not started a run), and approve a plan for a second run in another session of the same repository.
    You should see: within 6 seconds the band shows `live run` and the second run's goal and counts, with `finished <date>` for your own run, and `/floor` says `your run finished <date>`. It never shows `all N merged` for the finished run. When no other run is live, the band reads `last run finished <date>`. A run that was last written over 24 hours ago is not followed, and `/floor <run dir>` stays on the run you typed.
    To see the pane inline above the prompt rather than docked, start Claude Code with `CLAUDE_CODE_NO_FLICKER=0`, the main-screen switch. Your `"tui": "fullscreen"` setting docks the pane beside the transcript, at about 45% of the terminal width.
    The `floor-captures` command takes the three docked captures the land and finish gate needs, and three more that the gate does not ask for: `inline-120.txt` and `inline-200.txt`, taken with `CLAUDE_CODE_NO_FLICKER=0` (the main screen) at 120 and 200 columns, and `session-120.txt`, taken from a fresh session whose own ankur folder holds a finished run while a second folder holds a live run. Each capture of every layout must show the close mark `✕`; one that does not is skipped, left out of `record.json` and the files, named under `skipped`, and makes the command report not ok. In `session-120.txt` you should see the live run's goal on the band and in `/floor`, `finished <date>` in both, and no `all N merged` line.

## Actions in Your move

Tests already cover the action flow's logic, so you do not check these by hand:

- Each action shows the exact line before anything is sent, and a stray key alone fills nothing.
- Approve and Reject fill the whole `/ankur:inbox approve|reject <id> <code>` line, an answer fills `/ankur:inbox answer <id> <code> ` for your words, and a stuck-crew action fills its stuck-crew message.
- The floor never submits, and picking, previewing and confirming every action leaves the run folder byte for byte the same.
- A draft in the prompt box is never replaced, an item resolved meanwhile fills nothing, a changed code redraws the line and needs a second confirm, and a check that hangs for 5 seconds offers **Try again**.
- The toast after a fill carries neither the line nor the code.
- The approve, reject and answer lines, typed by you, resolve the item, and the same line sent by a plugin is refused.

These steps cover what a test cannot: the real prompt box on each system and surface. Use the terminal for steps 15 to 18.

15. Open the Your move tab on a run with an open plan approval. Press its row, then press **Approve** (`p`).
    You should see: `If you approve:` and `If you reject:` lines above the **Approve** and **Reject** buttons, then a preview with the lead `Puts this line in your prompt box. Nothing is sent until you press Enter there.`, the whole line `/ankur:inbox approve <id> <code>`, and **Confirm** (`o`) and **Cancel** (`x`). If the preview shows the line without the code and the words `Then type the code: <code>`, this build fills without the code, and you type it after the line.

16. Press **Confirm**. Then go to your prompt and press Enter.
    You should see: after the confirm, the pane reads `In your prompt box:` with the line and `Your prompt box has the keys now: press Enter there to send it.`, a toast reads `Line put in your prompt box` with no code in it, and the line waits in your prompt box. Nothing reaches the transcript until your Enter. After the Enter, the item resolves, and within about five seconds it leaves Your move.

17. On a run with an open question, press its row, then **Answer in my own words** (`w`), then **Confirm**. In the prompt box, type your answer after the line and press Enter.
    You should see: before the confirm, `Then type your answer after the code.` under the line; after it, `Type your answer at the end of the line, then press Enter.` and a **Done** button with no key of its own, so typing does not touch it. The line `/ankur:inbox answer <id> <code> ` ends in a space, put in your prompt box. After the Enter, the question resolves with your words.

18. Type some text in your prompt box and do not send it. In Your move, press **Approve** on a plan approval, then **Confirm**.
    You should see: `Your prompt box has text in it. The floor will not replace it. Clear it, or copy the line below.`, the line still on screen, and **Check again** and **Cancel**. Your text in the prompt box is unchanged. Clear it and press **Check again**: the preview offers **Confirm** again, and nothing is filled until you press it.

19. On Windows and on macOS, repeat steps 15 and 16 in the terminal at about 120 columns with the pane open.
    You should see: the same results as on Linux, with the preview line wrapped onto further rows and nothing cut off.

20. In the Claude desktop app, repeat steps 15 and 16.
    You should see: the line in the desktop app's prompt box, not sent, and the item resolved only after you press Enter there.

21. Start Claude Code with remote control on, open that session in the Claude app, and repeat steps 15 and 16 from the app.
    You should see: TODO, live: nobody has yet checked how the fill behaves over remote control. Write down whether the line lands in the app's prompt box, the terminal's, both or neither, and confirm that nothing is sent before an Enter.

## The dashboard

`/floor` opens the pane on the dashboard: a framed header, five numbered sections and a footer. It answers at a glance whether the run needs you, which stage it is in, what is stuck and what it has cost.

- **Header.** A round frame holds the goal (bold, at most two lines, cut at a word), then the stage, the time since the plan was approved and the cost with its time, for example `Stage 1 of 3  2h 14m in  $48.20 as of 16:16`, then the counts (`7 of 17 merged  3 running  ▲ 1 stuck`). When a later read of the run fails, the numbers stay as of the last good read and a line under the frame, in the warning colour, names the failed read and that time. When an inbox item or a stuck crew waits on you, the counts line ends in a bold `◆ WAITING ON YOU`. A finished run reads `✓ finished <date>` in place of the counts.
- **`01 // STAGES`.** One line per stage: its glyph, `S<n>`, a bar of merged `█`, running `▓` and planned `░` crews, and `merged/total`.
- **`02 // CREWS`.** Stuck crews first, then running, planned and merged. Each crew shows its state, agents, QC rounds, check runs, cost and what it is doing now; a running crew adds `spawned 2  working 2  reported 0` under it. A pane wide enough for the table's columns and a 24-cell "now" column draws a table; a narrower one draws a compact block per crew.
- **`03 // SPEND`.** A bar per model family with its tokens and dollars, the crews by cost, `unattributed` (spend no crew owns) and the `Total`. A model, crew or role with no price reads `not priced`, never `$0`, and the total then reads `$X + not priced`. With no usable `cost-summary.json` the section says `Spend not recorded yet. The floor sweeps it about once a minute while the session works.` While agents work, `as of <hh:mm>` moves on about once a minute, with no crew start, merge or `factory cost` needed. Spend counts from the start of the run: what the plan stage spent (the client brief, the design engineer, the plan checker, the main thread) is its own line, `planning`.
- **`04 // YOUR MOVE`.** Stuck crews and open inbox items, newest first.
- **`05 // LATEST DECISIONS`.** The run's decisions, newest first.
- **Footer.** The run dir, wrapped, never cut, then **a: ADRs** and **g: Design**.

Each section head ends in a Button whose key is the section's number: `1`, `2` and `3` open the Crews tab (`1` with the finished stages unfolded, `3` with the costliest crew expanded to its spend by role), `4` opens Your move and `5` opens Decisions. In a drill-down tab, **0: Dashboard** is the first entry of the tab row and returns to the dashboard; the letter keys `c y d a g` stay as they were.

The engine rewrites `cost-summary.json` after each plan-stage command (`decide`, `plan-args`, `plan-write`, `plan-check`, `approve`; at most once a minute, but always at `plan-write` and `approve`), when a crew starts, when someone runs `factory cost` and when a crew merges, so during a long drafting step the spend is the value at the last plan-stage command, and the cost can be older than the crews' events. The header says how old it is (`as of HH:MM`), and adds `(older than the crews' events)` in the warning colour when the summary is more than 30 minutes older than the newest crew event.

A crew reads the same agents, QC rounds and check runs on the dashboard and in the Crews tab, and the `spawned` count of a running crew is the agents counted there (not the project manager).

### The layout is fluid

The dashboard has one fluid layout with no fixed breakpoints. It reads the pane's own body width and height, never the terminal's, and shows the same content at every width: what shows depends on the pane's rows alone. A narrower pane wraps lines, shortens bars (between 8 and 40 cells), draws compact crew blocks in place of the table and stacks `04 // YOUR MOVE` above `05 // LATEST DECISIONS`; once the pane is at least 107 body columns wide, two sections of 52 columns and a 3-cell gap, 04 sits beside 05.

The header, the five heads and the footer are placed first. Each section with items then gets at least its first items: a stage line or two, a crew block, every model with `unattributed` and the total, an item, a decision. The rows left over go to the sections in the order 02, 04, 03, 01, 05. A section that cannot show every item ends in one whole line naming the rest and the key that lists them, such as `+16 more crews  2: Crews`; in 03 the line is a roll-up with the tokens and dollars of the crews left out (`+12 crews  41,298,163 tok  $49.28`), so the lines shown add up to the total. The tab a line names lists everything and scrolls. A section never gets so few rows that it shows only its more-line: when the pane is too short to give every section its first items, the dashboard draws a short form instead. The short form is one line per head with a word or two beside it, such as `02 // CREWS  ▲ 1 stuck: green-crash  3 running` and `03 // SPEND  $56.76 + not priced as of 11:16`, then the footer's keys; it keeps the frame above the heads when the rows hold it, else the goal in one line (with `your run finished <date>` beside it for a followed run when it fits).

### What each terminal width shows

Your `"tui": "fullscreen"` setting docks the pane beside the transcript at up to 45% of the terminal width, from 110 terminal columns. The main screen, which you turn on by starting Claude Code with the environment variable `CLAUDE_CODE_NO_FLICKER` set to `0`, puts the pane inline above the prompt at nearly the full terminal width.

- Docked at 80 columns (80x24), the terminal is narrower than the 110 columns the dock needs, so the pane sits inline above the prompt with 6 body rows, and the dashboard draws its short form, with the goal sharing the footer's line.
- On the main screen at 80 columns (80x24), the inline pane has 7 body rows, so the goal gets its own line above the heads.
- Docked at 120 columns (120x40), the pane is about 53 body columns wide with 34 body rows: one column, the header's stage and cost on separate lines and 04 above 05. With the c72 fixture those rows hold the first items of every section, so the dashboard draws its full form: 01 to 05 with their bars, a crew block, the spend lines and `+N more` lines for what is left. 01 lists the stage the run is in first.
- On the main screen at 120 columns (120x40), the pane is about 116 body columns wide, but the inline pane has only about 14 body rows, too few for the first items of every section with the c72 fixture. The dashboard draws its short form under the frame, with no 04 or 05 content; 04 sits beside 05 only in the full form. The heads then carry only new facts (the stuck crew, the running count, the decisions recorded) and the stale or failed-read warnings, because the frame already says the stage, the time, the cost and what waits on you.
- Docked at 200 columns (200x50), the pane is about 89 body columns wide: one column of sections, full 40-cell stage bars, the crew table (a running crew's `spawned` line indented under it), every model, the roll-up of the crews left out and the total in 03, and 04 above 05.
- On the main screen at 200 columns (200x50), the pane is about 196 body columns wide: the crew table with a wide "now" column, bars capped at 40 cells, and 04 beside 05.

The widths and heights above come from captures of the c72 test fixture (17 crews) in Claude Code 2.1.333; another version or a terminal with other margins can differ by a few columns.

22. Open Claude Code in a terminal about 120 columns wide, in a repository with an ankur run, type `/floor`, then press `0` (the pane opens on the Garden; step 28 covers it).
    You should see: the header frame first in the pane, then `01 // STAGES`, `02 // CREWS`, `03 // SPEND`, `04 // YOUR MOVE` and `05 // LATEST DECISIONS`, each followed by a `─` rule and its key Button (`1: Crews` to `5: Decisions`), then the run dir and **a: ADRs** and **g: Design**. No line ends in `…` at the pane's edge, and there is no tab row.

23. Press `2`, then `0`. Press `3`, then `0`. Press `4`, then `0`.
    You should see: `2` opens the Crews tab, whose tab row starts with **0: Dashboard**; `0` brings back the dashboard. `3` opens the Crews tab with the costliest crew expanded to one line per role (`<role>  <n> spawns  <tokens> tok  <usd>`) (scroll the tab if the crew is out of view). The tab ends with an `Outside crews` group that holds `unattributed`. `4` opens Your move.

24. Widen the terminal to about 200 columns, then narrow it back to about 120, watching `02 // CREWS` and `03 // SPEND`.
    You should see: at 200 columns a crew table and full-length bars, at 120 compact crew blocks and shorter bars. For the same terminal height the same crews, spend lines and decisions show at both widths; only their arrangement changes.

25. Quit Claude Code, then start it on the main screen at about 200 columns: in bash or zsh run `CLAUDE_CODE_NO_FLICKER=0 claude`; on Windows, in PowerShell, run `$env:CLAUDE_CODE_NO_FLICKER = '0'` and then `claude`. Type `/floor`.
    You should see: the pane inline above the prompt, nearly as wide as the terminal, with `04 // YOUR MOVE` beside `05 // LATEST DECISIONS`. On macOS, repeat this step in Terminal or iTerm2 and see the same.

26. Make the terminal 80 columns by 24 rows, type `/floor` and press `0`.
    You should see: all five section heads and **a: ADRs** and **g: Design** inside the 24 rows, each head with a word or two beside it (the stuck crew named on `02`, the cost's time on `03`), and the band above the prompt still on one line with no `…`.

27. Leave the pane open on the dashboard (`0`) on a run where nothing happens for 30 seconds.
    You should see: nothing moves on the dashboard. There is no spinner and no ticking clock; the elapsed time changes only when the run's files change.

28. In iTerm2 3.5 or later, kitty or Ghostty, open a repository with a live ankur run and type `/floor`.
    You should see: the **h: Garden** tab, underlined, with a picture of a hillside under a night sky: one step per stage climbing left to right, a rounded summit on the right, and a plant per crew on its stage's step. A planned crew is a gold seed, a running crew a shoot with one leaf per agent (purple Opus, teal Sonnet, gold Haiku, pink Fable), a crew whose QC passed a pink bud, a QC failure a red tip, a merged crew a pink bloom, a dropped crew a dark mound with an `×`, and a stuck crew a pale frosted shoot. Fireflies drift round the shoots and the stems sway about once a second. Under the picture, each crew's name and phase sit under its plant (a stuck crew's phase in amber, `stuck 17m`), then each stage's name under its step, then `WHAT GOT DONE` with the tallies and the spend, then any lanterns waiting on you.

29. Press a crew's name under the garden.
    You should see: the Crews tab, with that crew expanded.

30. Wait for a crew to merge while the Garden is open (or replay a run in which one does).
    You should see: a toast `<crew> bloomed: merged`, and the crew's bloom bursts into petals that fly out and fade over about six seconds. The sky is a little lighter than before; it reaches dawn when every crew has merged or been dropped, and the sun then rises behind the summit and the line under the stages reads `Every crew is in bloom`.

31. Repeat step 28 in a terminal that shows no pictures: Terminal.app, Windows Terminal, or the default terminal on Omarchy.
    You should see: for a moment the picture's alt text, then the same garden drawn in coloured half-block cells: flat bands of night sky with stars drawn as `·` and `+`, the hills, the steps, the grass line and the plants in solid colours, chunkier than the picture but with nothing grey speckled over the sky. On Windows Terminal it looks the same as on macOS and Linux: every colour the cells use is one of the 4,096 that a terminal cutting colours to 16 levels a channel still shows unchanged.

32. Repeat step 28 inside tmux with `allow-passthrough` off.
    You should see: the half-block garden, and in the debug log a line naming tmux's `allow-passthrough` and `focus-events`.

33. Open the pane (`/floor`), give it the keys (click it, or press ctrl+x tab), then press ctrl+x ← (or ctrl+x ↑) a few times, and ctrl+x → (or ctrl+x ↓) to shrink it back.
    You should see: the docked pane widens a step at each press, taking columns from the transcript, and the garden and dashboard redraw to the new width; the inline pane (main screen) grows taller with ctrl+x ↑. Claude Code keeps your size over the size ankur asks for. These are Claude Code's own `pane:grow` and `pane:shrink` keys; you can rebind them in your Claude Code keybindings file (keybindings.json in your Claude config folder).

The hotkeys (`0 1 2 3 4 5 h c y d a g f j k`) work once the pane has focus: click it first. The band's `/floor` button has no letter: type `/floor` at the prompt, or press ctrl+x tab to give the band the keys and then enter.

### Making the floor bigger

The pane's size is Claude Code's to give, so ankur asks for as much as it can and Claude Code decides:

- **Wider, beside the chat.** With `"tui": "fullscreen"`, the pane docks to the right of the transcript, from 110 terminal columns. Give it the keys and press ctrl+x ← or ctrl+x ↑ to grow it, ctrl+x → or ctrl+x ↓ to shrink it.
- **At the bottom, near full width.** Start Claude Code on the main screen (`CLAUDE_CODE_NO_FLICKER=0 claude`, or in PowerShell `$env:CLAUDE_CODE_NO_FLICKER = '0'` then `claude`). The pane then sits above the prompt at nearly the whole terminal width; ctrl+x ↑ makes it taller.
- **The whole window.** No plugin pane can take the whole terminal: Claude Code always keeps the transcript and the prompt. For a full-window view of a run, use the web view in the repository's `ui/` folder, which opens the run in a browser tab.

## A run before its plan

34. In a repository with no `.claude/ankur.json`, start `/ankur:run` with a goal. While it takes the client brief, leave a question card unanswered and look above the prompt, then type `/floor`. Answer the questions and watch again while the design engineer writes the architecture doc and while the plan is drafted.
    You should see: from the first question on, a band with the goal, `taking the client brief` and `2 questions for you` (the count of the card's questions), and on the Garden and Crews tabs `Setting up: taking the client brief, <time> in` and `Waiting on you: 2 questions asked at <hh:mm>`. While the architecture doc is written the stage reads `writing the architecture doc` with `1 agent working`, and the tabs name `design engineer (<model>)` with what it is doing and since when. While the plan is drafted it reads `drafting the plan` with `ankur plan: <what it does>`. Once the plan is written the band reads `plan ready for your approval` and the Crews tab shows the setup above the planned crews. No step shows `No ankur run`.

35. In the same run, while the design engineer works and while the plan is drafted, open the **h: Garden** tab, then look at `03 // SPEND` on the dashboard.
    You should see: a hillside with no stages yet, one shoot per agent working on the plan (up to five, named under the picture, such as `design engineer`, with its model's leaf colour) and a seed named `the plan` that turns into a bud with a lantern once the plan waits for your approval. The stage label reads `PLANNING · GROWING`. Under it the setup lines, then `SO FAR` with `$X spent on planning` and `since the run started at <hh:mm>`. On the dashboard, `03 // SPEND` shows a `planning` crew line with its roles (`main`, `design-engineer`, and `checker` once the plan is checked) from the first plan-stage command on, with `as of <hh:mm>`. After you approve, crews take the hillside, `WHAT GOT DONE` reads `$X spent, planning included`, and `planning` stays as its own line in the spend.

36. In a terminal with a light background, run `/config`, pick a light theme, and open the **h: Garden** tab. Then set it back to a dark theme, and after that try `Auto (match terminal)`. Last, quit, start Claude Code again with `ANKUR_GARDEN_LOOK=light claude`, and open the Garden.
    You should see: within about 5 seconds of the light theme, the day garden: a pale morning sky with no stars, green hills, sandy soil and the same plants in deeper colours, readable against the light terminal (in Windows Terminal it is the same day garden in half-block cells). With the dark theme, the night garden as before. With `Auto (match terminal)` the floor cannot tell, so it shows the night garden unless the terminal sets `COLORFGBG` (iTerm2, Konsole, rxvt) to a light background. With `ANKUR_GARDEN_LOOK=light` the day garden whatever the theme.

37. On a Mac, in Terminal.app with its default Basic profile, keep the Claude Code theme at `Auto (match terminal)` and start Claude Code without `ANKUR_GARDEN_LOOK`. Open the **h: Garden** tab, then switch System Settings > Appearance between Light and Dark. On Windows, do the same in Windows Terminal with a light and a dark colour scheme set for the profile, switching Settings > Personalization > Colors > Choose your mode.
    You should see: within about 5 seconds of each switch, the Garden changes with the terminal: the day garden in Light, the night garden in Dark. With the theme set to a light or dark one in `/config`, the switch changes nothing.
