import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const O = createRequire(import.meta.url)("../../widgets/script-runner/organize.js");

const cmd = (id, title = id, description = "") => ({ id, title, description });
const ids = (sections) => sections.map((s) => [s.key, s.items.map((c) => c.id)]);
let n = 0;
const rand = () => ((n++ * 0.137) % 1);

test("normalize keeps valid data and drops the rest", () => {
  const org = O.normalize({
    groups: [{ id: "g1", name: "  Dev \n tools ", color: "blue" }, { id: "g1", name: "dup" }, { id: "bad id!", name: "x" }, { id: "g2", name: "" }, { id: "g3", name: "Ops", color: "pink" }],
    meta: { a: { color: "red", group: "g1", pinned: true, confirm: true, junk: 1 }, b: { color: "pink", group: "gone" }, c: "nope" },
    order: ["b", "a", "b", 3],
    collapsed: ["g1", "@pinned", "gone"],
  });
  assert.deepEqual(org.groups, [{ id: "g1", name: "Dev tools", color: "blue" }, { id: "g3", name: "Ops", color: "" }]);
  assert.deepEqual(org.meta, { a: { color: "red", group: "g1", pinned: true, confirm: true } });
  assert.deepEqual(org.order, ["b", "a"]);
  assert.deepEqual(org.collapsed, ["g1", "@pinned"]);
  assert.deepEqual(O.normalize(null), { meta: {}, groups: [], order: [], collapsed: [] });
  assert.deepEqual(O.normalize([1, 2]), { meta: {}, groups: [], order: [], collapsed: [] });
});

test("prune forgets deleted scripts only", () => {
  const org = O.normalize({ meta: { a: { color: "red" }, gone: { color: "blue" } }, order: ["gone", "a"] });
  const p = O.prune(org, ["a", "b"]);
  assert.deepEqual(p.meta, { a: { color: "red" } });
  assert.deepEqual(p.order, ["a"]);
});

test("an unorganised widget is one headless section in the host's order", () => {
  const s = O.layout(O.normalize({}), [cmd("a"), cmd("b"), cmd("c")]);
  assert.equal(s.length, 1);
  assert.equal(s[0].headless, true);
  assert.deepEqual(s[0].items.map((c) => c.id), ["a", "b", "c"]);
});

test("pinned on top, then groups in order, then the scripts in no group", () => {
  let org = O.normalize({});
  let r = O.addGroup(org, "Dev", rand); org = r.org; const dev = r.id;
  r = O.addGroup(org, "Ops", rand); org = r.org; const ops = r.id;
  org = O.setMeta(org, "a", { group: ops });
  org = O.setMeta(org, "b", { group: dev });
  org = O.setMeta(org, "c", { pinned: true, group: dev });
  const s = O.layout(org, [cmd("a"), cmd("b"), cmd("c"), cmd("d")]);
  assert.deepEqual(ids(s), [["@pinned", ["c"]], [dev, ["b"]], [ops, ["a"]], ["@none", ["d"]]]);
  assert.equal(s[1].title, "Dev");
  assert.equal(s[3].title, "No group");
  // The same name again reuses the group; an empty name is refused.
  assert.equal(O.addGroup(org, " dev ", rand).id, dev);
  assert.equal(O.addGroup(org, "   ", rand), null);
});

test("an empty 'No group' section stays as a drop target while groups exist", () => {
  let { org, id } = O.addGroup(O.normalize({}), "Dev", rand);
  org = O.setMeta(org, "a", { group: id });
  assert.deepEqual(ids(O.layout(org, [cmd("a")])), [[id, ["a"]], ["@none", []]]);
});

test("collapsed sections keep their count but draw no rows; a filter opens them", () => {
  let { org, id } = O.addGroup(O.normalize({}), "Backups", rand);
  org = O.setMeta(org, "a", { group: id });
  org = O.setMeta(org, "b", { group: id });
  org = O.setCollapsed(org, id, true);
  const [g] = O.layout(org, [cmd("a", "Photos"), cmd("b", "Mail"), cmd("c", "Ping")]);
  assert.equal(g.collapsed, true);
  assert.equal(g.count, 2);
  assert.deepEqual(g.items, []);
  const f = O.layout(org, [cmd("a", "Photos"), cmd("b", "Mail"), cmd("c", "Ping")], "photo");
  assert.deepEqual(ids(f), [[id, ["a"]]]);
  assert.equal(f[0].collapsed, false);
  // The group name matches too, and so does the description.
  assert.deepEqual(ids(O.layout(org, [cmd("a", "Photos"), cmd("b", "Mail"), cmd("c", "Ping")], "BACKUP")), [[id, ["a", "b"]]]);
  assert.deepEqual(ids(O.layout(O.normalize({}), [cmd("x", "X", "checks the VPN")], "vpn")), [["@none", ["x"]]]);
});

test("saved order wins; new scripts go at the end", () => {
  const org = O.normalize({ order: ["c", "gone", "a"] });
  assert.deepEqual(O.fullOrder(org, ["a", "b", "c"]), ["c", "a", "b"]);
  assert.deepEqual(O.layout(org, [cmd("a"), cmd("b"), cmd("c")])[0].items.map((c) => c.id), ["c", "a", "b"]);
});

test("a drop reorders the visible scripts in their slots and moves the dragged one to its section", () => {
  let { org, id: dev } = O.addGroup(O.normalize({}), "Dev", rand);
  org = O.setMeta(org, "a", { group: dev });
  org = O.setMeta(org, "b", { group: dev });
  org = O.setMeta(org, "h", { group: dev }); // hidden by the filter below, keeps its slot
  const all = ["a", "h", "b", "c", "d"];
  // c dragged from "no group" to the top of Dev.
  const next = O.applyDrop(org, all, [{ id: "c", section: dev }, { id: "a", section: dev }, { id: "b", section: dev }, { id: "d", section: "@none" }], "c");
  assert.equal(O.metaOf(next, "c").group, dev);
  assert.deepEqual(O.fullOrder(next, all), ["c", "h", "a", "b", "d"]);
  assert.deepEqual(ids(O.layout(next, all.map((x) => cmd(x)))), [[dev, ["c", "h", "a", "b"]], ["@none", ["d"]]]);
  // Into Pinned pins it; back out unpins it and drops the group.
  const pinned = O.applyDrop(next, all, [{ id: "c", section: "@pinned" }], "c");
  assert.equal(O.metaOf(pinned, "c").pinned, true);
  const out = O.applyDrop(pinned, all, [{ id: "c", section: "@none" }], "c");
  assert.deepEqual(O.metaOf(out, "c"), {});
});

test("Alt+arrows swap within a section", () => {
  const org = O.normalize({});
  const all = ["a", "b", "c"];
  const next = O.moveWithin(org, all, ["a", "c"], "c", -1);
  assert.deepEqual(O.fullOrder(next, all), ["c", "b", "a"]);
  assert.equal(O.moveWithin(org, all, ["a", "c"], "a", -1), org);
});

test("deleting a group keeps its scripts, in no group", () => {
  let { org, id } = O.addGroup(O.normalize({}), "Old", rand);
  org = O.setMeta(org, "a", { group: id, color: "red" });
  org = O.setMeta(org, "b", { group: id });
  org = O.setCollapsed(org, id, true);
  const d = O.deleteGroup(org, id);
  assert.deepEqual(d.groups, []);
  assert.deepEqual(d.meta, { a: { color: "red" } });
  assert.deepEqual(d.collapsed, []);
});

test("group rename, colour and move", () => {
  let org = O.normalize({});
  let r = O.addGroup(org, "A", rand); org = r.org; const a = r.id;
  r = O.addGroup(org, "B", rand); org = r.org; const b = r.id;
  org = O.updateGroup(org, a, { name: "  Alpha ", color: "green" });
  assert.deepEqual(org.groups[0], { id: a, name: "Alpha", color: "green" });
  assert.equal(O.updateGroup(org, a, { name: "  " }).groups[0].name, "Alpha");
  assert.deepEqual(O.moveGroup(org, b, -1).groups.map((g) => g.id), [b, a]);
  assert.equal(O.moveGroup(org, a, -1), org);
});

test("setMeta drops empty fields", () => {
  let org = O.setMeta(O.normalize({}), "a", { color: "red", pinned: true });
  org = O.setMeta(org, "a", { color: "", pinned: false });
  assert.deepEqual(org.meta, {});
});

// ---------- ansi.js ----------
const A = createRequire(import.meta.url)("../../widgets/script-runner/ansi.js");
const E = "\x1b";

test("ansi: strip removes every escape sequence, also one cut off at the end", () => {
  assert.equal(A.strip(`${E}[32mok${E}[0m done`), "ok done");
  const ST = `${E}\\`; // the OSC terminator: ESC + backslash
  assert.equal(A.strip(`${E}]0;title${ST}x${E}]8;;https://a.b${ST}link${E}]8;;${ST}`), "xlink");
  assert.equal(A.strip(`${E}]0;bell\x07y`), "y");
  assert.equal(A.strip(`a${E}[2K${E}[1Gb${E}(Bc`), "abc");
  assert.equal(A.strip(`cut ${E}[3`), "cut ");
  assert.equal(A.strip(`cut ${E}`), "cut ");
  assert.equal(A.strip(`cut ${E}]0;tit`), "cut ");
  assert.equal(A.strip("plain [32m"), "plain [32m");
  assert.equal(A.has("x"), false);
});

test("ansi: lines carry colours across line breaks until reset", () => {
  const l = A.lines(`a ${E}[1;31mred\r\nstill${E}[0m plain\n${E}[92mbright${E}[39m`);
  assert.deepEqual(l, [
    [{ text: "a ", cls: "" }, { text: "red", cls: "a-f1 a-bold" }],
    [{ text: "still", cls: "a-f1 a-bold" }, { text: " plain", cls: "" }],
    [{ text: "bright", cls: "a-f10" }],
  ]);
  assert.deepEqual(A.lines(""), [[]]);
});

test("ansi: 256 and true colours map to the 16, backgrounds and resets", () => {
  assert.equal(A.from256(9), 9);
  assert.equal(A.from256(196), 1); // pure red is nearest the basic red
  assert.equal(A.from256(16), 0);  // black
  assert.deepEqual(A.lines(`${E}[38;5;46mg${E}[48;2;0;0;0;4mu${E}[24;49;22mz`)[0],
    [{ text: "g", cls: "a-f2" }, { text: "u", cls: "a-f2 a-b0 a-ul" }, { text: "z", cls: "a-f2" }]);
  // "ESC[m" is a reset too.
  assert.deepEqual(A.lines(`${E}[33my${E}[mn`)[0], [{ text: "y", cls: "a-f3" }, { text: "n", cls: "" }]);
});

// ---------- schedule.js ----------
const S = createRequire(import.meta.url)("../../widgets/script-runner/schedule.js");
const at = (d, h, m = 0) => new Date(2026, 10, d, h, m).getTime(); // November 2026; the 30th is a Monday

test("schedule: normalize", () => {
  assert.deepEqual(S.normalize({ every: 15, since: 5, junk: 1 }), { every: 15, since: 5 });
  assert.equal(S.normalize({ every: 0 }), null);
  assert.equal(S.normalize({ every: 1441 }), null);
  assert.equal(S.normalize({ at: "24:00" }), null);
  assert.deepEqual(S.normalize({ at: "07:05", days: [5, 1, 1, 9] }), { at: "07:05", days: [1, 5] });
  assert.deepEqual(S.normalize({ at: "07:05", days: [0, 1, 2, 3, 4, 5, 6] }), { at: "07:05" });
  assert.deepEqual(S.normalize({ onStart: true }), { onStart: true });
  assert.equal(S.normalize({}), null);
  assert.equal(S.normalize("every 5"), null);
});

test("schedule: every N minutes after the last run, or after it was set", () => {
  const s = { every: 30, since: at(29, 10) };
  assert.equal(S.nextDue(s, 0, at(29, 10, 5)), at(29, 10, 30));
  assert.equal(S.nextDue(s, at(29, 10, 20), at(29, 10, 25)), at(29, 10, 50));
  // Last run long before the schedule was set: not at once.
  assert.equal(S.isDue(s, at(1, 8), at(29, 10, 1)), false);
  // Asleep for hours: due once now.
  assert.equal(S.isDue(s, at(29, 10, 20), at(29, 18)), true);
});

test("schedule: a time of day on chosen days", () => {
  const weekdays = { at: "09:00", days: [1, 2, 3, 4, 5], since: at(28, 12) }; // set on Saturday noon
  assert.equal(S.nextDue(weekdays, 0, at(28, 13)), at(30, 9)); // Monday
  assert.equal(S.isDue(weekdays, 0, at(30, 8, 59)), false);
  assert.equal(S.isDue(weekdays, 0, at(30, 9)), true);
  // Ran Monday 09:00: next is Tuesday.
  assert.equal(S.nextDue(weekdays, at(30, 9, 0) + 500, at(30, 12)), at(31, 9) /* Dec 1 */);
  const daily = { at: "07:30", since: at(29, 8) };
  assert.equal(S.nextDue(daily, 0, at(29, 9)), at(30, 7, 30));
  // PC off for two days: one run when it's back, then the next morning.
  assert.equal(S.isDue(daily, at(30, 7, 31), at(2 + 30, 10)), true);
  assert.equal(S.nextDue({ onStart: true }, 0, at(29, 9)), null);
});

test("schedule: describe", () => {
  assert.equal(S.describe({ every: 15 }), "Every 15 min");
  assert.equal(S.describe({ every: 60 }), "Every hour");
  assert.equal(S.describe({ every: 120, onStart: true }), "Every 2 h and at start");
  assert.equal(S.describe({ at: "09:00" }), "Every day at 09:00");
  assert.equal(S.describe({ at: "09:00", days: [1, 2, 3, 4, 5] }), "Weekdays at 09:00");
  assert.equal(S.describe({ at: "09:00", days: [0, 3] }), "Wed, Sun at 09:00");
  assert.equal(S.describe({ onStart: true }), "When the widget starts");
});

test("organize keeps a valid schedule and drops a broken one", () => {
  const org = O.normalize({ meta: { a: { schedule: { every: 5 } }, b: { schedule: { every: -1 } } } });
  assert.deepEqual(org.meta, { a: { schedule: { every: 5 } } });
});

// ---------- logtools.js ----------
const L = createRequire(import.meta.url)("../../widgets/script-runner/logtools.js");

test("logtools: numberIn", () => {
  assert.equal(L.numberIn("Free: 41.5 GB"), 41.5);
  assert.equal(L.numberIn("C: 1,234,567 bytes"), 1234567);
  assert.equal(L.numberIn("Temperatur 41,5 °C"), 41.5);
  assert.equal(L.numberIn("-3 errors"), -3);
  assert.equal(L.numberIn("v2 build"), null); // a number glued to a word is not one
  assert.equal(L.numberIn("no digits"), null);
  assert.equal(L.numberIn(""), null);
});

test("logtools: sparkPoints", () => {
  assert.equal(L.sparkPoints([1], 100, 20), "");
  assert.equal(L.sparkPoints([0, 10], 100, 20), "2.0,18.0 98.0,2.0");
  assert.equal(L.sparkPoints([5, 5, 5], 100, 20), "2.0,10.0 50.0,10.0 98.0,10.0");
});

test("logtools: diffLines and foldDiff", () => {
  const d = L.diffLines("a\nb\nc\nd", "a\nB\nc\nd\ne\n");
  assert.deepEqual(d.lines.map((l) => l.op + l.text), [" a", "-b", "+B", " c", " d", "+e"]);
  assert.equal(d.skipped, 0);
  assert.deepEqual(L.diffLines("", "x").lines, [{ op: "+", text: "x" }]);
  assert.deepEqual(L.diffLines("same\r\n", "same").lines, [{ op: " ", text: "same" }]);
  const many = Array.from({ length: 20 }, (_, k) => `l${k}`);
  const changed = many.slice(); changed[10] = "X";
  const f = L.foldDiff(L.diffLines(many.join("\n"), changed.join("\n")).lines, 1);
  assert.deepEqual(f.map((l) => (l.op === "…" ? `…${l.count}` : l.op + l.text)), ["…9", " l9", "-l10", "+X", " l11", "…8"]);
  const big = Array.from({ length: 500 }, (_, k) => `${k}`).join("\n");
  assert.equal(L.diffLines(big, big).skipped, 200);
});

test("logtools: errors and matches", () => {
  assert.equal(L.isErrorLine("ERROR: disk full"), true);
  assert.equal(L.isErrorLine("Could not connect"), true);
  assert.equal(L.isErrorLine("0 failures"), false); // not the whole word "failure"
  assert.equal(L.isErrorLine("all fine"), false);
  assert.deepEqual(L.splitMatches("Foo bar foo", "foo"), [{ text: "Foo", hit: true }, { text: " bar ", hit: false }, { text: "foo", hit: true }]);
  assert.deepEqual(L.splitMatches("abc", ""), [{ text: "abc", hit: false }]);
  assert.deepEqual(L.splitMatches("aaa", "aa"), [{ text: "aa", hit: true }, { text: "a", hit: false }]);
});
