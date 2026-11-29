// Script Runner: tools for reading output. Pure functions, no DOM, tested under Node.
//   numberIn     the number in a line ("Free: 41.5 GB" -> 41.5), for the trend line
//   sparkPoints  the points of a small line chart
//   diffLines    what changed between two runs' output (line by line)
//   isErrorLine  the lines the "errors only" view keeps
//   splitMatches a text cut into plain and matching parts, for search highlights
(function (root) {
  "use strict";

  /** The first number in a line: "41.5", "-3", "1,234" (thousands) or "41,5" (decimal comma). null if none. */
  function numberIn(line) {
    const m = /(^|[^\w.])(-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:[.,]\d+)?)/.exec(String(line ?? ""));
    if (!m) return null;
    let t = m[2];
    if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, "");
    else t = t.replace(",", ".");
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  }

  /** "x,y x,y ..." for an SVG polyline of `values` in a w x h box (a flat series is drawn in the middle). */
  function sparkPoints(values, w, h, pad = 2) {
    const v = values.filter(Number.isFinite);
    if (v.length < 2) return "";
    const min = Math.min(...v), max = Math.max(...v), span = max - min;
    const step = (w - 2 * pad) / (v.length - 1);
    return v.map((x, i) => {
      const y = span ? pad + (h - 2 * pad) * (1 - (x - min) / span) : h / 2;
      return `${(pad + i * step).toFixed(1)},${y.toFixed(1)}`;
    }).join(" ");
  }

  const MAX_DIFF = 400;
  /**
   * Line diff of two texts: [{ op: " " | "+" | "-", text }]. Longest common subsequence, on the last MAX_DIFF lines
   * of each (older lines past that are left out and counted in `skipped`).
   */
  function diffLines(before, after) {
    const split = (s) => { const l = String(s ?? "").replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n"); return l.length === 1 && l[0] === "" ? [] : l; };
    let a = split(before), b = split(after);
    const skipped = Math.max(0, a.length - MAX_DIFF) + Math.max(0, b.length - MAX_DIFF);
    a = a.slice(-MAX_DIFF); b = b.slice(-MAX_DIFF);
    const n = a.length, m = b.length;
    // lcs[i][j] = length of the LCS of a[i..] and b[j..]
    const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    const out = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { out.push({ op: " ", text: a[i] }); i++; j++; }
      else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push({ op: "-", text: a[i++] });
      else out.push({ op: "+", text: b[j++] });
    }
    while (i < n) out.push({ op: "-", text: a[i++] });
    while (j < m) out.push({ op: "+", text: b[j++] });
    return { lines: out, skipped };
  }

  /**
   * The diff with long unchanged stretches folded: `context` lines are kept around each change, the rest become
   * { op: "…", count }.
   */
  function foldDiff(lines, context = 2) {
    const keep = lines.map(() => false);
    lines.forEach((l, k) => { if (l.op !== " ") for (let d = -context; d <= context; d++) if (lines[k + d]) keep[k + d] = true; });
    const out = [];
    let hidden = 0;
    lines.forEach((l, k) => {
      if (keep[k]) { if (hidden) { out.push({ op: "…", count: hidden }); hidden = 0; } out.push(l); }
      else hidden++;
    });
    if (hidden) out.push({ op: "…", count: hidden });
    return out;
  }

  const ERROR_RE = /\b(error|errors|fail|failed|failure|fatal|exception|traceback|warn|warning|denied|panic|cannot|could not|not found)\b/i;
  const isErrorLine = (line) => ERROR_RE.test(String(line ?? ""));

  /** [{ text, hit }] pieces of `text` around each case-insensitive match of `q` (empty q: one plain piece). */
  function splitMatches(text, q) {
    text = String(text ?? "");
    q = String(q ?? "");
    if (!q) return [{ text, hit: false }];
    const out = [];
    const low = text.toLowerCase(), lq = q.toLowerCase();
    let at = 0;
    for (let k = low.indexOf(lq); k >= 0; k = low.indexOf(lq, k + lq.length)) {
      if (k > at) out.push({ text: text.slice(at, k), hit: false });
      out.push({ text: text.slice(k, k + q.length), hit: true });
      at = k + q.length;
    }
    if (at < text.length) out.push({ text: text.slice(at), hit: false });
    return out;
  }

  const api = { numberIn, sparkPoints, diffLines, foldDiff, isErrorLine, splitMatches, MAX_DIFF };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.LogTools = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
