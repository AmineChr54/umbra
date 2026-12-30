namespace Umbra.Tests;

/// <summary>The technical details of a report and the shared menu choices: useful facts, nothing private.</summary>
public class ReportDetailsTests
{
    static readonly WidgetManifest Clock = new() { Id = "clock", Name = "Clock", Version = "1.2.0", Width = 200, Height = 100 };
    static readonly (string, string)[] Names = [("jdoe", "<user>"), ("JDOE-PC", "<machine>")];
    static string L(string rest) => "2026-12-30 10:00:00  " + rest;

    [Fact]
    public void Details_describe_the_copy_and_the_host_but_no_option_values()
    {
        var ws = new WidgetSettings { Scale = 1.25, Opacity = 0.8 };
        ws.Options["apiKey"] = "SECRET";
        var host = new ReportHost(new GeneralSettings(), "WebView2 140", TimeSpan.FromMinutes(125), false, [new(2560, 1440, 150)]);
        var s = ReportDetails.Build(host, new ReportWidget(Clock, "clock#2", ws, new Size(375, 188), true), [L("[clock#2] reloading widget (1/3)")], Names);
        Assert.Contains("clock#2 1.2.0, manifest 200x100, window 375x188 px", s);
        Assert.Contains("Scale 125%, opacity 80%, refresh 60 s", s);
        Assert.Contains("Stopped after crashes: yes", s);
        Assert.Contains("WebView2 140", s);
        Assert.Contains("2560x1440 at 150%", s);
        Assert.Contains("Running for 2 h 5 min", s);
        Assert.Contains("reloading widget (1/3)", s);
        Assert.DoesNotContain("SECRET", s);
        Assert.DoesNotContain("apiKey", s);
    }

    [Fact]
    public void Without_a_widget_there_is_no_log()
    {
        var host = new ReportHost(new GeneralSettings(), "x", TimeSpan.Zero, true, []);
        var s = ReportDetails.Build(host, null, [L("[clock] something")], Names);
        Assert.DoesNotContain("clock", s);
        Assert.DoesNotContain("Log:", s);
    }

    [Fact]
    public void Only_the_newest_lines_of_this_copy_are_taken()
    {
        var log = Enumerable.Range(0, 40).Select(i => L($"[clock] line {i}")).Append(L("[clock#3] other copy")).Append(L("[notes] other widget"))
            .Append("   at Some.Stack(C:\\x) [clock] ").Append(L("Problem [clock] not at the start"));
        var lines = ReportDetails.Log(log, "clock", []);
        Assert.Equal(ReportDetails.LogLines, lines.Count);
        Assert.EndsWith("line 39", lines[^1]);
    }

    [Theory]
    [InlineData(@"[clock] images save failed: Access to the path 'D:\Client Files\Jane Roe\a.png' is denied.", "Client|Jane|a.png")]
    [InlineData(@"[clock] timelapse saved: 9 stills -> C:\Users\Jane Roe\Videos\holiday in Rome.mp4", "Jane|Rome|Videos")]
    [InlineData(@"[clock] could not open \\server\share\secret plan.txt", "server|share|plan")]
    [InlineData("[clock] failed: /home/jane/My Notes/x.json", "jane|Notes|x.json")]
    [InlineData("[clock] failed: ~/My Notes/x.json", "Notes|x.json")]
    [InlineData("[clock] blocked fetch: https://bob:pw@api.example.com/v1/places/tunis?key=SECRET", "bob|pw|places|tunis|SECRET")]
    [InlineData("[clock] notify: Dentist at 14:00 with Dr. Who", "Dentist|Who")]
    [InlineData("[clock] user script 'backup-client-acme' added", "backup|acme")]
    [InlineData("[clock] 'backup-client-acme' exit 1 in 20 ms", "backup|acme")]
    [InlineData("[clock] tab icon suggestion ignored: 'it's my secret note' and more' is not a bundled tab icon", "secret|note|more")]
    [InlineData("[clock] store my secret note failed: too large", "secret|note")]
    [InlineData("[clock] blocked fetch: my secret note", "secret|note")]
    [InlineData("[clock] blocked fetch: https://my secret note/x", "secret|note")]
    [InlineData("[clock] blocked fetch: https://api.example.com/ my secret note", "secret|note")]
    [InlineData("[clock] sandbox blocked https://bob:pw@api.example.com/places/tunis", "bob|pw|tunis")]
    [InlineData("[clock] sandbox blocked navigation to data:text/html,my secret note", "secret|note")]
    [InlineData("[clock] page asked: my secret note (press 3 ms ago)", "secret|note")]
    [InlineData("[clock] command approval revoked (backup-client-acme)", "backup|acme")]
    [InlineData("[clock] run by jdoe on jdoe-pc", "jdoe")]
    public void Log_lines_lose_paths_urls_titles_and_names(string line, string gone)
    {
        var s = Assert.Single(ReportDetails.Log([L(line)], "clock", Names));
        foreach (var g in gone.Split('|')) Assert.DoesNotContain(g, s, StringComparison.OrdinalIgnoreCase);
        Assert.StartsWith(L("[clock] "), s);
    }

    [Fact]
    public void What_the_host_says_about_quoted_text_stays()
    {
        Assert.EndsWith("] run '...' exit 1", ReportDetails.Log([L("[clock] run 'my-script' exit 1")], "clock", [])[0]);
        Assert.EndsWith("] store failed: too large", ReportDetails.Log([L("[clock] store set failed: too large")], "clock", [])[0]);
    }

    [Fact]
    public void Script_ids_never_reach_the_details()
    {
        // Every line the host writes about a script, with an id made from the user's title.
        string[] lines = ["user script '{0}' added", "user script '{0}' changed by an AI agent (umbractl/MCP)", "user script '{0}' deleted", "user script '{0}' skipped: command '{0}': bad",
            "command '{0}' approved", "command approval revoked ({0})", "command '{0}' refused by the user", "run '{0}' (C:\\x\\{0}.exe)", "run '{0}' as administrator (/opt/{0})",
            "'{0}' exit 1 (timed out) in 5 ms", "'{0}' started, keeps running (C:\\{0})", "'{0}' ended, restart in 5 s", "'{0}' not restarted: Command '{0}' is already running"];
        foreach (var l in lines)
            Assert.DoesNotContain("acme", ReportDetails.Log([L("[clock] " + string.Format(l, "backup-client-acme"))], "clock", Names)[0]);
    }

    [Fact]
    public void A_urls_host_stays_and_long_lines_are_cut()
    {
        Assert.EndsWith("blocked fetch: https://api.example.com", ReportDetails.Log([L("[clock] blocked fetch: https://api.example.com/a?b")], "clock", [])[0]);
        Assert.Equal(ReportDetails.MaxLine, ReportDetails.Log([L("[clock] " + new string('x', 900))], "clock", [])[0].Length);
    }

    [Fact]
    public void Menu_size_steps_replace_a_free_size_and_the_default_can_be_followed_again()
    {
        var s = new Settings();
        var ws = new WidgetSettings { Scale = 1, Width = 300, Height = 200, UseDefaultScale = true };
        s.Widgets["clock"] = ws;
        Assert.DoesNotContain(WidgetMenu.Sizes, v => WidgetMenu.IsSize(ws, v));
        WidgetMenu.SetSize(s, ws, 1.25);
        Assert.Equal((1.25, (int?)null, false), (ws.Scale, ws.Width, ws.UseDefaultScale));
        Assert.Equal([1.25], WidgetMenu.Sizes.Where(v => WidgetMenu.IsSize(ws, v)));
        WidgetMenu.SetSize(s, ws, null);
        Assert.True(ws.UseDefaultScale);
        Assert.Equal(s.General.DefaultScale, ws.Scale);
    }
}
