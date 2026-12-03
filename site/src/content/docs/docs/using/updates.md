---
title: Updates
description: How Umbra updates itself, how widget and theme updates work, and why an update can wait for your approval.
sidebar: { order: 8 }
---

## Updating Umbra

While Umbra runs it looks for a new release and for widget updates by itself: a few seconds after it starts, then every hour, when your PC wakes up, and a few minutes after a check that failed (offline at sign-in, for example). You never have to press **Check for updates**. When a new release is found Umbra downloads the installer in the background and verifies it.

Anything to update shows as a **dot on the tray icon** and a purple **Update now** button in Settings that says what it covers, for example *Umbra v1.23.0 + 3 widgets*. One click on it (or on **Update now** in the tray menu) updates the widgets first, then installs the new Umbra and restarts it. Nothing installs before that click.

Installing closes Umbra, runs the installer silently with a small dark progress window, and starts the new version. After an update, **About** shows the release notes once.

```powershell
umbractl check-update       # is a newer version out? (it never installs one)
umbractl general --updates off    # stop the automatic checks
```

What Umbra will install is restricted: the installer must be an HTTPS download from this project's GitHub releases and named `UmbraSetup-<version>.exe`. Automation can check for updates but can never install one. See [Updates and installer](/umbra/docs/internals/updates-installer/).

:::note
Portable copies don't update themselves. **About** shows a download link instead.
:::

## Updating widgets and themes

Widget updates are part of **Update now** (above). Installed community widgets also show an **Update** button on **Browse** when the catalog has a newer version. From the command line:

```powershell
umbractl update --all
```

A failure doesn't stop the rest; failures are listed in the result.

### Updates that ask for more

An update never grants new access silently. Umbra compares the new `widget.json` with the installed one and, if the update adds **hosts, system readings, media, notifications, the camera, saving images, your own scripts or commands**, it waits:

- **Settings** (and **Update now**, for each such widget during the update) shows a box listing exactly what's new, and you accept or decline. A declined update is skipped: the widget stays on its old version and keeps offering the update.
- `umbractl install <id>` refuses until you repeat it with `--accept-permissions`.
- `umbractl update --all` skips such widgets and lists them, so you accept them one by one.
- The MCP server strips `--accept-permissions`, so an agent can't approve for you.

The widget's `changelog` (if it has one) is shown with the request.

## Version numbers

Umbra and its tools share one version, from `Directory.Build.props`. Widgets and themes have their own `version`, bumped on every change; that's how Browse knows to offer an update.
