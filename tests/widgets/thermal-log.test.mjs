import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const L = require("../../widgets/thermal-log/log.js");
const manifest = require("../../widgets/thermal-log/widget.json");

const { MIN, HOUR, DAY } = L;
const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const row = (t, avg, { peak = avg + 5, cpu = 20, watts = 15, hot = 0, heavy = 0, n = 1 } = {}) => [t, avg, peak, cpu, watts, 10, 60, 0, hot, heavy, n];
const fill = (log, from, minutes, make) => { for (let i = 0; i < minutes; i++) L.addMinute(log, make(from + i * MIN, i)); };

test("reads the sensor lines, skips old and broken ones, and turns missing counters into null", () => {
  const text = "T|1000|3432|100|62|3192|51178\r\nnoise\r\nT|1005|3452|80|99|2000|\r\nT|1010|0||||\r\nT|1015|34";
  const s = L.parse(text);
  assert.equal(s.length, 3);
  assert.deepEqual(s[0], { at: 1000000, temp: 70.1, limited: false, cpu: 62, mhz: 3192, watts: 51.2 });
  assert.equal(s[1].limited, true);
  assert.equal(s[1].watts, null);
  assert.deepEqual(s[2], { at: 1010000, temp: null, limited: false, cpu: null, mhz: null, watts: null });
  assert.equal(L.parse(text, 1005000).length, 1);
  assert.deepEqual(L.parse(undefined), []);
});

test("a minute keeps its average, its peak and whether it was hot, heavy or throttled", () => {
  const s = (temp, cpu, limited = false) => ({ temp, cpu, limited, watts: 40, mhz: 3000 });
  assert.deepEqual(L.minuteRow(MIN, [s(80, 40), s(92, 80, true)], [{ gpu: 10, ram: 50 }, { gpu: null, ram: 60 }], 85), [MIN, 86, 92, 60, 40, 10, 55, 1, 1, 1, 1]);
  assert.deepEqual(L.minuteRow(MIN, [{ temp: null, cpu: null, watts: null, limited: false }], [], 85), [MIN, null, null, null, null, null, null, 0, 0, 0, 1]);
});

test("hours and days are weighted by recorded minutes and keep the highest peak", () => {
  const log = L.emptyLog(), t = at(2026, 12, 1, 10, 50);
  fill(log, t, 10, (x) => row(x, 60));
  fill(log, t + 10 * MIN, 30, (x, i) => row(x, 80, { peak: i === 3 ? 99 : 85, heavy: 1 }));
  assert.equal(log.hours.length, 2);
  assert.equal(log.days.length, 1);
  const day = log.days[0];
  assert.equal(day[L.AVG], 75);
  assert.equal(day[L.PEAK], 99);
  assert.equal(day[L.HEAVYMIN], 30);
  assert.equal(day[L.N], 40);
  assert.equal(day[L.T], at(2026, 12, 1));
});

test("old minutes go, but their hours and days stay complete", () => {
  const log = L.emptyLog(), t = at(2026, 12, 1);
  fill(log, t, 3 * 24 * 60, (x) => row(x, 60));
  assert.ok(log.minutes.length <= 26 * 60 + 1);
  assert.equal(log.hours.length, 72);
  assert.ok(log.hours.every((r) => r[L.N] === 60));
  assert.ok(log.days.every((r) => r[L.N] === 24 * 60));
});

test("a minute that is already in, or before the last one, is not added twice", () => {
  const log = L.emptyLog();
  assert.equal(L.addMinute(log, row(10 * MIN, 60)), true);
  assert.equal(L.addMinute(log, row(10 * MIN, 60)), false);
  assert.equal(L.addMinute(log, row(5 * MIN, 60)), false);
  assert.equal(log.segments[0].bins.w1[0], 1);
});

test("three full years fit far below the 1 MB of umbra.store", () => {
  const log = L.emptyLog(), t = at(2026, 1, 1, 0, 0), r = (x) => [x, 74.3, 88.4, 63, 41.7, 12, 88, 12, 60, 60, 1440];
  for (let i = 0; i < 26 * 60; i++) log.minutes.push(r(t + i * MIN));
  for (let i = 0; i < 92 * 24; i++) log.hours.push(r(t + i * HOUR));
  for (let i = 0; i < 3 * 366; i++) log.days.push(r(t + i * DAY));
  assert.ok(JSON.stringify(log).length < 400_000);
});

test("a change is judged at the same power, not by the overall average", () => {
  const log = L.emptyLog();
  let t = at(2026, 12, 1);
  // Before: mostly light work. After: mostly heavy work, but 6 degrees cooler at each power level.
  fill(log, t, 200, (x) => row(x, 55, { watts: 15 })); t += 200 * MIN;
  fill(log, t, 60, (x) => row(x, 85, { watts: 45 })); t += 60 * MIN;
  L.mark(log, "New thermal pads", t);
  assert.equal(L.compare(log.segments[0], log.segments[1]), null);
  fill(log, t, 40, (x) => row(x, 49, { watts: 15 })); t += 40 * MIN;
  fill(log, t, 200, (x) => row(x, 79, { watts: 45 }));
  assert.deepEqual(L.compare(log.segments[0], log.segments[1]), { degrees: -6, minutes: 100, by: "power" });
});

test("power levels only one side has seen are left out, and without a power meter CPU load is used", () => {
  const a = { bins: { w1: [100, 5000], w8: [100, 9500] } }, b = { bins: { w1: [100, 5200] } };
  assert.equal(L.compare(a, b).degrees, 2);
  assert.equal(L.compare({ bins: { w1: [100, 5000] } }, { bins: { w5: [100, 7000] } }), null);
  const log = L.emptyLog();
  L.addMinute(log, row(MIN, 60, { watts: null, cpu: 100 }));
  assert.deepEqual(log.segments[0].bins, { c9: [1, 60] });
  assert.equal(L.compare({ bins: { c9: [50, 4000] } }, { bins: { c9: [50, 3900] } }).by, "load");
});

test("removing a mark joins its minutes to the period before", () => {
  const log = L.emptyLog();
  L.addMinute(log, row(MIN, 60));
  L.mark(log, "Stand", 2 * MIN);
  L.addMinute(log, row(3 * MIN, 50));
  L.addMinute(log, row(4 * MIN, 70, { watts: 45 }));
  L.unmark(log, 0); // the first period is not a mark
  assert.equal(log.segments.length, 2);
  L.unmark(log, 1);
  assert.equal(log.segments.length, 1);
  assert.deepEqual(log.segments[0].bins, { w1: [2, 110], w4: [1, 70] });
});

test("ranges read the right resolution and stay small enough to draw", () => {
  const log = L.emptyLog(), t = at(2026, 12, 1);
  fill(log, t, 2 * 24 * 60, (x) => row(x, 60));
  const now = t + 2 * DAY;
  assert.ok(Math.abs(L.view(log, "1h", now).rows.length - 60) <= 1);
  assert.ok(Math.abs(L.view(log, "24h", now).rows.length - 144) <= 2);
  assert.equal(L.view(log, "7d", now).rows.length, 48);
  assert.ok(L.view(log, "30d", now).rows.length <= 10);
  assert.equal(L.view(log, "1y", now).rows.length, 2);
  assert.equal(L.summary([]), null);
});

test("a streak survives a short pause and ends after a long one", () => {
  const m = [];
  for (let i = 0; i < 60; i++) m.push(row(i * MIN, 90, { hot: i >= 20 && i < 23 ? 0 : 1 }));
  assert.equal(L.streak(m, L.HOT, 60 * MIN), 60);
  assert.equal(L.streak(m, L.HOT, 75 * MIN), 0);
  for (let i = 0; i < 60; i++) m[i][L.HOT] = i >= 20 && i < 40 ? 0 : 1;
  assert.equal(L.streak(m, L.HOT, 60 * MIN), 20);
  assert.equal(L.streak([], L.HOT, 0), 0);
});

test("damaged saved data is dropped, good data survives a round trip", () => {
  for (const bad of [null, 5, "x", { minutes: "no", segments: [] }, { hours: [[1, 2]], segments: [null] }]) {
    const log = L.restore(bad);
    assert.equal(log.minutes.length + log.hours.length, 0);
    assert.equal(log.segments.length, 1);
    assert.equal(L.addMinute(log, row(MIN, 60)), true);
  }
  const log = L.emptyLog();
  fill(log, at(2026, 12, 1), 90, (x) => row(x, 60));
  L.mark(log, "Pads", at(2026, 12, 2));
  assert.deepEqual(L.restore(JSON.parse(JSON.stringify(log))), log);
});

test("CSV has a header and one line per row, with blanks for what was not measured", () => {
  const lines = L.csv([row(at(2026, 12, 1, 9, 5), 60, { watts: null })]).split("\r\n");
  assert.equal(lines.length, 2);
  assert.equal(lines[1], "2026-12-01 09:05,60,65,20,,10,60,0,0,0,1");
  assert.equal(lines[0].split(",").length, lines[1].split(",").length);
});

test("the one command only reads: queries and output, nothing written, started or fetched", () => {
  const [c, ...more] = manifest.permissions.commands;
  assert.equal(more.length, 0);
  assert.equal(c.params, undefined);
  const script = c.run.slice(4).join(" ");
  assert.doesNotMatch(script, /Set-|Remove-|Out-File|Start-|Invoke-|iex|Net\.|http|>\s*[^\s=]/i);
  assert.ok(c.timeoutSeconds > 100);
});
