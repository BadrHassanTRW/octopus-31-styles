#!/usr/bin/env node
// Runs one GitHub Actions slot: one or two independent style agents concurrently.
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";

const REPO_ROOT = process.env.REPO_ROOT || path.resolve(process.cwd());
const REELS_HOME = process.env.REELS_HOME || path.join(REPO_ROOT, "reels");
const OUT_DIR = process.env.OUT_DIR || path.join(REPO_ROOT, "out");
await fsp.mkdir(OUT_DIR, { recursive: true });
const styles = JSON.parse(await fsp.readFile(path.join(REPO_ROOT, "infra", "styles.json"), "utf8"));
let spec = process.env.SLOT_STYLES || process.argv.slice(2).join(" ");
if (!spec.trim()) { console.error("SLOT_STYLES is empty; pass e.g. SLOT_STYLES=23:faceless-broll-reel"); process.exit(2); }
const entries = spec.trim().split(",").map((s) => s.trim()).filter(Boolean).map((tok) => { const i = tok.indexOf(":"); return i > 0 ? { num: tok.slice(0, i), id: tok.slice(i + 1) } : { num: "", id: tok }; });
const picked = [];
for (const e of entries) {
  const m = styles.find((s) => s.id === e.id && (!e.num || s.num === e.num));
  if (!m) { console.error("unknown style in SLOT_STYLES: " + JSON.stringify(e)); process.exit(2); }
  picked.push(m);
}
const started = Date.now();
console.log("[slot] schedule: " + picked.map((s) => s.num + " " + s.id).join(" | ") + " (concurrent=" + picked.length + ")");

const runs = picked.map((style) => new Promise(async (resolve) => {
  const workDir = path.join(REELS_HOME, style.num + "_" + style.id);
  await fsp.mkdir(workDir, { recursive: true });
  const logFile = path.join(OUT_DIR, style.num + "_" + style.id + ".agent.log");
  const outStream = fs.createWriteStream(logFile, { flags: "w" });
  const env = { ...process.env, STYLE_ID: style.id, STYLE_NUM: style.num, WORK_DIR: workDir };
  const child = spawn(process.execPath, [path.join(REPO_ROOT, "infra", "agent", "run.mjs")], { env, cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] });
  const pipe = (stream, isErr) => {
    const rl = readline.createInterface({ input: stream });
    rl.on("line", (line) => { const l = "[" + style.num + " " + style.id + "] " + line; if (isErr) console.error(l); else console.log(l); outStream.write(l + "\n"); });
  };
  pipe(child.stdout, false); pipe(child.stderr, true);
  child.on("error", (e) => { const l = "[slot] failed to spawn agent " + style.id + ": " + e.message; console.error(l); outStream.write(l + "\n"); });
  child.on("close", (code) => {
    const finalFile = path.join(OUT_DIR, style.num + "_" + style.id + ".mp4");
    const metaFile = path.join(OUT_DIR, style.num + "_" + style.id + ".meta.json");
    let size = 0; try { size = fs.statSync(finalFile).size; } catch {}
    const ok = code === 0 && size > 20000 && fs.existsSync(metaFile);
    const line = "[slot] DONE style=" + style.id + " num=" + style.num + " exit=" + code + " ok=" + ok + " bytes=" + size + " elapsed=" + Math.round((Date.now() - started) / 1000) + "s";
    console.log("[slot] " + line); outStream.write(line + "\n"); outStream.end();
    resolve({ style, code, ok, size });
  });
}));

const results = await Promise.all(runs);
const okCount = results.filter((r) => r.ok).length;
console.log("[slot] SUMMARY " + okCount + "/" + results.length + " styles complete: " + results.map((r) => r.style.id + "=" + (r.ok ? "OK" : "FAIL(" + r.code + ")")).join(", "));
process.exitCode = okCount === results.length ? 0 : 1;
