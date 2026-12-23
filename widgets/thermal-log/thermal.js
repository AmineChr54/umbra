// Thermal Log: records the sensors through one approved, read-only command and draws the log. The arithmetic is in log.js.
const L = window.ThermalLog;
const $ = (id) => document.getElementById(id);
const COMMAND = "read-sensors";

let log = L.emptyLog();
let ui = { range: "24h", metric: "watts" };
let live = null;           // newest sensor sample
let machine = null;        // newest umbra.system()
let lastAt = 0;            // time of the newest sample taken in, so output read twice counts once
let bucket = { start: 0, samples: [], sys: [] };
let state = "starting";    // starting | ask | on | error
let problem = "";
let dirty = false, savedAt = Date.now();
let hover = null;          // index into the shown rows
let shown = { rows: [], start: 0, end: 0, step: L.MIN };
const warned = { hot: false, heavy: false };

const opt = (k, fallback) => { const v = Number(umbra.options[k]); return Number.isFinite(v) ? v : fallback; };
const hotAt = () => opt("hotAt", 85);
const whole = (v) => (v == null ? "--" : String(Math.round(v)));
const span = (min) => (min < 60 ? `${min} min` : min >= 600 ? `${Math.round(min / 60)} h` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`);
const time = (t) => new Date(t).toLocaleTimeString(umbra.locale, { hour: "2-digit", minute: "2-digit", hour12: umbra.hour12 });
const date = (t, o = { day: "numeric", month: "short" }) => new Date(t).toLocaleDateString(umbra.locale, o);

// ---------- recording ----------

function take(samples) {
  // A clock that was ahead and got corrected leaves a newest time, and printed lines, from the future: forget the one, skip the others.
  const latest = Date.now() + 10 * L.SEC;
  if (lastAt > latest) lastAt = L.lastEnd(log, Date.now());
  samples = samples.filter((s) => s.at <= latest);
  for (const s of samples) {
    if (s.at <= lastAt) continue;
    lastAt = s.at;
    live = s;
    const start = Math.floor(s.at / L.MIN) * L.MIN;
    if (start !== bucket.start) closeMinute(start);
    bucket.samples.push(s);
  }
  if (samples.length) { state = "on"; problem = ""; }
}

const load = (m) => ({ gpu: m.gpu?.percent ?? null, ram: m.memory?.percent ?? null });

function closeMinute(next) {
  // Behind another tab the page looks at GPU and RAM only once a minute, so a minute without its own look uses the newest one.
  if (!bucket.sys.length && machine) bucket.sys.push(load(machine));
  if (bucket.samples.length) {
    L.addMinute(log, L.minuteRow(bucket.start, bucket.samples, bucket.sys, hotAt()));
    dirty = true;
    warn();
    if (Date.now() - savedAt > 5 * L.MIN) save();
  }
  bucket = { start: next, samples: [], sys: [] };
}

/** The log is written every 5 minutes, when the widget is hidden and after a change, not every minute: it is one JSON file. */
async function save() {
  if (!dirty) return;
  dirty = false; savedAt = Date.now();
  try { await umbra.store.set("log", log); } catch (err) { dirty = true; console.error("Thermal Log: saving failed", err); }
}

/** One run reads for about 100 seconds, then the next starts. No timer in between, so it also goes on behind another tab or a locked screen. */
let recording = false;
async function record() {
  if (recording) return;
  recording = true;
  let wait = 0;
  while (!wait) {
    const began = Date.now();
    try {
      const run = umbra.run(COMMAND);
      if (state !== "on") setTimeout(pull, 2500);
      const r = await run;
      take(L.parse(r.stdout, lastAt));
      umbra.keepAlive(true);
      if (Date.now() - began < 20 * L.SEC) { // ended at once: don't spin
        wait = 30 * L.SEC;
        if (!live) { state = "error"; problem = "Windows did not answer. Trying again."; }
      }
    } catch (err) {
      const why = String(err?.message || err);
      wait = 60 * L.SEC;
      if (/already running|too many/i.test(why)) wait = 10 * L.SEC;
      else if (/approv|not allowed/i.test(why)) { state = "ask"; umbra.keepAlive(false); }
      else { state = "error"; problem = why; }
    }
    render();
  }
  recording = false;
  clearTimeout(record.timer);
  record.timer = setTimeout(record, wait);
}

/** What the current run printed so far, for the live number. */
async function pull() {
  try {
    const o = await umbra.commandOutput(COMMAND);
    if (o?.running) { take(L.parse(o.text, lastAt)); umbra.keepAlive(true); }
  } catch { /* nothing is running */ }
  render();
}

async function tick() {
  try {
    machine = await umbra.system();
    bucket.sys.push(load(machine));
  } catch (err) { console.error("Thermal Log: system read failed", err); }
  await pull();
}

async function warn() {
  const now = Date.now();
  const check = async (key, limit, minutes, title, body) => {
    if (!limit || minutes < limit) { if (!minutes) warned[key] = false; return; }
    if (warned[key]) return;
    warned[key] = true;
    try { await umbra.notify({ title, body, tag: `thermal-${key}` }); } catch { /* the user has notifications off for this widget */ }
  };
  const hot = L.streak(log.minutes, L.HOT, now), heavy = L.streak(log.minutes, L.HEAVYMIN, now);
  await check("hot", opt("hotMinutes", 20), hot, `Hot for ${span(hot)}`, `Your PC has been at ${hotAt()} °C or more. Give it a break or check the vents.`);
  await check("heavy", opt("heavyHours", 4) * 60, heavy, `Heavy load for ${span(heavy)}`, live?.temp == null ? "Time for a break?" : `It's at ${whole(live.temp)} °C now.`);
}

// ---------- drawing ----------

function render() {
  if (document.hidden) return;
  $("title").textContent = String(umbra.options.title || "Thermal Log");
  renderNow();
  renderLog();
  renderMarks();
}

function renderNow() {
  const fresh = live && Date.now() - live.at < 3 * L.MIN;
  const c = fresh ? live.temp : null;
  $("temp").textContent = whole(c);
  let word, level = "none", detail = "";
  if (state === "ask") { word = "Not recording yet"; detail = "The temperature needs your permission."; }
  else if (state === "error" && !fresh) { word = "No reading"; detail = problem; }
  else if (!fresh) { word = "Starting"; detail = "Waiting for the first reading."; }
  else if (c == null) { word = "No sensor found"; detail = "Windows reports no temperature on this PC. Load and power are still recorded."; }
  else {
    const hot = hotAt();
    [word, level] = c >= hot + 10 ? ["Too hot", "hot"] : c >= hot ? ["Hot", "hot"] : c >= hot - 10 ? ["Warm", "warm"] : c >= 60 ? ["Normal", "ok"] : ["Cool", "ok"];
    const hotFor = L.streak(log.minutes, L.HOT, Date.now()), heavyFor = L.streak(log.minutes, L.HEAVYMIN, Date.now());
    detail = hotFor ? `Hot for ${span(hotFor)}` : heavyFor ? `Heavy load for ${span(heavyFor)}` : "No heavy load right now";
  }
  $("word").dataset.level = level;
  $("word").lastElementChild.textContent = word;
  $("detail").textContent = detail;
  $("ask").hidden = state !== "ask";

  const tile = (id, v, unit) => {
    $(id).textContent = whole(v);
    if (v != null) { const u = document.createElement("small"); u.textContent = unit; $(id).append(u); }
  };
  tile("t-cpu", machine?.cpu?.percent ?? (fresh ? live.cpu : null), "%");
  tile("t-gpu", machine?.gpu?.percent, "%");
  tile("t-ram", machine?.memory?.percent, "%");
  tile("t-watts", fresh ? live.watts : null, "W");
  $("t-mhz").textContent = fresh && live.mhz ? `${umbra.fmt(live.mhz / 1000, 1)} GHz` : "";
  $("t-limit").textContent = fresh && live.limited ? "Throttled" : "";
  $("t-limit").className = "sub bad";
}

const METRICS = { watts: [L.WATTS, "W"], cpu: [L.CPU, "%"], gpu: [L.GPU, "%"], ram: [L.RAM, "%"] };

function renderLog() {
  shown = L.view(log, ui.range, Date.now());
  for (const b of $("ranges").children) b.setAttribute("aria-pressed", b.dataset.range === ui.range);
  for (const b of $("metrics").children) b.setAttribute("aria-pressed", b.dataset.metric === ui.metric);
  const { rows } = shown, s = L.summary(rows);
  $("nodata").hidden = rows.length > 0;
  $("nodata").textContent = state === "ask" ? "Your graphs start here once recording is on." : log.minutes.length || log.hours.length ? "Nothing recorded in this time." : "The first point appears after a minute.";
  $("s-avg").textContent = s?.[L.AVG] == null ? "--" : `${whole(s[L.AVG])}°`;
  $("s-peak").textContent = s?.[L.PEAK] == null ? "--" : `${whole(s[L.PEAK])}°`;
  $("s-heavy").textContent = s ? span(s[L.HEAVYMIN]) : "--";
  $("s-hot").textContent = s ? span(s[L.HOT]) : "--";
  $("s-hot-l").textContent = `Over ${hotAt()}°`;
  $("copy").hidden = rows.length === 0;
  draw();
}

function draw() {
  const { rows } = shown, [col, unit] = METRICS[ui.metric];
  if (hover != null && hover >= rows.length) hover = null;
  const temps = rows.flatMap((r) => [r[L.AVG], r[L.PEAK]]).filter((v) => v != null);
  const lo = Math.min(30, ...temps.map((v) => Math.floor(v / 10) * 10)), hi = Math.max(100, ...temps);
  plot($("plot-temp"), { value: L.AVG, top: L.PEAK, lo, hi, ticks: [40, 60, 80, 100].filter((t) => t >= lo), limit: hotAt(), axis: false });
  const max = unit === "%" ? 100 : nice(Math.max(10, ...rows.map((r) => r[col] || 0)));
  plot($("plot-metric"), { value: col, lo: 0, hi: max, ticks: [0, max / 2, max], axis: true });
  $("plot-metric").classList.add("second");

  const r = hover != null ? rows[hover] : null;
  const when = r && (shown.step >= L.DAY ? date(r[L.T], { weekday: "short", day: "numeric", month: "short" })
    : ui.range === "7d" || ui.range === "30d" ? `${date(r[L.T], { weekday: "short", day: "numeric", month: "short" })} ${time(r[L.T])}` : time(r[L.T]));
  $("read-temp").textContent = r ? `${when} · ${whole(r[L.AVG])}° avg, ${whole(r[L.PEAK])}° peak` : rows.length ? "Line: average. Shade: up to peak" : "";
  $("read-metric").textContent = r ? (r[col] == null ? "Not measured" : `${whole(r[col])} ${unit}`) : unit === "W" ? "Watts" : "Percent";
}

const nice = (v) => { const p = 10 ** Math.floor(Math.log10(v)); return [1, 2, 4, 6, 8, 10].map((m) => m * p).find((m) => m >= v); };
const f = (n) => n.toFixed(1);

/** One chart as SVG. Every string in it is a number or a formatted date, never text from outside. */
function plot(box, { value, top, lo, hi, ticks, limit, axis }) {
  const w = box.clientWidth, h = box.clientHeight;
  if (w < 40 || h < 20) return;
  const left = 26, bottom = axis ? 16 : 3, y0 = h - bottom, x1 = w - 4;
  const { rows, start, end, step } = shown;
  // A row stands for the time after its start, so it is drawn at its middle.
  const x = (t) => Math.max(left, Math.min(x1, left + ((t - start) / (end - start)) * (x1 - left)));
  const xr = (r) => x(r[L.T] + step / 2), y = (v) => y0 - ((v - lo) / (hi - lo)) * (y0 - 5);
  let s = "";
  for (const t of ticks) s += `<line class="grid" x1="${left}" x2="${x1}" y1="${f(y(t))}" y2="${f(y(t))}"/><text class="tick" x="${left - 6}" y="${f(y(t) + 4)}" text-anchor="end">${Math.round(t)}</text>`;

  // The PC was off where rows are missing: a gap, not a line across it.
  const runs = [];
  let prev = null;
  for (const r of rows) {
    if (r[value] == null) { prev = null; continue; }
    if (!prev || r[L.T] - prev[L.T] > step * 2.5) runs.push([]);
    runs[runs.length - 1].push(r);
    prev = r;
  }
  for (const run of runs) {
    const line = run.map((r) => `${f(xr(r))},${f(y(r[value]))}`);
    if (run.length === 1) { s += `<circle class="dot" cx="${f(xr(run[0]))}" cy="${f(y(run[0][value]))}" r="2"/>`; continue; }
    const back = [...run].reverse().map((r) => `${f(xr(r))},${f(top == null ? y0 : y(r[top] ?? r[value]))}`);
    s += `<path class="band" d="M${line.join("L")}L${back.join("L")}Z"/><path class="line" d="M${line.join("L")}"/>`;
  }
  if (limit != null && limit <= hi) s += `<line class="limit" x1="${left}" x2="${x1}" y1="${f(y(limit))}" y2="${f(y(limit))}"/>`;
  for (const m of log.segments.slice(1)) if (m.from >= start && m.from <= end) s += `<line class="mark" x1="${f(x(m.from))}" x2="${f(x(m.from))}" y1="0" y2="${f(y0)}"/>`;
  if (hover != null && rows[hover]) {
    const r = rows[hover];
    s += `<line class="cross" x1="${f(xr(r))}" x2="${f(xr(r))}" y1="0" y2="${f(y0)}"/>`;
    if (r[value] != null) s += `<circle class="dot" cx="${f(xr(r))}" cy="${f(y(r[value]))}" r="4" stroke="var(--bg)" stroke-width="2"/>`;
  }
  if (axis) {
    const label = (t) => (end - start > 40 * L.DAY ? date(t, { month: "short", year: "2-digit" }) : end - start > L.DAY ? date(t) : time(t));
    s += `<text class="tick" x="${left}" y="${h - 1}">${label(start)}</text><text class="tick" x="${f((left + x1) / 2)}" y="${h - 1}" text-anchor="middle">${label((start + end) / 2)}</text><text class="tick" x="${x1}" y="${h - 1}" text-anchor="end">Now</text>`;
  }
  box.innerHTML = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${top == null ? "Load" : "Temperature"} over time">${s}</svg>`;
}

function renderMarks() {
  const list = $("marks"), items = [];
  for (let i = log.segments.length - 1; i > 0; i--) {
    const seg = log.segments[i], li = document.createElement("li");
    const name = document.createElement("b"), day = document.createElement("span"), result = document.createElement("p"), del = document.createElement("button");
    name.textContent = seg.label; name.title = seg.label;
    day.textContent = date(seg.from); name.append(day);
    const c = L.compare(log.segments[i - 1], seg);
    if (!c) result.textContent = "Comparing needs 30 minutes of similar work before and after.";
    else if (Math.abs(c.degrees) < 1) result.textContent = `No real difference at the same ${c.by}`;
    else {
      result.className = c.degrees < 0 ? "better" : "worse";
      result.textContent = `${umbra.fmt(Math.abs(c.degrees), 1)}° ${c.degrees < 0 ? "cooler" : "warmer"} at the same ${c.by}`;
    }
    const sure = renderMarks.sure === seg.from;
    del.textContent = sure ? "Remove?" : "Remove";
    del.dataset.noDrag = "";
    del.onclick = () => {
      if (!sure) { renderMarks.sure = seg.from; renderMarks(); return; }
      renderMarks.sure = null;
      L.unmark(log, i); dirty = true; save(); render();
    };
    if (sure) del.style.color = "var(--down)";
    li.append(name, del, result);
    items.push(li);
  }
  if (!items.length) {
    const li = document.createElement("li");
    li.className = "none";
    li.textContent = "New thermal pads, a stand, another fan mode? Mark it here and see if the same work runs cooler.";
    items.push(li);
  }
  list.replaceChildren(...items);
}

// ---------- input ----------

$("allow").onclick = () => {
  // The click is what lets Umbra show its own prompt; the result arrives through record().
  clearTimeout(record.timer);
  $("ask-text").textContent = "Answer the prompt from Umbra. You can also approve it in Settings > My widgets.";
  record();
};
$("ranges").onclick = (e) => { const r = e.target.dataset.range; if (r) { ui.range = r; hover = null; umbra.store.set("ui", ui).catch(() => {}); renderLog(); } };
$("metrics").onclick = (e) => { const m = e.target.dataset.metric; if (m) { ui.metric = m; umbra.store.set("ui", ui).catch(() => {}); renderLog(); } };
$("add").onclick = () => {
  const open = $("form").hidden;
  $("form").hidden = !open;
  $("add").textContent = open ? "Cancel" : "+ Mark a change";
  if (open) { umbra.requestFocus(); $("label").focus(); }
  draw();
};
$("form").onsubmit = (e) => {
  e.preventDefault();
  const label = $("label").value.trim();
  if (!label) return $("label").focus();
  L.mark(log, label, Date.now());
  $("label").value = "";
  $("form").hidden = true;
  $("add").textContent = "+ Mark a change";
  dirty = true; save(); render();
};
$("label").onkeydown = (e) => { if (e.key === "Escape") $("add").click(); };
$("copy").onclick = async () => {
  const text = L.csv(shown.rows);
  let ok = true;
  try { await navigator.clipboard.writeText(text); } catch {
    const box = document.createElement("textarea");
    box.value = text; document.body.append(box); box.select();
    ok = document.execCommand("copy"); box.remove();
  }
  $("copy").textContent = ok ? "Copied" : "Couldn't copy";
  setTimeout(() => { $("copy").textContent = "Copy data"; }, 1500);
};
$("charts").onpointermove = (e) => {
  const box = $("plot-temp").getBoundingClientRect(), { rows, start, end, step } = shown;
  if (!rows.length || !e.target.closest(".plot")) return;
  const t = start + ((e.clientX - box.left - 26) / (box.width - 30)) * (end - start);
  let best = 0;
  for (let i = 1; i < rows.length; i++) if (Math.abs(rows[i][L.T] + step / 2 - t) < Math.abs(rows[best][L.T] + step / 2 - t)) best = i;
  if (best !== hover) { hover = best; draw(); }
};
$("charts").onpointerleave = () => { hover = null; draw(); };

(async () => {
  await umbra.ready;
  umbra.setTabIcon("thermometer");
  const reload = async () => { log = L.restore(await umbra.store.get("log", null)); };
  await reload();
  ui = { ...ui, ...(await umbra.store.get("ui", {})) };
  if (!L.RANGES[ui.range]) ui.range = "24h";
  if (!METRICS[ui.metric]) ui.metric = "watts";
  lastAt = L.lastEnd(log, Date.now());

  record();
  await tick();
  requestAnimationFrame(() => umbra.rendered());
  let timer = null;
  const schedule = () => {
    clearInterval(timer);
    // Hidden or locked: the run itself keeps recording; only GPU and RAM need a look once a minute.
    timer = setInterval(tick, (document.hidden || umbra.settings.paused ? 60 : umbra.settings.energySaver ? 15 : 5) * L.SEC);
  };
  schedule();
  new ResizeObserver(() => draw()).observe($("charts"));
  umbra.onSettings(() => { schedule(); render(); });
  umbra.onTimeChanged(render);
  umbra.store.onChange(async (key) => { if (key === null || key === "log") { await reload(); dirty = false; render(); } });
  document.addEventListener("visibilitychange", () => { schedule(); if (document.hidden) save(); else tick(); });
  window.addEventListener("pagehide", save);
})();
