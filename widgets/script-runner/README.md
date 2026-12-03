# Script Runner

Runs your own PowerShell, Python or Bash scripts (or any program) from the desktop. Scripts that finish show their exit
code, duration and output; scripts that keep running (an SSH tunnel, a dev server, a file watcher) get Start and Stop and
live output.

## Add a script

1. Open **Settings > My widgets > Script Runner** (or right-click the widget > Options).
2. Under **Your scripts**, press **Add script** and fill in:
   - **Example** (optional): start from *System info*, *Free disk space*, *Python version* or *Ping every 5 seconds*.
     It only fills the form; once saved it is your script, and you can edit or delete it like any other.
   - **Name**: what the widget shows, e.g. *Backup photos*.
   - **Type**: PowerShell, Python, Bash or Program.
   - **How it runs**: *Runs and finishes* (a report, a backup) or *Keeps running* (a tunnel, a server).
   - **Run**: a **script file** (type the full path or press **Browse...**; a Windows shortcut `.lnk` works too and fills in
     its file, arguments and Start in) or **Write code** right there (PowerShell and Python: as many lines as you like;
     Bash: one line, run with `bash -c`).
   - **Arguments** (optional): separated by spaces, `"quotes"` around one with spaces.
   - **Start in** (optional): the folder it runs in. Picking a file fills in its folder.
   - For a script that finishes: a **time limit** (1-120 s, default 60) and **Run as administrator** (see below). For one
     that keeps running: **Start automatically** (whenever the widget is on, so also after you sign in) and **Restart if it stops**.
   - **Description** (optional, shown under the name).
3. Press **Add script**. It appears in the widget right away.

Saving is your approval of exactly that command (the row shows the command line Umbra runs). If its program isn't
installed yet (say Python isn't on `PATH`), the script is saved as *Not approved*; install the program, then press **Approve**.

## Run as administrator

Some scripts need admin rights (restarting a service, editing the hosts file, `winget upgrade --all`). Switch on **Run as
administrator** for the script in Settings, then:

- Each time you press **Run**, Windows shows its own administrator prompt (UAC). Say No and nothing runs.
- It only ever starts from a click on Run: never on a timer, at widget start, or from `umbractl`/MCP (even with agent access on).
- Its output shows in the widget, live, like any other script. The Windows prompt names *Windows PowerShell* for every
  kind of script: Umbra runs a small fixed PowerShell helper as administrator, which runs your script and sends its output back.
- Stop and the time limit work as usual: they end the script and anything it started.
- It can't also be a script that keeps running. Changing the switch is a change to the command, and saving approves it.

## Use it

- **Run** a script; while it runs the output appears live and the button becomes **Stop**.
- **Resize the output**: drag the handle between the scripts and the output panel (it shows when you hover the widget) to see more scripts or more output; double-click it to go back to the default. With the handle focused, the arrow keys move it too.
- A script that keeps running gets an on/off switch, a green *Running · 2 h 14 m*, and its newest output lines.
  Turn it off here, on its row in Settings, or from the tray menu (*1 script running > Stop ...*). It also stops when you turn
  the widget off, edit or delete the script, or quit Umbra.
- Links (http and https) in the output are clickable and open in your browser; the small icon after each one copies it. The copy icon at the top right copies the whole output, and the eraser next to it clears it: for a script that keeps running (or a run in progress) only what it prints from then on shows, and a finished run keeps its place in the history. **Earlier runs** (folded at first; click it to open, and it stays the way you leave it) lists the last runs of the selected script (when, exit code, duration).
- **Notify me** (options): a Windows toast when a script fails or a running one stops on its own (default), on every
  finish, or never. The first click on Run asks whether Script Runner may notify; you can also switch on *Allow
  notifications* for this widget in Settings.

## Organise lots of scripts

Right-click a script for its menu:

- **Run** / **Stop** (or **Turn on** / **Turn off** for a switch).
- **Pin to top**: it shows in a *Pinned* section above everything else. Unpinning puts it back in its group.
- **Ask before running**: Run (or the switch) first turns into **Run it** and a cancel button for a few seconds, so a
  stray click on a risky script does nothing.
- **A colour**: the whole row is tinted. The crossed-out circle removes it.
- **Group**: pick an existing group or *No group*, or type a name under **New group…** and press Enter.

Groups are sections with a header: click it to fold the group (its status dot still shows whether a script in it is
running or failed). Right-click a header to rename the group, give it a colour (its scripts get a coloured left edge),
move it up or down, fold all the others, or delete it. Deleting a group never deletes its scripts; they go to *No group*.

**Drag** a script to reorder it. Drop it under another section's header to move it to that group (into *Pinned* pins it).
With the widget focused (click it first): **↑/↓** select a script, **Alt+↑/↓** move it within its section, **Enter**
runs it, **/** jumps to the search box. The search box shows once you have 8 or more scripts and matches names,
descriptions and group names; **Esc** clears it. Shift+right-click still opens Umbra's own widget menu.

The organisation is saved with the widget (not with your scripts), so editing a script in Settings keeps its colour and
group. A script you delete drops out of it.

## Let AI agents manage your scripts

Switch on **Let AI agents manage my scripts** under *Your scripts* in Settings, and an AI agent (Claude Code or any MCP
client through `umbractl mcp`, or a script using `umbractl`) can add, edit, delete, approve, run and stop your scripts:
write a health check and run it, start a dev server and read its output, restart a tunnel. It can also arrange the
widget: groups, colours, pinned, *Ask before running*, schedules, switches with their status check, and the widget's
options. `umbractl scripts guide` (MCP: `op: "guide"`) is the manual agents read first.

```powershell
umbractl scripts                                            # every script: id, command line, approved, running, group, switch, last run
umbractl scripts guide                                      # how switches, status checks, groups and schedules work
umbractl scripts add --name "Disk check" --kind powershell --code-file .\disk.ps1 --group Health --color blue --schedule "every 30m"
umbractl scripts run "Disk check"                           # waits, then prints exit code, stdout, stderr
umbractl scripts start tunnel; umbractl scripts output tunnel; umbractl scripts stop tunnel
umbractl scripts add --name VPN --kind powershell --path C:\scripts\vpn.ps1 --args "-Toggle" --switch   # plus a "VPN status" script
umbractl scripts edit reset --ask-first --color red         # layout flags alone don't touch the command
umbractl scripts group Health --rename Checks --position 0  # also --color, --collapse on|off, --delete (keeps its scripts)
umbractl scripts order tunnel "Disk check"                  # these first
umbractl scripts settings --layout list --check-every 30    # the widget copy's options
umbractl scripts history "Disk check"                       # the runs the widget recorded
```

- Off (the default): agents can only list your scripts (names and command lines), not read their output or change anything.
- Only you can switch it on, in Settings. No command, MCP tool or restored backup can.
- What an agent saves is approved like what you save in Settings, and it runs as you, with your files. Leave the switch on
  only while you use agents you trust.
- Scripts that run as administrator stay yours: agents can't create, change, approve, start or delete them (only put
  them in a group, colour or pin them).
- Arranging, schedules, settings and *history* (your scripts' output) need the switch too; listing and the guide don't.
- Runs an agent starts don't appear in the widget's *Earlier runs*; the agent gets the result directly.

## Switches (a VPN, a tunnel)

A script that keeps running always gets an on/off switch. For any other script, put its name in **Show as a switch**
(options; several names separated by commas) and its row gets an on/off switch instead of Run.

- **A script that flips something** (VPN on or off): clicking the switch runs it. The switch shows the first on/off word
  on the last line the script printed, so end it with `VPN ON` or `VPN OFF` (also understood: true/false, up/down,
  connected/disconnected, enabled/disabled, active/inactive, yes/no, running/stopped). Text after it stays visible,
  e.g. `VPN ON - Darmstadt, DE`.
- **Keep it right**: add a second script named after the first plus ` status` (for `VPN`, a script called `VPN status`)
  that only checks and prints `ON` or `OFF`. The widget runs it when it starts, every minute (**Check switches every**),
  and when it comes back on screen, and hides it from the list. Without it, the switch shows the last run's answer, which
  can be stale if you change the VPN in its own app.
- **A script that keeps running** (a tunnel): always a switch, no option needed. It is on while the script runs; clicking
  starts or stops it.

A status script for a Tailscale exit node, for example:

```powershell
$ts = (Get-Command tailscale.exe -ErrorAction SilentlyContinue).Source
if (-not $ts) { $ts = "$env:ProgramFiles\Tailscale\tailscale.exe" }
$st = (& $ts status --json | Out-String) | ConvertFrom-Json
$exit = @($st.Peer.PSObject.Properties.Value | Where-Object { $_.ExitNode })
if ($st.BackendState -eq 'Running' -and $exit.Count) { "VPN ON - $($exit[0].HostName)" } else { 'VPN OFF' }
```

Notes:

- What runs: `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File <script> <args>`, `python <script> <args>`,
  `bash <script> <args>` or `<program> <args>`. Never a shell line, and with no console window: a script that asks for
  input (a password prompt) waits forever, so use key-based logins for tunnels.
- Code you write in Settings is saved by Umbra in `%APPDATA%\Umbra\scripts\script-runner\` and run as a file.
- Without Start in, scripts run in `%APPDATA%\Umbra\data\run\script-runner`. Output of a script that finishes is cut at
  1 MB (flagged); a script that keeps running keeps its last 64 KB.
- Your scripts are stored apart from the widget (`%APPDATA%\Umbra\scripts.json`), so updating Script Runner keeps them.
- Live output, Stop and scripts that keep running need Umbra 1.12 or later; on an older Umbra the widget works as before.
- Run as administrator needs an Umbra that has the switch in Settings; without it the widget works as before.

## Run scripts on a schedule

Right-click a script > **Schedule…**:

- **Every** N minutes (1-1440) after its last run, or **At** a time of day on the weekdays you pick (all of them = every day).
- **Also when the widget starts** (after you sign in, or when you turn the widget on), on its own or with either of the above.

Each script has its own schedule; the row shows a small clock with the next run (hover it for the whole schedule). A run
the PC slept through happens once when it is back, never several times. Scheduled runs don't ask first, even for a script
marked *Ask before running*. A script that keeps running has *Start automatically* in Settings instead, and one that runs as
administrator only ever runs on a click. While any script has a schedule, the widget keeps running when it is hidden.

## Run a group in order

Right-click a section's header (a group, *Pinned* or *No group*) > **Run all in order**, or **Run in order, stop at a
failure**. Its scripts run one after another, top to bottom; the header shows *2/5 · Test* and a **Stop** button that ends
the running script and the rest. Scripts that keep running, switches and scripts that run as administrator are left out.
One notification at the end says how far it got (the scripts in it don't send their own).

## Reading the results

- Terminal colours (from npm, pytest, git, winget...) show as colours in the output; Copy copies the plain text.
- A run that took over twice its usual time (and over 5 s) says *slower than usual* under the script's name.
- The notification for a script (see **Notify me**) has **Run again** (not for one that runs as administrator) and
  **Show output** buttons.
- The output panel's tools: **Find** (magnifier, or Ctrl+F; Enter and Shift+Enter go to the next and previous match),
  **only the error lines** (stderr, and lines with *error*, *failed*, *warning*, *exception*...), and **what changed** since
  the run before (+ added, − removed lines; long unchanged stretches folded).
- With **Show the last output line big** on, a number in that line (e.g. `41.5 GB`) is also drawn as a trend line over
  the last runs.

## Layouts

**Layout** (options): *Scripts and their output* (the default), *Scripts only* (a compact launcher; everything else works
the same), or *One big button*: the selected script's name, status, big line and trend with a large Run button (or its
switch). Right-click the big button to pick which script it shows.

## Options

**Script to run automatically**, **Run it every (minutes)** and **Also run it when the widget starts** are the older way to
schedule one script; they keep working until you give that script its own schedule (or set it to *Only when I run it*).
**Show the last output line big** turns the last stdout line into a headline for one-number dashboards.

## For widget authors

This widget sets `permissions.userScripts` and lists what it can run with `umbra.commands()`; it uses `umbra.stop()` and
`umbra.commandOutput()` for Stop and live output. See "The user's own scripts" in `docs/widget-sdk.md`.
