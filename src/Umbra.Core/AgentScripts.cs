using System.Text.Json;
using System.Text.Json.Nodes;

namespace Umbra;

/// <summary>
/// The <c>scripts</c> control command (umbractl scripts, the MCP <c>scripts</c> tool): AI agents manage the user's own scripts
/// (<see cref="UserScripts"/>, Script Runner). Listing them always works; reading output, adding, editing, deleting, approving,
/// running and stopping work only while the user switched on <see cref="GeneralSettings.AgentScripts"/> in Settings. That
/// switch is off by default and only the Settings page changes it: no control command, umbractl or MCP tool, and no backup.
/// A script that runs as administrator stays the user's alone (created, changed, approved and started only in Settings or by
/// a click on the widget); agents may only file it in a group, colour or pin it.
/// Besides the scripts themselves, agents arrange how Script Runner shows them (<see cref="ScriptLayout"/>: groups, colours,
/// pinned, ask first, schedules, switches) and change the widget copy's options, under the same switch.
/// </summary>
static class AgentScripts
{
    public const string SwitchName = "Let AI agents manage my scripts";
    public static readonly string[] Ops = ["list", "get", "guide", "output", "history", "add", "edit", "delete", "approve", "run", "stop", "group", "order", "settings"];
    static readonly string[] Reads = ["list", "get", "guide"];
    static readonly string[] Fields = ["title", "description", "kind", "mode", "path", "code", "args", "startIn", "timeoutSeconds", "keepsRunning", "autoStart", "restart", "runAsAdmin"];

    /// <param name="Allowed">The user's <see cref="GeneralSettings.AgentScripts"/> switch.</param>
    /// <param name="Enabled">The widget copy is switched on (a script that finishes runs only then).</param>
    /// <param name="WindowOpen">The widget has an open window (a script that keeps running stops when its widget is off).</param>
    /// <param name="Instance">The widget copy whose layout and options are read and changed (default: the first copy).</param>
    /// <param name="Options">That copy's option values (changed in place; see <see cref="OptionsChanged"/>).</param>
    public sealed record Context(CommandService Commands, WidgetManifest Manifest, bool Allowed, bool Enabled, bool WindowOpen,
        string? Instance = null, JsonObject? Options = null)
    {
        public string Copy => Instance ?? Manifest.Id;
        public JsonObject Opts { get; } = Options ?? new JsonObject();
        /// <summary>The copy's layout (store key "org") was written: the caller tells the widget.</summary>
        public bool StoreChanged { get; set; }
        /// <summary>The copy's options changed: the caller saves settings and pushes them to the widget.</summary>
        public bool OptionsChanged { get; set; }
        public long NowMs { get; init; } = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    }

    public static bool IsRead(string op) => Reads.Contains(op);

    static string Off(WidgetManifest m) =>
        $"AI agents can't change, run or stop scripts yet: the user has to switch on \"{SwitchName}\" in Settings > My widgets > {m.Name}. Listing them (list, get) works without it.";

    const string AdminOnly = "A script that runs as administrator is created, changed, approved, started and deleted only by the user (Settings, or a click on the widget). Agents may only set its group, color and pinned";

    public static async Task<JsonNode?> ExecuteAsync(Context c, string op, JsonObject a)
    {
        var (svc, m) = (c.Commands, c.Manifest);
        if (!svc.TakesUserScripts(m)) throw new WidgetCommandException($"{m.Name} doesn't take your own scripts (no permissions.userScripts)");
        if (!Ops.Contains(op)) throw new WidgetCommandException($"\"op\" must be one of: {string.Join(", ", Ops)}");
        if (!c.Allowed && !IsRead(op)) throw new WidgetCommandException(Off(m));

        switch (op)
        {
            case "list":
            {
                var lay = Layout(c);
                var all = svc.UserScriptsOf(m);
                var order = lay.FullOrder(all.Select(s => s.Id));
                return new JsonObject
                {
                    ["widget"] = m.Id,
                    ["copy"] = c.Copy,
                    ["agentAccess"] = c.Allowed,
                    ["settings"] = Settings(c),
                    ["groups"] = lay.DescribeGroups(order),
                    ["scripts"] = new JsonArray(order.Select(id => (JsonNode?)Item(c, all.First(s => s.Id == id), lay)).ToArray()),
                    ["help"] = "op guide explains switches, status checks, groups, colours, schedules and good scripts",
                };
            }

            case "get":
                return Item(c, Find(c, a), Layout(c));

            case "guide":
                return new JsonObject { ["guide"] = Guide };

            case "output":
                return svc.Output(m.Id, m.Id, Find(c, a).Id);

            case "history":
                return History(c, Find(c, a));

            case "group":
            {
                var lay = Layout(c);
                var g = a["group"] switch
                {
                    JsonObject o => o,
                    JsonValue v when v.GetValueKind() == JsonValueKind.String => new JsonObject { ["name"] = v.GetValue<string>() },
                    _ => throw new WidgetCommandException("\"group\" is required: {name, newName?, color?, position?, collapsed?, delete?}"),
                };
                var done = lay.EditGroup(g);
                Commit(c, lay);
                Log.Write($"[{m.Id}] Script Runner groups changed by an AI agent (umbractl/MCP)");
                var all = svc.UserScriptsOf(m);
                return new JsonObject { ["done"] = done, ["groups"] = lay.DescribeGroups(lay.FullOrder(all.Select(s => s.Id))) };
            }

            case "order":
            {
                if (a["order"] is not JsonArray arr || arr.Count == 0)
                    throw new WidgetCommandException("\"order\" is required: script ids or names, top first (the others follow in their order)");
                var all = svc.UserScriptsOf(m);
                var ids = arr.Select(x => FindIn(all, x is JsonValue v && v.TryGetValue<string>(out var t) ? t : throw new WidgetCommandException("\"order\" holds script ids or names")).Id).ToList();
                var lay = Layout(c);
                lay.SetOrder(ids, all.Select(s => s.Id));
                Commit(c, lay);
                return new JsonObject { ["order"] = new JsonArray(lay.FullOrder(all.Select(s => s.Id)).Select(id => (JsonNode?)id).ToArray()) };
            }

            case "settings":
            {
                if (a["settings"] is not JsonObject set || set.Count == 0)
                    throw new WidgetCommandException($"\"settings\" is required: {{option: value}}. Options: {string.Join(", ", m.OptionOrder)}");
                foreach (var (key, value) in set)
                {
                    try { c.Opts[key] = Control.CheckOption(m, key, value); }
                    catch (Control.CommandException ex) { throw new WidgetCommandException(ex.Message); }
                }
                c.OptionsChanged = true;
                Log.Write($"[{m.Id}] Script Runner settings changed by an AI agent (umbractl/MCP)");
                return Settings(c);
            }

            case "add":
            case "edit":
            {
                var input = a["script"] as JsonObject ?? throw new WidgetCommandException("\"script\" (object with the script's fields) is required");
                var layoutOnly = input.Count > 0 && input.All(p => ScriptLayout.Fields.Contains(p.Key));
                UserScript s;
                UserScript? before = null;
                if (op == "edit")
                {
                    s = Find(c, a);
                    // A script that runs as administrator stays the user's; agents may only file, colour or pin it.
                    if (s.RunAsAdmin && !input.All(p => ScriptLayout.Cosmetic.Contains(p.Key))) throw new WidgetCommandException(AdminOnly);
                    before = new UserScript { Id = s.Id, Title = s.Title, KeepsRunning = s.KeepsRunning };
                }
                else s = new UserScript();
                var approved = true;
                if (op == "add" || !layoutOnly)
                {
                    Overlay(s, input);
                    if (op == "add") s.Id = "";
                    if (s.RunAsAdmin) throw new WidgetCommandException(AdminOnly);
                    (s, approved) = svc.SaveUserScript(m, s);
                }
                Log.Write($"[{m.Id}] user script '{s.Id}' {(op == "add" ? "added" : "changed")} by an AI agent (umbractl/MCP)");
                var lay = Layout(c);
                if (before is not null && before.Title != s.Title) lay.Renamed(before, s);
                lay.Apply(s, input, c.NowMs, c.Opts["autoScript"] is JsonValue au && au.TryGetValue<string>(out var auto) ? auto : null);
                Commit(c, lay);
                var item = Item(c, s, lay);
                if (!approved) item["note"] = "Saved, but its program wasn't found on this PC (PATH). Install it or use a full path, then approve it";
                return item;
            }

            case "delete":
            {
                var s = Find(c, a);
                if (s.RunAsAdmin) throw new WidgetCommandException(AdminOnly);
                svc.DeleteUserScript(m, s.Id);
                var lay = Layout(c);
                lay.Forget(s);
                Commit(c, lay);
                Log.Write($"[{m.Id}] user script '{s.Id}' deleted by an AI agent (umbractl/MCP)");
                return new JsonObject { ["deleted"] = s.Id };
            }

            case "approve":
            {
                var s = Find(c, a);
                if (s.RunAsAdmin) throw new WidgetCommandException(AdminOnly);
                var spec = Spec(c, s);
                svc.ApproveFromSettings(m, spec.Id, spec.Hash());
                Log.Write($"[{m.Id}] user script '{s.Id}' approved by an AI agent (umbractl/MCP)");
                return Item(c, s, Layout(c));
            }

            case "run":
            {
                var s = Find(c, a);
                if (s.RunAsAdmin) throw new WidgetCommandException("A script that runs as administrator only starts when the user clicks Run on the widget");
                var spec = Spec(c, s);
                Log.Write($"[{m.Id}] user script '{s.Id}' {(spec.KeepsRunning ? "started" : "run")} by an AI agent (umbractl/MCP)");
                if (spec.KeepsRunning)
                {
                    if (!c.WindowOpen) throw new WidgetCommandException($"Turn {m.Name} on first: a script that keeps running stops when its widget is off");
                    if (svc.State(m.Id, s.Id) is { Running: true } or { Restarting: true }) return Item(c, s, Layout(c));
                    svc.StartFromSettings(m, spec.Id);
                    return Item(c, s, Layout(c));
                }
                return await svc.RunAsync(m, c.Enabled, userGesture: false, spec.Id, null, CancellationToken.None);
            }

            case "stop":
            {
                var s = Find(c, a);
                var stopped = svc.Stop(m.Id, m.Id, s.Id);
                if (stopped) Log.Write($"[{m.Id}] user script '{s.Id}' stopped by an AI agent (umbractl/MCP)");
                return new JsonObject { ["stopped"] = stopped };
            }
        }
        return null;
    }

    static UserScript Find(Context c, JsonObject a)
    {
        var id = a["scriptId"] is JsonValue v && v.TryGetValue<string>(out var sid) ? sid
            : throw new WidgetCommandException("\"scriptId\" (string) is required: the script's id from list");
        return FindIn(c.Commands.UserScriptsOf(c.Manifest), id);
    }

    /// <summary>The id, or else the exact name (case-insensitive), which is what people and agents usually know.</summary>
    static UserScript FindIn(IReadOnlyList<UserScript> all, string id) =>
        all.FirstOrDefault(s => s.Id == id)
        ?? all.FirstOrDefault(s => string.Equals(s.Title, id, StringComparison.OrdinalIgnoreCase))
        ?? throw new WidgetCommandException($"No script '{id}'. Scripts: {string.Join(", ", all.Select(s => s.Id))}");

    static ScriptLayout Layout(Context c) => ScriptLayout.Load(c.Copy, c.Opts);

    /// <summary>Saves the layout and records what the caller has to tell the widget.</summary>
    static void Commit(Context c, ScriptLayout lay)
    {
        if (lay.Save()) c.StoreChanged = true;
        if (lay.OptionsChanged) c.OptionsChanged = true;
    }

    /// <summary>The copy's option values (title, layout, notify, switches, checkSeconds...), defaults filled in.</summary>
    static JsonObject Settings(Context c)
    {
        var o = new JsonObject();
        foreach (var key in c.Manifest.OptionOrder)
            o[key] = c.Opts[key]?.DeepClone() ?? (c.Manifest.Options[key] as JsonObject)?["default"]?.DeepClone();
        return o;
    }

    /// <summary>The widget's saved value for a key of this copy (results, checks), or an empty object.</summary>
    static JsonObject Saved(Context c, string key)
    {
        try { return WidgetStore.Get(c.Copy, key) is (true, JsonObject o) ? o : new JsonObject(); }
        catch (InvalidOperationException) { return new JsonObject(); }
    }

    /// <summary>The runs the widget recorded for a script (newest first): when, exit code, time, and the output it kept.</summary>
    static JsonObject History(Context c, UserScript s)
    {
        const int Tail = 4000;
        var runs = Saved(c, "results")[s.Id] is JsonArray arr ? arr : [];
        var list = new JsonArray();
        foreach (var r in runs.OfType<JsonObject>())
        {
            var o = (JsonObject)r.DeepClone();
            foreach (var key in new[] { "stdout", "stderr" })
                if (o[key] is JsonValue v && v.TryGetValue<string>(out var text) && text.Length > Tail)
                    o[key] = "…" + text[^Tail..];
            list.Add(o);
        }
        return new JsonObject
        {
            ["script"] = s.Id,
            ["runs"] = list,
            ["note"] = "Runs from the widget (buttons, schedules, switches). Runs by an agent are returned to the agent, not recorded here",
        };
    }

    /// <summary>The command a stored script runs; a script that no longer validates can't be approved or run until it's fixed.</summary>
    static CommandSpec Spec(Context c, UserScript s) =>
        c.Commands.All(c.Manifest).FirstOrDefault(x => x.Id == s.Id && x.IsUserScript)
        ?? throw new WidgetCommandException($"The script '{s.Id}' can't run as it is: edit it to fix it");

    /// <summary>Copies the fields the agent sent onto the script; unknown fields and wrong types are refused with a sentence.</summary>
    static void Overlay(UserScript s, JsonObject input)
    {
        foreach (var (key, _) in input)
            if (!Fields.Contains(key) && !ScriptLayout.Fields.Contains(key) && key != "id")
                throw new WidgetCommandException($"Unknown script field '{key}'. Fields: {string.Join(", ", Fields.Concat(ScriptLayout.Fields))}");
        if (Text(input, "title") is { } t) s.Title = t;
        if (Text(input, "description") is { } d) s.Description = d;
        if (Text(input, "kind") is { } k) s.Kind = k;
        if (Text(input, "path") is { } p) s.Path = p;
        if (Text(input, "code") is { } code) s.Code = code;
        if (Text(input, "args") is { } args) s.Args = args;
        if (Text(input, "startIn") is { } si) s.StartIn = si;
        // Code or a path without a mode says which one is meant.
        if (Text(input, "mode") is { } mode) s.Mode = mode;
        else if (input.ContainsKey("code")) s.Mode = "code";
        else if (input.ContainsKey("path")) s.Mode = "file";
        if (input["timeoutSeconds"] is JsonNode ts)
            s.TimeoutSeconds = ts.GetValueKind() == JsonValueKind.Number && ts.AsValue().TryGetValue<int>(out var n) ? n
                : throw new WidgetCommandException("\"timeoutSeconds\" must be a whole number of seconds");
        if (Flag(input, "keepsRunning") is { } kr) s.KeepsRunning = kr;
        if (Flag(input, "autoStart") is { } au) s.AutoStart = au;
        if (Flag(input, "restart") is { } re) s.Restart = re;
        if (Flag(input, "runAsAdmin") is { } ad) s.RunAsAdmin = ad;
    }

    static string? Text(JsonObject o, string key) =>
        o[key] is not JsonNode n ? null
        : n.GetValueKind() == JsonValueKind.String ? n.GetValue<string>()
        : throw new WidgetCommandException($"\"{key}\" must be text");

    static bool? Flag(JsonObject o, string key) =>
        o[key] is not JsonNode n ? null
        : n.GetValueKind() is JsonValueKind.True or JsonValueKind.False ? n.GetValue<bool>()
        : throw new WidgetCommandException($"\"{key}\" must be true or false");

    /// <summary>
    /// One script as agents see it: what it runs, whether it's approved, (keeps running) whether it's up, its row in the widget
    /// (group, colour, pinned, ask first, schedule, switch with its status check) and its last run.
    /// </summary>
    static JsonObject Item(Context c, UserScript s, ScriptLayout lay)
    {
        var (svc, m) = (c.Commands, c.Manifest);
        var row = svc.Describe([m], m.Id).OfType<JsonObject>()
            .FirstOrDefault(r => r["userScript"] is not null && r["command"]?.GetValue<string>() == s.Id);
        var o = new JsonObject
        {
            ["id"] = s.Id,
            ["title"] = s.Title,
            ["description"] = s.Description,
            ["kind"] = s.Kind,
            ["mode"] = s.IsCode ? "code" : "file",
            ["status"] = row?["status"]?.GetValue<string>() ?? "invalid",
            ["line"] = row?["run"]?.GetValue<string>(),
            ["keepsRunning"] = s.KeepsRunning,
        };
        if (!s.IsCode) o["path"] = s.Path;
        else if (c.Allowed) o["code"] = s.Code; // the code itself only while the user lets agents manage scripts
        if (s.Args.Length > 0) o["args"] = s.Args;
        if (s.StartIn.Length > 0) o["startIn"] = s.StartIn;
        if (s.RunAsAdmin) o["runAsAdmin"] = true;
        if (s.KeepsRunning)
        {
            var st = svc.State(m.Id, s.Id);
            o["autoStart"] = s.AutoStart;
            o["restart"] = s.Restart;
            o["running"] = st.Running;
            o["restarting"] = st.Restarting;
            if (st.Since is { } since) o["since"] = new DateTimeOffset(since).ToUnixTimeMilliseconds();
            if (st.LastExit is { } exit) o["lastExit"] = exit;
        }
        else o["timeoutSeconds"] = s.TimeoutSeconds;

        lay.Describe(s, o);
        var all = svc.UserScriptsOf(m);
        if (lay.StatusOf(s, all) is { } check) o["statusScript"] = check.Id;
        if (all.FirstOrDefault(x => lay.StatusOf(x, all)?.Id == s.Id) is { } owner) o["checks"] = owner.Id; // hidden in the widget
        var results = Saved(c, "results");
        if (results[s.Id] is JsonArray { Count: > 0 } runs && runs[0] is JsonObject last)
            o["lastRun"] = new JsonObject { ["at"] = last["at"]?.DeepClone(), ["kind"] = last["kind"]?.DeepClone(), ["exitCode"] = last["exitCode"]?.DeepClone(), ["ms"] = last["ms"]?.DeepClone() };
        // A switch's state comes from what the script printed, so only while the user lets agents read output.
        if (c.Allowed && lay.IsSwitch(s) && !s.KeepsRunning)
        {
            JsonObject? src = null;
            if (results[s.Id] is JsonArray { Count: > 0 } r2 && r2[0] is JsonObject lr && lr["kind"]?.GetValue<string>() == "ok")
            {
                var (on, line) = ScriptLayout.ParseState(lr["stdout"]?.GetValue<string>());
                src = new JsonObject { ["on"] = on, ["line"] = line, ["at"] = lr["at"]?.DeepClone() };
            }
            if (Saved(c, "checks")[s.Id] is JsonObject chk && (src is null || (chk["at"]?.GetValue<double>() ?? 0) > (src["at"]?.GetValue<double>() ?? 0)))
                src = (JsonObject)chk.DeepClone();
            o["state"] = src ?? new JsonObject { ["on"] = null, ["line"] = "" };
        }
        return o;
    }

    /// <summary>What <c>op: guide</c> returns: how Script Runner works and how to set it up well, for an AI agent.</summary>
    public const string Guide = """
        # Script Runner for AI agents

        Script Runner is a desktop widget that runs the user's own scripts. You manage them with the `scripts` command
        (MCP tool `scripts`, or `umbractl scripts`). Reading (list, get, guide) always works. Everything else needs the
        user's "Let AI agents manage my scripts" switch (Settings > My widgets > Script Runner). Only the user can turn it on.

        ## Three kinds of row
        1. **Run button**: a script that finishes. Up to 120 s (`timeoutSeconds`, default 60). The widget shows exit code,
           time and output. Its last output line can be shown big (setting `bigLine`) with a trend of the numbers it printed.
        2. **Keeps running** (`keepsRunning: true`): a tunnel, server or watcher. It has an on/off switch that is on while the
           process runs, with no time limit. `autoStart` starts it whenever the widget is on; `restart` starts it again when it
           exits by itself. It stops when the widget closes. Use `output` to read what it printed so far.
        3. **Switch** (`switch: true` on a script that finishes): the row gets an on/off switch, and a click runs the script.
           The state is the FIRST on/off word on the LAST line the script printed: on/off, true/false, up/down,
           connected/disconnected, enabled/disabled, active/inactive, yes/no, running/stopped/started. Example:
           `VPN ON - Frankfurt`. With no such word the switch shows "Unknown".
           - The click doesn't tell the script whether on or off is wanted. The script toggles: check the current state,
             start or stop, then print the new state as its last line.
           - **Status check**: a second script named exactly "<switch name> status" (e.g. "VPN status") that only checks
             and prints one line like `VPN ON` / `VPN OFF`, with exit 0. The widget runs it at start, every `checkSeconds`
             (default 60) and when it comes back on screen. It is hidden from the list (`checks` in list). Always add one,
             so the switch stays right when the state changes elsewhere.
           - A script whose name ends in " status" becomes the hidden check of a switch with the rest of the name. Don't
             name a long report "X Status" if X is a switch: call it "X report".

        ## Writing scripts that work here
        - There's no console. A prompt (password, "press any key", y/n) waits until the timeout. Use key-based SSH with
          `ssh -o BatchMode=yes -o ConnectTimeout=8`, and pass `-Confirm:$false` or `--yes` flags.
        - Something slow to start (a server on a VM, a build): start it detached (`tmux new-session -d`, `nohup ... &`,
          `Start-Process`), return at once, and let the status check track it. Don't wait in a script that finishes.
        - Kinds: `powershell` (code or a .ps1 path), `python`, `bash` (WSL/Git Bash; inline code is one line, so use a
          file for more), `program` (an exe plus `args`). `args` is one line, with "quotes" for spaces. There's no shell
          between, so no pipes or `&&` in args: put that in the script.
        - One parameterised script file (e.g. `-Action toggle|status|report`) used by several rows with different `args`
          keeps the logic in one place.
        - `startIn` sets the working folder (default: the widget's data folder). Output is capped at 1 MB (keeps running:
          the last 64 KB).
        - Don't put secrets in `code`. The user sees it in Settings. Read them from a file or the user's credential store.
        - Saving with add/edit approves exactly that command. A run as administrator script is the user's alone: you may
          only set its group, color and pinned.

        ## Arranging the widget (per widget copy)
        Script fields for add/edit, alone or together with the script's own fields:
        - `group`: a group name (created if new; "" = no group). Groups are folding sections with a header and a status dot.
        - `color`: red, orange, yellow, green, blue, purple, or none (row tint).
        - `pinned`: true puts it in "Pinned" at the top.
        - `askFirst`: true makes Run (or the switch) ask "Run it?" first. Use it for anything destructive (stop, reset, seed).
        - `schedule`: "every 15m", "every 2h", "at 09:00", "at 09:00 weekdays", "at 18:00 mon,wed,fri", "start" (when the
          widget starts), "every 1h and start", or "off". The object form {every} or {at, days} with onStart also works.
          Not for scripts that keep running (use autoStart) or run as administrator. A run the PC slept through happens
          once when it's back.
        - `switch`: true/false (see above).
        Ops:
        - `group` with {name, newName?, color?, position? (0 = top), collapsed?, delete?}. Deleting a group moves its
          scripts to "no group"; it never deletes scripts.
        - `order` with a list of ids or names, top first. The rest keep their order after them.
        - `settings` with {option: value}: `title`, `layout` (full = scripts + output, list = compact launcher, button =
          one big button), `notify` (never|fail|always), `checkSeconds` (15-3600), `bigLine`, `outputLines`, `switches`.
        In the widget a group can also run all its scripts in order (right-click the group header). Scripts that keep
        running, switches and admin scripts are skipped there.

        ## A good workflow
        1. `list`: see what exists (ids, command lines, approval, groups, switches, last runs, settings). Reuse the user's
           real hosts, paths and commands from existing scripts; never guess them.
        2. Write or adjust scripts. Prefer `edit` over adding duplicates.
        3. `run` each script that finishes and read exitCode/stdout. A switch's last line must carry its state, and its
           status script must print that state with exit 0. Start a keeps running script with `run`, read `output`,
           `stop` it again if the user didn't want it on.
        4. Arrange: group by project or machine, colour by purpose (e.g. green tunnels, blue status, red destructive),
           `askFirst` on destructive ones, a schedule for periodic checks.
        5. Look at it: `umbractl capture script-runner shot.png` (MCP `capture`) and check every switch shows On/Off, not
           "Unknown". Never take a desktop screenshot.
        6. Delete old scripts only after the new ones work, and only when the user agrees.

        ## Examples
        - SSH tunnel: `keepsRunning`, kind program, path ssh.exe, args `-N -o BatchMode=yes -o ExitOnForwardFailure=yes
          -o ServerAliveInterval=30 -L 5181:localhost:5181 user@host`, `autoStart` + `restart` if it should always be up.
        - App on a VM: switch "AppHost" (args `-Action toggle`), its status script "AppHost status" (args `-Action status`,
          prints `AppHost ON - PID 123` or `AppHost OFF`), "AppHost reset" as a Run button with `askFirst`, and
          "AppHost report" for the long diagnostics.
        - Dashboard number: a script printing e.g. `Free: 412 GB` last, setting `bigLine` true, `schedule` "every 30m".
        """;
}
