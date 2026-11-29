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
