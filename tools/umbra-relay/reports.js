// Umbra problem reports: what a user typed into Settings > Report a problem, plus the app version, OS and (when it was
// about a widget) that widget's id and version. One Durable Object ("reports") keeps
//   r:<ms, 15 digits>-<4 hex>   { at, text, version, os, where, widget?, widgetVersion?, error?, kind?, details?, picture?: true, done }
//   p:<same id>                 the picture the user added, base64 JPEG (only the newest `pictures` are kept)
//   q:<day>                     how many pictures arrived that UTC day
//   c:<day>                     how many reports arrived that UTC day (the daily cap)
// No ids, IP addresses, user agents or headers are stored or derived: the user is anonymous and stays so.
//
// Public (CORS *, status 200 JSON):
//   POST /stats/report   body JSON (at most ~195 KB)  -> { ok, picture } | { error }   picture: whether one was kept
// Private (Authorization: Bearer <STATS_TOKEN>, the stats page's token):
//   GET  /stats/reports                        -> { reports: [{ id, ...report }], newCount, total }
//   POST /stats/reports  { op: "done"|"undone"|"delete", id }   -> { ok } | { error }
//   POST /stats/reports  { op: "picture", id }                  -> { picture: "<base64 JPEG>" } | { error }

import { same } from "./stats.js";

export const REPORT_ROUTES = new Set(["report", "reports"]);
export const REPORT_LIMITS = Object.freeze({ body: 200_000, textMin: 10, text: 2000, error: 300, details: 4000, picture: 90_000, picturesPerDay: 30, pictures: 100, perDay: 100, stored: 1000, keepDays: 180, list: 500 });

const WIDGET_ID = /^[a-z0-9][a-z0-9-]{1,39}$/;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}([.-][0-9A-Za-z.-]{1,20})?$/;
const OS = /^[\w .(),/-]{1,60}$/;
const WHERE = new Set(["about", "tray", "error", "crash", "widget"]);
const KIND = new Set(["broken", "data", "display", "slow", "idea", "other"]);
const ID = /^r:\d{15}-[0-9a-f]{4}$/;

const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const pic = (id) => "p:" + id.slice(2); // a report's picture
const key = (ms) => "r:" + String(ms).padStart(15, "0");

/** Control characters other than newline and tab removed, newlines normalised, trimmed. */
function clean(s, max) {
  if (typeof s !== "string") return null;
  const t = s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  return [...t].length <= max ? t : null;
}

/** Whether `s` is canonical base64 of a JPEG of at most `max` bytes. The data is never decoded further here. */
function isJpeg(s, max) {
  if (typeof s !== "string" || s.length > Math.ceil(max / 3) * 4 || s.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return false;
  return s.startsWith("/9j/"); // FF D8 FF
}

/** { report, picture? } (the record to store) or { error } for a report body. Pure, exported for tests. */
export function parseReport(raw) {
  let b;
  try { b = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { return { error: "bad request" }; }
  if (!b || typeof b !== "object" || Array.isArray(b)) return { error: "bad request" };
  const text = clean(b.text, REPORT_LIMITS.text);
  if (text === null) return { error: "too long" };
  if ([...text].length < REPORT_LIMITS.textMin) return { error: "too short" };
  if (typeof b.version !== "string" || !VERSION.test(b.version)) return { error: "bad version" };
  if (typeof b.os !== "string" || !OS.test(b.os)) return { error: "bad os" };
  if (!WHERE.has(b.where)) return { error: "bad where" };
  const r = { text, version: b.version, os: b.os, where: b.where };
  if (b.widget != null && b.widget !== "") {
    if (typeof b.widget !== "string" || !WIDGET_ID.test(b.widget)) return { error: "bad widget" };
    r.widget = b.widget;
    if (b.widgetVersion != null && b.widgetVersion !== "") {
      if (typeof b.widgetVersion !== "string" || !VERSION.test(b.widgetVersion)) return { error: "bad widget version" };
      r.widgetVersion = b.widgetVersion;
    }
  }
  if (b.error != null && b.error !== "") {
    const e = clean(b.error, REPORT_LIMITS.error);
    if (e === null) return { error: "bad error" };
    if (e) r.error = e;
  }
  if (b.kind != null && b.kind !== "") {
    if (!KIND.has(b.kind)) return { error: "bad kind" };
    r.kind = b.kind;
  }
  if (b.details != null && b.details !== "") {
    const d = clean(b.details, REPORT_LIMITS.details);
    if (d === null) return { error: "bad details" };
    if (d) r.details = d;
  }
  if (b.picture != null && b.picture !== "") {
    if (!isJpeg(b.picture, REPORT_LIMITS.picture)) return { error: "bad picture" };
    return { report: r, picture: b.picture };
  }
  return { report: r };
}

/** Runs inside the "reports" Durable Object. `body` is the request text (POST) or "", `auth` the Authorization header. */
export async function handleReports(s, route, method, body, env, now, auth) {
  if (route === "report") {
    if (method !== "POST") return { error: "POST only" };
    const { report: r, picture, error } = parseReport(body);
    if (!r) return { error };
    const ck = "c:" + day(now);
    const count = (await s.get(ck)) || 0;
    if (count >= REPORT_LIMITS.perDay) return { error: "busy, try again tomorrow" };
    await prune(s, now, ck);
    const id = key(now) + "-" + [...crypto.getRandomValues(new Uint8Array(2))].map((x) => x.toString(16).padStart(2, "0")).join("");
    // Past the day's picture budget the text still counts; the answer tells the app the picture wasn't kept.
    const qk = "q:" + day(now);
    const pictures = picture ? (await s.get(qk)) || 0 : 0;
    const keep = !!picture && pictures < REPORT_LIMITS.picturesPerDay;
    await s.put({
      [id]: { at: now, ...r, ...(keep ? { picture: true } : {}), done: false }, [ck]: count + 1,
      ...(keep ? { [pic(id)]: picture, [qk]: pictures + 1 } : {}),
    });
    return { ok: true, picture: keep };
  }
  if (route === "reports") {
    const token = /^Bearer (.+)$/.exec(auth || "")?.[1];
    if (!same(token, env && env.STATS_TOKEN)) return { error: "unauthorized" };
    if (method === "POST") {
      let b;
      try { b = JSON.parse(body); } catch { return { error: "bad request" }; }
      if (!b || typeof b.id !== "string" || !ID.test(b.id)) return { error: "bad id" };
      const cur = await s.get(b.id);
      if (!cur) return { error: "not found" };
      if (b.op === "picture") return { picture: (cur.picture && (await s.get(pic(b.id)))) || null };
      if (b.op === "delete") await s.delete([b.id, pic(b.id)]);
      else if (b.op === "done" || b.op === "undone") await s.put(b.id, { ...cur, done: b.op === "done" });
      else return { error: "bad op" };
      return { ok: true };
    }
    const rows = await s.list({ prefix: "r:", reverse: true, limit: REPORT_LIMITS.list });
    const reports = [...rows].map(([id, v]) => ({ id, ...v }));
    return { reports, newCount: reports.filter((r) => !r.done).length, total: reports.length, now };
  }
  return { error: "not found" };
}

/** Drops reports older than keepDays, the oldest beyond the stored cap (pictures with them), pictures beyond theirs, and old day counters. */
async function prune(s, now, todayKey) {
  const cutoff = key(now - REPORT_LIMITS.keepDays * 86400000);
  const gone = [...(await s.list({ prefix: "r:", end: cutoff })).keys()];
  const kept = [...(await s.list({ prefix: "r:", start: cutoff }))];
  if (kept.length >= REPORT_LIMITS.stored) gone.push(...kept.splice(0, kept.length - REPORT_LIMITS.stored + 1).map(([k]) => k));
  const withPicture = kept.filter(([, v]) => v.picture);
  const del = gone.flatMap((k) => [k, pic(k)]);
  for (const [k, { picture, ...v }] of withPicture.slice(0, Math.max(0, withPicture.length - REPORT_LIMITS.pictures + 1))) {
    await s.put(k, v);
    del.push(pic(k));
  }
  const today = todayKey.slice(2);
  for (const prefix of ["c:", "q:"]) del.push(...[...(await s.list({ prefix })).keys()].filter((k) => k.slice(2) !== today));
  for (let i = 0; i < del.length; i += 128) await s.delete(del.slice(i, i + 128));
}
