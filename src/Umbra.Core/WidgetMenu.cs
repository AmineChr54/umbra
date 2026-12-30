namespace Umbra;

/// <summary>
/// What the host-drawn right-click menu of a widget offers, shared by the Windows and the Linux menu: the size and opacity
/// steps, which one is ticked, and what picking one changes. The user's click in a host menu is the only caller.
/// </summary>
static class WidgetMenu
{
    public const string Feedback = "Send feedback or report a bug...";

    public static readonly double[] Sizes = { 0.75, 1.0, 1.25, 1.5 };
    public static readonly double[] Opacities = { 1.0, 0.8, 0.6, 0.4 };

    public static string Percent(double v) => $"{Math.Round(v * 100):0} %";

    /// <summary>Whether this step is the copy's own size (not the followed default, not a free size).</summary>
    public static bool IsSize(WidgetSettings ws, double v) => !ws.UseDefaultScale && ws.Width is null && Math.Abs(ws.Scale - v) < 0.005;
    public static bool IsOpacity(WidgetSettings ws, double v) => ws.Opacity is { } o && Math.Abs(o - v) < 0.005;

    /// <summary>Sets the copy's size like <c>configure scale</c>: a step replaces a free size, null follows the default.</summary>
    public static void SetSize(Settings s, WidgetSettings ws, double? v)
    {
        ws.UseDefaultScale = v is null;
        if (v is { } scale) { ws.Scale = scale; ws.Width = ws.Height = null; }
        else Prefs.FollowDefaultScale(s);
    }

    /// <summary>"Monitor 1: 2560 x 1440 (primary)".</summary>
    public static string MonitorLabel(int index, MonitorInfo m) =>
        $"Monitor {index + 1}: {m.Bounds.Width} x {m.Bounds.Height}{(m.Primary ? " (primary)" : "")}";
}
