#!/usr/bin/env node
// Maintainer tool: puts a lost Hearth streak back in front of the running one, for the couple paired on this PC.
//   node tools/umbra-relay/repair-streak.mjs 19      (19 = the streak before it broke)
// Reads the pairing from Umbra's data folder and asks for the relay's STATS_TOKEN (or takes it from the environment).
// Neither is ever printed. See "Mending a streak" in README.md.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const HOST = process.env.HEARTH_RELAY || "https://umbra-buddy-relay.umbra-server.workers.dev";
const fail = (m) => { console.error(m); process.exit(1); };
const was = process.argv[2] || "";
if (!/^[1-9]\d{0,3}$/.test(was)) fail("Usage: node tools/umbra-relay/repair-streak.mjs <days before it broke>");

const dir = process.env.UMBRA_DATA_DIR || (process.platform === "win32" ? join(process.env.APPDATA, "Umbra")
  : join(process.env.XDG_DATA_HOME || join(process.env.HOME, ".local/share"), "umbra"));
let pair;
try { pair = JSON.parse(readFileSync(join(dir, "data", "hearth.json"), "utf8").replace(/^\uFEFF/, "")).pair; } catch { /* below */ }
if (!pair?.room || !pair.key) fail(`No paired Hearth found in ${join(dir, "data")}.`);

async function ask() {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  process.stdout.write("Stats token (not shown): ");
  rl._writeToOutput = () => {};
  const t = await new Promise((done) => rl.question("", done));
  rl.close();
  console.log();
  return t.trim();
}
const token = process.env.STATS_TOKEN || (await ask());
const q = new URLSearchParams({ room: pair.room, me: pair.me, key: pair.key, was });
const res = await fetch(`${HOST}/hearth/repair?${q}`, { headers: { authorization: "Bearer " + token } });
const r = await res.json().catch(() => ({}));
if (r.ok) console.log(`Done: the streak is ${r.streak} days.`);
else fail({
  "not found": "The relay is still the old version: deploy it first (npx wrangler deploy).",
  unauthorized: "Wrong stats token. Set a new one with: npx wrangler secret put STATS_TOKEN",
  "no running streak": "No running streak: both of you care for the pet today, then run this again.",
  "already that long": `Nothing to do: the streak is already ${r.streak} days.`,
}[r.error] || `The relay said: ${r.error || r.reason || res.status}`);
