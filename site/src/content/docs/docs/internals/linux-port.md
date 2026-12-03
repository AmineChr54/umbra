---
title: Linux port
description: Status of the Linux version of Umbra (epic #172).
sidebar: { order: 10 }
---

Umbra for Linux ships as a preview with every release: a self-contained tarball for x64 and arm64 with a per-user `install.sh` (a Flatpak can be built from the repo). It runs on KDE Plasma 6 and GNOME 46 or newer, on Wayland or X11, and on Sway, Hyprland and other X11 desktops. Widgets, Settings, Browse, edit mode, the tray, notifications, media, local commands, hotkeys, the webcam timelapse and `umbractl` work; install steps and the differences from Windows are in [Linux (preview) in the README](https://github.com/AmineChr54/umbra#linux-preview). The work is tracked in the epic [#172](https://github.com/AmineChr54/umbra/issues/172); its sub-issues are the source of truth for what is left.

## What carries over

- **Widgets are web pages.** HTML, CSS and JavaScript don't need porting, and the widget and theme catalogs stay shared.
- **The widget SDK is one JavaScript API** (`window.umbra`), so the same page can run on any web view the host provides.
- **Automation is a protocol.** The control commands, `umbractl` and the MCP server describe what Umbra can do independently of how a given platform does it.

## What is Windows-specific (and was reimplemented)

- [Desktop pinning](/umbra/docs/internals/desktop-pinning/): Progman ownership, `HWND_BOTTOM`, DWM corners. On Linux: X11 window hints, layer-shell surfaces (KDE Plasma, Sway, Hyprland) or Umbra's GNOME Shell extension.
- The [WebView2 host](/umbra/docs/internals/webview-host/) and its sandbox enforcement through `WebResourceRequested`. On Linux: WebKitGTK with a web-process extension, a per-widget Content-Security-Policy and a per-widget network session, with the same rules.
- Tray, toasts, global hotkeys, media sessions, system metrics and fullscreen detection. On Linux: StatusNotifierItem, freedesktop notifications, XGrabKey or the GlobalShortcuts portal, MPRIS, `/proc` and `/sys`.
- The installer and the self-updater. On Linux: the tarball's `install.sh`; updates only notify and open the release page.

Not on Linux yet: run as administrator. Peek and hiding widgets during fullscreen apps work on X11 and XWayland only.

## Contributing

Pick an open step from the epic, comment that you're on it, and follow the [dev setup](/umbra/docs/internals/dev-setup/) and [architecture](/umbra/docs/internals/architecture/) pages. Security rules apply to every platform: the [security model](/umbra/docs/internals/security/) lists the invariants a port must keep.

:::note
Linux is a preview: report what breaks on your desktop with **Report a problem** in Settings or a [GitHub issue](https://github.com/AmineChr54/umbra/issues).
:::
