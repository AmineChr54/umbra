using System.Text.Json.Nodes;

namespace Umbra.Tests;

/// <summary>
/// The "scripts" command arranging Script Runner for agents: groups, colours, pinned, ask first, schedules and switches
/// (the copy's store key "org" and its options), the guide, history and the widget settings, all behind the same switch.
/// </summary>
public class ScriptLayoutTests
{
    public ScriptLayoutTests() => TestEnv.Init();

    /// <summary>A Script Runner with its own id, so each test has its own store.</summary>
    static WidgetManifest Runner() => WidgetManifest.Parse($$"""
        { "id": "layout-{{Guid.NewGuid().ToString("N")[..10]}}", "name": "Runner", "permissions": { "userScripts": true },
          "options": {
            "layout": { "label": "Layout", "type": "select", "default": "full", "choices": [{ "value": "full", "label": "Full" }, { "value": "list", "label": "List" }] },
            "switches": { "label": "Switches", "type": "text", "default": "" },
            "checkSeconds": { "label": "Check", "type": "number", "default": 60 },
            "autoScript": { "label": "Auto", "type": "text", "default": "" }
          } }
        """);

    static CommandService Service()
    {
        var dir = Path.Combine(TestEnv.DataDir, "layout-" + Guid.NewGuid().ToString("N"));
        return new CommandService(new CommandApprovals(Path.Combine(dir, "approvals.json")), _ => Task.FromResult(false),
            scripts: new UserScripts(Path.Combine(dir, "scripts.json"), Path.Combine(dir, "scripts")))
        { WorkingDir = id => Path.Combine(dir, "run", id) };
    }

    sealed class Setup
    {
        public readonly CommandService Svc = Service();
        public readonly WidgetManifest M = Runner();
        public readonly JsonObject Options = new();
        public AgentScripts.Context Ctx(bool allowed = true) => new(Svc, M, allowed, Enabled: true, WindowOpen: true, M.Id, Options) { NowMs = 1_000_000 };

        public async Task<JsonObject> Do(string op, JsonObject? args = null, bool allowed = true, AgentScripts.Context? ctx = null)
        {
            var a = args ?? new JsonObject();
            a["op"] = op;
            return (await AgentScripts.ExecuteAsync(ctx ?? Ctx(allowed), op, a))!.AsObject();
        }

        public Task<JsonObject> Add(string title, JsonObject? extra = null, bool keeps = false)
        {
            var s = new JsonObject { ["title"] = title, ["kind"] = "program", ["path"] = "C:\\does-not-exist\\tool.exe" };
            if (keeps) s["keepsRunning"] = true;
            foreach (var (k, v) in extra ?? []) s[k] = v?.DeepClone();
            return Do("add", new JsonObject { ["script"] = s });
        }

        public Task<JsonObject> Edit(string id, JsonObject script) => Do("edit", new JsonObject { ["scriptId"] = id, ["script"] = script });

        public JsonObject Org() => WidgetStore.Get(M.Id, ScriptLayout.StoreKey) is (true, JsonObject o) ? o : new JsonObject();
    }

    [Fact]
    public async Task Add_files_the_script_in_a_new_group_with_colour_pin_ask_first_and_schedule()
    {
        var t = new Setup();
        var ctx = t.Ctx();
        var item = await t.Do("add", new JsonObject
        {
            ["script"] = new JsonObject
            {
                ["title"] = "Disk check", ["kind"] = "program", ["path"] = "C:\\does-not-exist\\tool.exe",
                ["group"] = "  KMR  ", ["color"] = "Yellow", ["pinned"] = true, ["askFirst"] = true, ["schedule"] = "at 9:00 weekdays",
            },
        }, ctx: ctx);

        Assert.True(ctx.StoreChanged); // the widget is told to reload its layout
        Assert.Equal("KMR", item["group"]!.GetValue<string>());
        Assert.Equal("yellow", item["color"]!.GetValue<string>());
        Assert.True(item["pinned"]!.GetValue<bool>());
        Assert.True(item["askFirst"]!.GetValue<bool>());
        Assert.Equal("Weekdays at 09:00", item["scheduleText"]!.GetValue<string>());

        // Stored in the shape organize.js and schedule.js read.
        var org = t.Org();
        var group = org["groups"]!.AsArray().Single()!.AsObject();
        Assert.Matches("^g[0-9a-z]{6}$", group["id"]!.GetValue<string>());
        Assert.Equal("KMR", group["name"]!.GetValue<string>());
        var meta = org["meta"]![item["id"]!.GetValue<string>()]!.AsObject();
        Assert.Equal(group["id"]!.GetValue<string>(), meta["group"]!.GetValue<string>());
        Assert.True(meta["confirm"]!.GetValue<bool>());
        Assert.Equal("09:00", meta["schedule"]!["at"]!.GetValue<string>());
        Assert.Equal("[1,2,3,4,5]", meta["schedule"]!["days"]!.ToJsonString());
        Assert.Equal(1_000_000, meta["schedule"]!["since"]!.GetValue<long>()); // a new schedule doesn't fire at once

        // A second script in the same group (any case) reuses it.
        await t.Add("Other", new JsonObject { ["group"] = "kmr" });
        Assert.Single(t.Org()["groups"]!.AsArray());
    }

    [Fact]
    public async Task Layout_only_edits_keep_the_command_and_can_clear_fields()
    {
        var t = new Setup();
        var id = (await t.Add("Tool", new JsonObject { ["group"] = "A", ["color"] = "red", ["pinned"] = true, ["schedule"] = "every 2h" }))["id"]!.GetValue<string>();
        var before = t.Svc.UserScriptsOf(t.M).Single().Path;

        var item = await t.Edit(id, new JsonObject { ["group"] = "", ["color"] = "none", ["pinned"] = false, ["schedule"] = "off" });
        Assert.Null(item["group"]);
        Assert.Null(item["color"]);
        Assert.False(item["pinned"]!.GetValue<bool>());
        Assert.Null(item["schedule"]);
        Assert.Null(t.Org()["meta"]![id]); // nothing left for it
        Assert.Equal(before, t.Svc.UserScriptsOf(t.M).Single().Path);
    }

    [Fact]
    public async Task A_switch_and_its_status_script_are_paired_and_follow_renames_and_deletes()
    {
        var t = new Setup();
        var ctx = t.Ctx();
        var vpn = await t.Do("add", new JsonObject { ["script"] = new JsonObject { ["title"] = "VPN", ["kind"] = "program", ["path"] = "C:\\x\\vpn.exe", ["switch"] = true } }, ctx: ctx);
        Assert.True(ctx.OptionsChanged); // the caller saves settings and pushes them to the widget
        Assert.Equal("VPN", t.Options["switches"]!.GetValue<string>());
        var status = await t.Add("VPN status");

        var list = await t.Do("list");
        var rows = list["scripts"]!.AsArray().Select(r => r!.AsObject()).ToList();
        var sw = rows.Single(r => r["title"]!.GetValue<string>() == "VPN");
        Assert.True(sw["switch"]!.GetValue<bool>());
        Assert.Equal(status["id"]!.GetValue<string>(), sw["statusScript"]!.GetValue<string>());
        Assert.Equal(vpn["id"]!.GetValue<string>(), rows.Single(r => r["title"]!.GetValue<string>() == "VPN status")["checks"]!.GetValue<string>());

        // Renaming keeps it a switch (the option names scripts by name).
        await t.Edit(vpn["id"]!.GetValue<string>(), new JsonObject { ["title"] = "Office VPN" });
        Assert.Equal("Office VPN", t.Options["switches"]!.GetValue<string>());

        await t.Edit(vpn["id"]!.GetValue<string>(), new JsonObject { ["switch"] = false });
        Assert.Equal("", t.Options["switches"]!.GetValue<string>());

        await t.Edit(vpn["id"]!.GetValue<string>(), new JsonObject { ["switch"] = true, ["color"] = "green" });
        await t.Do("delete", new JsonObject { ["scriptId"] = vpn["id"]!.GetValue<string>() });
        Assert.Equal("", t.Options["switches"]!.GetValue<string>());
        Assert.Null(t.Org()["meta"]![vpn["id"]!.GetValue<string>()]);

        // A script that keeps running is always a switch: the option isn't touched.
        var tunnel = await t.Add("Tunnel", new JsonObject { ["switch"] = true }, keeps: true);
        Assert.True(tunnel["switch"]!.GetValue<bool>());
        Assert.Equal("", t.Options["switches"]!.GetValue<string>());
    }

    [Fact]
    public async Task A_switch_state_comes_from_the_last_line_of_the_newest_run_or_check()
    {
        var t = new Setup();
        var id = (await t.Add("VPN", new JsonObject { ["switch"] = true }))["id"]!.GetValue<string>();
        WidgetStore.Set(t.M.Id, "results", JsonNode.Parse($$"""{ "{{id}}": [{ "at": 100, "kind": "ok", "exitCode": 0, "ms": 5, "stdout": "connecting\nVPN ON - Frankfurt\n" }] }"""));
        var row = (await t.Do("get", new JsonObject { ["scriptId"] = id }));
        Assert.True(row["state"]!["on"]!.GetValue<bool>());
        Assert.Equal("VPN ON - Frankfurt", row["state"]!["line"]!.GetValue<string>());
        Assert.Equal(0, row["lastRun"]!["exitCode"]!.GetValue<int>());

        WidgetStore.Set(t.M.Id, "checks", JsonNode.Parse($$"""{ "{{id}}": { "at": 200, "on": false, "line": "VPN OFF" } }"""));
        row = await t.Do("get", new JsonObject { ["scriptId"] = id });
        Assert.False(row["state"]!["on"]!.GetValue<bool>());

        // The state is output: without the user's switch it isn't shown.
        row = await t.Do("get", new JsonObject { ["scriptId"] = id }, allowed: false);
        Assert.Null(row["state"]);
    }

    [Theory]
    [InlineData("every 15m", """{"every":15,"since":5}""")]
    [InlineData("every 15 min", """{"every":15,"since":5}""")]
    [InlineData("every 2h", """{"every":120,"since":5}""")]
    [InlineData("every hour and start", """{"every":60,"onStart":true,"since":5}""")]
    [InlineData("at 07:30", """{"at":"07:30","since":5}""")]
    [InlineData("at 18:00 mon,wed,fri", """{"at":"18:00","days":[1,3,5],"since":5}""")]
    [InlineData("at 10:00 weekends", """{"at":"10:00","days":[0,6],"since":5}""")]
    [InlineData("start", """{"onStart":true,"since":5}""")]
    public void Schedule_texts_become_what_the_widget_reads(string text, string json) =>
        Assert.Equal(json, ScriptLayout.ParseSchedule(JsonValue.Create(text), 5)!.ToJsonString());

    [Theory]
    [InlineData("off")]
    [InlineData("")]
    public void Off_is_no_schedule(string text) => Assert.Null(ScriptLayout.ParseSchedule(JsonValue.Create(text), 5));

    [Theory]
    [InlineData("every 0m")]
    [InlineData("every 3000m")]
    [InlineData("at 25:00")]
    [InlineData("at 9")]
    [InlineData("sometimes")]
    [InlineData("every 15m at 09:00")]
    public void Bad_schedules_are_refused_with_a_sentence(string text) =>
        Assert.Throws<WidgetCommandException>(() => ScriptLayout.ParseSchedule(JsonValue.Create(text), 5));

    [Fact]
    public void Schedule_objects_take_day_names_and_drop_a_full_week()
    {
        var s = ScriptLayout.ParseSchedule(JsonNode.Parse("""{ "at": "06:00", "days": ["Mon", 2, "sun"] }"""), 5)!;
        Assert.Equal("[0,1,2]", s["days"]!.ToJsonString());
        var all = ScriptLayout.ParseSchedule(JsonNode.Parse("""{ "at": "06:00", "days": [0,1,2,3,4,5,6] }"""), 5)!;
        Assert.Null(all["days"]);
        Assert.Throws<WidgetCommandException>(() => ScriptLayout.ParseSchedule(JsonNode.Parse("""{ "every": 5, "when": 1 }"""), 5));
    }

    [Fact]
    public async Task Scripts_that_keep_running_get_no_schedule()
    {
        var t = new Setup();
        var ex = await Assert.ThrowsAsync<WidgetCommandException>(() => t.Add("Tunnel", new JsonObject { ["schedule"] = "every 5m" }, keeps: true));
        Assert.Contains("autoStart", ex.Message);
    }

    [Fact]
    public async Task Clearing_the_schedule_of_the_script_the_older_options_name_turns_those_off()
    {
        var t = new Setup();
        var id = (await t.Add("Backup"))["id"]!.GetValue<string>();
        t.Options["autoScript"] = "Backup";
        await t.Edit(id, new JsonObject { ["schedule"] = "off" });
        Assert.True(t.Org()["meta"]![id]!["noAuto"]!.GetValue<bool>());
        await t.Edit(id, new JsonObject { ["schedule"] = "every 5m" });
        Assert.Null(t.Org()["meta"]![id]!["noAuto"]);
    }

    [Fact]
    public async Task Groups_are_added_renamed_coloured_moved_folded_and_deleted_without_losing_scripts()
    {
        var t = new Setup();
        var a = (await t.Add("A", new JsonObject { ["group"] = "First" }))["id"]!.GetValue<string>();
        await t.Do("group", new JsonObject { ["group"] = "Second" }); // a plain name adds it
        var r = await t.Do("group", new JsonObject { ["group"] = new JsonObject { ["name"] = "second", ["newName"] = "Tunnels", ["color"] = "green", ["position"] = 0, ["collapsed"] = true } });
        var groups = r["groups"]!.AsArray().Select(g => g!.AsObject()).ToList();
        Assert.Equal(["Tunnels", "First"], groups.Select(g => g["name"]!.GetValue<string>()));
        Assert.Equal("green", groups[0]["color"]!.GetValue<string>());
        Assert.True(groups[0]["collapsed"]!.GetValue<bool>());
        Assert.Equal(a, groups[1]["scripts"]![0]!.GetValue<string>());

        await Assert.ThrowsAsync<WidgetCommandException>(() => t.Do("group", new JsonObject { ["group"] = new JsonObject { ["name"] = "First", ["newName"] = "tunnels" } }));
        await Assert.ThrowsAsync<WidgetCommandException>(() => t.Do("group", new JsonObject { ["group"] = new JsonObject { ["name"] = "First", ["color"] = "pink" } }));
        await Assert.ThrowsAsync<WidgetCommandException>(() => t.Do("group", new JsonObject { ["group"] = new JsonObject { ["name"] = "Nope", ["delete"] = true } }));

        await t.Do("group", new JsonObject { ["group"] = new JsonObject { ["name"] = "First", ["delete"] = true } });
        Assert.Single(t.Svc.UserScriptsOf(t.M)); // the script stays
        Assert.Null(t.Org()["meta"]![a]);         // in no group now
        Assert.Single(t.Org()["groups"]!.AsArray());
    }

    [Fact]
    public async Task Order_puts_the_named_scripts_first_and_keeps_the_rest()
    {
        var t = new Setup();
        foreach (var n in new[] { "One", "Two", "Three", "Four" }) await t.Add(n);
        var r = await t.Do("order", new JsonObject { ["order"] = new JsonArray("Three", "one") });
        Assert.Equal(["three", "one", "two", "four"], r["order"]!.AsArray().Select(x => x!.GetValue<string>()));
        var list = await t.Do("list");
        Assert.Equal(["three", "one", "two", "four"], list["scripts"]!.AsArray().Select(x => x!["id"]!.GetValue<string>()));
        await Assert.ThrowsAsync<WidgetCommandException>(() => t.Do("order", new JsonObject { ["order"] = new JsonArray("Five") }));
    }

    [Fact]
    public async Task Settings_are_checked_against_the_widget_options()
    {
        var t = new Setup();
        var ctx = t.Ctx();
        var r = await t.Do("settings", new JsonObject { ["settings"] = new JsonObject { ["layout"] = "list", ["checkSeconds"] = 30 } }, ctx: ctx);
        Assert.True(ctx.OptionsChanged);
        Assert.Equal("list", r["layout"]!.GetValue<string>());
        Assert.Equal(30, t.Options["checkSeconds"]!.GetValue<int>());
        await Assert.ThrowsAsync<WidgetCommandException>(() => t.Do("settings", new JsonObject { ["settings"] = new JsonObject { ["layout"] = "huge" } }));
        await Assert.ThrowsAsync<WidgetCommandException>(() => t.Do("settings", new JsonObject { ["settings"] = new JsonObject { ["volume"] = 3 } }));
    }

    [Fact]
    public async Task Without_the_users_switch_agents_read_and_get_the_guide_but_arrange_nothing()
    {
        var t = new Setup();
        await t.Add("Mine", new JsonObject { ["group"] = "G" });
        var guide = await t.Do("guide", allowed: false);
        Assert.Contains("status", guide["guide"]!.GetValue<string>());
        var list = await t.Do("list", allowed: false);
        Assert.Equal("G", list["groups"]![0]!["name"]!.GetValue<string>());

        var calls = new (string Op, JsonObject Args)[]
        {
            ("history", new JsonObject { ["scriptId"] = "mine" }),
            ("group", new JsonObject { ["group"] = "New" }),
            ("order", new JsonObject { ["order"] = new JsonArray("mine") }),
            ("settings", new JsonObject { ["settings"] = new JsonObject { ["layout"] = "list" } }),
            ("edit", new JsonObject { ["scriptId"] = "mine", ["script"] = new JsonObject { ["color"] = "red" } }),
        };
        foreach (var (op, args) in calls)
        {
            var ex = await Assert.ThrowsAsync<WidgetCommandException>(() => t.Do(op, args, allowed: false));
            Assert.Contains(AgentScripts.SwitchName, ex.Message);
        }
        Assert.Single(t.Org()["groups"]!.AsArray());
        Assert.False(t.Options.ContainsKey("layout"));
    }

    [Fact]
    public async Task An_admin_script_can_only_be_filed_coloured_or_pinned()
    {
        var t = new Setup();
        t.Svc.SaveUserScript(t.M, new UserScript { Title = "Admin", Kind = "program", Path = "C:\\does-not-exist\\tool.exe", RunAsAdmin = true });
        var item = await t.Edit("admin", new JsonObject { ["group"] = "System", ["color"] = "red", ["pinned"] = true });
        Assert.Equal("System", item["group"]!.GetValue<string>());
        Assert.True(t.Svc.UserScriptsOf(t.M).Single().RunAsAdmin);

        foreach (var field in new JsonObject[] { new() { ["schedule"] = "every 5m" }, new() { ["askFirst"] = false }, new() { ["switch"] = true }, new() { ["args"] = "x" } })
            await Assert.ThrowsAsync<WidgetCommandException>(() => t.Edit("admin", field));
        Assert.Null(t.Org()["meta"]!["admin"]!["schedule"]);
    }

    [Fact]
    public async Task History_returns_the_recorded_runs_with_long_output_cut()
    {
        var t = new Setup();
        var id = (await t.Add("Report"))["id"]!.GetValue<string>();
        var big = new string('x', 10_000) + "END";
        WidgetStore.Set(t.M.Id, "results", new JsonObject { [id] = new JsonArray(new JsonObject { ["at"] = 1, ["kind"] = "ok", ["exitCode"] = 0, ["stdout"] = big }) });
        var h = await t.Do("history", new JsonObject { ["scriptId"] = "Report" });
        var run = h["runs"]![0]!.AsObject();
        var text = run["stdout"]!.GetValue<string>();
        Assert.True(text.Length <= 4001);
        Assert.EndsWith("END", text);
    }

    [Fact]
    public async Task Unknown_fields_name_every_field_and_a_layout_left_by_an_older_widget_is_kept()
    {
        var t = new Setup();
        var ex = await Assert.ThrowsAsync<WidgetCommandException>(() => t.Add("X", new JsonObject { ["colour"] = "red" }));
        Assert.Contains("askFirst", ex.Message);

        // Fields this side doesn't know (from a newer widget) survive an agent's change.
        WidgetStore.Set(t.M.Id, ScriptLayout.StoreKey, JsonNode.Parse("""{ "meta": { "y": { "future": 1 } }, "groups": [], "order": [], "collapsed": [], "extra": true }"""));
        await t.Add("Y", new JsonObject { ["color"] = "blue" });
        var org = t.Org();
        Assert.True(org["extra"]!.GetValue<bool>());
        Assert.Equal(1, org["meta"]!["y"]!["future"]!.GetValue<int>());
        Assert.Equal("blue", org["meta"]!["y"]!["color"]!.GetValue<string>());
    }
}
