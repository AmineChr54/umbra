using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Umbra;

/// <summary>
/// How Script Runner shows the user's scripts, for the <c>scripts</c> control command: groups, row colours, pinned, "ask
/// before running", schedules (the widget's <c>umbra.store</c> key <c>org</c>, per widget copy) and which scripts are on/off
/// switches (the copy's <c>switches</c> option). Mirrors <c>widgets/script-runner/organize.js</c> and <c>schedule.js</c>; the
/// widget normalizes what it reads, so this writes only values it accepts and keeps fields it doesn't know.
/// </summary>
sealed partial class ScriptLayout
{
    public const string StoreKey = "org";
    public const int MaxGroups = 40, NameMax = 40;
    public static readonly string[] Colors = ["red", "orange", "yellow", "green", "blue", "purple"];
    /// <summary>The script fields add/edit take besides the script itself.</summary>
    public static readonly string[] Fields = ["group", "color", "pinned", "askFirst", "schedule", "switch"];
    /// <summary>The fields that only change how a row looks, so they're also allowed on a script that runs as administrator.</summary>
    public static readonly string[] Cosmetic = ["group", "color", "pinned"];

    static readonly string[] DayNames = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
    static readonly HashSet<string> OnWords = ["on", "true", "up", "connected", "enabled", "active", "yes", "running", "started"];

    [GeneratedRegex(@"\b(on|off|true|false|up|down|connected|disconnected|enabled|disabled|active|inactive|yes|no|running|stopped|started)\b", RegexOptions.IgnoreCase)]
    private static partial Regex StateWord();
    [GeneratedRegex(@"^([01]\d|2[0-3]):([0-5]\d)\z")]
    private static partial Regex TimePattern();
    [GeneratedRegex(@"^[\w-]{1,40}\z")]
    private static partial Regex GroupIdPattern();

    readonly string _instance;
    readonly JsonObject _options;
    readonly JsonObject _org;
    bool _storeDirty;

    /// <summary>The <c>switches</c> option changed (the caller saves settings and pushes them to the widget).</summary>
    public bool OptionsChanged { get; private set; }

    ScriptLayout(string instance, JsonObject options, JsonObject org) => (_instance, _options, _org) = (instance, options, org);

    /// <summary>The copy's saved layout; anything missing or of the wrong type starts empty (the rest is kept as it is).</summary>
    public static ScriptLayout Load(string instance, JsonObject options)
    {
        JsonObject org;
        try { org = WidgetStore.Get(instance, StoreKey) is (true, JsonObject o) ? o : new JsonObject(); }
        catch (InvalidOperationException) { org = new JsonObject(); }
        if (org["meta"] is not JsonObject) org["meta"] = new JsonObject();
        if (org["groups"] is not JsonArray) org["groups"] = new JsonArray();
        if (org["order"] is not JsonArray) org["order"] = new JsonArray();
        if (org["collapsed"] is not JsonArray) org["collapsed"] = new JsonArray();
        return new ScriptLayout(instance, options, org);
    }

    /// <summary>Writes the layout back when it changed; true when it did (the caller tells the widget).</summary>
    public bool Save()
    {
        if (!_storeDirty) return false;
        try { WidgetStore.Set(_instance, StoreKey, _org.DeepClone()); }
        catch (InvalidOperationException ex) { throw new WidgetCommandException($"Couldn't save the layout: {ex.Message}"); }
        _storeDirty = false;
        return true;
    }

    JsonObject MetaRoot => (JsonObject)_org["meta"]!;
    JsonArray GroupList => (JsonArray)_org["groups"]!;
    JsonArray OrderList => (JsonArray)_org["order"]!;
    JsonArray CollapsedList => (JsonArray)_org["collapsed"]!;

    /// <summary>The groups as the widget draws them, top to bottom (entries it would drop are skipped).</summary>
    public IReadOnlyList<(string Id, string Name, string Color)> Groups =>
        GroupList.OfType<JsonObject>()
            .Select(g => (Id: Str(g["id"]), Name: CleanName(Str(g["name"])), Color: ColorOrEmpty(Str(g["color"]))))
            .Where(g => GroupIdPattern().IsMatch(g.Id) && g.Name.Length > 0)
            .DistinctBy(g => g.Id).Take(MaxGroups).ToList();

    JsonObject? Meta(string scriptId) => MetaRoot[scriptId] as JsonObject;

    /// <summary>The script's group name, or null when it is in none.</summary>
    public string? GroupOf(string scriptId) =>
        Meta(scriptId)?["group"] is JsonValue v && v.TryGetValue<string>(out var gid) ? Groups.FirstOrDefault(g => g.Id == gid).Name : null;

    /// <summary>The ids in the widget's order: saved ids that still exist first, then the rest as the host lists them.</summary>
    public List<string> FullOrder(IEnumerable<string> ids)
    {
        var all = ids.ToList();
        var have = all.ToHashSet();
        var known = OrderList.Select(Str).Where(have.Contains).Distinct().ToList();
        var inKnown = known.ToHashSet();
        return [.. known, .. all.Where(id => !inKnown.Contains(id))];
    }

    // ---------- switches ----------

    List<string> SwitchNames() =>
        (_options["switches"] is JsonValue v && v.TryGetValue<string>(out var s) ? s : "")
            .Split([',', ';', '\n'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();

    static string NameOf(UserScript s) => s.Title.Length > 0 ? s.Title : s.Id;

    static bool Names(string entry, UserScript s) =>
        string.Equals(entry, s.Id, StringComparison.OrdinalIgnoreCase) || string.Equals(entry, NameOf(s), StringComparison.OrdinalIgnoreCase);

    /// <summary>The row has an on/off switch: a script that keeps running always, any other when the option names it.</summary>
    public bool IsSwitch(UserScript s) => s.KeepsRunning || SwitchNames().Any(n => Names(n, s));

    void SetSwitch(UserScript s, bool on)
    {
        if (s.KeepsRunning) return; // always a switch
        var names = SwitchNames();
        var next = names.Where(n => !Names(n, s)).ToList();
        if (on) next.Add(NameOf(s));
        if (next.SequenceEqual(names)) return;
        _options["switches"] = string.Join(", ", next);
        OptionsChanged = true;
    }

    /// <summary>After a rename: the switch keeps following the script (the option names scripts by name).</summary>
    public void Renamed(UserScript before, UserScript after)
    {
        if (!SwitchNames().Any(n => Names(n, before)) || after.KeepsRunning) return;
        var names = SwitchNames().Where(n => !Names(n, before)).Append(NameOf(after)).ToList();
        _options["switches"] = string.Join(", ", names);
        OptionsChanged = true;
    }

    /// <summary>The status check of a switch: the script named "&lt;name&gt; status" (the widget runs it now and then and hides it).</summary>
    public UserScript? StatusOf(UserScript s, IReadOnlyList<UserScript> all) =>
        s.KeepsRunning || !IsSwitch(s) ? null
        : all.FirstOrDefault(x => x.Id != s.Id && !x.KeepsRunning && !x.RunAsAdmin
                                  && string.Equals(NameOf(x).Trim(), NameOf(s).Trim() + " status", StringComparison.OrdinalIgnoreCase));

    /// <summary>{ on: true | false | null, line } from what a script printed: the first on/off word on its last line.</summary>
    public static (bool? On, string Line) ParseState(string? text)
    {
        var line = (text ?? "").Replace("\r", "").Split('\n').Select(l => l.Trim()).LastOrDefault(l => l.Length > 0) ?? "";
        var m = StateWord().Match(line);
        return (m.Success ? OnWords.Contains(m.Groups[1].Value.ToLowerInvariant()) : null, line);
    }

    // ---------- one script's row ----------

    /// <summary>What agents see of a script's row: group, colour, pinned, ask first, schedule, switch.</summary>
    public void Describe(UserScript s, JsonObject o)
    {
        var m = Meta(s.Id);
        o["group"] = GroupOf(s.Id);
        o["color"] = m?["color"] is JsonValue c && c.TryGetValue<string>(out var cs) && Colors.Contains(cs) ? cs : null;
        o["pinned"] = m?["pinned"] is JsonValue p && p.GetValueKind() == JsonValueKind.True;
        o["askFirst"] = m?["confirm"] is JsonValue a && a.GetValueKind() == JsonValueKind.True;
        if (!s.KeepsRunning && !s.RunAsAdmin && m?["schedule"] is JsonObject sched)
        {
            o["schedule"] = sched.DeepClone();
            o["scheduleText"] = DescribeSchedule(sched);
        }
        o["switch"] = IsSwitch(s);
    }

    /// <summary>Applies the layout fields of an add/edit; unknown values are refused with a sentence.</summary>
    public void Apply(UserScript s, JsonObject input, long nowMs, string? autoScript)
    {
        if (input.ContainsKey("group"))
        {
            var name = input["group"] is null ? "" : Text(input, "group");
            SetMeta(s.Id, "group", CleanName(name).Length == 0 ? null : JsonValue.Create(FindOrAddGroup(name)));
        }
        if (input.ContainsKey("color"))
        {
            var c = input["color"] is null ? "" : Text(input, "color").Trim().ToLowerInvariant();
            if (c is "none" or "") SetMeta(s.Id, "color", null);
            else if (Colors.Contains(c)) SetMeta(s.Id, "color", JsonValue.Create(c));
            else throw new WidgetCommandException($"\"color\" must be one of: {string.Join(", ", Colors)} (or none)");
        }
        if (Flag(input, "pinned") is { } pin) SetMeta(s.Id, "pinned", pin ? JsonValue.Create(true) : null);
        if (Flag(input, "askFirst") is { } ask) SetMeta(s.Id, "confirm", ask ? JsonValue.Create(true) : null);
        if (input.ContainsKey("schedule"))
        {
            var sched = ParseSchedule(input["schedule"], nowMs);
            if (sched is not null && s.KeepsRunning)
                throw new WidgetCommandException("A script that keeps running has no schedule: set autoStart to start it whenever the widget is on");
            if (sched is not null && s.RunAsAdmin)
                throw new WidgetCommandException("A script that runs as administrator only runs on a click, never on a schedule");
            SetMeta(s.Id, "schedule", sched);
            // "Off" for the script the older options name has to say so, or those options would keep running it.
            var older = autoScript is { Length: > 0 } && (Names(autoScript.Trim(), s));
            SetMeta(s.Id, "noAuto", sched is null && older ? JsonValue.Create(true) : null);
        }
        if (Flag(input, "switch") is { } sw) SetSwitch(s, sw);
    }

    /// <summary>A deleted script leaves no row settings, order entry or switch behind.</summary>
    public void Forget(UserScript s)
    {
        if (MetaRoot.Remove(s.Id)) _storeDirty = true;
        var keep = OrderList.Select(Str).Where(id => id != s.Id).ToList();
        if (keep.Count != OrderList.Count) SetArray("order", keep);
        SetSwitch(s, false);
    }

    void SetMeta(string scriptId, string key, JsonNode? value)
    {
        var m = Meta(scriptId) ?? new JsonObject();
        var before = m.ToJsonString();
        if (value is null) m.Remove(key); else m[key] = value;
        if (m.ToJsonString() == before && MetaRoot.ContainsKey(scriptId)) return;
        if (m.Count == 0) MetaRoot.Remove(scriptId);
        else MetaRoot[scriptId] = m;
        _storeDirty = true;
    }

    void SetArray(string key, IEnumerable<string> items)
    {
        _org[key] = new JsonArray(items.Select(x => (JsonNode?)x).ToArray());
        _storeDirty = true;
    }

    // ---------- groups and order ----------

    /// <summary>The id of the group with this name (case-insensitive), adding it at the bottom when there is none.</summary>
    string FindOrAddGroup(string name)
    {
        var clean = CleanName(name);
        if (clean.Length == 0) throw new WidgetCommandException("A group needs a name");
        if (Groups.FirstOrDefault(g => string.Equals(g.Name, clean, StringComparison.OrdinalIgnoreCase)) is { Id.Length: > 0 } same) return same.Id;
        if (Groups.Count >= MaxGroups) throw new WidgetCommandException($"At most {MaxGroups} groups");
        string id;
        do id = "g" + Base36(Random.Shared.NextInt64(36L * 36 * 36 * 36 * 36 * 36));
        while (Groups.Any(g => g.Id == id));
        GroupList.Add(new JsonObject { ["id"] = id, ["name"] = clean, ["color"] = "" });
        _storeDirty = true;
        return id;
    }

    static string Base36(long n)
    {
        const string digits = "0123456789abcdefghijklmnopqrstuvwxyz";
        var chars = new char[6];
        for (var i = 5; i >= 0; i--) { chars[i] = digits[(int)(n % 36)]; n /= 36; }
        return new string(chars);
    }

    /// <summary>
    /// Adds or changes one group: { name, newName?, color?, position? (0 = top), collapsed?, delete? }. Deleting moves its
    /// scripts to "no group" (they are never deleted). Returns what happened, for the reply.
    /// </summary>
    public string EditGroup(JsonObject g)
    {
        foreach (var (key, _) in g)
            if (key is not ("name" or "newName" or "color" or "position" or "collapsed" or "delete"))
                throw new WidgetCommandException($"Unknown group field '{key}'. Fields: name, newName, color, position, collapsed, delete");
        var name = Text(g, "name");
        var existing = Groups.FirstOrDefault(x => string.Equals(x.Name, CleanName(name), StringComparison.OrdinalIgnoreCase));
        if (Flag(g, "delete") == true)
        {
            if (existing.Id is null) throw new WidgetCommandException($"No group '{name}'. Groups: {GroupNames()}");
            foreach (var (sid, node) in MetaRoot.ToList())
                if (node is JsonObject m && Str(m["group"]) == existing.Id) SetMeta(sid, "group", null);
            _org["groups"] = new JsonArray(GroupListWithout(existing.Id));
            _storeDirty = true;
            SetArray("collapsed", CollapsedList.Select(Str).Where(k => k != existing.Id).ToList());
            return $"Deleted the group '{existing.Name}'; its scripts are in no group now";
        }
        var created = existing.Id is null;
        var id = FindOrAddGroup(name);
        var node2 = GroupList.OfType<JsonObject>().First(x => Str(x["id"]) == id);
        if (g.ContainsKey("newName"))
        {
            var nn = CleanName(Text(g, "newName"));
            if (nn.Length == 0) throw new WidgetCommandException("\"newName\" can't be empty");
            if (Groups.Any(x => x.Id != id && string.Equals(x.Name, nn, StringComparison.OrdinalIgnoreCase)))
                throw new WidgetCommandException($"There is already a group '{nn}'");
            node2["name"] = nn;
            _storeDirty = true;
        }
        if (g.ContainsKey("color"))
        {
            var c = g["color"] is null ? "" : Text(g, "color").Trim().ToLowerInvariant();
            if (c == "none") c = "";
            if (c.Length > 0 && !Colors.Contains(c)) throw new WidgetCommandException($"\"color\" must be one of: {string.Join(", ", Colors)} (or none)");
            node2["color"] = c;
            _storeDirty = true;
        }
        if (g["position"] is JsonNode pos)
        {
            if (pos.GetValueKind() != JsonValueKind.Number || !pos.AsValue().TryGetValue<int>(out var p) || p < 0)
                throw new WidgetCommandException("\"position\" must be 0 (top) or more");
            var list = GroupList.Select(x => x!.DeepClone()).ToList();
            var at = list.FindIndex(x => Str(x?["id"]) == id);
            var item = list[at];
            list.RemoveAt(at);
            list.Insert(Math.Min(p, list.Count), item);
            _org["groups"] = new JsonArray(list.ToArray());
            _storeDirty = true;
        }
        if (Flag(g, "collapsed") is { } col)
        {
            var keys = CollapsedList.Select(Str).Where(k => k != id).ToList();
            if (col) keys.Add(id);
            SetArray("collapsed", keys);
        }
        return created ? $"Added the group '{CleanName(name)}'" : $"Changed the group '{existing.Name}'";
    }

    JsonNode?[] GroupListWithout(string id) =>
        GroupList.Where(x => Str(x?["id"]) != id).Select(x => x!.DeepClone()).ToArray();

    string GroupNames() => Groups.Count == 0 ? "(none yet)" : string.Join(", ", Groups.Select(g => g.Name));

    /// <summary>The given scripts first, in this order; the others keep their order after them.</summary>
    public void SetOrder(IReadOnlyList<string> first, IEnumerable<string> allIds)
    {
        var full = FullOrder(allIds);
        var lead = first.Distinct().ToList();
        SetArray("order", [.. lead, .. full.Where(id => !lead.Contains(id))]);
    }

    /// <summary>The groups for list: name, colour, folded, and their scripts in the widget's order.</summary>
    public JsonArray DescribeGroups(IReadOnlyList<string> orderedIds)
    {
        var collapsed = CollapsedList.Select(Str).ToHashSet();
        return new JsonArray(Groups.Select(g => (JsonNode?)new JsonObject
        {
            ["name"] = g.Name,
            ["color"] = g.Color.Length > 0 ? g.Color : null,
            ["collapsed"] = collapsed.Contains(g.Id),
            ["scripts"] = new JsonArray(orderedIds.Where(id => Str(Meta(id)?["group"]) == g.Id).Select(id => (JsonNode?)id).ToArray()),
        }).ToArray());
    }

    // ---------- schedules ----------

    /// <summary>
    /// A schedule the widget accepts, or null for none. Takes the widget's own shape ({ every: minutes } or { at: "HH:MM",
    /// days: [0-6 or mon..sun] }, plus onStart) or a short text: "every 15m", "every 2h", "at 07:30", "at 09:00 weekdays",
    /// "at 18:00 mon,wed,fri", "start" (when the widget starts), combinable as "every 1h and start"; "off" or null for none.
    /// </summary>
    public static JsonObject? ParseSchedule(JsonNode? node, long nowMs)
    {
        if (node is null) return null;
        var kind = node.GetValueKind();
        if (kind == JsonValueKind.False) return null;
        JsonObject result;
        if (kind == JsonValueKind.String) result = ParseScheduleText(node.GetValue<string>());
        else if (node is JsonObject o)
        {
            foreach (var (key, _) in o)
                if (key is not ("every" or "at" or "days" or "onStart"))
                    throw new WidgetCommandException($"Unknown schedule field '{key}'. Fields: every (minutes) or at (\"HH:MM\") with days, plus onStart");
            result = new JsonObject();
            if (o["every"] is JsonNode e)
            {
                if (o["at"] is not null) throw new WidgetCommandException("A schedule has every or at, not both");
                result["every"] = e.GetValueKind() == JsonValueKind.Number && e.AsValue().TryGetValue<int>(out var n) ? n
                    : throw new WidgetCommandException("\"every\" must be a whole number of minutes");
            }
            if (o["at"] is JsonNode at) result["at"] = at.GetValueKind() == JsonValueKind.String ? at.GetValue<string>() : throw new WidgetCommandException("\"at\" must be a time like \"09:30\"");
            if (o["days"] is JsonArray days) result["days"] = new JsonArray(days.Select(d => (JsonNode?)Day(d)).ToArray());
            else if (o["days"] is not null) throw new WidgetCommandException("\"days\" must be a list (0 = Sunday ... 6, or mon..sun)");
            if (o["onStart"] is JsonNode os)
                result["onStart"] = os.GetValueKind() is JsonValueKind.True or JsonValueKind.False ? os.GetValue<bool>() : throw new WidgetCommandException("\"onStart\" must be true or false");
        }
        else throw new WidgetCommandException("\"schedule\" must be an object, a text like \"every 15m\" or \"at 09:00 weekdays\", or null");
        return Validate(result, nowMs);
    }

    static JsonObject? Validate(JsonObject s, long nowMs)
    {
        var o = new JsonObject();
        if (s["every"] is JsonNode e)
        {
            var n = e.GetValue<int>();
            if (n is < 1 or > 1440) throw new WidgetCommandException("\"every\" must be 1-1440 minutes");
            o["every"] = n;
        }
        else if (s["at"] is JsonNode a)
        {
            var t = a.GetValue<string>();
            if (!TimePattern().IsMatch(t)) throw new WidgetCommandException($"\"{t}\" is not a time: use 24-hour HH:MM, like 07:30");
            o["at"] = t;
            var days = (s["days"] as JsonArray ?? []).Select(d => d!.GetValue<int>()).Distinct().Order().ToList();
            if (days.Count is > 0 and < 7) o["days"] = new JsonArray(days.Select(d => (JsonNode?)d).ToArray());
        }
        else if (s["days"] is not null) throw new WidgetCommandException("\"days\" goes with \"at\"");
        if (s["onStart"] is JsonValue st && st.GetValue<bool>()) o["onStart"] = true;
        if (o.Count == 0) return null;
        // Set now, so a new schedule doesn't fire at once for a script that last ran long ago (as the widget does).
        o["since"] = nowMs;
        return o;
    }

    static int Day(JsonNode? d)
    {
        if (d?.GetValueKind() == JsonValueKind.Number && d.AsValue().TryGetValue<int>(out var n) && n is >= 0 and <= 6) return n;
        if (d?.GetValueKind() == JsonValueKind.String)
        {
            var s = d.GetValue<string>().Trim().ToLowerInvariant();
            var i = Array.FindIndex(DayNames, x => s.StartsWith(x, StringComparison.Ordinal) && s.Length >= 2);
            if (i >= 0) return i;
        }
        throw new WidgetCommandException($"\"{d}\" is not a day: use 0-6 (0 = Sunday) or mon, tue, wed, thu, fri, sat, sun");
    }

    static JsonObject ParseScheduleText(string text)
    {
        var t = text.Trim().ToLowerInvariant();
        var o = new JsonObject();
        if (t is "" or "off" or "none" or "never") return o;
        var words = t.Replace(" and ", " ").Replace("+", " ").Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();
        for (var i = 0; i < words.Count; i++)
        {
            var w = words[i];
            if (w is "start" or "onstart" or "at-start" or "startup") { o["onStart"] = true; continue; }
            if (w == "every" && i + 1 < words.Count)
            {
                var amount = words[++i];
                // "every 15m", "every 15 min", "every 2h", "every hour"
                if (amount is "hour" or "h") { o["every"] = 60; continue; }
                var unitText = i + 1 < words.Count && words[i + 1] is "m" or "min" or "mins" or "minute" or "minutes" or "h" or "hour" or "hours" ? words[++i] : "";
                var m = Regex.Match(amount, @"^(\d+)(m|min|h)?$");
                if (!m.Success) throw new WidgetCommandException($"Can't read \"every {amount}\": use every 15m or every 2h");
                var hours = m.Groups[2].Value == "h" || unitText.StartsWith('h');
                o["every"] = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture) * (hours ? 60 : 1);
                continue;
            }
            if (w == "at" && i + 1 < words.Count)
            {
                var time = words[++i];
                if (Regex.IsMatch(time, @"^\d:\d\d$")) time = "0" + time;
                o["at"] = time;
                continue;
            }
            if (w is "daily" or "everyday") continue;
            if (w is "weekdays" or "workdays") { o["days"] = new JsonArray(1, 2, 3, 4, 5); continue; }
            if (w is "weekends" or "weekend") { o["days"] = new JsonArray(0, 6); continue; }
            if (w.Split(',', StringSplitOptions.RemoveEmptyEntries) is { Length: > 0 } parts && parts.All(p => DayNames.Any(d => p.StartsWith(d, StringComparison.Ordinal))))
            {
                o["days"] = new JsonArray(parts.Select(p => (JsonNode?)Day(JsonValue.Create(p))).ToArray());
                continue;
            }
            throw new WidgetCommandException($"Can't read the schedule \"{text}\": use e.g. \"every 15m\", \"every 2h\", \"at 09:00 weekdays\", \"at 18:00 mon,wed,fri\", \"start\", \"every 1h and start\" or \"off\"");
        }
        if (o["every"] is not null && o["at"] is not null) throw new WidgetCommandException("A schedule has every or at, not both");
        return o;
    }

    /// <summary>"Every 15 min", "Weekdays at 09:00", "Every day at 07:30 and at start", "When the widget starts" (as the widget says it).</summary>
    public static string DescribeSchedule(JsonObject s)
    {
        string t = "";
        if (s["every"] is JsonValue e && e.TryGetValue<int>(out var every))
            t = every % 60 == 0 ? (every == 60 ? "Every hour" : $"Every {every / 60} h") : $"Every {every} min";
        else if (s["at"] is JsonValue a && a.TryGetValue<string>(out var at))
        {
            var days = (s["days"] as JsonArray)?.Select(d => d!.GetValue<int>()).Order().ToList() ?? [];
            var key = string.Join(",", days);
            var dayText = days.Count == 0 ? "Every day" : key == "1,2,3,4,5" ? "Weekdays" : key == "0,6" ? "Weekends"
                : string.Join(", ", new[] { 1, 2, 3, 4, 5, 6, 0 }.Where(days.Contains).Select(d => CultureInfo.InvariantCulture.TextInfo.ToTitleCase(DayNames[d])));
            t = $"{dayText} at {at}";
        }
        if (s["onStart"] is JsonValue os && os.GetValueKind() == JsonValueKind.True) t = t.Length > 0 ? $"{t} and at start" : "When the widget starts";
        return t;
    }

    // ---------- helpers ----------

    static string Str(JsonNode? n) => n is JsonValue v && v.TryGetValue<string>(out var s) ? s : "";

    static string ColorOrEmpty(string c) => Colors.Contains(c) ? c : "";

    /// <summary>Like the widget: control characters to spaces, spaces collapsed, trimmed, 40 characters.</summary>
    public static string CleanName(string s)
    {
        var t = Regex.Replace(Regex.Replace(s, @"[\u0000-\u001f\u007f]", " "), @"\s+", " ").Trim();
        return t.Length > NameMax ? t[..NameMax] : t;
    }

    static string Text(JsonObject o, string key) =>
        o[key] is JsonNode n && n.GetValueKind() == JsonValueKind.String ? n.GetValue<string>()
        : throw new WidgetCommandException($"\"{key}\" must be text");

    static bool? Flag(JsonObject o, string key) =>
        o[key] is not JsonNode n ? null
        : n.GetValueKind() is JsonValueKind.True or JsonValueKind.False ? n.GetValue<bool>()
        : throw new WidgetCommandException($"\"{key}\" must be true or false");
}
