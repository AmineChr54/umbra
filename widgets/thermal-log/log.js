// Thermal Log's recording and arithmetic, without any DOM, so tests/widgets/thermal-log.test.mjs can run it in Node.
(() => {
  const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR;
  // How many rows of each resolution are kept: 26 hours, 3 months and 3 years. Counted, not dated, so a wrong clock can't
  // make the whole history look old. All three together stay far below umbra.store's 1 MB.
  const KEEP = { minutes: 26 * 60, hours: 92 * 24, days: 3 * 366 };
  const HEAVY = 50; // percent CPU from which a minute counts as heavy load
  const round = (v, d = 1) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
  const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

  /**
   * The lines the read-sensors command prints: T|unix seconds|temperature in tenths of a kelvin|passive limit %|CPU %|MHz|milliwatts.
   * A counter this PC lacks is an empty field and reads as null. Only lines newer than `after` (ms) are returned.
   */
  function parse(text, after = 0) {
    const out = [];
    for (const line of String(text || "").split(/\r?\n/)) {
      const f = line.trim().split("|");
      if (f.length !== 7 || f[0] !== "T") continue;
      const num = (i) => (f[i] === "" || !Number.isFinite(Number(f[i])) ? null : Number(f[i]));
      const at = num(1) * SEC;
      if (!at || at <= after) continue;
      const c = num(2) == null ? null : num(2) / 10 - 273.15;
      const mw = num(6);
      out.push({
        at,
        temp: c != null && c > 1 && c < 130 ? round(c) : null, // 0 K and the like: a zone that reports nothing
        limited: num(3) != null && num(3) < 100,
        cpu: num(4) == null ? null : Math.max(0, Math.min(100, num(4))),
        mhz: num(5) || null,
        watts: mw ? round(mw / 1000) : null,
      });
    }
    return out;
  }

  // A row is one minute, hour or day: [start, avg °C, peak °C, CPU %, W, GPU %, RAM %, throttled min, hot min, heavy min, minutes recorded]
  const T = 0, AVG = 1, PEAK = 2, CPU = 3, WATTS = 4, GPU = 5, RAM = 6, LIMITED = 7, HOT = 8, HEAVYMIN = 9, N = 10;

  /** One minute's samples as a row. `sys` holds the GPU and RAM readings taken meanwhile. */
  function minuteRow(start, samples, sys, hotAt) {
    const of = (k) => samples.map((s) => s[k]).filter((v) => v != null);
    const temps = of("temp"), avg = mean(temps), cpu = mean(of("cpu"));
    return [start, round(avg), temps.length ? Math.max(...temps) : null, round(cpu, 0), round(mean(of("watts"))),
      round(mean(sys.map((s) => s.gpu).filter((v) => v != null)), 0), round(mean(sys.map((s) => s.ram).filter((v) => v != null)), 0),
      samples.some((s) => s.limited) ? 1 : 0, avg != null && avg >= hotAt ? 1 : 0, cpu != null && cpu >= HEAVY ? 1 : 0, 1];
  }

  /** Many rows as one: averages weighted by the minutes behind them, the highest peak, and summed minutes. */
  function combine(start, rows) {
    const weighted = (i) => {
      let sum = 0, n = 0;
      for (const r of rows) if (r[i] != null) { sum += r[i] * r[N]; n += r[N]; }
      return n ? sum / n : null;
    };
    const total = (i) => rows.reduce((a, r) => a + (r[i] || 0), 0);
    const peaks = rows.map((r) => r[PEAK]).filter((v) => v != null);
    return [start, round(weighted(AVG)), peaks.length ? Math.max(...peaks) : null, round(weighted(CPU), 0), round(weighted(WATTS)),
      round(weighted(GPU), 0), round(weighted(RAM), 0), total(LIMITED), total(HOT), total(HEAVYMIN), total(N)];
  }

  const hourOf = (t) => new Date(t).setMinutes(0, 0, 0);
  const dayOf = (t) => new Date(t).setHours(0, 0, 0, 0);

  /** Puts `row` in its place by time. A row that is already there for that time is replaced. */
  function put(rows, row) {
    let i = rows.length;
    while (i > 0 && rows[i - 1][T] >= row[T]) i--;
    rows.splice(i, rows[i]?.[T] === row[T] ? 1 : 0, row);
  }

  /** Works out the period of `coarse` that holds `t` again from `fine`, unless part of its minutes are gone and the old row knows more. */
  function rollup(coarse, fine, startOf, t) {
    const start = startOf(t), rows = fine.filter((r) => startOf(r[T]) === start);
    if (!rows.length) return;
    const row = combine(start, rows), old = coarse.find((r) => r[T] === start);
    if (!old || row[N] >= old[N]) put(coarse, row);
  }

  const emptyLog = () => ({ minutes: [], hours: [], days: [], segments: [{ from: 0, label: "", bins: {} }] });

  /**
   * Adds a finished minute: to the three resolutions and to the current segment's temperature-by-power table.
   * Rows with a later time are no obstacle: they come from a clock that was ahead and has been corrected since.
   */
  function addMinute(log, row) {
    put(log.minutes, row);
    rollup(log.hours, log.minutes, hourOf, row[T]);
    rollup(log.days, log.hours, dayOf, row[T]);
    for (const k of Object.keys(KEEP))
      while (log[k].length > KEEP[k]) { // the end that is further from now goes: normally the oldest, else leftovers of a clock that was ahead
        const rows = log[k];
        if (row[T] - rows[0][T] >= rows[rows.length - 1][T] - row[T]) rows.shift(); else rows.pop();
      }
    const key = binOf(row);
    if (key) {
      const bins = log.segments[log.segments.length - 1].bins;
      const b = bins[key] || [0, 0];
      bins[key] = [b[0] + 1, round(b[1] + row[AVG])];
    }
  }

  // ---------- before and after a change ----------
  // A cooler graph can simply mean an easier week. So every minute goes into a bin by how much power the chip drew (10 W steps,
  // or 10 % CPU steps without a power meter), and two periods are compared bin by bin: same work, how many degrees?

  function binOf(row) {
    if (row[AVG] == null) return null;
    if (row[WATTS] != null) return `w${Math.min(30, Math.floor(row[WATTS] / 10))}`;
    return row[CPU] != null ? `c${Math.min(9, Math.floor(row[CPU] / 10))}` : null;
  }

  function mark(log, label, at) { log.segments.push({ from: at, label, bins: {} }); }

  /** Removing a mark joins its period to the one before, so no recorded minute is lost. */
  function unmark(log, index) {
    if (index < 1 || index >= log.segments.length) return;
    const [gone] = log.segments.splice(index, 1), into = log.segments[index - 1].bins;
    for (const [k, [n, sum]] of Object.entries(gone.bins)) into[k] = [(into[k]?.[0] || 0) + n, round((into[k]?.[1] || 0) + sum)];
  }

  const MIN_BIN = 5, MIN_SHARED = 30;
  /** Degrees between two periods at the same power (negative: `now` is cooler), or null until they share 30 minutes of similar load. */
  function compare(before, now) {
    let sum = 0, weight = 0, power = false;
    for (const [k, [n, total]] of Object.entries(now.bins)) {
      const b = before.bins[k];
      if (!b || b[0] < MIN_BIN || n < MIN_BIN) continue;
      const w = Math.min(b[0], n);
      sum += w * (total / n - b[1] / b[0]);
      weight += w;
      if (k[0] === "w") power = true;
    }
    return weight >= MIN_SHARED ? { degrees: round(sum / weight), minutes: weight, by: power ? "power" : "load" } : null;
  }

  // ---------- reading the log ----------

  const RANGES = {
    "1h": { span: HOUR, step: MIN, from: "minutes" },
    "24h": { span: DAY, step: 10 * MIN, from: "minutes" },
    "7d": { span: 7 * DAY, step: HOUR, from: "hours" },
    "30d": { span: 30 * DAY, step: 6 * HOUR, from: "hours" },
    "1y": { span: 365 * DAY, step: DAY, from: "days" },
  };

  /** The rows of a range, thinned to what a small graph can show. */
  function view(log, range, now) {
    const { span, step, from } = RANGES[range], start = now - span;
    const rows = log[from].filter((r) => r[T] >= start - step && r[T] <= now);
    if (from === "days" || range === "1h" || range === "7d") return { rows, start, end: now, step };
    const groups = new Map();
    for (const r of rows) {
      const k = Math.floor(r[T] / step) * step;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    return { rows: [...groups].map(([k, g]) => combine(k, g)), start, end: now, step };
  }

  const summary = (rows) => (rows.length ? combine(rows[0][T], rows) : null);

  /** Minutes the newest unbroken stretch of `column` (HOT or HEAVYMIN) has lasted. Pauses of up to 5 minutes don't end it. */
  function streak(minutes, column, now) {
    const GRACE = 5 * MIN;
    let end = null, start = null;
    for (let i = minutes.length - 1; i >= 0; i--) {
      const r = minutes[i];
      if (r[T] > now) continue;
      if ((start ?? now) - r[T] > GRACE + MIN) break;
      if (r[column]) { end ??= r[T] + MIN; start = r[T]; }
    }
    return start == null ? 0 : Math.round((end - start) / MIN);
  }

  /** The end of the newest minute that isn't in the future, so output from before it isn't counted again. */
  function lastEnd(log, now) {
    for (let i = log.minutes.length - 1; i >= 0; i--) if (log.minutes[i][T] <= now) return log.minutes[i][T] + MIN - 1;
    return 0;
  }

  /** What was saved, checked: a damaged or foreign value must not stop the widget from recording. */
  function restore(saved) {
    const log = emptyLog();
    const okRow = (r) => Array.isArray(r) && r.length === 11 && Number.isFinite(r[T]) && r.every((v) => v === null || Number.isFinite(v));
    for (const k of ["minutes", "hours", "days"]) if (Array.isArray(saved?.[k])) log[k] = saved[k].filter(okRow).sort((a, b) => a[T] - b[T]);
    if (Array.isArray(saved?.segments) && saved.segments.length)
      log.segments = saved.segments.map((s) => ({
        from: Number(s?.from) || 0, label: String(s?.label ?? "").slice(0, 60),
        bins: Object.fromEntries(Object.entries(s?.bins || {}).filter(([k, b]) => /^[wc]\d{1,2}$/.test(k) && Array.isArray(b) && b.length === 2 && b.every(Number.isFinite))),
      }));
    return log;
  }

  /** The rows as CSV for Excel and friends. Times are local, numbers use a point. */
  function csv(rows) {
    const p = (n) => String(n).padStart(2, "0");
    const when = (t) => { const d = new Date(t); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
    return ["time,avg_c,peak_c,cpu_percent,power_w,gpu_percent,ram_percent,throttled_min,hot_min,heavy_min,recorded_min",
      ...rows.map((r) => [when(r[T]), ...r.slice(1).map((v) => v ?? "")].join(","))].join("\r\n");
  }

  const api = { SEC, MIN, HOUR, DAY, KEEP, RANGES, T, AVG, PEAK, CPU, WATTS, GPU, RAM, LIMITED, HOT, HEAVYMIN, N,
    parse, minuteRow, combine, rollup, emptyLog, addMinute, mark, unmark, compare, view, summary, streak, lastEnd, restore, csv, hourOf, dayOf };
  if (typeof module !== "undefined") module.exports = api; else window.ThermalLog = api;
})();
