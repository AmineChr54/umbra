// Script Runner: runs the user's own scripts (added in Settings) via umbra.run. Data in umbra.store ("results", "ui").
// Scripts that keep running (a tunnel, a server) are started and stopped here and owned by the host; this page only shows them.
const $ = (id) => document.getElementById(id);
const listEl = $("list"), logEl = $("log"), bigEl = $("big"), histEl = $("history"), copyBtn = $("copy"), clearBtn = $("clear");

const MAX_KEEP = 6000;   // characters of each stream saved for the newest run
const HISTORY = 20;      // runs remembered per script (only the newest keeps its output)
let commands = [];
let results = {};            // id -> [newest run, ...older]; a run is { at, exitCode, ms, stdout, stderr, kind, note, truncated }
let selected = null;
const running = new Map();   // id -> start time of a run (that finishes) started from this page
const services = new Map();  // id -> { running, since, exitCode, restarting, restarts, text } for scripts that keep running
let live = null;             // { id, text } live output of the selected script while it runs
/** id -> { since, tail } set by Clear on live output: only what was printed after `tail` (the end of the text then) is shown. */
let clearMarks = {};
let listHeight = 0;          // the list's height set with the handle under it, in CSS px; 0 = the default (up to 190 px)
let loadError = "";
let loadedFromHost = false;  // the list came from umbra.commands(), so a script missing from it was deleted
/** Colours, groups, pinned, manual order (organize.js); saved as "org". */
let org = Org.normalize({});
let filter = "";             // the search box
let first = true;
let autoTimer = null;

const opts = () => umbra.options;
const canStop = typeof umbra.stop === "function";
const canWatch = typeof umbra.commandOutput === "function";
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function fmtMs(ms) {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 3600000) return `${Math.floor(ms / 60000)} m ${Math.round((ms % 60000) / 1000)} s`;
  return `${Math.floor(ms / 3600000)} h ${Math.floor((ms % 3600000) / 60000)} m`;
}
function ago(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 10) return "just now";
  if (s < 60) return `${Math.floor(s)} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Keep the first n lines (or the last n for live output); report how many were cut. */
function trimLines(text, n, fromEnd = false) {
  const lines = String(text || "").replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
  if (lines.length === 1 && lines[0] === "") return { text: "", cut: 0 };
  if (lines.length <= n) return { text: lines.join("\n"), cut: 0 };
  return { text: (fromEnd ? lines.slice(-n) : lines.slice(0, n)).join("\n"), cut: lines.length - n };
}
/** The last non-empty line, without terminal colour codes. */
const lastLine = (s) => (Ansi.strip(s).split(/\r?\n/).reverse().find((l) => l.trim()) || "").trim();

const nameOf = (c) => c.title || c.id;
const keeps = (c) => !!(c && c.keepsRunning);
const admin = (c) => !!(c && c.runAsAdmin);
const lastRun = (id) => (results[id] || [])[0];
/** The script was ended by a Stop (here, in Settings or the tray), not on its own: the host's last note says "stopped". */
const stoppedByUser = (s) => /^\[Umbra\] stopped/m.test((String(s?.text || "").trim().split("\n").reverse().find((l) => l.startsWith("[Umbra] ")) || ""));

// ---------- data ----------

/** The user's scripts (and any commands in widget.json). Umbra before umbra.commands() only had widget.json. */
async function loadCommands() {
  try {
    if (typeof umbra.commands === "function") {
      commands = (await umbra.commands()).filter((c) => c && c.id);
    } else {
      const res = await fetch("widget.json", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const m = await res.json();
      commands = ((m.permissions || {}).commands || []).filter((c) => c && c.id);
    }
    commands.sort((a, b) => Number(!!b.user) - Number(!!a.user));
    loadError = "";
    loadedFromHost = typeof umbra.commands === "function";
  } catch (err) {
    commands = [];
    loadedFromHost = false;
    loadError = `Could not load the scripts (${err.message || err})`;
  }
  await loadServices();
}

/** State of the scripts that keep running (since when, last exit), from the host. */
async function loadServices() {
  const before = new Map(services);
  services.clear();
  if (!canWatch) return;
  await Promise.all(commands.filter(keeps).map(async (c) => {
    try { services.set(c.id, await umbra.commandOutput(c.id)); } catch { /* keep going without it */ }
  }));
  for (const c of commands.filter(keeps)) noticeServiceChange(c, before.get(c.id), services.get(c.id));
}

/** Results were one object per script before 1.2.0; now the newest few runs. */
function migrate(r) {
  const out = {};
  if (!r || typeof r !== "object" || Array.isArray(r)) return out;
  for (const [id, v] of Object.entries(r)) {
    const runs = Array.isArray(v) ? v : v && typeof v === "object" ? [v] : [];
    out[id] = runs.filter((x) => x && typeof x === "object" && typeof x.at === "number").slice(0, HISTORY);
  }
  return out;
}

async function loadState() {
  results = migrate(await umbra.store.get("results", {}));
  const c = await umbra.store.get("checks", {});
  checks = c && typeof c === "object" && !Array.isArray(c) ? c : {};
  const ui = await umbra.store.get("ui", {});
  selected = ui && typeof ui.selected === "string" ? ui.selected : null;
  clearMarks = ui && ui.cleared && typeof ui.cleared === "object" && !Array.isArray(ui.cleared) ? ui.cleared : {};
  listHeight = ui && Number.isFinite(ui.listHeight) && ui.listHeight > 0 ? ui.listHeight : 0;
  org = Org.normalize(await umbra.store.get("org", {}));
  const sr = await umbra.store.get("series", {});
  series = {};
  if (sr && typeof sr === "object" && !Array.isArray(sr)) for (const [id, pts] of Object.entries(sr)) {
    if (Array.isArray(pts)) series[id] = pts.filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])).slice(-SERIES_MAX);
  }
}
/** id -> [[at, value]]: the number on the last line of each good run, for the trend line under the big line. */
let series = {};
const SERIES_MAX = 100;
const saveSeries = () => umbra.store.set("series", series).catch(() => {});
const saveResults = () => umbra.store.set("results", results).catch((e) => console.error("Script Runner: could not save", e));
const saveUi = () => umbra.store.set("ui", { selected, cleared: clearMarks, listHeight }).catch(() => {});
const saveOrg = () => umbra.store.set("org", org).catch((e) => console.error("Script Runner: could not save", e));
/** Changes the organisation, saves it and redraws. */
function setOrg(next) {
  if (next === org) return;
  org = next;
  saveOrg();
  render();
}
/** Scripts deleted in Settings drop out of the saved order and colours (only after a list that loaded fine). */
function pruneOrg() {
  if (!loadedFromHost) return;
  const next = Org.prune(org, commands.map((c) => c.id));
  if (JSON.stringify(next) !== JSON.stringify(org)) { org = next; saveOrg(); }
}

/* The handle between the list and the output panel: drag it to give one more height and the other less. */
const splitEl = $("split"), outEl = $("out");
const LIST_MIN = 52;   // about one row
const OUT_MIN = 96;    // the output keeps its header and a few lines
const LIST_DEFAULT = 190;

/**
 * The tallest the list may be: no taller than its rows (scrollHeight), and the output keeps OUT_MIN. The list shrinks
 * with the window (flex-shrink), so list + output is always the room there is.
 */
function listMax() {
  const room = listEl.offsetHeight + outEl.offsetHeight - OUT_MIN;
  return Math.max(LIST_MIN, Math.min(listEl.scrollHeight, room));
}
const clampList = (h) => Math.round(Math.min(Math.max(h, LIST_MIN), listMax()));
/** Applies the chosen height (or the stylesheet's default), clamped to what fits now; the saved choice is kept for a bigger window. */
function fitSplit() {
  // Only the scripts (or the single button): the list takes all the room.
  if (layout() !== "full") { listEl.style.maxHeight = ""; return; }
  // The default is the stylesheet's 190 px, clamped the same way, so a short widget keeps its output too.
  listEl.style.maxHeight = `${clampList(listHeight || LIST_DEFAULT)}px`;
}
function setListHeight(h) {
  listHeight = clampList(h);
  fitSplit();
  saveUi();
}

let dragFrom = null;   // { y, h } while the handle is held
splitEl.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  dragFrom = { y: e.clientY, h: listEl.offsetHeight };
  splitEl.setPointerCapture(e.pointerId);
  splitEl.classList.add("drag");
  document.body.classList.add("resizing");
});
splitEl.addEventListener("pointermove", (e) => {
  if (!dragFrom) return;
  // Stops where the list runs out of rows, or where the output would get too small.
  listHeight = clampList(dragFrom.h + e.clientY - dragFrom.y);
  listEl.style.maxHeight = `${listHeight}px`;
});
function endDrag() {
  if (!dragFrom) return;
  dragFrom = null;
  splitEl.classList.remove("drag");
  document.body.classList.remove("resizing");
  saveUi();
}
splitEl.addEventListener("pointerup", endDrag);
splitEl.addEventListener("pointercancel", endDrag);
splitEl.addEventListener("lostpointercapture", endDrag);
// Double-click: back to the default height.
splitEl.addEventListener("dblclick", () => { listHeight = 0; fitSplit(); saveUi(); });
splitEl.addEventListener("keydown", (e) => {
  if (umbra.settings?.editMode) return; // the arrow keys move the widget while editing the layout
  const step = e.shiftKey ? 88 : 22;
  if (e.key === "ArrowUp") setListHeight(listEl.offsetHeight - step);
  else if (e.key === "ArrowDown") setListHeight(listEl.offsetHeight + step);
  else if (e.key === "Home") setListHeight(LIST_MIN);
  else if (e.key === "End") setListHeight(Infinity);
  else return;
  e.preventDefault();
});
// A resized widget (edit mode) or zoom: keep the output on screen.
addEventListener("resize", () => { if (!dragFrom) fitSplit(); });

/**
 * Live output after a Clear. The host keeps a rolling tail (its start moves once it is full), so an offset would drift:
 * the end of the text at the time of the Clear marks the spot instead. The first match is used, so a repeated line can
 * only ever show a few extra lines, never hide new ones; no match means the tail rolled past it and everything is new.
 */
function afterClear(id, since, text) {
  const m = clearMarks[id];
  text = String(text || "");
  if (!m || m.since !== since) return { text, cleared: false };
  if (!m.tail) return { text, cleared: true };
  const i = text.indexOf(m.tail);
  return { text: i < 0 ? text : text.slice(i + m.tail.length).replace(/^\r?\n/, ""), cleared: true };
}
/** When the live output of the script began: the host's start time for one that keeps running, else this page's run. */
const sinceOf = (c) => (keeps(c) ? services.get(c.id)?.since ?? 0 : running.get(c.id) ?? 0);

/** The Clear button: live output is hidden up to now; a finished run's saved output is dropped (the run stays in the history). */
function clearOutput() {
  const c = commands.find((x) => x.id === selected);
  if (!c) return;
  const svc = keeps(c) ? services.get(c.id) : null;
  if (running.has(c.id) || svc) {
    const text = live && live.id === c.id ? live.text : svc ? svc.text || "" : "";
    clearMarks[c.id] = { since: sinceOf(c), tail: String(text).slice(-200) };
    saveUi();
  } else {
    const r = lastRun(c.id);
    if (!r) return;
    r.stdout = ""; r.stderr = ""; r.note = ""; r.cleared = true;
    saveResults();
  }
  renderOutput();
}

function remember(id, entry) {
  // The newest run keeps its output and the one before keeps its stdout (for "what changed"); older ones keep the
  // facts, so the store stays small.
  const older = (results[id] || []).slice(0, HISTORY - 1)
    .map(({ stdout, stderr, ...rest }, k) => (k === 0 && typeof stdout === "string" ? { ...rest, stdout } : rest));
  results[id] = [entry, ...older];
  saveResults();
  if (entry.kind === "ok") {
    const v = LogTools.numberIn(lastLine(entry.stdout));
    if (v !== null) { series[id] = [...(series[id] || []), [entry.at, v]].slice(-SERIES_MAX); saveSeries(); }
  }
}

// ---------- notifications ----------

/** A toast when a script fails (or finishes, by the option). Needs "Allow notifications" for this widget in Settings. */
function notify(c, text, failed) {
  // A script that is part of a group run says nothing itself; the group run sends one toast at the end.
  if (chain && chain.ids.includes(c.id)) return;
  // Buttons: run it again (never one that runs as administrator: that needs a click on the widget) and show its output.
  const actions = [];
  if (typeof umbra.onNotificationAction === "function") {
    if (!admin(c)) actions.push({ id: "again", label: keeps(c) ? "Start again" : "Run again" });
    actions.push({ id: "show", label: "Show output" });
  }
  toast(nameOf(c), text, failed, toastTag(c), actions);
}
/** Shows a toast if the "Notify me" option wants one for this outcome. */
function toast(title, body, failed, tag, actions = []) {
  const mode = String(opts().notify || "fail");
  if (mode === "never" || (mode === "fail" && !failed) || typeof umbra.notify !== "function") return;
  umbra.notify({ title, body, tag, ...(actions.length ? { actions } : {}) }).catch(() => { /* switched off, or rate limited */ });
}
/** A toast's tag names its script (cut to Umbra's 64 characters); a button click finds the script by it. */
const toastTag = (c) => `script-${c.id}`.slice(0, 64);

function onToastButton({ id, tag }) {
  const c = commands.find((x) => toastTag(x) === tag);
  if (!c) return;
  select(c.id);
  if (id === "again" && !admin(c)) {
    if (keeps(c)) { if (!services.get(c.id)?.running) startService(c); }
    else runScript(c.id);
  }
}

/** A script that keeps running went down on its own (not a Stop): say so. */
function noticeServiceChange(c, before, now) {
  if (!before || !now || !before.running || now.running || stoppedByUser(now)) return;
  const exit = now.exitCode != null ? ` (exit ${now.exitCode})` : "";
  notify(c, now.restarting ? `Stopped${exit}; Umbra restarts it shortly.` : `Stopped${exit}.`, true);
}

// ---------- running ----------

/** Turn a rejection from umbra.run into something to show. */
function describeError(err) {
  const msg = String((err && err.message) || err || "Unknown error");
  if (/administrator prompt/i.test(msg)) return { kind: "cancelled", note: "Cancelled at the Windows administrator prompt." };
  if (/administrator, so approve/i.test(msg)) return { kind: "warn", note: "Not approved yet. A script that runs as administrator is approved in Settings > My widgets." };
  if (/approv/i.test(msg)) return { kind: "warn", note: "Not approved yet. Click Run and approve the prompt, or approve it in Settings > My widgets." };
  return { kind: "error", note: msg };
}

async function runScript(id) {
  const c = commands.find((x) => x.id === id);
  if (!c) return;
  if (keeps(c)) return startService(c);
  if (running.has(id)) return;
  const startedAt = Date.now();
  running.set(id, startedAt);
  updateKeepAlive();
  selected = id; saveUi();
  live = null;
  render();
  poll();
  const t0 = Date.now();
  let entry, rawOut = "", rawErr = "";
  try {
    const r = await umbra.run(id);
    let kind = r.exitCode === 0 ? "ok" : "fail";
    let note = "";
    const stuck = r.stillRunning ? " It runs as administrator and didn't end when asked, so it may still be running (see Task Manager)." : "";
    if (r.stopped) { kind = "stopped"; note = `Stopped.${stuck}`; }
    else if (r.timedOut && r.elevated) { kind = "timeout"; note = `Timed out.${stuck}`; }
    else if (r.timedOut) { kind = "timeout"; note = "Timed out and was stopped. Raise its time limit in Settings > My widgets > Script Runner (max 120 s), or make it a script that keeps running."; }
    else if (r.truncated) { note = "Output was larger than 1 MB and was cut."; }
    rawOut = String(r.stdout || ""); rawErr = String(r.stderr || "");
    entry = { at: Date.now(), exitCode: r.exitCode, ms: r.durationMs ?? Date.now() - t0, stdout: rawOut.slice(0, MAX_KEEP), stderr: rawErr.slice(0, MAX_KEEP), kind, note, truncated: !!r.truncated };
  } catch (err) {
    const d = describeError(err);
    entry = { at: Date.now(), exitCode: null, ms: Date.now() - t0, stdout: "", stderr: "", kind: d.kind, note: d.note };
  }
  running.delete(id);
  updateKeepAlive();
  if (live && live.id === id) live = null;
  // Cleared while it ran: the saved output starts where the Clear was too.
  if (clearMarks[id]) {
    if (clearMarks[id].since === startedAt) {
      // The mark is the end of the live text (stdout and stderr together), so it is in one of the two full streams:
      // that one keeps what came after it; the other is kept whole (its lines can't be placed around the Clear).
      const tail = clearMarks[id].tail || "";
      const inOut = tail && rawOut.includes(tail), inErr = !inOut && tail && rawErr.includes(tail);
      if (inOut) entry.stdout = afterClear(id, startedAt, rawOut).text.slice(0, MAX_KEEP);
      if (inErr) entry.stderr = afterClear(id, startedAt, rawErr).text.slice(0, MAX_KEEP);
      entry.cleared = true;
    }
    delete clearMarks[id]; saveUi();
  }
  remember(id, entry);
  if (entry.kind === "ok") notify(c, `Finished in ${fmtMs(entry.ms)}.${lastLine(entry.stdout) ? ` ${lastLine(entry.stdout)}` : ""}`.slice(0, 200), false);
  else if (entry.kind !== "stopped" && entry.kind !== "cancelled") notify(c, entry.exitCode != null ? `Failed with exit code ${entry.exitCode}.` : entry.note.slice(0, 200), true);
  render();
}

async function startService(c) {
  selected = c.id; saveUi();
  try {
    await umbra.run(c.id);
  } catch (err) {
    const d = describeError(err);
    remember(c.id, { at: Date.now(), exitCode: null, ms: 0, stdout: "", stderr: "", kind: d.kind, note: d.note });
  }
  await loadServices(); // the host also sends commandsChanged; this makes the click feel immediate
  render();
}

async function stopScript(id) {
  if (!canStop) return;
  try { await umbra.stop(id); } catch { /* it ended meanwhile */ }
}

// ---------- live output ----------

/** While the selected script runs, read what it printed so far (once a second, only while the widget is visible). */
async function poll() {
  const c = commands.find((x) => x.id === selected);
  if (!c || !canWatch || document.hidden) return;
  if (!(running.has(c.id) || (keeps(c) && services.get(c.id)?.running))) return;
  try {
    const o = await umbra.commandOutput(c.id);
    if (keeps(c)) services.set(c.id, o);
    live = { id: c.id, text: o.text || "" };
    renderOutput();
  } catch { /* try again next second */ }
}

// ---------- switches ----------
// A script named in the "Show as a switch" option gets an on/off switch instead of Run. Its state is the first on/off
// word on the last line it printed ("VPN ON - Darmstadt" is on). A script named "<name> status" is its check: the widget
// runs it now and then (and hides it from the list), so the switch stays right when the state changes elsewhere.
// A script that keeps running is always a switch (no option needed): it is on while it runs.

const ON = new Set(["on", "true", "up", "connected", "enabled", "active", "yes", "running", "started"]);
const STATE_WORD = /\b(on|off|true|false|up|down|connected|disconnected|enabled|disabled|active|inactive|yes|no|running|stopped|started)\b/i;
let checks = {};            // switch id -> { at, on, line } from its last status check
const checking = new Set(); // switch ids whose status check runs now
let checkTimer = null;

const switchNames = () => String(opts().switches || "").split(/[,;\n]/).map((s) => s.trim().toLowerCase()).filter(Boolean);
const isSwitch = (c) => !!c && (keeps(c) || switchNames().some((n) => n === c.id.toLowerCase() || n === nameOf(c).toLowerCase()));
const statusOf = (c) => (keeps(c) ? null : commands.find((x) => x !== c && !keeps(x) && !admin(x) && nameOf(x).trim().toLowerCase() === `${nameOf(c).trim().toLowerCase()} status`) || null);
/** A status script is part of its switch, not a row of its own. */
const isCheck = (x) => commands.some((c) => isSwitch(c) && statusOf(c) === x);

/** { on: true | false | null, line } from what a script printed. */
function parseState(text) {
  const line = lastLine(text);
  const m = STATE_WORD.exec(line);
  return { on: m ? ON.has(m[1].toLowerCase()) : null, line };
}

/** The switch's state: running for a script that keeps running, else the newer of its last good run and its last check. */
function switchState(c) {
  if (keeps(c)) {
    const s = services.get(c.id);
    return { on: !!(s && (s.running || s.restarting)), line: "", at: s?.since || 0 };
  }
  const r = lastRun(c.id), chk = checks[c.id];
  let src = r && r.kind === "ok" ? { at: r.at, ...parseState(r.stdout) } : null;
  if (chk && (!src || chk.at > src.at)) src = chk;
  return src || { on: null, line: "", at: 0 };
}

async function checkSwitch(c) {
  const st = statusOf(c);
  if (!st || checking.has(c.id) || running.has(c.id) || running.has(st.id)) return;
  checking.add(c.id);
  try {
    const r = await umbra.run(st.id);
    checks[c.id] = r.exitCode === 0 && !r.timedOut && !r.stopped
      ? { at: Date.now(), ...parseState(r.stdout) }
      : { at: Date.now(), on: null, line: `Status check failed${r.exitCode != null ? ` (exit ${r.exitCode})` : ""}` };
  } catch (err) {
    // Not approved yet (or gone): leave the state from the last run alone.
    console.warn("Script Runner: status check", nameOf(st), err);
  } finally {
    checking.delete(c.id);
  }
  umbra.store.set("checks", checks).catch(() => {});
  render();
}

function checkAll() {
  if (document.hidden) return;
  for (const c of commands) if (isSwitch(c) && statusOf(c)) checkSwitch(c);
}

function setupChecks() {
  clearInterval(checkTimer); checkTimer = null;
  if (!commands.some((c) => isSwitch(c) && statusOf(c))) return;
  const secs = Math.max(15, Number(opts().checkSeconds) || 60);
  checkTimer = setInterval(checkAll, secs * 1000);
}

/** Click on a switch: start or stop a script that keeps running, otherwise run the script (it does the switching). */
function flip(c) {
  if (keeps(c)) {
    const s = services.get(c.id);
    if (s && (s.running || s.restarting)) stopScript(c.id); else startService(c);
    return;
  }
  runScript(c.id);
}

// ---------- automatic runs ----------

/** The option names a script by its name or its id. */
function autoId() {
  const want = String(opts().autoScript || "").trim().toLowerCase();
  if (!want) return "";
  const c = commands.find((x) => x.id === want) || commands.find((x) => nameOf(x).toLowerCase() === want);
  return c ? c.id : "";
}

function updateKeepAlive() {
  umbra.keepAlive?.(!!autoTimer || running.size > 0 || !!chain);
}

const sessionStart = Date.now();
/**
 * The schedule a script runs on (schedule.js): its own (right-click > Schedule…), else the older options for the one
 * script they name. Never for a script that keeps running (it has "Start automatically" in Settings) or one that runs
 * as administrator (only ever on a click).
 */
function scheduleOf(c) {
  if (!c || keeps(c) || admin(c) || isCheck(c)) return null;
  const m = Org.metaOf(org, c.id);
  if (m.schedule) return m.schedule;
  if (m.noAuto || c.id !== autoId()) return null;
  const every = Math.max(1, Math.min(1440, Math.round(Number(opts().everyMinutes) || 15)));
  return Schedule.normalize({ every, onStart: !!opts().runOnStart, since: sessionStart });
}

/** Runs every script that is due now (a run the PC slept through happens once, when it's back). */
function runDue() {
  const now = Date.now();
  for (const c of commands) {
    const s = scheduleOf(c);
    if (!s || running.has(c.id) || !canAuto(c.id)) continue;
    if (Schedule.isDue(s, lastRun(c.id)?.at || 0, now)) runScript(c.id);
  }
}

/** One check every 30 s while any script has a schedule with a time; the widget then stays awake when hidden. */
function setupAuto() {
  clearInterval(autoTimer); autoTimer = null;
  if (commands.some((c) => { const s = scheduleOf(c); return s && (s.every || s.at); })) autoTimer = setInterval(runDue, 30000);
  updateKeepAlive();
}

/** When the widget starts: the scripts marked "also when the widget starts", then anything missed meanwhile. */
function runAtStart() {
  for (const c of commands) {
    const s = scheduleOf(c);
    if (s && s.onStart && !running.has(c.id) && canAuto(c.id)) runScript(c.id);
  }
  runDue();
}

/** "09:30", "Tue 09:30" or "due" for a row's clock tag. */
function nextText(t) {
  if (t === null) return "start";
  if (t <= Date.now()) return "due";
  const d = new Date(t), today = new Date();
  const time = clock(t);
  if (d.toDateString() === today.toDateString()) return time;
  return `${Schedule.DAY_NAMES[d.getDay()]} ${time}`;
}

/**
 * Background runs can't open the approval prompt. Your own scripts are approved when you save them in Settings, so they
 * run unless the last try needed approval; a widget.json command only repeats after it ran with the button.
 */
function canAuto(id) {
  const last = lastRun(id), c = commands.find((x) => x.id === id);
  if (c && keeps(c) && services.get(id)?.running) return false;
  if (admin(c)) return false; // Umbra refuses it without a click, and it would raise a Windows prompt out of nowhere
  if (c && c.user) return !last || last.kind !== "warn";
  return !!last && last.kind !== "warn" && last.kind !== "error";
}

// ---------- rendering ----------

function subtitle(c) {
  if (isSwitch(c) && !keeps(c)) {
    if (running.has(c.id)) return { text: `Switching… ${fmtMs(Date.now() - running.get(c.id))}`, cls: "" };
    const r = lastRun(c.id), st = switchState(c);
    if (r && r.kind === "warn") return { text: "Needs your approval", cls: "warn" };
    if (r && r.at > st.at && r.kind !== "ok" && r.kind !== "stopped" && r.kind !== "cancelled")
      return { text: `${r.exitCode != null ? `Failed · exit ${r.exitCode}` : "Could not run"} · ${ago(r.at)}`, cls: "bad" };
    if (!st.at) return { text: c.description || "Click the switch to run it", cls: "" };
    return { text: `${st.line || (st.on ? "On" : st.on === false ? "Off" : "Unknown")} · ${ago(st.at)}`, cls: st.on ? "live" : st.on === null ? "warn" : "" };
  }
  if (keeps(c)) {
    const s = services.get(c.id), r = lastRun(c.id);
    if (s && s.running) return { text: `Running · ${fmtMs(Date.now() - s.since)}${s.restarts ? ` · restarted ${s.restarts}×` : ""}`, cls: "live" };
    if (s && s.restarting) return { text: `Stopped${s.exitCode != null ? ` (exit ${s.exitCode})` : ""} · restarting`, cls: "warn" };
    if (r && r.kind === "warn" && Date.now() - r.at < 60000) return { text: "Needs your approval", cls: "warn" };
    if (r && r.kind === "error" && Date.now() - r.at < 60000) return { text: "Could not start", cls: "bad" };
    if (s && s.exitCode != null) return stoppedByUser(s) ? { text: "Stopped", cls: "" } : { text: `Stopped · exit ${s.exitCode}`, cls: s.exitCode === 0 ? "" : "bad" };
    return { text: c.description || "Keeps running · not started", cls: "" };
  }
  if (running.has(c.id)) return { text: `Running ${fmtMs(Date.now() - running.get(c.id))}`, cls: "" };
  const r = lastRun(c.id);
  if (!r) return { text: c.description || "Never run", cls: "" };
  const when = ago(r.at);
  switch (r.kind) {
    case "ok": return slower(c.id) ? { text: `Exit 0 · ${fmtMs(r.ms)}, slower than usual · ${when}`, cls: "warn" } : { text: `Exit 0 · ${fmtMs(r.ms)} · ${when}`, cls: "" };
    case "fail": return { text: `Exit ${r.exitCode} · ${fmtMs(r.ms)}${slower(c.id) ? ", slower than usual" : ""} · ${when}`, cls: "bad" };
    case "timeout": return { text: `Timed out after ${fmtMs(r.ms)} · ${when}`, cls: "bad" };
    case "stopped": return { text: `Stopped after ${fmtMs(r.ms)} · ${when}`, cls: "" };
    case "cancelled": return { text: `Cancelled · ${when}`, cls: "" };
    case "warn": return { text: "Needs your approval", cls: "warn" };
    default: return { text: `Could not run · ${when}`, cls: "bad" };
  }
}

/** The newest run took over twice the usual (the median of its earlier good runs, at least 3) and over 5 s. */
function slower(id) {
  const [r, ...rest] = results[id] || [];
  const prev = rest.filter((x) => x.kind === "ok" && x.ms > 0).map((x) => x.ms).sort((a, b) => a - b);
  if (!r || prev.length < 3 || !(r.ms > 5000)) return false;
  const mid = prev.length % 2 ? prev[(prev.length - 1) / 2] : (prev[prev.length / 2 - 1] + prev[prev.length / 2]) / 2;
  return r.ms > 2 * mid;
}

const STRIP_RUNS = 10;
/**
 * The last runs as tiny bars, oldest on the left: the colour says how each ended, the height how long it took
 * (in six steps, as classes: no inline styles).
 */
function stripHtml(c) {
  if (keeps(c) || isSwitch(c)) return "";
  const runs = (results[c.id] || []).slice(0, STRIP_RUNS).reverse();
  if (runs.length < 2) return "";
  const max = Math.max(1, ...runs.map((r) => r.ms || 0));
  const ok = runs.filter((r) => r.kind === "ok").length;
  const bars = runs.map((r) => {
    const kind = r.kind === "ok" ? "ok" : r.kind === "stopped" || r.kind === "cancelled" ? "off" : r.kind === "warn" ? "warn" : "fail";
    return `<i class="${kind} h${1 + Math.round(5 * Math.sqrt((r.ms || 0) / max))}"></i>`;
  }).join("");
  return `<span class="strip" title="Last ${runs.length} runs: ${ok} fine" aria-label="Last ${runs.length} runs: ${ok} fine">${bars}</span>`;
}

const ICON_CLOCK = '<svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.6"/><path d="M6 3.6V6l1.6 1.1"/></svg>';
/** The clock tag of a scheduled script: when it runs next. */
function scheduleTag(c) {
  const s = scheduleOf(c);
  if (!s) return "";
  const next = Schedule.nextDue(s, lastRun(c.id)?.at || 0, Date.now());
  const title = `${Schedule.describe(s)}${next !== null ? ` · next ${nextText(next)}` : ""}`;
  return `<span class="tag sched" title="${esc(title)}">${ICON_CLOCK}${esc(nextText(next))}</span>`;
}

function dotClass(c) {
  if (isSwitch(c) && !keeps(c)) return running.has(c.id) ? "run" : switchState(c).on ? "live" : "";
  if (keeps(c)) {
    const s = services.get(c.id);
    if (!s) return "";
    return s.running ? "live" : s.restarting ? "warn" : s.exitCode != null && s.exitCode !== 0 && !stoppedByUser(s) ? "fail" : "";
  }
  if (running.has(c.id)) return "run";
  const r = lastRun(c.id);
  if (!r) return "";
  return r.kind === "ok" && r.truncated ? "warn" : r.kind === "stopped" || r.kind === "cancelled" ? "" : r.kind;
}

/** The button: Run, or Stop while it runs. (A script that keeps running has a switch instead.) */
function button(c) {
  if (keeps(c)) {
    const s = services.get(c.id), on = !!(s && (s.running || s.restarting));
    return on ? { label: "Stop", act: "stop", cls: "stop", disabled: !canStop } : { label: "Start", act: "run", cls: "", disabled: false };
  }
  if (running.has(c.id)) return canStop ? { label: "Stop", act: "stop", cls: "stop", disabled: false } : { label: "Running", act: "", cls: "", disabled: true };
  return { label: "Run", act: "run", cls: "", disabled: false };
}

const ICON_CHEVRON = '<svg class="chev" viewBox="0 0 10 10" aria-hidden="true"><path d="M3.5 2l3 3-3 3"/></svg>';

/** The scripts drawn as rows (a switch's status script is part of its switch). */
const rowCommands = () => commands.filter((c) => !isCheck(c));
/** The sections as drawn now (organize.js), remembered for keyboard moves and drops. */
let sections = [];

/** The status dot of a section header: running beats failing beats on. */
function sectionDot(items) {
  const dots = items.map(dotClass);
  return dots.includes("run") ? "run" : dots.some((d) => d === "fail" || d === "timeout" || d === "error") ? "fail"
    : dots.includes("warn") ? "warn" : dots.includes("live") ? "live" : "";
}

function sectionHtml(s) {
  const dot = sectionDot(s.all);
  // While the section runs in order: "2/5 · Test" and a Stop button.
  const run = chain && chain.key === s.key
    ? `<span class="sec-run num">${chain.i + 1}/${chain.ids.length} · ${esc(nameOf(commands.find((c) => c.id === chain.ids[chain.i]) || { id: "" }))}</span>`
      + `<button type="button" class="sec-stop" data-act="chainStop" title="Stop the group run" aria-label="Stop the group run">Stop</button>`
    : "";
  return `<div class="sec${s.collapsed ? " closed" : ""}" data-section="${esc(s.key)}" role="button" tabindex="0" aria-expanded="${!s.collapsed}">
    ${ICON_CHEVRON}${s.color ? `<span class="sec-color tint-${s.color}"></span>` : ""}<span class="sec-name">${esc(s.title)}</span>
    <span class="sec-n num">${s.count}</span>${run}${dot && !run ? `<span class="dot ${dot}"></span>` : ""}</div>`;
}

// ---------- group runs (right-click a section > Run all in order) ----------
// The section's scripts that finish run one after another, optionally stopping at the first that doesn't end well.
// Scripts that keep running, switches and scripts that run as administrator (they need a click right before) are
// left out. One group run at a time; Stop ends the running script and the rest.

let chain = null; // { key, title, ids, i, stopOnFail, cancelled }
const chainable = (c) => !keeps(c) && !admin(c) && !isSwitch(c);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runChain(key, stopOnFail) {
  if (chain) return;
  const sec = sections.find((s) => s.key === key);
  if (!sec) return;
  const ids = sec.all.filter(chainable).map((c) => c.id);
  if (!ids.length) return;
  const skipped = sec.all.length - ids.length;
  chain = { key, title: sec.title || String(opts().title || "Scripts"), ids, i: 0, stopOnFail, cancelled: false };
  updateKeepAlive();
  let failed = null, done = 0;
  for (let k = 0; k < ids.length && !chain.cancelled; k++) {
    chain.i = k;
    render();
    await runScript(ids[k]);
    while (running.has(ids[k])) await sleep(300); // it was already running (started by hand): wait for that run
    done++;
    const r = lastRun(ids[k]);
    if (stopOnFail && !chain.cancelled && (!r || r.kind !== "ok")) { failed = { id: ids[k], r }; break; }
  }
  const { title, cancelled } = chain;
  chain = null;
  updateKeepAlive();
  render();
  const c = failed && commands.find((x) => x.id === failed.id);
  const why = failed ? `stopped at ${nameOf(c || { id: failed.id })}${failed.r?.exitCode != null ? ` (exit ${failed.r.exitCode})` : ""}` : cancelled ? "stopped" : "all done";
  toast(title, `${done} of ${ids.length} ran, ${why}.${skipped ? ` ${skipped} skipped (they keep running, are switches or run as administrator).` : ""}`.slice(0, 200),
    !!failed || cancelled, `chain-${key}`.slice(0, 64));
}

function stopChain() {
  if (!chain) return;
  chain.cancelled = true;
  stopScript(chain.ids[chain.i]);
  render();
}

function renderList() {
  if (loadError) { listEl.innerHTML = `<div class="empty">${esc(loadError)}</div>`; return; }
  if (!commands.length) {
    listEl.innerHTML = `<div class="empty">No scripts yet. Add one in Settings: My widgets, Script Runner, Add script. There are examples to start from.</div>`;
    return;
  }
  sections = Org.layout(org, rowCommands(), filter);
  const groupColor = new Map(org.groups.map((g) => [g.id, g.color]));
  const html = sections.map((s) => (s.headless ? "" : sectionHtml(s)) + s.items.map((c) => rowHtml(c, s, groupColor)).join("")).join("");
  listEl.innerHTML = html || `<div class="empty">No script matches “${esc(filter)}”.</div>`;
}

/** One script row; `sec` is its section, `groupColor` maps group ids to their colours. */
/** The Run/Stop button, the switch, or "Run it" + Cancel while it asks first (rows and the single-button layout). */
function controlHtml(c) {
  const b = button(c);
  if (confirming && confirming.id === c.id) {
    const yes = confirming.act === "flip" ? (switchState(c).on ? "Turn off" : "Turn on") : "Run it";
    return `<span class="confirm"><button class="go yes" data-act="yes" data-cmd="${esc(c.id)}">${yes}</button>`
      + `<button class="no" data-act="no" data-cmd="${esc(c.id)}" title="Cancel" aria-label="Cancel"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6"/></svg></button></span>`;
  }
  if (isSwitch(c)) {
    const st = switchState(c);
    const busy = running.has(c.id) || (keeps(c) && !!services.get(c.id)?.restarting);
    const label = `${nameOf(c)}: ${st.on ? "on" : st.on === false ? "off" : "unknown"}`;
    return `<button class="switch${st.on ? " on" : ""}${st.on === null ? " unknown" : ""}${busy ? " busy" : ""}" role="switch" aria-checked="${st.on === true}"
      aria-label="${esc(label)}" title="${esc(label)}" data-act="flip" data-cmd="${esc(c.id)}" ${busy || (keeps(c) && st.on && !canStop) ? "disabled" : ""}><span class="knob"></span></button>`;
  }
  return `<button class="go ${b.cls}" data-act="${b.act}" data-cmd="${esc(c.id)}" ${b.disabled ? "disabled" : ""}>${b.label}</button>`;
}

function rowHtml(c, sec, groupColor) {
  const s = subtitle(c), sw = isSwitch(c), m = Org.metaOf(org, c.id);
  const control = controlHtml(c);
  const tags = `${keeps(c) && !sw ? '<span class="tag">keeps running</span>' : ""}${admin(c) ? '<span class="tag">admin</span>' : ""}${scheduleTag(c)}`;
  // Its own colour tints the row; a coloured group marks the rows without one by their left edge.
  const gc = !m.color && m.group && !m.pinned ? groupColor.get(m.group) : "";
  const cls = `${c.id === selected ? " sel" : ""}${sw ? " is-switch" : ""}${m.color ? ` tint-${m.color}` : ""}${gc ? ` edge-${gc}` : ""}${m.confirm ? " asks" : ""}`;
  return `<div class="row${cls}" data-id="${esc(c.id)}" data-section="${esc(sec.key)}">
    <span class="dot ${dotClass(c)}"></span>
    <div class="info"><div class="name">${esc(nameOf(c))}${tags}</div><div class="sub num ${s.cls}">${esc(s.text)}</div></div>
    ${stripHtml(c)}${control}
  </div>`;
}

function outMeta() {
  const c = commands.find((x) => x.id === selected);
  if (!c) return "";
  if (keeps(c)) {
    const s = services.get(c.id);
    return s && s.running ? `since ${clock(s.since)}` : "";
  }
  if (running.has(c.id)) return `running ${fmtMs(Date.now() - running.get(c.id))}`;
  const r = lastRun(c.id);
  if (!r) return "";
  return r.exitCode == null ? ago(r.at) : `exit ${r.exitCode} · ${fmtMs(r.ms)} · ${clock(r.at)}`;
}

/** What the Copy button copies: the output shown, in full (not cut to the line limit). */
let copyText = "";

const ICON_COPY = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/></svg>';
const ICON_CLEAR = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.2 3.2l3.6 3.6-5.6 5.7H4.6l-2-2a1 1 0 0 1 0-1.4z"/><path d="M6.4 6l3.6 3.6M8.6 12.5h4.9"/></svg>';
const ICON_DONE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-6.5"/></svg>';

/** http(s) links in the output; trailing punctuation and an unmatched closing bracket stay outside, as in "(see https://x.y/z).". */
const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;
function trimUrl(u) {
  const closers = { ")": "(", "]": "[", "}": "{" };
  const n = (s, ch) => s.split(ch).length - 1;
  while (u) {
    const ch = u[u.length - 1];
    if (/[.,;:!?*]/.test(ch) || (closers[ch] && n(u, ch) > n(u, closers[ch]))) u = u.slice(0, -1);
    else break;
  }
  return u;
}
const isWebUrl = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) && !!x.hostname && u.length <= 2048; } catch { return false; } };

/** Escaped output text with each web link made clickable (opens in the browser) and a copy icon after it. */
function linkify(text) {
  text = String(text);
  let html = "", at = 0;
  for (const m of text.matchAll(URL_RE)) {
    const url = trimUrl(m[0]);
    if (m.index < at || !isWebUrl(url)) continue;
    html += esc(text.slice(at, m.index))
      // The last character and the copy icon share a no-wrap span, so the icon never lands on a line of its own.
      + `<a class="link" role="link" tabindex="0" data-url="${esc(url)}" title="Open in your browser">${esc(url.slice(0, -1))}<span class="tail">${esc(url.slice(-1))}`
      + `<button type="button" class="url-copy" data-copy="${esc(url)}" title="Copy link" aria-label="Copy link">${ICON_COPY}</button></span></a>`;
    at = m.index + url.length;
  }
  return html + esc(text.slice(at));
}

/**
 * Output as HTML: terminal colours (ansi.js) as classes, links clickable, Umbra's own lines ("[Umbra] stopped") dimmed.
 * A link split by a colour change stays two plain pieces.
 */
function rich(text) {
  return Ansi.lines(text).map((pieces) => {
    const line = pieces.map((p) => p.text).join("");
    if (line.startsWith("[Umbra] ")) return `<span class="dim">${hl(line, false)}</span>`;
    return pieces.map((p) => (p.cls ? `<span class="${p.cls}">${hl(p.text)}</span>` : hl(p.text))).join("");
  }).join("\n");
}

/** Escaped text with the search marked (Find in the output); links stay clickable where no match cuts them. */
function hl(text, links = true) {
  const q = view.find ? view.q : "";
  return LogTools.splitMatches(text, q).map((p) => (p.hit ? `<mark>${esc(p.text)}</mark>` : links ? linkify(p.text) : esc(p.text))).join("");
}

// ---------- reading tools: find, errors only, what changed ----------

/** The output panel's tools (not saved): find (and what), only error lines, what changed since the run before. */
const view = { find: false, q: "", cur: 0, errors: false, diff: false };
const findBtn = $("t-find"), errBtn = $("t-err"), diffBtn = $("t-diff"), lbarEl = $("lbar"), lqEl = $("lq");
const ICON_FIND = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2l3.3 3.3"/></svg>';
const ICON_ERR = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.6l5.6 10H2.4z"/><path d="M8 6.6v2.8M8 11.3v.1"/></svg>';
const ICON_DIFF = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3v5M2.5 5.5h5M8.5 11.5h5"/></svg>';
findBtn.innerHTML = ICON_FIND; errBtn.innerHTML = ICON_ERR; diffBtn.innerHTML = ICON_DIFF;

function setTool(btn, on) { btn.classList.toggle("on", on); btn.setAttribute("aria-pressed", on); }
function openFind() {
  view.find = true; lbarEl.hidden = false; setTool(findBtn, true);
  lqEl.focus(); lqEl.select();
  renderOutput();
}
function closeFind() {
  view.find = false; view.q = ""; view.cur = 0; lqEl.value = ""; lbarEl.hidden = true; setTool(findBtn, false);
  renderOutput();
}
findBtn.addEventListener("click", () => (view.find ? closeFind() : openFind()));
errBtn.addEventListener("click", () => { view.errors = !view.errors; if (view.errors) view.diff = false; renderOutput(); });
diffBtn.addEventListener("click", () => { view.diff = !view.diff; if (view.diff) view.errors = false; renderOutput(); });
lqEl.addEventListener("input", () => { view.q = lqEl.value; view.cur = 0; renderOutput(); jumpTo(0); });
lqEl.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFind(); findBtn.focus(); }
  else if (e.key === "Enter" || e.key === "ArrowDown") { e.preventDefault(); jumpTo(view.cur + (e.shiftKey ? -1 : 1)); }
  else if (e.key === "ArrowUp") { e.preventDefault(); jumpTo(view.cur - 1); }
});

/** Marks the current match and says "3 of 12"; called after every redraw of the log. */
function paintMarks() {
  const marks = logEl.querySelectorAll("mark");
  if (view.cur >= marks.length) view.cur = 0;
  marks.forEach((m, k) => m.classList.toggle("cur", k === view.cur));
  $("lcount").textContent = !view.q ? "" : marks.length ? `${view.cur + 1} of ${marks.length}` : "none";
}
function jumpTo(k) {
  const marks = logEl.querySelectorAll("mark");
  if (!marks.length) { paintMarks(); return; }
  view.cur = (k + marks.length) % marks.length;
  paintMarks();
  marks[view.cur].scrollIntoView({ block: "nearest" });
}

/** The error lines of a run: stderr, and stdout lines that look like an error or a warning. */
function errorsHtml(r) {
  const out = Ansi.strip(r.stdout).split(/\r?\n/).filter(LogTools.isErrorLine);
  const err = Ansi.strip(r.stderr).split(/\r?\n/).filter((l) => l.trim());
  if (!out.length && !err.length) return '<span class="dim">No error or warning lines.</span>';
  return [...out.map((l) => hl(l)), ...err.map((l) => `<span class="err">${hl(l)}</span>`)].join("\n");
}

/** What changed in stdout since the run before (kept from 1.10.0 on), unchanged stretches folded. */
function diffHtml(c, r) {
  const prev = (results[c.id] || [])[1];
  if (!prev || typeof prev.stdout !== "string") return '<span class="dim">No earlier output to compare with yet: the run before this one keeps its output from now on.</span>';
  const d = LogTools.diffLines(Ansi.strip(prev.stdout), Ansi.strip(r.stdout));
  if (!d.lines.some((l) => l.op !== " ")) return '<span class="dim">Same output as the run before.</span>';
  const html = LogTools.foldDiff(d.lines).map((l) => l.op === "…" ? `<span class="dim">… ${l.count} unchanged line${l.count > 1 ? "s" : ""}</span>`
    : l.op === "+" ? `<span class="d-add">+ ${hl(l.text)}</span>` : l.op === "-" ? `<span class="d-del">- ${hl(l.text)}</span>` : `<span class="d-same">  ${hl(l.text)}</span>`).join("\n");
  return (d.skipped ? `<span class="dim">(only the last ${LogTools.MAX_DIFF} lines compared)</span>\n` : "") + html;
}

/** The trend under the big line: the numbers from this script's last lines, oldest on the left. */
function drawTrend(id, wrap, line, range) {
  const pts = (series[id] || []).slice(-40);
  const on = !!opts().bigLine && pts.length >= 2;
  wrap.hidden = !on;
  if (!on) return;
  const values = pts.map((p) => p[1]);
  line.setAttribute("points", LogTools.sparkPoints(values, 300, 34));
  const fmt = (v) => v.toLocaleString(undefined, { maximumFractionDigits: 2 });
  range.textContent = `${fmt(Math.min(...values))} – ${fmt(Math.max(...values))} · ${values.length} runs`;
}

/** Rewrite the log only when it changed, so a hover, a click or a text selection in it survives the once-a-second refresh. */
let logHtml = null;
function setLog(html) {
  if (html === logHtml) return;
  logHtml = html;
  logEl.innerHTML = html;
  paintMarks();
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    // Without the async clipboard: copy through a hidden text box.
    const t = Object.assign(document.createElement("textarea"), { value: text });
    t.style.cssText = "position:fixed;opacity:0;pointer-events:none";
    document.body.append(t);
    t.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    t.remove();
    return ok;
  }
}

/** A check mark on the button for a moment (or "Couldn't copy" in its tooltip). */
function flash(btn, ok) {
  const title = btn.dataset.title || (btn.dataset.title = btn.title);
  btn.innerHTML = ok ? ICON_DONE : ICON_COPY;
  btn.classList.toggle("done", ok);
  btn.title = ok ? "Copied" : "Couldn't copy";
  clearTimeout(btn._t);
  btn._t = setTimeout(() => { btn.innerHTML = ICON_COPY; btn.classList.remove("done"); btn.title = title; }, 1400);
}

function renderOutput() {
  const c = commands.find((x) => x.id === selected);
  bigEl.hidden = true;
  $("trend").hidden = true;
  // Find works on any output; "errors only" and "what changed" on a finished run.
  findBtn.hidden = errBtn.hidden = diffBtn.hidden = true;
  setTool(errBtn, false); setTool(diffBtn, false);
  if (layout() === "button") renderSolo();
  $("out-meta").textContent = outMeta();
  copyText = "";
  if (!c) {
    $("out-name").textContent = "Output";
    setLog(commands.length ? '<span class="dim">Press Run on a script to see its output here.</span>' : "");
    renderHistory(null);
    copyBtn.hidden = clearBtn.hidden = true;
    return;
  }
  $("out-name").textContent = nameOf(c);
  const n = Math.max(5, Math.min(200, Number(opts().outputLines) || 40));
  const atBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 24;

  // Live: a run in progress, or a script that keeps running (its newest lines, kept scrolled to the end).
  const svc = keeps(c) ? services.get(c.id) : null;
  const liveText = live && live.id === c.id ? live.text : svc ? svc.text || "" : null;
  if (running.has(c.id) || (svc && liveText)) {
    const shown = afterClear(c.id, sinceOf(c), liveText);
    const t = trimLines(shown.text, n, true);
    copyText = Ansi.strip(shown.text);
    const waiting = !shown.cleared ? "Waiting for output..." : running.has(c.id) || svc?.running ? "Output cleared. New output shows here." : "Output cleared.";
    setLog((t.cut ? `<span class="dim">... ${t.cut} earlier line${t.cut > 1 ? "s" : ""}</span>\n` : "")
      + (t.text ? rich(t.text) :`<span class="dim">${waiting}</span>`));
    if (atBottom || first) logEl.scrollTop = logEl.scrollHeight;
    copyBtn.hidden = !copyText;
    clearBtn.hidden = !t.text;
    findBtn.hidden = !copyText && !view.find;
    renderHistory(keeps(c) ? null : c);
    return;
  }

  const r = lastRun(c.id);
  if (!r || keeps(c)) {
    const msg = r && r.note ? `<span class="note">${esc(r.note)}</span>`
      : `<span class="dim">${esc(c.description || (keeps(c) ? "Turn the switch on. It keeps running until you turn it off or turn the widget off." : "Never run."))}</span>`;
    setLog(msg);
    renderHistory(null);
    copyBtn.hidden = clearBtn.hidden = true;
    return;
  }
  const out = trimLines(r.stdout, n), err = trimLines(r.stderr, Math.max(3, Math.floor(n / 4)));
  const hasText = !!(String(r.stdout || "").trim() || String(r.stderr || "").trim());
  findBtn.hidden = !hasText && !view.find;
  errBtn.hidden = !hasText;
  diffBtn.hidden = !String(r.stdout || "").trim();
  setTool(errBtn, view.errors && !errBtn.hidden);
  setTool(diffBtn, view.diff && !diffBtn.hidden);
  let html = "";
  if (r.note) html += `<span class="note">${esc(r.note)}</span>\n`;
  if (view.diff && !diffBtn.hidden) html += diffHtml(c, r);
  else if (view.errors && !errBtn.hidden) html += errorsHtml(r);
  else {
    if (out.text) html += rich(out.text) + (out.cut ? `\n<span class="dim">... ${out.cut} more line${out.cut > 1 ? "s" : ""}</span>` : "") + "\n";
    if (err.text) html += `<span class="err">${rich(err.text)}</span>` + (err.cut ? `\n<span class="dim">... ${err.cut} more error line${err.cut > 1 ? "s" : ""}</span>` : "") + "\n";
    if (!out.text && !err.text && !r.note) html = `<span class="dim">${r.cleared ? "Output cleared." : "(no output)"}</span>`;
  }
  setLog(html);
  copyText = Ansi.strip([r.stdout, r.stderr].filter((s) => s && s.trim()).join("\n"));
  copyBtn.hidden = !copyText;
  clearBtn.hidden = !copyText && !r.note;
  if (opts().bigLine && r.kind === "ok" && lastLine(r.stdout)) { bigEl.textContent = lastLine(r.stdout); bigEl.hidden = false; }
  drawTrend(c.id, $("trend"), $("spark-line"), $("trend-range"));
  renderHistory(c);
}

/** Earlier runs of a script that finishes: when, how it ended, how long. */
function renderHistory(c) {
  const runs = c ? (results[c.id] || []).slice(1) : [];
  histEl.hidden = !runs.length;
  if (!runs.length) { histEl.innerHTML = ""; return; }
  histEl.innerHTML = `<div class="hist-title">Earlier runs</div>` + runs.map((r) => {
    const label = r.kind === "ok" ? "exit 0" : r.kind === "fail" ? `exit ${r.exitCode}` : r.kind === "timeout" ? "timed out"
      : r.kind === "stopped" ? "stopped" : r.kind === "cancelled" ? "cancelled" : r.kind === "warn" ? "needs approval" : "could not run";
    const dot = r.kind === "ok" ? "ok" : r.kind === "stopped" || r.kind === "cancelled" ? "" : r.kind === "warn" ? "warn" : "fail";
    return `<div class="hist num"><span class="dot ${dot}"></span><span class="hist-when">${esc(ago(r.at))}</span><span class="hist-what">${esc(label)}</span><span class="hist-ms">${esc(fmtMs(r.ms || 0))}</span></div>`;
  }).join("");
}

// ---------- layouts ----------
// "full": the scripts and the output (as always). "list": only the scripts, a compact launcher. "button": the selected
// script as one big button with its headline and trend; right-click it to pick another script.

const layout = () => (opts().layout === "list" || opts().layout === "button" ? opts().layout : "full");
const soloEl = $("solo");

function renderSolo() {
  const c = commands.find((x) => x.id === selected && !isCheck(x)) || rowCommands()[0];
  if (!c) {
    $("solo-name").textContent = "No scripts yet";
    $("solo-sub").textContent = "Add one in Settings: My widgets, Script Runner.";
    $("solo-big").textContent = ""; $("solo-ctl").innerHTML = ""; $("solo-trend").hidden = true;
    return;
  }
  const s = subtitle(c), r = lastRun(c.id);
  $("solo-name").textContent = nameOf(c);
  const sub = $("solo-sub");
  sub.textContent = s.text; sub.className = `solo-sub num ${s.cls}`;
  $("solo-big").textContent = opts().bigLine && r && r.kind === "ok" ? lastLine(r.stdout) : "";
  drawTrend(c.id, $("solo-trend"), $("solo-spark-line"), $("solo-trend-range"));
  const ctl = controlHtml(c);
  if ($("solo-ctl").dataset.html !== ctl) { $("solo-ctl").innerHTML = ctl; $("solo-ctl").dataset.html = ctl; }
  soloEl.dataset.id = c.id;
}

soloEl.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-act]");
  if (btn) onActClick(btn);
});
soloEl.addEventListener("contextmenu", (e) => {
  if (umbra.settings?.editMode) return;
  e.preventDefault();
  cancelConfirm();
  openCtx("solo", soloEl.dataset.id || "", e.clientX, e.clientY);
});

/** The single-button layout's menu: which script it shows. */
function soloMenu(current) {
  return '<div class="menu-label">Show</div>' + `<div class="menu-groups">${rowCommands().map((c) =>
    opt("pick", esc(nameOf(c)), { sel: c.id === current, data: ` data-id="${esc(c.id)}"` })).join("")}</div>`;
}

/** The search box shows once there are enough scripts to look for one (or while it holds a search). */
const SEARCH_FROM = 8;

function render() {
  const lay = layout();
  if (document.body.dataset.layout !== lay) document.body.dataset.layout = lay;
  soloEl.hidden = lay !== "button";
  $("title").textContent = String(opts().title || "Scripts");
  const shown = rowCommands().length;
  $("count").textContent = shown ? `${shown} script${shown > 1 ? "s" : ""}` : "";
  qEl.hidden = shown < SEARCH_FROM && !filter;
  $("count").hidden = !qEl.hidden;
  // A row being dragged keeps its place until it is dropped; the list is drawn again then.
  if (sorting) renderPending = true; else renderList();
  renderOutput();
  if (!dragFrom) fitSplit();
  if (first) { first = false; requestAnimationFrame(() => umbra.rendered()); }
}

/** Once a second: update only the text of the time labels (so a click in progress is never interrupted), and live output. */
function tick() {
  if (document.hidden) return;
  for (const row of listEl.querySelectorAll(".row")) {
    const c = commands.find((x) => x.id === row.dataset.id);
    if (c) row.querySelector(".sub").textContent = subtitle(c).text;
  }
  $("out-meta").textContent = outMeta();
  if (layout() === "button") renderSolo();
  poll();
}

// ---------- ask before running ----------
// A script marked "Ask before running" (right-click) turns its Run button (or switch) into "Run it" + Cancel for a few seconds.

let confirming = null; // { id, act, at }
let confirmTimer = null;
const CONFIRM_MS = 4000, CONFIRM_GUARD_MS = 350;

function askFirst(c, act) {
  confirming = { id: c.id, act, at: Date.now() };
  clearTimeout(confirmTimer);
  confirmTimer = setTimeout(cancelConfirm, CONFIRM_MS);
  render();
  document.querySelector(`[data-act="yes"][data-cmd="${CSS.escape(c.id)}"]`)?.focus({ preventScroll: true });
}
function cancelConfirm() {
  if (!confirming) return;
  confirming = null;
  clearTimeout(confirmTimer);
  render();
}

/** Run, Stop or flip, as from the row's button (Run and flip ask first when the script is marked so). */
function act(name, id, asked = false) {
  const c = commands.find((x) => x.id === id);
  if (!c) return;
  // A click is the one moment Umbra may ask whether this widget can notify; it answers at once once you've decided.
  if (name !== "stop" && String(opts().notify || "fail") !== "never" && typeof umbra.requestNotifications === "function")
    umbra.requestNotifications().catch(() => {});
  const turningOff = name === "flip" && keeps(c) && !!(services.get(c.id)?.running || services.get(c.id)?.restarting);
  if (!asked && (name === "run" || (name === "flip" && !turningOff)) && Org.metaOf(org, id).confirm) return askFirst(c, name);
  if (name === "run") runScript(id);
  else if (name === "stop") stopScript(id);
  else if (name === "flip") flip(c);
}

function select(id) {
  if (!id || selected === id) return;
  selected = id; live = null; saveUi(); render(); poll();
}

/** A click on a Run/Stop button, a switch, or "Run it"/Cancel (in a row or the single-button layout). */
function onActClick(btn) {
  const name = btn.dataset.act, id = btn.dataset.cmd;
  if (name === "chainStop") stopChain();
  else if (name === "no") cancelConfirm();
  else if (name === "yes") {
    // A double-click on Run would otherwise land on "Run it" at once.
    if (!confirming || confirming.id !== id || Date.now() - confirming.at < CONFIRM_GUARD_MS) return;
    const what = confirming.act;
    confirming = null; clearTimeout(confirmTimer);
    act(what, id, true);
  } else if (name) act(name, id);
}

listEl.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-act]");
  if (btn) { onActClick(btn); return; }
  const sec = e.target.closest(".sec");
  if (sec) { toggleSection(sec.dataset.section); return; }
  const row = e.target.closest(".row");
  if (row) select(row.dataset.id);
});

// ---------- sections ----------

function toggleSection(key) {
  setOrg(Org.setCollapsed(org, key, !Org.isCollapsed(org, key)));
}
listEl.addEventListener("keydown", (e) => {
  const sec = e.target.closest?.(".sec");
  if (sec && !e.target.closest("button") && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleSection(sec.dataset.section); }
});

// ---------- search ----------

const qEl = $("q");
qEl.addEventListener("input", () => { filter = qEl.value; render(); });
qEl.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { e.stopPropagation(); qEl.value = ""; filter = ""; qEl.blur(); render(); }
  else if (e.key === "ArrowDown" || e.key === "Enter") {
    // Into the results: the first match is selected (Enter twice runs it, through the usual button).
    const first = sections.flatMap((s) => s.items)[0];
    if (first) { e.preventDefault(); select(first.id); listEl.querySelector(".row.sel .go, .row.sel .switch")?.focus(); }
  }
});

// ---------- right-click menu ----------
// Right-click a row: run, pin, ask before running, a colour, a group. Right-click a group's header: rename, colour,
// move, collapse, delete. Elsewhere (and with Shift, and while editing the layout) Umbra's own menu appears.

const ctxEl = $("ctx"), srEl = document.querySelector(".sr");
let ctxFor = null; // { kind: "row" | "sec", id }

const ICON_TICK = '<svg class="tick" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.2 5 8.6l4.6-5.2"/></svg>';
const opt = (act, text, { sel = false, cls = "", data = "", hint = "" } = {}) =>
  `<div class="opt${sel ? " sel" : ""}${cls ? ` ${cls}` : ""}" role="menuitem" tabindex="-1" data-ctx="${act}"${data}><span>${text}</span>${hint ? `<kbd>${hint}</kbd>` : ""}${sel !== null ? ICON_TICK : ""}</div>`;
const swatches = (current) => `<div class="colors" role="group" aria-label="Colour">${[["", "No colour"], ...Org.COLORS].map(([c, name]) =>
  `<button type="button" class="swatch ${c ? `tint-${c}` : "none"}${current === c ? " on" : ""}" data-color="${c}" title="${name}" aria-label="${name}" aria-pressed="${current === c}"></button>`).join("")}</div>`;
const SEP = '<div class="sep"></div>';

function rowMenu(c) {
  const m = Org.metaOf(org, c.id);
  let main;
  if (isSwitch(c)) main = opt("flip", switchState(c).on ? "Turn off" : "Turn on", { sel: null });
  else {
    const b = button(c);
    main = b.act ? opt(b.act, b.label, { sel: null }) : "";
  }
  const groups = [["", "No group"], ...org.groups.map((g) => [g.id, g.name])];
  return [
    main,
    opt("pin", m.pinned ? "Unpin" : "Pin to top", { sel: null }),
    opt("confirm", "Ask before running", { sel: !!m.confirm }),
    canSchedule(c) ? opt("schedule", "Schedule…", { sel: null, hint: esc(Schedule.describe(scheduleOf(c)).replace(/ and at start$/, " +start")) }) : "",
    SEP, swatches(m.color || ""), SEP,
    '<div class="menu-label">Group</div>',
    `<div class="menu-groups">${groups.map(([id, name]) => opt("group", esc(name), { sel: (m.group || "") === id, data: ` data-group="${esc(id)}"` })).join("")}</div>`,
    `<input class="menu-input" data-input="new-group" type="text" maxlength="${Org.NAME_MAX}" placeholder="New group…" aria-label="New group name" spellcheck="false" autocomplete="off">`,
  ].join("");
}

function sectionMenu(key) {
  const g = org.groups.find((x) => x.id === key);
  const others = sections.filter((s) => !s.headless && s.key !== key);
  const allOthersClosed = others.length > 0 && others.every((s) => Org.isCollapsed(org, s.key));
  const fold = others.length ? (allOthersClosed ? opt("expandAll", "Expand all", { sel: null }) : opt("collapseOthers", "Collapse the others", { sel: null })) : "";
  const sec = sections.find((x) => x.key === key);
  const n = sec ? sec.all.filter(chainable).length : 0;
  const runs = chain ? (chain.key === key ? opt("chainStop", "Stop the group run", { sel: null, cls: "danger" }) : "")
    : n ? opt("chainAll", "Run all in order", { sel: null, hint: `${n}` }) + opt("chainStrict", "Run in order, stop at a failure", { sel: null }) : "";
  if (!g) return [runs, runs && SEP, fold || opt("collapse", Org.isCollapsed(org, key) ? "Expand" : "Collapse", { sel: null })].join("");
  const i = org.groups.indexOf(g);
  return [
    `<input class="menu-input" data-input="rename" type="text" maxlength="${Org.NAME_MAX}" value="${esc(g.name)}" aria-label="Group name" spellcheck="false" autocomplete="off">`,
    swatches(g.color || ""), SEP,
    runs, runs && SEP,
    i > 0 ? opt("up", "Move up", { sel: null }) : "",
    i < org.groups.length - 1 ? opt("down", "Move down", { sel: null }) : "",
    fold, SEP,
    opt("deleteGroup", "Delete group (keeps its scripts)", { sel: null, cls: "danger" }),
  ].join("");
}

// ---------- schedule (right-click > Schedule…) ----------
// The menu turns into a small form: off, every N minutes, or a time of day on chosen weekdays, plus "also when the
// widget starts". Not for scripts that keep running (Settings has "Start automatically") or run as administrator.

const canSchedule = (c) => !!c && !keeps(c) && !admin(c);
let draft = null; // { kind: "off" | "every" | "at", every, at, days: [0-6], onStart }

function draftFor(c) {
  const s = scheduleOf(c);
  return {
    kind: s?.every ? "every" : s?.at ? "at" : "off",
    every: s?.every || 15,
    at: s?.at || "09:00",
    days: s?.days?.length ? s.days.slice() : [0, 1, 2, 3, 4, 5, 6],
    onStart: !!s?.onStart,
  };
}

function scheduleMenu(c) {
  const d = draft;
  const kind = (k, label, extra = "") => `<div class="opt${d.kind === k ? " sel" : ""}" role="menuitemradio" aria-checked="${d.kind === k}" tabindex="-1" data-ctx="skind" data-kind="${k}"><span>${label}</span>${extra}${ICON_TICK}</div>`;
  return [
    `<div class="menu-label">Run “${esc(nameOf(c))}” by itself</div>`,
    kind("off", "Only when I run it"),
    kind("every", "Every", `<input class="mini num" data-f="every" type="number" min="1" max="1440" step="1" value="${d.every}" aria-label="Minutes"><span class="unit">min</span>`),
    kind("at", "At", `<input class="mini num" data-f="at" type="time" value="${esc(d.at)}" aria-label="Time of day">`),
    `<div class="days"${d.kind === "at" ? "" : " hidden"}>${Schedule.WEEK.map((n) =>
      `<button type="button" class="day${d.days.includes(n) ? " on" : ""}" data-ctx="sday" data-day="${n}" aria-pressed="${d.days.includes(n)}" title="${Schedule.DAY_NAMES[n]}">${Schedule.DAY_NAMES[n].slice(0, 2)}</button>`).join("")}</div>`,
    `<div class="opt${d.onStart ? " sel" : ""}" role="menuitemcheckbox" aria-checked="${d.onStart}" tabindex="-1" data-ctx="sstart"><span>Also when the widget starts</span>${ICON_TICK}</div>`,
    SEP,
    '<div class="menu-btns"><button type="button" class="go" data-ctx="ssave">Save</button><button type="button" class="plain" data-ctx="scancel">Cancel</button></div>',
  ].join("");
}

/** Updates the form in place (no redraw, so a field being typed in keeps its focus). */
function paintDraft() {
  for (const el of ctxEl.querySelectorAll('[data-ctx="skind"]')) {
    const on = el.dataset.kind === draft.kind;
    el.classList.toggle("sel", on); el.setAttribute("aria-checked", on);
  }
  const days = ctxEl.querySelector(".days");
  if (days) days.hidden = draft.kind !== "at";
  for (const b of ctxEl.querySelectorAll(".day")) {
    const on = draft.days.includes(Number(b.dataset.day));
    b.classList.toggle("on", on); b.setAttribute("aria-pressed", on);
  }
  const start = ctxEl.querySelector('[data-ctx="sstart"]');
  start.classList.toggle("sel", draft.onStart); start.setAttribute("aria-checked", draft.onStart);
  placeCtx();
}

function saveSchedule(id) {
  const d = draft;
  const s = d.kind === "every" ? { every: Math.max(1, Math.min(1440, Math.round(Number(d.every) || 15))) }
    : d.kind === "at" ? { at: d.at, days: d.days.length === 7 ? [] : d.days } : {};
  if (d.onStart) s.onStart = true;
  s.since = Date.now();
  const sched = Schedule.normalize(s);
  // "Off" for the script the older options name has to say so, or those options would keep running it.
  setOrg(Org.setMeta(org, id, { schedule: sched || undefined, noAuto: !sched && id === autoId() ? true : undefined }));
  setupAuto();
}

ctxEl.addEventListener("input", (e) => {
  const f = e.target.dataset?.f;
  if (!f || !draft) return;
  draft[f] = e.target.value;
  // Typing a value picks its line.
  if (draft.kind !== f) { draft.kind = f; paintDraft(); }
});

let ctxAt = { x: 0, y: 0 };
/** Keeps the menu inside the widget, near where it was opened (again after its height changed). */
function placeCtx() {
  const box = srEl.getBoundingClientRect();
  const w = ctxEl.offsetWidth, h = ctxEl.offsetHeight;
  ctxEl.style.left = `${Math.max(6, Math.min(box.width - w - 6, ctxAt.x - box.left))}px`;
  ctxEl.style.top = `${Math.max(6, Math.min(box.height - h - 6, ctxAt.y - box.top))}px`;
}

function openCtx(kind, id, x, y) {
  ctxFor = { kind, id };
  ctxAt = { x, y };
  ctxEl.innerHTML = kind === "row" ? rowMenu(commands.find((c) => c.id === id)) : kind === "solo" ? soloMenu(id) : sectionMenu(id);
  ctxEl.hidden = false;
  placeCtx();
  const rename = ctxEl.querySelector('[data-input="rename"]');
  if (rename) { rename.focus(); rename.select(); } else ctxEl.querySelector(".opt")?.focus();
}

function closeCtx() {
  if (ctxEl.hidden) return;
  // A rename typed but not confirmed with Enter still counts when the menu closes.
  const rename = ctxEl.querySelector('[data-input="rename"]');
  const forSec = ctxFor;
  ctxEl.hidden = true;
  ctxFor = null;
  if (rename && forSec && Org.cleanName(rename.value)) setOrg(Org.updateGroup(org, forSec.id, { name: rename.value }));
}

function ctxAction(name, el) {
  const f = ctxFor;
  if (!f) return;
  if (f.kind === "solo") {
    closeCtx();
    if (name === "pick") select(el.dataset.id);
    return;
  }
  if (f.kind === "row") {
    const id = f.id, m = Org.metaOf(org, id);
    if (name === "schedule") {
      const c = commands.find((x) => x.id === id);
      if (!canSchedule(c)) return;
      draft = draftFor(c);
      ctxEl.innerHTML = scheduleMenu(c);
      placeCtx();
      ctxEl.querySelector('[data-ctx="skind"].sel')?.focus();
    } else if (name === "skind") {
      draft.kind = el.dataset.kind;
      paintDraft();
    } else if (name === "sday") {
      const n = Number(el.dataset.day);
      const days = draft.days.includes(n) ? draft.days.filter((x) => x !== n) : [...draft.days, n];
      if (days.length) draft.days = days; // at least one day
      paintDraft();
    } else if (name === "sstart") { draft.onStart = !draft.onStart; paintDraft(); }
    else if (name === "ssave") { closeCtx(); saveSchedule(id); }
    else if (name === "scancel") closeCtx();
    else if (name === "run" || name === "stop" || name === "flip") { closeCtx(); select(id); act(name, id, true); }
    else if (name === "pin") { closeCtx(); setOrg(Org.setMeta(org, id, { pinned: !m.pinned })); }
    else if (name === "confirm") { closeCtx(); setOrg(Org.setMeta(org, id, { confirm: !m.confirm })); }
    else if (name === "group") { closeCtx(); setOrg(Org.setMeta(org, id, { group: el.dataset.group || undefined, pinned: undefined })); }
    return;
  }
  const key = f.id;
  closeCtx();
  if (name === "chainAll" || name === "chainStrict") runChain(key, name === "chainStrict");
  else if (name === "chainStop") stopChain();
  else if (name === "up" || name === "down") setOrg(Org.moveGroup(org, key, name === "up" ? -1 : 1));
  else if (name === "deleteGroup") setOrg(Org.deleteGroup(org, key));
  else if (name === "collapse") toggleSection(key);
  else if (name === "collapseOthers" || name === "expandAll") {
    let next = org;
    for (const s of sections) if (!s.headless && s.key !== key) next = Org.setCollapsed(next, s.key, name === "collapseOthers");
    if (name === "collapseOthers") next = Org.setCollapsed(next, key, false);
    setOrg(next);
  }
}

ctxEl.addEventListener("click", (e) => {
  const sw = e.target.closest("[data-color]");
  if (sw && ctxFor) {
    const f = ctxFor, c = sw.dataset.color || undefined;
    closeCtx();
    setOrg(f.kind === "row" ? Org.setMeta(org, f.id, { color: c }) : Org.updateGroup(org, f.id, { color: c || "" }));
    return;
  }
  const el = e.target.closest("[data-ctx]");
  if (el) ctxAction(el.dataset.ctx, el);
});

ctxEl.addEventListener("keydown", (e) => {
  const input = e.target.closest?.(".menu-input");
  if (e.key === "Escape") {
    e.preventDefault(); e.stopPropagation();
    if (input?.dataset.input === "rename") input.value = ""; // Esc drops the rename
    closeCtx();
    return;
  }
  if (input && e.key === "Enter") {
    e.preventDefault();
    const f = ctxFor;
    if (input.dataset.input === "rename") { closeCtx(); return; } // closeCtx saves it
    const r = Org.addGroup(org, input.value);
    if (!r || !f) return;
    closeCtx();
    setOrg(Org.setMeta(r.org, f.id, { group: r.id, pinned: undefined }));
    return;
  }
  if (input) return;
  // A schedule field: Enter saves; the arrow keys stay the field's own.
  if (e.target.closest?.("[data-f]")) {
    if (e.key === "Enter") { e.preventDefault(); ctxAction("ssave"); }
    return;
  }
  const items = [...ctxEl.querySelectorAll(".opt")];
  const i = items.indexOf(document.activeElement);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  } else if ((e.key === "Enter" || e.key === " ") && i >= 0) {
    e.preventDefault();
    ctxAction(items[i].dataset.ctx, items[i]);
  }
});

listEl.addEventListener("contextmenu", (e) => {
  if (umbra.settings?.editMode) return; // while editing the layout, Umbra's own menu
  const row = e.target.closest(".row"), sec = e.target.closest(".sec");
  if (!row && !sec) return; // elsewhere the host's own menu appears
  e.preventDefault();
  endSort(false);
  cancelConfirm();
  if (row) { select(row.dataset.id); openCtx("row", row.dataset.id, e.clientX, e.clientY); }
  else openCtx("sec", sec.dataset.section, e.clientX, e.clientY);
});
document.addEventListener("pointerdown", (e) => { if (!ctxEl.hidden && !ctxEl.contains(e.target)) closeCtx(); }, true);
addEventListener("blur", closeCtx);
// Scrolling the list by hand closes it (not "scroll": redrawing the list scrolls it too).
listEl.addEventListener("wheel", closeCtx, { passive: true });

// ---------- drag to reorder ----------
// Press a row and move it: it lifts and the others make room. Dropped under another section's header, it moves to
// that group (into Pinned pins it). Section headers are drop points too, so a script can go at the end of a section.

let sorting = null;          // { id, el, y0, y, pointerId, live, grab, frame }
let renderPending = false;
let justSorted = false;
const motion = () => document.documentElement.dataset.motion !== "off";
const slotsOf = (el) => [...listEl.children].filter((x) => x !== el && (x.classList.contains("row") || x.classList.contains("sec")));

listEl.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || sorting || umbra.settings?.editMode || !ctxEl.hidden) return;
  const row = e.target.closest(".row");
  if (!row || e.target.closest("button")) return;
  sorting = { id: row.dataset.id, el: row, y0: e.clientY, y: e.clientY, pointerId: e.pointerId, live: false, grab: 0, frame: 0 };
});

/** Keep the lifted row under the pointer, moving it among the rows and headers once it passes their middle. */
function follow() {
  const { el, y } = sorting;
  const slots = slotsOf(el);
  if (slots.length) {
    let next = slots.find((r) => { const b = r.getBoundingClientRect(); return y < b.top + b.height / 2; }) || null;
    // Never above the first header: a row belongs to a section.
    if (next === slots[0] && next.classList.contains("sec")) next = slots[1] || null;
    const moved = next ? el.nextElementSibling !== next : listEl.lastElementChild !== el;
    if (moved) {
      const before = new Map(slots.map((r) => [r, r.getBoundingClientRect().top]));
      if (next) next.before(el); else listEl.append(el);
      if (motion()) for (const [r, top] of before) {
        const d = top - r.getBoundingClientRect().top;
        if (!d) continue;
        r.style.transition = "none";
        r.style.transform = `translateY(${d}px)`;
        requestAnimationFrame(() => { r.style.transition = ""; r.style.transform = ""; });
      }
    }
  }
  el.style.transform = "";
  const natural = el.getBoundingClientRect().top;
  const all = [...listEl.children];
  const lo = all[0].getBoundingClientRect().top - 6;
  const hi = all[all.length - 1].getBoundingClientRect().bottom - el.offsetHeight + 6;
  el.style.transform = `translateY(${Math.max(lo, Math.min(hi, y - sorting.grab)) - natural}px)`;
}

/** Near the top or bottom edge of the list, scroll it while a row is lifted. */
function autoScroll() {
  if (!sorting || !sorting.live) return;
  const box = listEl.getBoundingClientRect(), edge = 28;
  const over = sorting.y < box.top + edge ? sorting.y - (box.top + edge) : sorting.y > box.bottom - edge ? sorting.y - (box.bottom - edge) : 0;
  if (over) {
    const top = listEl.scrollTop;
    listEl.scrollTop += Math.max(-12, Math.min(12, over / 2));
    if (listEl.scrollTop !== top) follow();
  }
  sorting.frame = requestAnimationFrame(autoScroll);
}

addEventListener("pointermove", (e) => {
  if (!sorting || e.pointerId !== sorting.pointerId) return;
  if (!(e.buttons & 1)) { endSort(false); return; }
  sorting.y = e.clientY;
  if (!sorting.live) {
    if (Math.abs(e.clientY - sorting.y0) < 5) return;
    sorting.live = true;
    sorting.grab = sorting.y0 - sorting.el.getBoundingClientRect().top;
    sorting.el.classList.add("lifted");
    listEl.classList.add("sorting");
    try { listEl.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    sorting.frame = requestAnimationFrame(autoScroll);
  }
  follow();
});
addEventListener("pointerup", (e) => { if (sorting && e.pointerId === sorting.pointerId) endSort(true); });
addEventListener("pointercancel", () => endSort(false));
addEventListener("blur", () => endSort(false));
listEl.addEventListener("pointerleave", () => { if (sorting && !sorting.live) endSort(false); });

function endSort(drop) {
  if (!sorting) return;
  const s = sorting;
  sorting = null;
  cancelAnimationFrame(s.frame);
  if (!s.live) { if (renderPending) { renderPending = false; render(); } return; }
  listEl.classList.remove("sorting");
  s.el.classList.remove("lifted");
  for (const r of listEl.querySelectorAll(".row, .sec")) { r.style.transition = ""; r.style.transform = ""; }
  justSorted = true;
  setTimeout(() => { justSorted = false; }, 0);
  renderPending = false;
  if (drop) {
    // Each drawn row with the section whose header is above it now.
    const visible = [];
    let section = Org.NONE;
    for (const el of listEl.children) {
      if (el.classList.contains("sec")) section = el.dataset.section;
      else if (el.classList.contains("row")) visible.push({ id: el.dataset.id, section });
    }
    org = Org.applyDrop(org, rowCommands().map((c) => c.id), visible, s.id);
    saveOrg();
  }
  render();
}
// The click that follows the release of a drag isn't one.
listEl.addEventListener("click", (e) => { if (justSorted) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);

// ---------- keyboard ----------
// Only while the widget has keyboard focus (click it first); Umbra widgets never take it on their own.
// Up/Down select, Alt+Up/Down move the script in its section, Enter runs it, / searches.

const drawnIds = () => sections.flatMap((s) => s.items.map((c) => c.id));
document.addEventListener("keydown", (e) => {
  if (umbra.settings?.editMode || e.defaultPrevented) return; // the arrow keys move the widget while editing the layout
  // Ctrl+F: find in the output (also from the search box).
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f" && layout() === "full" && ctxEl.hidden) { e.preventDefault(); openFind(); return; }
  const typing = e.target.closest?.("input, textarea");
  if (typing || !ctxEl.hidden) return;
  if (e.key === "Escape") { cancelConfirm(); return; }
  if (e.key === "/" && !qEl.hidden) { e.preventDefault(); qEl.focus(); qEl.select(); return; }
  if (e.target.closest?.(".split, .log, .sec")) return;
  if (e.key !== "ArrowUp" && e.key !== "ArrowDown" && e.key !== "Enter") return;
  const ids = drawnIds();
  if (!ids.length) return;
  if (e.key === "Enter") {
    if (e.target.closest?.("button")) return; // the button's own click
    const c = commands.find((x) => x.id === selected);
    if (c && ids.includes(c.id)) { e.preventDefault(); act(isSwitch(c) ? "flip" : button(c).act || "", c.id); }
    return;
  }
  e.preventDefault();
  const step = e.key === "ArrowDown" ? 1 : -1;
  if (e.altKey) {
    const sec = sections.find((s) => s.items.some((c) => c.id === selected));
    if (sec) setOrg(Org.moveWithin(org, rowCommands().map((c) => c.id), sec.items.map((c) => c.id), selected, step));
  } else {
    const i = ids.indexOf(selected);
    select(ids[Math.max(0, Math.min(ids.length - 1, i < 0 ? (step > 0 ? 0 : ids.length - 1) : i + step))]);
  }
  listEl.querySelector(".row.sel")?.scrollIntoView({ block: "nearest" });
});

copyBtn.innerHTML = ICON_COPY;
clearBtn.innerHTML = ICON_CLEAR;
clearBtn.addEventListener("click", clearOutput);
copyBtn.addEventListener("click", async () => {
  if (copyText) flash(copyBtn, await copy(copyText));
});

// Links in the output: a click opens it in the browser (not while editing the layout, and not at the end of a text selection).
function openLink(a) {
  if (umbra.settings?.editMode || !getSelection().isCollapsed) return;
  umbra.openUrl(a.dataset.url);
}
logEl.addEventListener("click", async (e) => {
  const cp = e.target.closest(".url-copy");
  if (cp) { flash(cp, await copy(cp.dataset.copy)); return; }
  const a = e.target.closest(".link");
  if (a) openLink(a);
});
logEl.addEventListener("keydown", (e) => {
  const a = e.target.closest?.(".link");
  if (a && e.key === "Enter" && !e.target.closest(".url-copy")) { e.preventDefault(); openLink(a); }
});

setInterval(tick, 1000);

(async () => {
  await umbra.ready;
  await Promise.all([loadCommands(), loadState()]);
  pruneOrg();
  if (!selected || !commands.some((c) => c.id === selected && !isCheck(c))) selected = commands.find((c) => !isCheck(c))?.id ?? null;
  render();
  setupAuto();
  setupChecks();
  checkAll();
  // Back on screen after a while (a hidden tab, a covered desktop): check the switches again.
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) hiddenAt = Date.now();
    else if (Date.now() - hiddenAt > 30000) checkAll();
  });
  runAtStart();
  if (typeof umbra.onNotificationAction === "function") umbra.onNotificationAction(onToastButton);
  let switchOpt = String(opts().switches || "");
  umbra.onSettings(() => {
    render(); setupAuto(); setupChecks();
    // A switch just named in the options: check it now instead of after the first interval.
    if (String(opts().switches || "") !== switchOpt) { switchOpt = String(opts().switches || ""); checkAll(); }
  });
  // A script added, edited or deleted in Settings, or one that keeps running started or stopped, shows up at once.
  if (umbra.onCommandsChange) umbra.onCommandsChange(async () => {
    await loadCommands();
    pruneOrg();
    if (!commands.some((c) => c.id === selected && !isCheck(c))) { selected = commands.find((c) => !isCheck(c))?.id ?? null; saveUi(); }
    if (live && !running.has(live.id) && !services.get(live.id)?.running) live = null;
    render(); setupAuto(); setupChecks();
  });
  umbra.store.onChange(async () => { await loadState(); render(); });
})();
