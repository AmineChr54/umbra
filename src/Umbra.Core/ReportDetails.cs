using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Umbra;

/// <summary>One monitor as the technical details show it: size and scaling, never its name.</summary>
public readonly record struct ReportMonitor(int Width, int Height, int ScalePercent);

/// <summary>What the host knows about the reported widget copy (null parts are left out).</summary>
sealed record ReportWidget(WidgetManifest Manifest, string Instance, WidgetSettings Settings, Size? Window, bool Stopped);

/// <summary>What the host knows about the app itself.</summary>
sealed record ReportHost(GeneralSettings General, string Engine, TimeSpan Uptime, bool SafeMode, IReadOnlyList<ReportMonitor> Monitors);

/// <summary>
/// The "Technical details" of a problem report: plain text the user reads in full before sending and can switch off.
/// Holds numbers and switches plus the last log lines the host wrote about that one widget. Never option values, widget
/// data, script names, notification titles, text a page wrote, monitor names, paths or full URLs (only a URL's host stays).
/// </summary>
static class ReportDetails
{
    public const int LogLines = 15, MaxLine = 200;

    public static string Build(ReportHost h, ReportWidget? w, IEnumerable<string> log, IEnumerable<(string Name, string Token)> names)
    {
        var g = h.General;
        var sb = new StringBuilder();
        void Line(string s) => sb.Append(s).Append('\n');
        if (w is not null)
        {
            var ws = w.Settings;
            Line($"Widget: {w.Instance} {w.Manifest.Version}, manifest {w.Manifest.Width}x{w.Manifest.Height}"
                 + (w.Window is { } s ? $", window {s.Width}x{s.Height} px" : ", no window open"));
            Line($"Scale {Pct(ws.Scale)}{(ws.UseDefaultScale ? " (default)" : "")}{(ws.Width is not null ? ", free size" : "")}, "
                 + $"opacity {Pct(Prefs.EffectiveOpacity(ws, g))}, refresh {Prefs.EffectiveRefresh(ws, g)} s{(ws.Enabled ? "" : ", turned off")}");
            Line($"Stopped after crashes: {(w.Stopped ? "yes" : "no")}");
        }
        Line($"Engine: {h.Engine}");
        Line($"Monitors: {(h.Monitors.Count == 0 ? "none found" : string.Join("; ", h.Monitors.Select(m => $"{m.Width}x{m.Height} at {m.ScalePercent}%")))}");
        Line($"Theme {g.Theme}, global size {Pct(g.Size)}, animations {OnOff(Prefs.MotionOn(g))}, GPU {OnOff(g.HardwareAcceleration)}, safe mode {OnOff(h.SafeMode)}");
        Line($"Running for {(int)h.Uptime.TotalHours} h {h.Uptime.Minutes} min");
        if (w is not null && Log(log, w.Instance, names) is { Count: > 0 } lines)
        {
            Line("");
            Line("Log:");
            foreach (var l in lines) Line(l);
        }
        return Clean(sb.ToString()) ?? "";
    }

    static readonly Regex Entry = new(@"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}  \[([^\]]+)\] ", RegexOptions.CultureInvariant);
    static readonly Regex Notify = new(@"\] notify: .*$", RegexOptions.CultureInvariant);
    // The host quotes ids and text it was given (script ids made from the user's title, a page's tab icon name). From the
    // first to the last quote of the line, so a quote inside the text can't end it early.
    static readonly Regex Quoted = new(@"(?<!\w)'.*'|"".*""", RegexOptions.CultureInvariant);
    // Given text that the host logs without quotes: a refused call's operation, a blocked address, a revoked script id.
    static readonly Regex PageOp = new(@"\] (store|images|timelapse) .*? failed:", RegexOptions.CultureInvariant);
    static readonly Regex Asked = new(@"\] page asked: .*$", RegexOptions.CultureInvariant);
    static readonly Regex Revoked = new(@"\] command approval revoked .*$", RegexOptions.CultureInvariant);
    static readonly Regex Blocked = new(@"\] (blocked fetch:|sandbox blocked(?: navigation to| new window for)?) (.*)$", RegexOptions.CultureInvariant);
    static readonly Regex HostName = new(@"^[A-Za-z0-9.-]{1,253}$", RegexOptions.CultureInvariant);
    static readonly Regex Url = new(@"\b([a-z][a-z0-9+.-]*)://(?:[^\s/@'""]*@)?([^\s/?#'""]+)[^\s'""]*", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    // To the end of the quoted part or line: a folder name may contain spaces, so nothing after a path's start is kept.
    static readonly Regex WindowsPath = new(@"(?:(?<![A-Za-z])[A-Za-z]:|\\)[\\/][^'""()]*", RegexOptions.CultureInvariant);
    static readonly Regex UnixPath = new(@"(?<![\w:/.])~?/[^\s/'""()][^'""()]*", RegexOptions.CultureInvariant);

    /// <summary>The newest lines the host logged for this copy (or for the widget as a whole), without paths, URLs, names or titles.</summary>
    internal static List<string> Log(IEnumerable<string> log, string instance, IEnumerable<(string Name, string Token)> names)
    {
        var widget = InstanceId.WidgetOf(instance);
        var mine = log.Where(l => Entry.Match(l) is { Success: true } m && (m.Groups[1].Value == instance || m.Groups[1].Value == widget)).TakeLast(LogLines)
            .Select(Strip);
        return LogScrub.Scrub(mine, [], names).Select(l => l.Length > MaxLine ? l[..(MaxLine - 1)] + "…" : l).ToList();
    }

    static string Strip(string l)
    {
        l = Notify.Replace(l, "] notify: (title left out)");
        l = Asked.Replace(l, "] page asked");
        l = Revoked.Replace(l, "] command approval revoked");
        l = Blocked.Replace(l, m => $"] {m.Groups[1].Value} " + (Uri.TryCreate(m.Groups[2].Value, UriKind.Absolute, out var u) && HostName.IsMatch(u.Host)
            ? $"{u.Scheme}://{u.Host}" : "(address left out)"));
        l = PageOp.Replace(l, "] $1 failed:");
        l = Quoted.Replace(l, "'...'");
        l = Url.Replace(l, "$1:||$2"); // hides :// from the path rules
        return UnixPath.Replace(WindowsPath.Replace(l, "<path>"), "<path>").Replace(":||", "://");
    }

    /// <summary>Text for the wire: control characters out, at most <see cref="ProblemReport.MaxDetails"/> characters; null when empty.</summary>
    public static string? Clean(string? s) => ProblemReport.Shorten(s, ProblemReport.MaxDetails);

    static string Pct(double v) => (v * 100).ToString("0", CultureInfo.InvariantCulture) + "%";
    static string OnOff(bool on) => on ? "on" : "off";
}
