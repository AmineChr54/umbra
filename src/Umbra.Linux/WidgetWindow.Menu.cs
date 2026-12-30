namespace Umbra;

/// <summary>
/// The host-drawn right-click menu of a widget (#360), the Linux counterpart of the Windows <c>BuildMenu</c>: same items in the
/// same order, drawn by GTK (a <see cref="Gtk.PopoverMenu"/> on a <see cref="Gio.Menu"/>), never by the page. It opens only from
/// WebKit's <c>context-menu</c> signal right after a physical right press on this window (seen by the capture-phase gesture), so a
/// page can neither open nor drive it; a page that calls <c>preventDefault()</c> on <c>contextmenu</c> keeps its own menu.
/// </summary>
sealed partial class WidgetWindow
{
    long _rightPressAt = long.MinValue / 2;
    uint _pressButton; // the button of the last physical press on this window (1 left, 3 right)
    double _rightX, _rightY;
    Gtk.PopoverMenu? _menu;

    /// <summary>The right press that may open the menu: at most 1.5 s old (the context-menu signal follows the press or its release).</summary>
    bool RecentRightPress() => Environment.TickCount64 - _rightPressAt is >= 0 and <= 1500;

    /// <summary>Called by the press gesture for a physical right press, with its position in the view.</summary>
    void NoteRightPress(double x, double y)
    {
        _rightPressAt = _pressedAt; // the same time the focus gate got for this press
        _rightX = x;
        _rightY = y;
    }

    long _pageKeptPress = long.MinValue / 2;

    /// <summary>
    /// The page cancelled the <c>contextmenu</c> event of the current right press (umbra.js "ownMenu"): it shows its own menu.
    /// WebKitGTK still emits <c>context-menu</c> for a cancelled event once a menu was shown before (it sends the previous one
    /// again), which put the host menu over the page's (To Do's task menu). A page can only spend its own right press this
    /// way; Shift+right-click always opens the host menu, the physical Shift key decides.
    /// </summary>
    void NotePageKeptMenu()
    {
        if (RecentRightPress()) _pageKeptPress = _rightPressAt;
    }

    /// <summary>WebKit's context-menu signal: the default menu never shows; ours only after a real right press.</summary>
    bool OnContextMenuRequested()
    {
        if (_closed) return true;
        if (!RecentRightPress()) { Log.Verbose($"[{Instance}] context menu without a recent right press: nothing shown"); return true; }
        var pressAt = _rightPressAt;
        _rightPressAt = long.MinValue / 2; // one press, one menu
        if (_pageKeptPress == pressAt && _app.Pin.Pointer() is not { Shift: true })
        {
            Log.Verbose($"[{Instance}] the page kept this right-click (it cancelled contextmenu): no host menu");
            return true;
        }
        try { ShowMenu(pressAt); }
        catch (Exception ex) when (ex is not OutOfMemoryException) { Log.Write($"[{Instance}] widget menu failed: {ex.Message}"); }
        return true;
    }

    void ShowMenu(long pressAt)
    {
        if (!Alive || !Ws.Enabled) return;
        CloseMenu();
        var (model, actions) = BuildMenu();
        _view.InsertActionGroup("menu", actions);
        var popover = Gtk.PopoverMenu.NewFromModel(model);
        popover.SetParent(_view);
        popover.SetHasArrow(false);
        popover.SetPosition(Gtk.PositionType.Bottom);
        popover.SetHalign(Gtk.Align.Start);
        popover.SetPointingTo(new Gdk.Rectangle { X = (int)_rightX, Y = (int)_rightY, Width = 1, Height = 1 });
        popover.OnClosed += (_, _) =>
        {
            // Unparent after the clicked item's action ran (GTK closes the popover first, then activates).
            var closed = popover;
            SynchronizationContext.Current?.Post(_ => { if (_menu == closed) CloseMenu(); }, null);
        };
        _menu = popover;
        Log.Write($"[{Instance}] widget menu opened");
        // A Wayland popup gets the keyboard from its parent only if the parent has it when the popup maps: lend it first and
        // pop up once the window is active (OnActiveForMenu), or after MenuFocusWaitMs without the keyboard.
        if (_app.Pin.PopupNeedsFocus && LendKeyboardToMenu(pressAt))
        {
            _menuWaiting = popover;
            UiThread.Every(MenuFocusWaitMs, () => { PopupWaitingMenu(popover); return false; });
        }
        else popover.Popup();
    }

    const uint MenuFocusWaitMs = 300;

    /// <summary>The menu waiting for the lent keyboard before it maps; null once it popped up or went away.</summary>
    Gtk.PopoverMenu? _menuWaiting;

    /// <summary>The window became active with the keyboard lent to the menu: the menu can map now and take it.</summary>
    void OnActiveForMenu()
    {
        if (_menuWaiting is { } m) PopupWaitingMenu(m);
    }

    /// <summary>
    /// Pops the waiting menu up, once. Never again after it closed: the window turns active again when a click outside
    /// dismisses the menu, and popping it up then (with the old grab serial) left GTK swallowing every later press on the page.
    /// </summary>
    void PopupWaitingMenu(Gtk.PopoverMenu popover)
    {
        if (_menuWaiting != popover || _menu != popover) return;
        _menuWaiting = null;
        popover.Popup();
    }

    /// <summary>Removes the menu (also when the window closes).</summary>
    void CloseMenu()
    {
        if (_menu is not { } m) return;
        _menu = null;
        _menuWaiting = null;
        try { m.Popdown(); m.Unparent(); } catch (Exception ex) when (ex is not OutOfMemoryException) { }
        _view.InsertActionGroup("menu", null);
        TakeKeyboardBackFromMenu();
    }

    /// <summary>Builds the items: name, Refresh, Options..., Arrange widgets, look (<see cref="LookItems"/>), tab group, copies, picture, Hide, feedback, Inspect.</summary>
    (Gio.Menu Model, Gio.SimpleActionGroup Actions) BuildMenu()
    {
        var actions = Gio.SimpleActionGroup.New();
        var n = 0;
        string Act(Action run, bool enabled = true, bool? check = null)
        {
            var name = $"a{n++}";
            var act = check is { } c ? Gio.SimpleAction.NewStateful(name, null, GLib.Variant.NewBoolean(c)) : Gio.SimpleAction.New(name, null);
            act.SetEnabled(enabled);
            act.OnActivate += (_, _) =>
            {
                try { run(); }
                catch (Exception ex) when (ex is ArgumentException or InvalidOperationException or KeyNotFoundException)
                { Log.Write($"[{Instance}] menu action failed: {ex.Message}"); }
            };
            actions.AddAction(act);
            return $"menu.{name}";
        }

        var root = Gio.Menu.New();
        var head = Gio.Menu.New();
        head.Append(MenuText(InstanceId.Label(Manifest, Instance)), Act(() => { }, enabled: false));
        root.AppendSection(null, head);

        var main = Gio.Menu.New();
        main.Append("Refresh", Act(RefreshData));
        main.Append("Options...", Act(() => _app.ShowWidgetOptions(Instance)));
        main.Append("Arrange widgets", Act(() => _app.SetEditMode(!_app.EditMode), check: _app.EditMode));
        root.AppendSection(null, main);

        root.AppendSection(null, LookItems(Act));

        var rest = Gio.Menu.New();
        AddGroupItems(rest, Act);
        rest.Append("Add another copy", Act(() => _app.AddInstance(Manifest),
            enabled: _app.Settings.Instances(Manifest.Id).Count < InstanceId.MaxInstances));
        rest.Append("Copy as picture", Act(CopyPicture));
        rest.Append("Hide", Act(() => _app.DisableWidget(Instance)));
        // The first copy can only be hidden here: uninstalling a widget stays in Settings, where nothing can be undone by accident.
        if (InstanceId.IsExtra(Instance)) rest.Append("Remove copy", Act(() => _app.RemoveInstanceWithUndo(Instance)));
        root.AppendSection(null, rest);

        var feedback = Gio.Menu.New();
        feedback.Append(WidgetMenu.Feedback, Act(() => _app.OpenReport(new ReportContext("widget", Manifest.Id) { Instance = Instance })));
        root.AppendSection(null, feedback);

        if (Prefs.DeveloperMode)
        {
            var dev = Gio.Menu.New();
            dev.Append("Inspect", Act(() => _view.GetInspector().Show()));
            root.AppendSection(null, dev);
        }
        return (root, actions);
    }

    /// <summary>Size, Opacity, Move to monitor, Reset position and Notifications (as on Windows).</summary>
    Gio.Menu LookItems(Func<Action, bool, bool?, string> act)
    {
        var ws = Ws;
        var general = _app.Settings.General;
        var look = Gio.Menu.New();
        void Steps(string label, double[] values, Func<double, bool> ticked, Action<WidgetSettings, double?> set, double fallback, bool follows, bool enabled = true)
        {
            var sub = Gio.Menu.New();
            var steps = Gio.Menu.New();
            foreach (var v in values) steps.Append(WidgetMenu.Percent(v), act(() => Change(w => set(w, v)), enabled, ticked(v)));
            sub.AppendSection(null, steps);
            var own = Gio.Menu.New();
            own.Append($"Default ({WidgetMenu.Percent(fallback)})", act(() => Change(w => set(w, null)), enabled, follows));
            sub.AppendSection(null, own);
            look.AppendSubmenu(label, sub);
        }
        Steps("Size", WidgetMenu.Sizes, v => WidgetMenu.IsSize(ws, v), (w, v) => WidgetMenu.SetSize(_app.Settings, w, v), general.DefaultScale, ws.UseDefaultScale);
        Steps("Opacity", WidgetMenu.Opacities, v => WidgetMenu.IsOpacity(ws, v), (w, v) => w.Opacity = v, general.DefaultOpacity, ws.Opacity is null,
            enabled: !general.ReduceTransparency); // then every widget is opaque
        var monitors = _app.Monitors();
        if (monitors.Count > 1)
        {
            var move = Gio.Menu.New();
            var here = Placement.Find(monitors, Bounds)?.Name;
            for (int n = 0; n < monitors.Count; n++)
            {
                var name = monitors[n].Name;
                move.Append(WidgetMenu.MonitorLabel(n, monitors[n]), act(() => { MoveToMonitor(name); _app.SettingsChangedElsewhere(); }, true, name == here));
            }
            look.AppendSubmenu("Move to monitor", move);
        }
        look.Append("Reset position", act(() => _app.ResetPosition(Instance), true, null));
        if (Manifest.Permissions.Notifications)
        {
            var on = Prefs.EffectiveNotifications(ws, general);
            look.Append("Notifications", act(() => Change(w => w.Notifications = !on), true, on));
        }
        return look;
    }

    /// <summary>A setting picked in the menu: saved and applied like <c>umbractl configure</c>.</summary>
    void Change(Action<WidgetSettings> set)
    {
        set(Ws);
        _app.SaveSettings();
        _app.SyncWindows();
        PushSettings();
        _app.SettingsChangedElsewhere();
    }

    /// <summary>Puts a picture of this widget (only its own web content) on the clipboard.</summary>
    async void CopyPicture()
    {
        try
        {
            var png = await CaptureAsync();
            _view.GetClipboard().SetTexture(Gdk.Texture.NewFromBytes(GLib.Bytes.New(png)));
        }
        catch (Exception ex) when (ex is not OutOfMemoryException) { Log.Write($"[{Instance}] copy as picture failed: {ex.Message}"); }
    }

    /// <summary>Tab group entries: switch tabs and leave when grouped, otherwise join a group or start one (as on Windows).</summary>
    void AddGroupItems(Gio.Menu menu, Func<Action, bool, bool?, string> act)
    {
        var s = _app.Settings;
        if (Groups.GroupOf(s, Instance) is { } gid && s.Groups.TryGetValue(gid, out var g))
        {
            var tabs = Gio.Menu.New();
            if (g.Members.Count > 1)
            {
                var step = Gio.Menu.New();
                step.Append("Next tab", act(() => _app.StepTab(gid, 1), true, null));
                step.Append("Previous tab", act(() => _app.StepTab(gid, -1), true, null));
                tabs.AppendSection(null, step);
                var members = Gio.Menu.New();
                foreach (var m in g.Members)
                {
                    var label = _app.Resolve(m) is { } r ? InstanceId.Label(r.Manifest, m) : m;
                    var member = m;
                    members.Append(MenuText(label), act(() => _app.ActivateTab(gid, member), true, m == Instance));
                }
                tabs.AppendSection(null, members);
            }
            var leave = Gio.Menu.New();
            leave.Append("Remove from group", act(() => _app.LeaveGroup(Instance), true, null));
            tabs.AppendSection(null, leave);
            menu.AppendSubmenu($"Tab group: {MenuText(g.Name)}", tabs);
            return;
        }
        var add = Gio.Menu.New();
        if (s.Groups.Count > 0)
        {
            var existing = Gio.Menu.New();
            foreach (var (id, grp) in s.Groups)
            {
                var target = id;
                existing.Append(MenuText(grp.Name), act(() => _app.JoinGroup(target, Instance), true, null));
            }
            add.AppendSection(null, existing);
        }
        var create = Gio.Menu.New();
        create.Append("New group", act(() => _app.CreateGroup(Manifest.Name, Instance), true, null));
        add.AppendSection(null, create);
        menu.AppendSubmenu("Add to tab group", add);
    }

    /// <summary>
    /// Widget-controlled text (names, group names) as a menu label: control characters removed, at most 60 characters, and
    /// underscores doubled, because a <see cref="Gtk.PopoverMenu"/> label treats "_" as a mnemonic.
    /// </summary>
    internal static string MenuText(string s) => Dialogs.Clean(s, 60).Replace("_", "__");
}
