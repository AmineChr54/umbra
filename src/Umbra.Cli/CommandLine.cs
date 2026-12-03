using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Umbra.Cli;

/// <summary>Maps umbractl's friendly command line onto control-protocol requests (one command and its args).</summary>
static class CommandLine
{
    /// <param name="send">Used only to read a widget's option schema, so "set" can send typed values.</param>
    public static async Task<(string Cmd, JsonObject Args)> TranslateAsync(string[] a, Func<string, JsonObject, Task<JsonObject>> send)
    {
        static JsonObject O(params (string, JsonNode?)[] kv) { var o = new JsonObject(); foreach (var (k, v) in kv) o[k] = v; return o; }

        switch (a[0])
        {
            case "status" or "list" or "reload" or "catalog" or "themes" or "quit" or "lock-all" or "unlock-all":
                return (a[0], new JsonObject());
            case "enable" or "disable":
                return ("configure", O(("id", Arg(a, 1, "widget id")), ("enabled", a[0] == "enable")));
            case "move":
                return ("configure", O(("id", Arg(a, 1, "widget id")), ("x", int.Parse(Arg(a, 2, "x"))), ("y", int.Parse(Arg(a, 3, "y")))));
            case "configure":
            {
                var o = O(("id", Arg(a, 1, "widget id")));
                if (Flag(a, "--scale") is string sc) o["scale"] = sc == "default" ? null : Scale(sc);
                if (Flag(a, "--enabled") is string en) o["enabled"] = OnOff(en);
                if (Flag(a, "--refresh") is string wr) o["refreshSeconds"] = wr == "default" ? null : int.Parse(wr, CultureInfo.InvariantCulture);
                if (Flag(a, "--opacity") is string op) o["opacity"] = op == "default" ? null : op == "opaque" ? 1.0 : double.Parse(op, CultureInfo.InvariantCulture);
                if (Flag(a, "--notifications") is string nf) o["notifications"] = nf == "default" ? null : OnOff(nf);
                if (Flag(a, "--start-hidden") is string sh) o["startHidden"] = OnOff(sh);
                var (from, to, ac, sm) = (Flag(a, "--show-from"), Flag(a, "--show-to"), Flag(a, "--show-on-ac"), Flag(a, "--show-monitor"));
                if (from == "always") o["showWhen"] = null;
                else if (from is not null || to is not null || ac is not null || sm is not null)
                {
                    var r = new JsonObject();
                    if (from is not null) r["from"] = from;
                    if (to is not null) r["to"] = to;
                    if (ac is not null && ac != "any") r["onAc"] = OnOff(ac);
                    if (sm is not null) r["monitor"] = sm;
                    o["showWhen"] = r;
                }
                if (Flag(a, "--x") is string x) o["x"] = int.Parse(x, CultureInfo.InvariantCulture);
                if (Flag(a, "--y") is string y) o["y"] = int.Parse(y, CultureInfo.InvariantCulture);
                if (Flag(a, "--monitor") is string mon) o["monitor"] = mon;
                return ("configure", o);
            }
            case "peek":
                return ("peek", a.Length > 1 ? O(("seconds", int.Parse(a[1], CultureInfo.InvariantCulture))) : new JsonObject());
            case "theme":
                return ("theme", a.Length > 1 ? O(("id", a[1])) : new JsonObject());
            case "update-all":
                return ("update-all", new JsonObject());
            case "update" when a.Contains("--all"):
                return ("update-all", new JsonObject());
            case "check-update" or "update":
                return ("check-update", new JsonObject());
            case "safe-mode":
                return ("safe-mode", a.Length > 1 ? O(("on", OnOff(a[1]))) : new JsonObject());
            case "layouts" or "layout":
                if (a.Length < 2 || a[1] == "list") return ("layouts", new JsonObject());
                if (a[1] is "save" or "apply" or "delete") return ("layouts", O(("op", a[1]), ("name", string.Join(' ', a.Skip(2)))));
                if (a[1] == "rename") return ("layouts", O(("op", "rename"), ("name", Arg(a, 2, "layout name")), ("to", Arg(a, 3, "new name"))));
                throw new ArgumentException("Usage: layouts [list | save <name> | apply <name> | rename <name> <new name> | delete <name>]");
            case "groups" or "group":
            {
                const string usage = "Usage: groups [list | create <id> [name] | join <group> <id> | leave <id> | activate <group> <id> | next <group> | previous <group> | reorder <group> <id> <index> | cycle <group> <seconds|off> | rename <group> <name> | icon <id> <name|default> | delete <group>]";
                if (a.Length < 2 || a[1] == "list") return ("groups", new JsonObject());
                switch (a[1])
                {
                    case "create": return ("groups", O(("op", "create"), ("id", Arg(a, 2, "widget id")), ("name", a.Length > 3 ? string.Join(' ', a.Skip(3)) : null)));
                    case "join" or "activate": return ("groups", O(("op", a[1]), ("group", Arg(a, 2, "group id")), ("id", Arg(a, 3, "widget id"))));
                    case "leave": return ("groups", O(("op", "leave"), ("id", Arg(a, 2, "widget id"))));
                    case "next" or "previous" or "delete": return ("groups", O(("op", a[1]), ("group", Arg(a, 2, "group id"))));
                    case "reorder":
                        return ("groups", O(("op", "reorder"), ("group", Arg(a, 2, "group id")), ("id", Arg(a, 3, "widget id")),
                            ("index", int.TryParse(Arg(a, 4, "index"), out var ix) ? ix : throw new ArgumentException("index must be a number"))));
                    case "cycle":
                    {
                        var s = Arg(a, 3, "seconds");
                        var n = s == "off" ? 0 : int.TryParse(s, out var secs) ? secs : throw new ArgumentException("seconds must be a number or off");
                        return ("groups", O(("op", "configure"), ("group", Arg(a, 2, "group id")), ("cycleSeconds", n)));
                    }
                    case "icon": return ("groups", O(("op", "icon"), ("id", Arg(a, 2, "widget id")), ("icon", Arg(a, 3, "icon name") is var ic && ic != "default" ? ic : "")));
                    case "rename": return ("groups", O(("op", "configure"), ("group", Arg(a, 2, "group id")), ("name", string.Join(' ', a.Skip(3)))));
                    default: throw new ArgumentException(usage);
                }
            }
            case "edit-mode":
                return ("edit-mode", a.Length > 1 ? O(("on", OnOff(a[1]))) : new JsonObject());
            case "set":
            {
                var id = Arg(a, 1, "widget id");
                var key = Arg(a, 2, "option key");
                var raw = Arg(a, 3, "value");
                return ("configure", O(("id", id), ("options", O((key, await OptionValue(send, id, key, raw))))));
            }
            case "general":
            {
                var o = new JsonObject();
                if (Flag(a, "--refresh") is string r) o["refreshSeconds"] = int.Parse(r);
                if (Flag(a, "--animations") is string an) o["animations"] = OnOff(an);
                if (Flag(a, "--startup") is string st) o["startup"] = OnOff(st);
                if (Flag(a, "--updates") is string up) o["checkForUpdates"] = OnOff(up);
                if (Flag(a, "--hide-fullscreen") is string hf) o["hideOnFullscreen"] = OnOff(hf);
                if (Flag(a, "--energy-saver") is string es) o["slowOnEnergySaver"] = OnOff(es);
                if (Flag(a, "--snap-grid") is string sgr) o["snapGrid"] = int.Parse(sgr, CultureInfo.InvariantCulture);
                if (Flag(a, "--snap-edges") is string sed) o["snapEdges"] = OnOff(sed);
                if (Flag(a, "--snap-gap") is string sgp) o["snapGap"] = int.Parse(sgp, CultureInfo.InvariantCulture);
                if (Flag(a, "--snap-mode") is string smo) o["snapMode"] = smo;
                if (Flag(a, "--snap") is string sna) o["snap"] = OnOff(sna);
                if (Flag(a, "--peek-seconds") is string pk) o["peekSeconds"] = int.Parse(pk, CultureInfo.InvariantCulture);
                if (Flag(a, "--corner-radius") is string cr) o["cornerRadius"] = cr;
                if (Flag(a, "--animation-speed") is string asp) o["animationSpeed"] = asp;
                if (Flag(a, "--default-notifications") is string dn) o["defaultNotifications"] = OnOff(dn);
                if (Flag(a, "--default-opacity") is string dop) o["defaultOpacity"] = double.Parse(dop, CultureInfo.InvariantCulture);
                if (Flag(a, "--size") is string sz) o["size"] = Scale(sz);
                if (Flag(a, "--default-scale") is string ds) o["defaultScale"] = Scale(ds);
                if (Flag(a, "--log-level") is string ll) o["logLevel"] = ll;
                if (Flag(a, "--developer-mode") is string dm) o["developerMode"] = OnOff(dm);
                if (Flag(a, "--hardware-acceleration") is string ha) o["hardwareAcceleration"] = OnOff(ha);
                if (Flag(a, "--startup-delay") is string sd) o["startupDelaySeconds"] = int.Parse(sd, CultureInfo.InvariantCulture);
                if (Flag(a, "--proxy") is string px) o["proxy"] = px;
                if (Flag(a, "--border") is string bd) o["borderEnabled"] = OnOff(bd);
                if (Flag(a, "--border-color") is string bcl) o["borderColor"] = bcl == "default" ? "" : bcl;
                if (Flag(a, "--accent") is string acc) o["accent"] = acc == "default" ? "" : acc;
                if (Flag(a, "--light-text") is string lt) o["lightText"] = OnOff(lt);
                if (Flag(a, "--ui-font") is string uf) o["uiFont"] = uf;
                if (Flag(a, "--font-scale") is string fsc) o["fontScale"] = double.Parse(fsc, CultureInfo.InvariantCulture);
                if (Flag(a, "--reduce-transparency") is string rt) o["reduceTransparency"] = OnOff(rt);
                return ("set-general", o);
            }
            case "install":
            {
                // An update that adds hosts, media, notifications, camera or commands is refused (and the new access listed) until
                // the person at the keyboard repeats it with --accept-permissions.
                var id = a.Skip(1).FirstOrDefault(x => !x.StartsWith("--")) ?? throw new ArgumentException("Missing widget id. Run umbractl help.");
                var o = O(("id", id));
                if (a.Contains("--accept-permissions")) o["acceptPermissions"] = true;
                return ("install", o);
            }
            case "install-local":
            {
                // A folder or .zip on this PC; Umbra runs elsewhere, so the path is made absolute here.
                var path = a.Skip(1).FirstOrDefault(x => !x.StartsWith("--")) ?? throw new ArgumentException("Missing path to a widget folder or .zip. Run umbractl help.");
                var o = O(("path", Path.GetFullPath(path)));
                if (a.Contains("--accept-permissions")) o["acceptPermissions"] = true;
                return ("install-local", o);
            }
            case "install-url":
            {
                var url = a.Skip(1).FirstOrDefault(x => !x.StartsWith("--")) ?? throw new ArgumentException("Missing https:// address of a .umbrawidget. Run umbractl help.");
                var o = O(("url", url));
                if (a.Contains("--accept-permissions")) o["acceptPermissions"] = true;
                if (a.Contains("--overwrite")) o["overwrite"] = true; // replace an installed widget with the same id
                return ("install-url", o);
            }
            case "validate" or "validate-widget":
                // umbractl validate [folder|file]: check without installing (default: the current folder).
                return ("validate-widget", O(("path", Path.GetFullPath(PathArg(a)))));
            case "pack" or "pack-widget":
            {
                // umbractl pack [folder] [-o out.umbrawidget]
                var o = O(("path", Path.GetFullPath(PathArg(a))));
                if ((Flag(a, "-o") ?? Flag(a, "--out")) is string outPath) o["out"] = Path.GetFullPath(outPath);
                if (a.Contains("--force")) o["overwrite"] = true;
                return ("pack-widget", o);
            }
            case "reset-position" or "remove" or "add-instance" or "remove-instance" or "install-theme" or "remove-theme":
                return (a[0], O(("id", Arg(a, 1, "widget id"))));
            case "hotkeys":
            {
                // umbractl hotkeys | hotkeys reset | hotkeys <action> <keys|off>
                if (a.Length == 1) return ("hotkeys", new JsonObject());
                if (a[1] == "reset") return ("hotkeys", O(("reset", true)));
                var keys = Arg(a, 2, "keys (e.g. Ctrl+Alt+E, or off)");
                return ("hotkeys", O(("action", a[1]), ("keys", keys.Equals("off", StringComparison.OrdinalIgnoreCase) ? "" : keys)));
            }
            case "scripts" or "script":
                return ("scripts", Scripts(a));
            case "approvals":
                // List only. Approving a widget's command is a human action (prompt or Settings > My widgets).
                return ("approvals", a.Length > 1 ? O(("id", a[1])) : new JsonObject());
            case "privacy":
                return ("privacy", a.Length > 1 ? O(("id", a[1])) : new JsonObject());
            case "backup":
                return ("backup", O(("path", Path.GetFullPath(Arg(a, 1, "output file")))));
            case "restore":
                return ("restore", O(("path", Path.GetFullPath(Arg(a, 1, "backup file")))));
            case "refresh":
                return ("refresh", a.Length > 1 ? O(("id", a[1])) : new JsonObject());
            case "capture":
            {
                var target = Arg(a, 1, "target (widget id or settings:<page>)");
                var file = a.Length > 2 ? a[2] : $"{target.Replace(':', '-')}.png";
                return ("capture", O(("target", target), ("path", Path.GetFullPath(file))));
            }
            case "data":
            {
                var id = Arg(a, 1, "widget id");
                if (a.Contains("--clear")) return ("data", O(("id", id), ("op", "clear")));
                if (Flag(a, "--remove") is string rm) return ("data", O(("id", id), ("op", "remove"), ("key", rm)));
                if (a.Length == 2) return ("data", O(("id", id)));
                if (a.Length == 3) return ("data", O(("id", id), ("key", a[2])));
                return ("data", O(("id", id), ("op", "set"), ("key", a[2]), ("value", JsonOrText(a[3]))));
            }
            case "settings":
                return ("open-settings", a.Length > 1 ? O(("page", a[1])) : new JsonObject());
            case "diagnostics":
                return ("diagnostics", new JsonObject());
            case "logs":
                return ("logs", O(("lines", a.Length > 1 ? int.Parse(a[1]) : 50)));
            case "create":
            {
                // umbractl create <folder>: send a widget folder from disk (e.g. one you are editing in the repo).
                var folder = Path.GetFullPath(Arg(a, 1, "widget folder"));
                var files = new JsonObject();
                foreach (var f in Directory.GetFiles(folder, "*", SearchOption.AllDirectories))
                {
                    var rel = Path.GetRelativePath(folder, f).Replace('\\', '/');
                    var binary = Path.GetExtension(f).ToLowerInvariant() is ".png" or ".jpg" or ".jpeg" or ".webp" or ".gif" or ".woff" or ".woff2" or ".ttf" or ".otf";
                    files[rel] = binary ? Convert.ToBase64String(File.ReadAllBytes(f)) : File.ReadAllText(f);
                }
                return ("create-widget", O(("id", Path.GetFileName(folder)), ("files", files), ("overwrite", true)));
            }
            case "send":
                return (Arg(a, 1, "command"), a.Length > 2 ? JsonNode.Parse(a[2]) as JsonObject ?? throw new ArgumentException("args must be a JSON object") : new JsonObject());
            default:
                throw new ArgumentException($"Unknown command '{a[0]}'. Run umbractl help.");
        }
    }

    // Option values are typed by the widget's schema, so "set clock seconds true" sends a boolean
    // and "set sp500 symbol 123" still sends a string.
    static async Task<JsonNode?> OptionValue(Func<string, JsonObject, Task<JsonObject>> send, string id, string key, string raw)
    {
        var list = await send("list", new JsonObject());
        var type = (list["result"] as JsonArray)?.FirstOrDefault(w => w?["id"]?.GetValue<string>() == id)?["optionSchema"]?[key]?["type"]?.GetValue<string>();
        return type switch
        {
            "toggle" => OnOff(raw),
            "number" => JsonValue.Create(double.Parse(raw, CultureInfo.InvariantCulture)),
            _ => JsonValue.Create(raw),
        };
    }

    /// <summary>"1.5" or "150%" (both mean 150 %).</summary>
    internal static double Scale(string raw)
    {
        var percent = raw.EndsWith('%');
        if (!double.TryParse(percent ? raw[..^1] : raw, NumberStyles.Float, CultureInfo.InvariantCulture, out var v))
            throw new ArgumentException($"Expected a scale like 1.5 or 150%, got '{raw}'");
        return percent ? v / 100 : v;
    }

    // "data todo tasks [1,2]" stores JSON; anything that isn't valid JSON is stored as a plain string.
    static JsonNode? JsonOrText(string raw)
    {
        try { return JsonNode.Parse(raw); }
        catch (JsonException) { return JsonValue.Create(raw); }
    }

    static bool OnOff(string v) => v.ToLowerInvariant() switch
    {
        "on" or "true" or "1" or "yes" => true,
        "off" or "false" or "0" or "no" => false,
        _ => throw new ArgumentException($"Expected on/off, got '{v}'"),
    };

    const string ScriptsUsage = "Usage: scripts [list | guide | get <script> | output <script> | history <script> | add --name <name> (--code <code> | --code-file <file> | --path <file>) [options] | edit <script> [options] | delete <script> | approve <script> | run <script> | start <script> | stop <script> | group <name> [--color <c>] [--rename <new>] [--position <n>] [--collapse on|off] [--delete] | order <script>... | settings [--title <t>] [--layout full|list|button] [--notify never|fail|always] [--check-every <s>] [--big-line on|off] [--output-lines <n>] [--switches \"a, b\"]] [--widget <id>]. "
        + "Options: --kind powershell|python|bash|program, --args \"...\", --description <text>, --start-in <folder>, --timeout <s>, --keeps-running [on|off], --auto-start [on|off], --restart [on|off], "
        + "--group <name> (\"\" = none), --color red|orange|yellow|green|blue|purple|none, --pin [on|off], --ask-first [on|off], --schedule \"every 15m\"|\"at 09:00 weekdays\"|start|off, --switch [on|off]";

    /// <summary>"--flag" alone means on; "--flag off" switches it off. Null when the flag isn't there.</summary>
    static bool? Toggle(string[] a, string flag)
    {
        var i = Array.IndexOf(a, flag);
        if (i < 0) return null;
        return i + 1 < a.Length && !a[i + 1].StartsWith("--", StringComparison.Ordinal) ? OnOff(a[i + 1]) : true;
    }

    /// <summary>The positional arguments after "scripts &lt;op&gt;" (flags and their values left out).</summary>
    static List<string> Positionals(string[] a, int from)
    {
        var flagsWithValue = new HashSet<string> { "--widget", "--color", "--rename", "--position", "--collapse" };
        var list = new List<string>();
        for (var i = from; i < a.Length; i++)
        {
            if (flagsWithValue.Contains(a[i])) { i++; continue; }
            if (a[i].StartsWith("--", StringComparison.Ordinal)) continue;
            list.Add(a[i]);
        }
        return list;
    }

    static int Number(string? v, string flag) =>
        int.TryParse(v, NumberStyles.None, CultureInfo.InvariantCulture, out var n) ? n : throw new ArgumentException($"{flag} must be a whole number");

    /// <summary>umbractl scripts ...: the user's own scripts (Script Runner) and how the widget shows them. Changes need the user's switch in Settings.</summary>
    static JsonObject Scripts(string[] a)
    {
        var op = a.Length > 1 && !a[1].StartsWith("--", StringComparison.Ordinal) ? a[1] : "list";
        if (op == "start") op = "run";
        if (op == "groups") op = "list";
        var o = new JsonObject { ["op"] = op };
        if (Flag(a, "--widget") is string w) o["id"] = w;
        switch (op)
        {
            case "list" or "guide": return o;
            case "get" or "output" or "history" or "delete" or "approve" or "run" or "stop":
                o["scriptId"] = Arg(a, 2, "script id or name");
                return o;
            case "group":
            {
                var g = new JsonObject { ["name"] = Arg(a, 2, "group name") };
                if (Flag(a, "--color") is string c) g["color"] = c;
                if (Flag(a, "--rename") is string nn) g["newName"] = nn;
                if (Flag(a, "--position") is string pos) g["position"] = Number(pos, "--position");
                if (Flag(a, "--collapse") is string col) g["collapsed"] = OnOff(col);
                if (Array.IndexOf(a, "--delete") >= 0) g["delete"] = true;
                o["group"] = g;
                return o;
            }
            case "order":
            {
                var ids = Positionals(a, 2);
                if (ids.Count == 0) throw new ArgumentException("Missing scripts: scripts order <script> <script> ... (top first)");
                o["order"] = new JsonArray(ids.Select(x => (JsonNode?)x).ToArray());
                return o;
            }
            case "settings":
            {
                var set = new JsonObject();
                if (Flag(a, "--title") is string t) set["title"] = t;
                if (Flag(a, "--layout") is string l) set["layout"] = l;
                if (Flag(a, "--notify") is string n) set["notify"] = n;
                if (Flag(a, "--check-every") is string ce) set["checkSeconds"] = Number(ce, "--check-every");
                if (Toggle(a, "--big-line") is { } bl) set["bigLine"] = bl;
                if (Flag(a, "--output-lines") is string ol) set["outputLines"] = Number(ol, "--output-lines");
                if (Flag(a, "--switches") is string sw) set["switches"] = sw;
                if (set.Count == 0) throw new ArgumentException("Nothing to change. " + ScriptsUsage);
                o["settings"] = set;
                return o;
            }
            case "add" or "edit":
            {
                if (op == "edit") o["scriptId"] = Arg(a, 2, "script id or name");
                var s = new JsonObject();
                if (Flag(a, "--name") is string n) s["title"] = n;
                if (Flag(a, "--kind") is string k) s["kind"] = k;
                if (Flag(a, "--code") is string code) s["code"] = code;
                if (Flag(a, "--code-file") is string cf)
                {
                    if (s["code"] is not null) throw new ArgumentException("Use --code or --code-file, not both");
                    s["code"] = File.ReadAllText(Path.GetFullPath(cf));
                    if (s["kind"] is null && Path.GetExtension(cf).ToLowerInvariant() is var ext && ext is ".py" or ".ps1")
                        s["kind"] = ext == ".py" ? "python" : "powershell";
                }
                // Bash takes the path as bash sees it (~/bin/sync.sh, /mnt/c/...); the others a full Windows path.
                if (Flag(a, "--path") is string p) s["path"] = Flag(a, "--kind") == "bash" ? p : Path.GetFullPath(p);
                if (Flag(a, "--args") is string args) s["args"] = args;
                if (Flag(a, "--description") is string d) s["description"] = d;
                if (Flag(a, "--start-in") is string si) s["startIn"] = Path.GetFullPath(si);
                if (Flag(a, "--timeout") is string t) s["timeoutSeconds"] = int.TryParse(t, NumberStyles.None, CultureInfo.InvariantCulture, out var secs) ? secs : throw new ArgumentException("--timeout must be a number of seconds");
                foreach (var (flag, key) in new[] { ("--keeps-running", "keepsRunning"), ("--auto-start", "autoStart"), ("--restart", "restart"),
                                                    ("--pin", "pinned"), ("--ask-first", "askFirst"), ("--switch", "switch") })
                    if (Toggle(a, flag) is { } on) s[key] = on;
                // How the widget shows it: group (created if new, "" = none), row colour, schedule.
                if (Array.IndexOf(a, "--group") is var gi and >= 0) s["group"] = gi + 1 < a.Length ? a[gi + 1] : "";
                if (Flag(a, "--color") is string c) s["color"] = c;
                if (Flag(a, "--schedule") is string sc) s["schedule"] = sc;
                if (op == "add" && s["title"] is null) throw new ArgumentException("Missing --name. " + ScriptsUsage);
                if (s.Count == 0) throw new ArgumentException("Nothing to change. " + ScriptsUsage);
                o["script"] = s;
                return o;
            }
            default: throw new ArgumentException(ScriptsUsage);
        }
    }

    public static string Arg(string[] a, int i, string what) => i < a.Length ? a[i] : throw new ArgumentException($"Missing {what}. Run umbractl help.");

    /// <summary>The first positional argument after the command (not a flag or a flag's value), or "." for the current folder.</summary>
    public static string PathArg(string[] a)
    {
        for (var i = 1; i < a.Length; i++)
        {
            if (a[i] is "-o" or "--out") { i++; continue; }
            if (!a[i].StartsWith('-')) return a[i];
        }
        return ".";
    }

    public static string? Flag(string[] a, string name)
    {
        var i = Array.IndexOf(a, name);
        return i >= 0 && i + 1 < a.Length ? a[i + 1] : null;
    }
}
