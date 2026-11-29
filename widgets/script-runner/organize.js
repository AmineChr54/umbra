// Script Runner: how the scripts are organised (colours, groups, pinned, manual order). Pure functions, no DOM, so
// tests/widgets/script-runner.test.mjs can run them under Node. Saved in umbra.store as "org":
//   { meta: { [scriptId]: { color, group, pinned, confirm, schedule } }, groups: [{ id, name, color }], order: [scriptId], collapsed: [sectionKey] }
// Script ids come from umbra.commands() and stay the same when the user edits a script in Settings.
(function (root) {
  "use strict";
  // schedule.js loads before this file in the widget; under Node it is required.
  const Sched = typeof module !== "undefined" && module.exports ? require("./schedule.js") : root.Schedule;

  /** Row tints, stored by name so the palette can change without touching saved data (same set as the todo widget). */
  const COLORS = [["red", "Red"], ["orange", "Orange"], ["yellow", "Yellow"], ["green", "Green"], ["blue", "Blue"], ["purple", "Purple"]];
  const COLOR_NAMES = new Set(COLORS.map(([c]) => c));
  const MAX_GROUPS = 40;
  const NAME_MAX = 40;
  /** Section keys that aren't groups: the pinned scripts on top, and the scripts in no group. */
  const PINNED = "@pinned", NONE = "@none";

  const isObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
  const color = (c) => (COLOR_NAMES.has(c) ? c : "");
  const cleanName = (s) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, NAME_MAX);

  /** A valid "org" whatever was saved (an older widget, a hand-edited store, nothing at all). */
  function normalize(raw) {
    const src = isObj(raw) ? raw : {};
    const groups = [];
    const seen = new Set();
    for (const g of Array.isArray(src.groups) ? src.groups : []) {
      if (!isObj(g) || typeof g.id !== "string" || !/^[\w-]{1,40}$/.test(g.id) || seen.has(g.id)) continue;
      const name = cleanName(g.name);
      if (!name) continue;
      seen.add(g.id);
      groups.push({ id: g.id, name, color: color(g.color) });
      if (groups.length >= MAX_GROUPS) break;
    }
    const meta = {};
    for (const [id, m] of Object.entries(isObj(src.meta) ? src.meta : {})) {
      if (!isObj(m)) continue;
      const out = {};
      if (color(m.color)) out.color = m.color;
      if (typeof m.group === "string" && seen.has(m.group)) out.group = m.group;
      if (m.pinned === true) out.pinned = true;
      if (m.confirm === true) out.confirm = true;
      const sched = Sched.normalize(m.schedule);
      if (sched) out.schedule = sched;
      else if (m.noAuto === true) out.noAuto = true; // scheduled off, also for the script the older options name
      if (Object.keys(out).length) meta[id] = out;
    }
    const order = [...new Set((Array.isArray(src.order) ? src.order : []).filter((x) => typeof x === "string"))];
    const keys = new Set([PINNED, NONE, ...seen]);
    const collapsed = [...new Set((Array.isArray(src.collapsed) ? src.collapsed : []).filter((k) => keys.has(k)))];
    return { meta, groups, order, collapsed };
  }

  /** Forget scripts that no longer exist (only call with a list that loaded fine, so a failed load keeps everything). */
  function prune(org, ids) {
    const have = new Set(ids);
    const meta = {};
    for (const [id, m] of Object.entries(org.meta)) if (have.has(id)) meta[id] = m;
    return { ...org, meta, order: org.order.filter((id) => have.has(id)) };
  }

  const metaOf = (org, id) => org.meta[id] || {};

  /** A copy of org with one script's meta changed (empty fields removed). */
  function setMeta(org, id, changes) {
    const next = { ...metaOf(org, id), ...changes };
    for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === null || next[k] === false || next[k] === "") delete next[k];
    const meta = { ...org.meta };
    if (Object.keys(next).length) meta[id] = next; else delete meta[id];
    return { ...org, meta };
  }

  /** A new group id that isn't taken; `rand` is injected for tests. */
  function newGroupId(org, rand = Math.random) {
    for (;;) {
      const id = `g${Math.floor(rand() * 36 ** 6).toString(36).padStart(6, "0")}`;
      if (!org.groups.some((g) => g.id === id)) return id;
    }
  }

  /** Adds a group (name cleaned; an existing group with the same name is reused). Returns { org, id } or null for an empty name. */
  function addGroup(org, name, rand) {
    const clean = cleanName(name);
    if (!clean) return null;
    const same = org.groups.find((g) => g.name.toLowerCase() === clean.toLowerCase());
    if (same) return { org, id: same.id };
    if (org.groups.length >= MAX_GROUPS) return null;
    const id = newGroupId(org, rand);
    return { org: { ...org, groups: [...org.groups, { id, name: clean, color: "" }] }, id };
  }

  function updateGroup(org, id, changes) {
    const groups = org.groups.map((g) => {
      if (g.id !== id) return g;
      const name = changes.name !== undefined ? cleanName(changes.name) || g.name : g.name;
      const c = changes.color !== undefined ? color(changes.color) : g.color;
      return { ...g, name, color: c };
    });
    return { ...org, groups };
  }

  /** Removes a group; its scripts go to "no group" (never deleted). */
  function deleteGroup(org, id) {
    const meta = {};
    for (const [sid, m] of Object.entries(org.meta)) {
      if (m.group !== id) { meta[sid] = m; continue; }
      const { group, ...rest } = m;
      if (Object.keys(rest).length) meta[sid] = rest;
    }
    return { ...org, meta, groups: org.groups.filter((g) => g.id !== id), collapsed: org.collapsed.filter((k) => k !== id) };
  }

  /** Moves a group one place up (-1) or down (+1). */
  function moveGroup(org, id, step) {
    const i = org.groups.findIndex((g) => g.id === id), j = i + step;
    if (i < 0 || j < 0 || j >= org.groups.length) return org;
    const groups = org.groups.slice();
    [groups[i], groups[j]] = [groups[j], groups[i]];
    return { ...org, groups };
  }

  const isCollapsed = (org, key) => org.collapsed.includes(key);
  function setCollapsed(org, key, on) {
    const rest = org.collapsed.filter((k) => k !== key);
    return { ...org, collapsed: on ? [...rest, key] : rest };
  }

  /** The full order: saved ids that still exist first, then new scripts in the order the host lists them. */
  function fullOrder(org, ids) {
    const have = new Set(ids);
    const known = org.order.filter((id) => have.has(id));
    const inKnown = new Set(known);
    return [...known, ...ids.filter((id) => !inKnown.has(id))];
  }

  /**
   * The sections to draw. `commands` are { id, title, description } (status checks already left out). With no groups
   * and nothing pinned there is one headless section, so a widget nobody organised looks as before. A filter
   * (case-insensitive, matches name, description and group name) opens every section and drops the empty ones.
   * Each section: { key, title, color, group (bool), headless, collapsed, items (drawn), all (also the collapsed ones), count }.
   */
  function layout(org, commands, filter = "") {
    const pos = new Map(fullOrder(org, commands.map((c) => c.id)).map((id, i) => [id, i]));
    const sorted = commands.slice().sort((a, b) => pos.get(a.id) - pos.get(b.id));
    const groupName = new Map(org.groups.map((g) => [g.id, g.name]));
    const q = String(filter || "").trim().toLowerCase();
    const matches = (c) => !q || [c.title || c.id, c.description || "", groupName.get(metaOf(org, c.id).group) || ""]
      .some((s) => String(s).toLowerCase().includes(q));
    const shown = sorted.filter(matches);

    const pinned = shown.filter((c) => metaOf(org, c.id).pinned);
    const rest = shown.filter((c) => !metaOf(org, c.id).pinned);
    const inGroup = (gid) => rest.filter((c) => metaOf(org, c.id).group === gid);
    const loose = rest.filter((c) => !groupName.has(metaOf(org, c.id).group));

    if (!org.groups.length && !pinned.length) {
      return [{ key: NONE, title: "", color: "", group: false, headless: true, collapsed: false, items: loose, all: loose, count: loose.length }];
    }
    const section = (key, title, c, items, group) => {
      const collapsed = !q && isCollapsed(org, key);
      return { key, title, color: c, group, headless: false, collapsed, items: collapsed ? [] : items, all: items, count: items.length };
    };
    const out = [];
    if (pinned.length) out.push(section(PINNED, "Pinned", "", pinned, false));
    for (const g of org.groups) {
      const items = inGroup(g.id);
      if (q && !items.length) continue;
      out.push(section(g.id, g.name, g.color, items, true));
    }
    // Shown even when empty while there are groups, so a script can be dragged out of its group.
    if (loose.length || (!q && org.groups.length)) {
      out.push(section(NONE, org.groups.length ? "No group" : "Scripts", "", loose, false));
    }
    return out;
  }

  /**
   * After a drag: `visible` is every drawn script id in its new place, each with the section it landed in
   * ([{ id, section }]). The visible ids take their new order in the slots they held in the full order (scripts
   * hidden by a collapsed section or a filter keep their places), and the dragged script takes its new section:
   * into Pinned pins it, out of Pinned unpins it, into a group or "no group" sets its group.
   */
  function applyDrop(org, ids, visible, draggedId) {
    const order = fullOrder(org, ids);
    const vis = visible.map((v) => v.id);
    const visSet = new Set(vis);
    const slots = order.map((id, i) => (visSet.has(id) ? i : -1)).filter((i) => i >= 0);
    const next = order.slice();
    vis.forEach((id, k) => { next[slots[k]] = id; });
    let out = { ...org, order: next };
    const landed = visible.find((v) => v.id === draggedId);
    if (landed) {
      const m = metaOf(out, draggedId);
      if (landed.section === PINNED) { if (!m.pinned) out = setMeta(out, draggedId, { pinned: true }); }
      else {
        const group = landed.section === NONE ? undefined : landed.section;
        if (m.pinned || m.group !== group) out = setMeta(out, draggedId, { pinned: undefined, group });
      }
    }
    return out;
  }

  /** Alt+Up/Down: swap a script with its neighbour inside its section (`sectionIds` in drawn order). */
  function moveWithin(org, ids, sectionIds, id, step) {
    const i = sectionIds.indexOf(id), j = i + step;
    if (i < 0 || j < 0 || j >= sectionIds.length) return org;
    const order = fullOrder(org, ids);
    const a = order.indexOf(id), b = order.indexOf(sectionIds[j]);
    [order[a], order[b]] = [order[b], order[a]];
    return { ...org, order };
  }

  const api = { COLORS, PINNED, NONE, NAME_MAX, MAX_GROUPS, normalize, prune, metaOf, setMeta, addGroup, updateGroup, deleteGroup, moveGroup, isCollapsed, setCollapsed, fullOrder, layout, applyDrop, moveWithin, cleanName };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Org = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
