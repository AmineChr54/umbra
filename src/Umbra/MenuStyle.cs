namespace Umbra;

/// <summary>
/// Umbra's black look for the host-drawn widget menu: line icons from the Windows icon font, accent ticks, rounded
/// highlights. Only paints; what the items do is up to the menu's owner. An item's icon is its <see cref="ToolStripItem.Tag"/>.
/// </summary>
static class MenuStyle
{
    static readonly Color Back = Color.FromArgb(0x0c, 0x0c, 0x0f), Hover = Color.FromArgb(0x23, 0x24, 0x2b), Edge = Color.FromArgb(0x2c, 0x2d, 0x35);
    static readonly Color Text1 = Color.FromArgb(0xf2, 0xf2, 0xf5), Text2 = Color.FromArgb(0x9a, 0x9a, 0xa6), Text3 = Color.FromArgb(0x5c, 0x5d, 0x68);
    static readonly Color Accent = Color.FromArgb(0x8b, 0x93, 0xff);

    /// <summary>Icon characters that Segoe Fluent Icons (Windows 11) and Segoe MDL2 Assets (Windows 10) share.</summary>
    public const string Refresh = "\uE72C", Options = "\uE713", Arrange = "\uE7C2", Size = "\uE740", Opacity = "\uE706", Monitor = "\uE7F4",
        ResetPosition = "\uE7A7", Notifications = "\uEA8F", Tabs = "\uE8FD", AddCopy = "\uE8C8", Picture = "\uE722", Hide = "\uED1A",
        Remove = "\uE74D", Feedback = "\uED15", Inspect = "\uE943";
    const string Check = "\uE73E", Chevron = "\uE76C";

    static readonly string IconFont = FontFamily.Families.Any(f => f.Name == "Segoe Fluent Icons") ? "Segoe Fluent Icons" : "Segoe MDL2 Assets";

    /// <summary>The first row: the widget's name, its version on the right. Not clickable.</summary>
    public static ToolStripMenuItem Header(string name, string version) =>
        new(name.Replace("&", "&&")) { Enabled = false, Tag = typeof(MenuStyle), ShortcutKeyDisplayString = version };

    /// <summary>Styles a finished menu and its submenus. <paramref name="dpi"/> is the DPI of the window it belongs to.</summary>
    public static void Apply(ToolStripDropDown menu, int dpi)
    {
        int Px(int v) => (int)Math.Round(v * dpi / 96.0);
        menu.Renderer = new Renderer();
        menu.BackColor = Back;
        menu.ForeColor = Text1;
        menu.Padding = new Padding(Px(4), Px(6), Px(4), Px(6));
        if (menu is ToolStripDropDownMenu m) { m.ShowImageMargin = true; m.ShowCheckMargin = false; m.ImageScalingSize = new System.Drawing.Size(Px(18), Px(18)); }
        if (menu.IsHandleCreated) Round(menu.Handle);
        else menu.HandleCreated += (_, _) => Round(menu.Handle);
        foreach (ToolStripItem item in menu.Items)
        {
            if (item is not ToolStripMenuItem i) continue;
            i.Padding = new Padding(0, Px(5), Px(28), Px(5));
            if (i.HasDropDownItems) Apply(i.DropDown, dpi);
        }
    }

    static void Round(IntPtr hwnd)
    {
        Native.SetDwm(hwnd, Native.DWMWA_WINDOW_CORNER_PREFERENCE, Native.DWMWCP_ROUND);
        Native.SetDwm(hwnd, Native.DWMWA_BORDER_COLOR, Native.ColorRef(Edge.R, Edge.G, Edge.B));
    }

    sealed class Renderer : ToolStripRenderer
    {
        protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e) => e.Graphics.Clear(Back);
        protected override void OnRenderImageMargin(ToolStripRenderEventArgs e) { }
        protected override void OnRenderItemCheck(ToolStripItemImageRenderEventArgs e) { } // drawn as the row's icon

        /// <summary>Windows 11 draws the rounded border itself (see <see cref="Round"/>).</summary>
        protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
        {
            if (System.Environment.OSVersion.Version.Build >= 22000) return;
            using var pen = new Pen(Edge);
            e.Graphics.DrawRectangle(pen, 0, 0, e.ToolStrip.Width - 1, e.ToolStrip.Height - 1);
        }

        protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
        {
            var i = e.Item;
            var g = e.Graphics;
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            var gutter = Gutter(i);
            if (i.Enabled && (i.Selected || i.Pressed))
            {
                using var path = new System.Drawing.Drawing2D.GraphicsPath();
                var r = new RectangleF(0.5f, 0.5f, Right(i) - 1.5f, i.Height - 1f);
                var d = gutter / 2.5f;
                path.AddArc(r.X, r.Y, d, d, 180, 90);
                path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
                path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
                path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
                path.CloseFigure();
                using var b = new SolidBrush(Hover);
                g.FillPath(b, path);
            }
            var ticked = i is ToolStripMenuItem { Checked: true };
            if (ticked || i.Tag is string)
                Glyph(g, ticked ? Check : (string)i.Tag!, new Rectangle(0, 0, gutter, i.Height), !i.Enabled ? Text3 : ticked ? Accent : Text2, 0.53f);
        }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
        {
            var header = ReferenceEquals(e.Item.Tag, typeof(MenuStyle));
            var side = e.Item is ToolStripMenuItem m && e.Text == m.ShortcutKeyDisplayString && e.Text != m.Text;
            var x = Gutter(e.Item) + Gutter(e.Item) / 8;
            var r = new Rectangle(x, 0, Right(e.Item) - x - Gutter(e.Item) / 4, e.Item.Height);
            TextRenderer.DrawText(e.Graphics, e.Text, e.TextFont, r, side ? Text3 : header || e.Item.Enabled ? Text1 : Text3,
                TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | (side ? TextFormatFlags.Right : TextFormatFlags.Left)
                | (e.TextFormat & (TextFormatFlags.NoPrefix | TextFormatFlags.HidePrefix)));
        }

        protected override void OnRenderArrow(ToolStripArrowRenderEventArgs e)
        {
            if (e.Item is not { } i) return;
            var w = Gutter(i) * 2 / 3;
            Glyph(e.Graphics, Chevron, new Rectangle(Right(i) - w, 0, w, i.Height), i.Enabled ? Text2 : Text3, 0.45f);
        }

        protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e)
        {
            using var pen = new Pen(Edge);
            var y = e.Item.Height / 2;
            e.Graphics.DrawLine(pen, e.Item.Height, y, e.Item.Width - e.Item.Height, y);
        }

        /// <summary>The icon column. The rows are laid out here, not by WinForms, whose own columns differ between DPIs.</summary>
        static int Gutter(ToolStripItem i) => i.Owner is ToolStripDropDownMenu m ? m.ImageScalingSize.Width * 16 / 9 : i.Height;
        /// <summary>The row's right edge inside the menu, as far from the border as its left edge.</summary>
        static int Right(ToolStripItem i) => i.Owner is { } o ? Math.Min(i.Width, o.Width - 2 * i.Bounds.X) : i.Width;

        /// <summary>One icon, centred; <paramref name="size"/> is a share of the rectangle's width.</summary>
        static void Glyph(Graphics g, string s, Rectangle r, Color c, float size)
        {
            using var font = new Font(IconFont, Math.Max(8f, r.Width * size), GraphicsUnit.Pixel);
            using var b = new SolidBrush(c);
            using var f = new StringFormat(StringFormat.GenericTypographic) { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            g.DrawString(s, font, b, r, f);
        }
    }
}
