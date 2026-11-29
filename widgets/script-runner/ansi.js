// Script Runner: terminal colour codes (ANSI SGR) in script output. Many tools (npm, pytest, git, winget) colour what
// they print; this turns those codes into class names instead of showing them as "[32m". Pure, no DOM.
// Only class names come out (never inline styles): 16 colours, bold, dim, italic, underline. 256-colour and
// true-colour codes are mapped to the nearest of the 16. Every other escape sequence (cursor moves, titles, links)
// is dropped, and so is one cut off at the end of the text.
(function (root) {
  "use strict";

  // One escape sequence: CSI (ESC [ ... final), OSC (ESC ] ... BEL or ESC \), or a two-character ESC sequence.
  // A sequence cut off at the end (the output was trimmed) matches the last alternatives.
  // (The cut-off forms come before the two-character one, which would otherwise take "ESC [" and leave "32" as text.)
  const ESC_RE = /\x1b\[([0-9;:?<=>]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;:?<=>]*[ -/]*$|\x1b\][^\x07\x1b]*$|\x1b[ -/]*$|\x1b[ -/]*[0-~]/g;

  /** The 16 basic colours as RGB, for mapping 256-colour and true-colour codes to the nearest one. */
  const BASIC = [[0, 0, 0], [205, 49, 49], [13, 188, 121], [229, 229, 16], [36, 114, 200], [188, 63, 188], [17, 168, 205], [229, 229, 229],
    [102, 102, 102], [241, 76, 76], [35, 209, 139], [245, 245, 67], [59, 142, 234], [214, 112, 214], [41, 184, 219], [255, 255, 255]];

  function nearest(r, g, b) {
    let best = 7, bestD = Infinity;
    BASIC.forEach(([R, G, B], i) => { const d = (R - r) ** 2 + (G - g) ** 2 + (B - b) ** 2; if (d < bestD) { bestD = d; best = i; } });
    return best;
  }
  /** A 256-colour index to one of the 16. */
  function from256(n) {
    if (n < 16) return n;
    if (n >= 232) { const v = 8 + (n - 232) * 10; return nearest(v, v, v); }
    const i = n - 16, steps = [0, 95, 135, 175, 215, 255];
    return nearest(steps[Math.floor(i / 36)], steps[Math.floor(i / 6) % 6], steps[i % 6]);
  }

  const plain = () => ({ fg: null, bg: null, bold: false, dim: false, italic: false, underline: false });

  /** Applies one SGR parameter list ("1;32", "38;5;208", "") to a style. */
  function apply(style, params) {
    const p = params === "" ? [0] : params.split(/[;:]/).map((x) => (x === "" ? 0 : Number(x)));
    for (let i = 0; i < p.length; i++) {
      const n = p[i];
      if (n === 0) Object.assign(style, plain());
      else if (n === 1) style.bold = true;
      else if (n === 2) style.dim = true;
      else if (n === 3) style.italic = true;
      else if (n === 4) style.underline = true;
      else if (n === 22) { style.bold = false; style.dim = false; }
      else if (n === 23) style.italic = false;
      else if (n === 24) style.underline = false;
      else if (n >= 30 && n <= 37) style.fg = n - 30;
      else if (n >= 90 && n <= 97) style.fg = n - 90 + 8;
      else if (n === 39) style.fg = null;
      else if (n >= 40 && n <= 47) style.bg = n - 40;
      else if (n >= 100 && n <= 107) style.bg = n - 100 + 8;
      else if (n === 49) style.bg = null;
      else if (n === 38 || n === 48) {
        let c = null;
        if (p[i + 1] === 5 && Number.isFinite(p[i + 2])) { c = from256(p[i + 2] & 255); i += 2; }
        else if (p[i + 1] === 2 && p.length >= i + 5) { c = nearest(p[i + 2], p[i + 3], p[i + 4]); i += 4; }
        if (c !== null) style[n === 38 ? "fg" : "bg"] = c;
      }
    }
  }

  /** The class names for a style ("" for plain text). */
  function classes(s) {
    const out = [];
    if (s.fg !== null) out.push(`a-f${s.fg}`);
    if (s.bg !== null) out.push(`a-b${s.bg}`);
    if (s.bold) out.push("a-bold");
    if (s.dim) out.push("a-dim");
    if (s.italic) out.push("a-it");
    if (s.underline) out.push("a-ul");
    return out.join(" ");
  }

  /** Text without any escape sequence. */
  const strip = (text) => String(text ?? "").replace(ESC_RE, "");

  /**
   * The text as lines of styled pieces: [[{ text, cls }]]. A colour carries over to the next lines until it is reset,
   * as in a terminal. "\r\n" counts as one line break.
   */
  function lines(text) {
    const style = plain();
    const out = [[]];
    const push = (t) => {
      const parts = t.replace(/\r\n/g, "\n").split("\n");
      parts.forEach((part, k) => {
        if (k > 0) out.push([]);
        if (part) {
          const cls = classes(style), line = out[out.length - 1], last = line[line.length - 1];
          if (last && last.cls === cls) last.text += part; else line.push({ text: part, cls });
        }
      });
    };
    let at = 0;
    const src = String(text ?? "");
    ESC_RE.lastIndex = 0;
    for (let m; (m = ESC_RE.exec(src));) {
      if (m.index > at) push(src.slice(at, m.index));
      if (m[2] === "m") apply(style, m[1] || "");
      at = m.index + m[0].length;
      if (m[0] === "") ESC_RE.lastIndex++;
    }
    if (at < src.length) push(src.slice(at));
    return out;
  }

  const has = (text) => String(text ?? "").includes("\x1b");

  const api = { strip, lines, has, from256, nearest };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Ansi = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
