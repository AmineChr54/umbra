// Script Runner: when a script runs by itself. Pure functions (time is always a parameter), so the tests can run them.
// A schedule is saved in the script's meta (organize.js) as
//   { every: minutes }                       every N minutes (1-1440) after its last run
//   { at: "HH:MM", days: [0-6] }             at a time of day, on some weekdays (0 = Sunday; none = every day)
// plus optional onStart: true (also when the widget starts) and since: the time the schedule was set, so a new
// schedule doesn't fire at once for a script that last ran long ago. A run the PC missed (asleep, off) happens
// once when the widget is back, never several times.
(function (root) {
  "use strict";

  const MIN = 60000;
  const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  /** Monday first, for the day buttons. */
  const WEEK = [1, 2, 3, 4, 5, 6, 0];
  const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

  /** A valid schedule or null (nothing to run). */
  function normalize(s) {
    if (!s || typeof s !== "object" || Array.isArray(s)) return null;
    const out = {};
    const every = Number(s.every);
    if (Number.isInteger(every) && every >= 1 && every <= 1440) out.every = every;
    else if (typeof s.at === "string" && TIME_RE.test(s.at)) {
      out.at = s.at;
      const days = [...new Set((Array.isArray(s.days) ? s.days : []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
      if (days.length && days.length < 7) out.days = days;
    }
    if (s.onStart === true) out.onStart = true;
    if (!out.every && !out.at && !out.onStart) return null;
    if (Number.isFinite(s.since) && s.since >= 0) out.since = s.since;
    return out;
  }

  /** The next time of day `at` on an allowed day strictly after `after` (local time). */
  function nextAt(at, days, after) {
    const [h, m] = at.split(":").map(Number);
    const d = new Date(after);
    d.setHours(h, m, 0, 0);
    for (let i = 0; i < 9; i++) {
      if (d.getTime() > after && (!days || !days.length || days.includes(d.getDay()))) return d.getTime();
      d.setDate(d.getDate() + 1);
      d.setHours(h, m, 0, 0); // a DST change moves the clock, not the time of day
    }
    return null;
  }

  /** When the script is next due: a time, or null when it only runs at start. `lastAt` is its last run (0 = never). */
  function nextDue(s, lastAt, now) {
    if (!s || (!s.every && !s.at)) return null;
    const anchor = Math.max(lastAt || 0, s.since || 0) || now;
    if (s.every) return anchor + s.every * MIN;
    return nextAt(s.at, s.days, anchor);
  }

  const isDue = (s, lastAt, now) => { const t = nextDue(s, lastAt, now); return t !== null && t <= now; };

  function daysText(days) {
    if (!days || !days.length) return "Every day";
    const key = days.slice().sort().join(",");
    if (key === "1,2,3,4,5") return "Weekdays";
    if (key === "0,6") return "Weekends";
    return WEEK.filter((d) => days.includes(d)).map((d) => DAY_NAMES[d]).join(", ");
  }

  /** "Every 15 min", "Weekdays at 09:00", "Every day at 07:30 and at start", "At start". */
  function describe(s) {
    if (!s) return "";
    let t = s.every ? (s.every % 60 === 0 && s.every >= 60 ? `Every ${s.every / 60 === 1 ? "hour" : `${s.every / 60} h`}` : `Every ${s.every} min`)
      : s.at ? `${daysText(s.days)} at ${s.at}` : "";
    if (s.onStart) t = t ? `${t} and at start` : "When the widget starts";
    return t;
  }

  const api = { MIN, DAY_NAMES, WEEK, normalize, nextAt, nextDue, isDue, describe };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Schedule = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
