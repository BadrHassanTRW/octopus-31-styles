#!/usr/bin/env node
// One autonomous style agent. Runs on a GitHub Actions Ubuntu runner (or locally for tests).
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

function reqEnv(name) { const v = process.env[name]; if (!v) throw new Error("missing env " + name); return v; }
const STYLE_ID = reqEnv("STYLE_ID");
const STYLE_NUM = reqEnv("STYLE_NUM");
const STYLE = STYLE_ID + " #" + STYLE_NUM;
const REPO_ROOT = process.env.REPO_ROOT || path.resolve(process.cwd());
const UPSTREAM_ROOT = process.env.UPSTREAM_ROOT || path.join(REPO_ROOT, "upstream");
const SKILLS_ROOT = process.env.SKILLS_ROOT || path.join(UPSTREAM_ROOT, "skills");
const SKILL_DIR = path.join(SKILLS_ROOT, STYLE_ID);
const REELS_HOME = process.env.REELS_HOME || path.join(REPO_ROOT, "reels");
const OUT_DIR = process.env.OUT_DIR || path.join(REPO_ROOT, "out");
const WORK_DIR = process.env.WORK_DIR || path.join(REELS_HOME, STYLE_NUM + "_" + STYLE_ID);
const FINAL_PATH = path.join(OUT_DIR, STYLE_NUM + "_" + STYLE_ID + ".mp4");
const META_PATH = path.join(OUT_DIR, STYLE_NUM + "_" + STYLE_ID + ".meta.json");
const API_KEY = reqEnv("COMMANDCODE_API_KEY");
const API_BASE = (process.env.COMMANDCODE_BASE_URL || "https://api.commandcode.ai/provider/v1").replace(/\/+$/, "");
const MODEL = process.env.AGENT_MODEL || "deepseek/deepseek-v4.1-flash";
const VISION_MODEL = process.env.AGENT_VISION_MODEL || "deepseek/deepseek-v4-flash-vision-exp";
const MAX_STEPS = Number(process.env.AGENT_MAX_STEPS || "170");
const TIME_LIMIT_MIN = Number(process.env.AGENT_TIME_LIMIT_MIN || "240");
const MAX_TOKENS = Number(process.env.AGENT_MAX_TOKENS || "8192");
const START = Date.now();
const DEADLINE = START + TIME_LIMIT_MIN * 60000;
const LOG_PREFIX = "[" + STYLE_NUM + " " + STYLE_ID + "]";
function log(...a) { process.stdout.write(LOG_PREFIX + " " + a.join(" ") + "\n"); }
function remainingMin() { return Math.max(0, Math.round((DEADLINE - Date.now()) / 60000)); }
function clipText(s, max = 20000) {
  s = String(s ?? "");
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.38), tail = max - head - 60;
  return s.slice(0, head) + "\n...[truncated " + (s.length - max) + " chars]...\n" + s.slice(-tail);
}
function cleanError(e) {
  let s = e && e.message ? e.message : String(e);
  return s.split(API_KEY).join("[redacted]").slice(0, 500);
}
await fsp.mkdir(WORK_DIR, { recursive: true });
await fsp.mkdir(OUT_DIR, { recursive: true });

const styles = JSON.parse(await fsp.readFile(path.join(REPO_ROOT, "infra", "styles.json"), "utf8"));
const meta = styles.find((s) => s.num === STYLE_NUM && s.id === STYLE_ID);
if (!meta) throw new Error("style not in styles.json: " + STYLE_NUM + " " + STYLE_ID);
const brief = await fsp.readFile(path.join(REPO_ROOT, "brief", "octopus-brief.md"), "utf8");

const modeGuidance = {
  "faceless": "This is a faceless style. Follow its SKILL.md as written, using zero-spend code-drawn visuals, repo assets, free TTS and programmatic graphics.",
  "presenter-dependent": "No filmed presenter exists. This style normally uses a talking speaker. Keep its signature layout, typography, motion, pacing and sound, but substitute a consistent ORIGINAL code-drawn illustrated octopus host (SVG/CSS/Canvas character — e.g. a stylised octopus narrator/cutout) and/or a faceless treatment. Never pretend this is real filmed footage. Record what changed and what was preserved in ADAPTATION.md and in the finish tool adaptation_notes.",
  "product-concept": "This style normally presents a real product. There is no real product here. Build an original, clearly-labelled concept interface in HTML (for example an OctoLab interactive octopus field guide). Make it feel like a real working interface, but never claim it is a real brand, app store download, price, availability or real company. Put that it is an original concept in the video end card or caption and in ADAPTATION.md / finish notes."
}[meta.mode];

const systemPrompt = [
"You are an autonomous, resourceful video director-editor agent working inside a fresh Ubuntu GitHub Actions runner. You are one of 31 style agents: produce ONE finished, polished, playable MP4 on the approved octopus topic, in the exact visual style of your assigned skill, at zero extra spend.",
"",
"TOOLS: run_shell, read_file, write_file, edit_file, list_dir, view_image, finish. Tools work in your project directory by default. run_shell starts a fresh bash for each call (it does not keep cd between calls unless you pass cwd). Every tool result ends with your remaining time. Use view_image on rendered stills for visual QA; it sends the image to a vision model and returns a description/critique.",
"",
"HOW TO WORK:",
"1. FIRST read " + SKILL_DIR + "/SKILL.md completely. Then read the docs/reference/example files it names (use list_dir and read_file; examples are valuable). The skill is the style contract.",
"2. Work only in your project dir (" + WORK_DIR + "). Copy any starter/template/example you want into your project. NEVER modify files under " + SKILLS_ROOT + " or " + UPSTREAM_ROOT + ". Never touch another style's project dir or the out dir except your own final file.",
"3. Build early, get a working baseline, then polish. If using HyperFrames directly: it is pinned to 0.10.41 (run: npx --yes hyperframes@0.10.41 ...). The HyperFrames skill docs were installed on this runner at ~/.claude/skills/hyperframes*; read the relevant one (hyperframes, hyperframes-core, hyperframes-cli, hyperframes-animation) if writing your own HTML/GSAP composition. Available runtimes: Node 22, npm, ffmpeg/ffprobe, Python 3.11 venv on PATH, git, curl. A system Chrome is installed. npx commands may download packages the first time.",
"4. If the skill's own engine is usable on Linux, prefer it. If it is macOS-only, fails, or is too heavy for the time budget, implement the closest faithful version with HTML/CSS/JS/GSAP + HyperFrames, ffmpeg and code-drawn art. Preserve the style's most recognisable signatures (layout, colour palette, type treatment, motion behaviour, sound design, safe-area rules). Document any deviation honestly.",
"5. AUDIO: prefer free local/online TTS only via edge-tts (installed on PATH): e.g. edge-tts --voice en-US-AndrewNeural --rate=-3% --file script.txt --write-media work/vo.mp3 ; convert with ffmpeg. Run edge-tts --list-voices to pick another English voice (e.g. en-US-AvaNeural, en-GB-RyanNeural, en-US-ChristopherNeural). Retry TTS 3 times if it fails. NEVER use ElevenLabs or any paid TTS. Music beds and SFX kits are in " + SKILLS_ROOT + "/reels-shared/kit (music, sfx, burns). Keep speech clear, avoid clipped words, include sound/music where the style expects it.",
"6. VISUALS: no image-generation API (no Gemini/OpenAI images). Use code-drawn SVG/CSS/Canvas, typographic layouts, repository fonts/assets, and free public-domain/CC0 media downloaded with curl only if genuinely useful. For any outside asset, record source URL + licence/author in ATTRIBUTION.md in your project; never use copyrighted stock, logos or music. No real brand marks; the concept product is original.",
"7. RENDER + QA: export final H.264 video with AAC audio where sound exists. Use ffprobe to verify codec, size, duration, resolution and audio stream. Snapshot at several timestamps across the film and inspect them with view_image; use hyperframes check / measure or ffmpeg checks where relevant. Fix visible overlap, clipped type, illegible contrast, blank frames, missing audio. Iterate at least one polish pass after the first complete render if time allows. Video must be real motion/film — not a static slide deck (unless the style itself calls for minimal motion).",
"8. DELIVER: copy/encode the final MP4 to EXACTLY " + FINAL_PATH + " (H.264, AAC, moov atom readable, duration per style, no zero-byte file). Optionally save a final cover still as " + OUT_DIR + "/" + STYLE_NUM + "_" + STYLE_ID + ".jpg. Then call finish(summary, adaptation_notes) ONLY after the file exists and ffprobe confirms it plays. Keep your project and notes in " + WORK_DIR + ".",
"",
"ZERO-SPEND RULES: no paid APIs, paid TTS, paid stock, paid render services or purchases. Do not search for or print credentials. Do not use external accounts. Only free installed tools, repo assets, code-drawn visuals, Edge TTS, public-domain media.",
"PACE: You have a hard wall-clock budget; the run ends at " + new Date(DEADLINE).toISOString() + ". Start building by ~25% of your budget, have a complete playable final by ~65%, then polish and re-export. Do not spend long stretches only reading. If something fails repeatedly, switch to a simpler approach that still reads as the style and finish the deliverable.",
"QUALITY BAR: a viewer scrolling a feed should recognise the intended style and learn something true and surprising about octopuses. Publishable finish, not a rough placeholder. Never use the incorrect line 'two hearts stop when it swims' — the corrected master brief is authoritative.",
"The master brief follows between <<<BRIEF>>> markers.",
"<<<BRIEF>>>",
brief,
"<<<END BRIEF>>>"
].join("\n");

const assignment = [
"STYLE ASSIGNMENT",
"- Number: " + STYLE_NUM,
"- Style id: " + STYLE_ID,
"- Group: " + meta.group,
"- Mode: " + meta.mode,
"- Skill directory (read-only): " + SKILL_DIR,
"- Upstream repository: " + UPSTREAM_ROOT,
"- Shared helpers: " + path.join(SKILLS_ROOT, "reels-shared") + " and " + path.join(SKILLS_ROOT, "motion-toolkit"),
"- Your project working directory: " + WORK_DIR,
"- Final MP4 must be: " + FINAL_PATH,
"- Metadata/sidecars folder: " + OUT_DIR,
"- Metadata sidecar path (runner writes it when you finish): " + META_PATH,
"- Required topic: octopus; working title: The octopus has three hearts — and its main heart stops when it swims.",
"",
"ADAPTATION GUIDANCE: " + modeGuidance,
"",
"Begin now: list the skill directory, read SKILL.md completely and the docs it names, write a short PLAN.md, then build."
].join("\n");
await fsp.writeFile(path.join(WORK_DIR, "TASK.md"), assignment + "\n\n" + brief, "utf8");

// ---------- child env without secrets ----------
function shellEnv() {
  const drop = /^(COMMANDCODE_API_KEY|GITHUB_TOKEN|GH_TOKEN|ACTIONS_RUNTIME_TOKEN|ACTIONS_ID_TOKEN_REQUEST_TOKEN|ACTIONS_RUNTIME_URL|ACTIONS_RESULTS_URL|ACTIONS_CACHE_URL|ACTIONS_CACHE_SERVICE_V2|ACTIONS_ID_TOKEN_REQUEST_URL)/i;
  const e = {};
  for (const [k, v] of Object.entries(process.env)) { if (!drop.test(k)) e[k] = v; }
  e.STYLE_ID = STYLE_ID; e.STYLE_NUM = STYLE_NUM; e.WORK_DIR = WORK_DIR; e.REELS_HOME = REELS_HOME; e.OUT_DIR = OUT_DIR; e.UPSTREAM_ROOT = UPSTREAM_ROOT; e.SKILLS_ROOT = SKILLS_ROOT; e.REPO_ROOT = REPO_ROOT; e.FINAL_PATH = FINAL_PATH;
  e.PYTHONUNBUFFERED = "1"; e.PIP_DISABLE_PIP_VERSION_CHECK = "1";
  return e;
}

function runShellCapture(command, cwd, timeoutSec) {
  return new Promise((resolve) => {
    const useShell = process.platform === "win32";
    const child = spawn(useShell ? "powershell.exe" : "bash", useShell ? ["-NoLogo", "-NoProfile", "-Command", command] : ["-lc", command], { cwd, env: shellEnv(), detached: !useShell, stdio: ["ignore", "pipe", "pipe"] });
    let oh = "", ot = "", eh = "", et = "", timedOut = false, done = false;
    const add = (chunk, isErr) => {
      const s = chunk.toString();
      if (isErr) { if (eh.length < 7000) eh += s.slice(0, 7000 - eh.length); et = (et + s).slice(-16000); }
      else { if (oh.length < 7000) oh += s.slice(0, 7000 - oh.length); ot = (ot + s).slice(-16000); }
    };
    child.stdout.on("data", (d) => add(d, false));
    child.stderr.on("data", (d) => add(d, true));
    let killer1 = null, killer2 = null;
    const timer = setTimeout(() => {
      timedOut = true;
      try { if (!useShell) process.kill(-child.pid, "SIGTERM"); else child.kill(); } catch {}
      killer1 = setTimeout(() => { try { if (!useShell) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch {} }, 4000);
      killer1.unref?.();
    }, Math.max(1, timeoutSec) * 1000);
    const finish = (code, err) => {
      if (done) return; done = true; clearTimeout(timer); if (killer1) clearTimeout(killer1); if (killer2) clearTimeout(killer2);
      const combine = (h, t) => { if (!t) return h; return t.startsWith(h) ? t : (h + "\n...[middle output omitted]...\n" + t); };
      resolve({ exit_code: code, timed_out: timedOut, error: err ? String(err.message || err) : null, stdout: clipText(combine(oh, ot), 15000), stderr: clipText(combine(eh, et), 15000) });
    };
    child.on("error", (e) => finish(-1, e));
    child.on("close", (code) => finish(code, null));
  });
}
function resolveUserPath(p, base = WORK_DIR) { return path.isAbsolute(p) ? p : path.resolve(base, p); }
function toolResult(obj) { return JSON.stringify(obj); }

async function handleTool(name, args) {
  if (name === "run_shell") {
    if (!args || typeof args.command !== "string") throw new Error("run_shell requires command string");
    const cwd = args.cwd ? resolveUserPath(args.cwd) : WORK_DIR;
    let d; try { d = await fsp.stat(cwd); } catch { throw new Error("cwd not found: " + cwd); }
    if (!d.isDirectory()) throw new Error("cwd not a directory: " + cwd);
    let ts = Number(args.timeout_seconds || 180); if (!isFinite(ts)) ts = 180; ts = Math.max(1, Math.min(1800, ts));
    ts = Math.min(ts, Math.max(1, Math.floor((DEADLINE - Date.now()) / 1000)));
    log("STEP shell: " + clipText(args.command.replace(/\s+/g, " "), 240) + " (timeout " + ts + "s)");
    const result = await runShellCapture(args.command, cwd, ts);
    if (result.stdout) log("  out: " + clipText(result.stdout.replace(/\s+/g, " "), 260));
    if (result.stderr) log("  err: " + clipText(result.stderr.replace(/\s+/g, " "), 260));
    log("  exit=" + result.exit_code + " timedOut=" + result.timed_out + " elapsed=" + Math.round((Date.now() - t0) / 1000) + "s");
    return toolResult(result);
  }
  if (name === "read_file") {
    const fp = resolveUserPath(String(args.path || ""));
    let st; try { st = await fsp.stat(fp); } catch { throw new Error("cannot read (not found): " + fp); }
    if (st.isDirectory()) throw new Error("path is a directory, use list_dir: " + fp);
    let txt = await fsp.readFile(fp, "utf8");
    let lines = txt.split(/\r?\n/);
    const offset = Math.max(1, Number(args.offset || 1));
    const limit = Math.min(2000, Math.max(1, Number(args.limit || 500)));
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    let out = "File: " + fp + " (total " + lines.length + " lines, showing " + offset + "-" + (offset + slice.length - 1) + ")\n" + slice.map((l, i) => String(offset + i).padStart(4, " ") + "| " + (l.length > 2000 ? l.slice(0, 2000) + " …[line clipped]" : l)).join("\n");
    log("STEP read_file " + clipText(fp, 150) + " lines=" + offset + "+" + slice.length);
    return clipText(out, 24000);
  }
  if (name === "write_file") {
    const fp = resolveUserPath(String(args.path || ""));
    const content = String(args.content ?? "");
    await fsp.mkdir(path.dirname(fp), { recursive: true });
    await fsp.writeFile(fp, content, "utf8");
    log("STEP write_file " + clipText(fp, 160) + " bytes=" + content.length);
    return toolResult({ ok: true, path: fp, bytes: content.length });
  }
  if (name === "edit_file") {
    const fp = resolveUserPath(String(args.path || ""));
    let txt; try { txt = await fsp.readFile(fp, "utf8"); } catch { throw new Error("cannot edit, file not found: " + fp); }
    const oldS = String(args.old_text ?? ""), newS = String(args.new_text ?? "");
    if (!oldS) throw new Error("edit_file needs non-empty old_text");
    if (!txt.includes(oldS)) throw new Error("old_text not found in " + fp);
    const out = args.replace_all ? txt.split(oldS).join(newS) : txt.replace(oldS, newS);
    await fsp.writeFile(fp, out, "utf8");
    const n = args.replace_all ? txt.split(oldS).length - 1 : 1;
    log("STEP edit_file " + clipText(fp, 160) + " replacements=" + n);
    return toolResult({ ok: true, path: fp, replacements: n });
  }
  if (name === "list_dir") {
    const dir = resolveUserPath(String(args.path || WORK_DIR));
    const ents = await fsp.readdir(dir, { withFileTypes: true });
    ents.sort((a, b) => a.name.localeCompare(b.name));
    const max = 200;
    const rows = ents.slice(0, max).map((e) => { let sz = ""; if (e.isFile()) { try { sz = " " + fs.statSync(path.join(dir, e.name)).size + "b"; } catch {} } return (e.isDirectory() ? "DIR  " : "FILE ") + e.name + sz; });
    log("STEP list_dir " + clipText(dir, 160) + " entries=" + ents.length);
    return "Directory: " + dir + " (" + ents.length + " entries" + (ents.length > max ? ", first " + max : "") + ")\n" + rows.join("\n");
  }
  if (name === "view_image") {
    return await handleViewImage(args);
  }
  if (name === "finish") {
    const summary = String(args.summary || "finished");
    const notes = String(args.adaptation_notes || "");
    let st; try { st = await fsp.stat(FINAL_PATH); } catch { throw new Error("FINAL OUTPUT MISSING: " + FINAL_PATH + ". Create the final MP4 there before calling finish."); }
    if (!st.isFile() || st.size < 20000) throw new Error("FINAL OUTPUT too small (" + st.size + " bytes): " + FINAL_PATH + ". Render a real video first.");
    const probe = await ffprobe(FINAL_PATH);
    if (!probe.hasVideo) throw new Error("FINAL OUTPUT has no valid video stream: " + JSON.stringify(probe).slice(0, 500));
    if (probe.duration < 2) throw new Error("FINAL OUTPUT duration too short: " + probe.duration);
    const metaOut = Object.assign({ style_id: STYLE_ID, style_num: STYLE_NUM, title: String(args.title || "The octopus has three hearts — and its main heart stops when it swims"), summary, adaptation_notes: notes, mode: meta.mode, group: meta.group, final_file: path.basename(FINAL_PATH), finished_at: new Date().toISOString(), duration_seconds: probe.duration, width: probe.width, height: probe.height, fps: probe.fps, video_codec: probe.videoCodec, audio_codec: probe.audioCodec, has_audio: probe.hasAudio, bytes: st.size, sha256: crypto.createHash("sha256").update(await fsp.readFile(FINAL_PATH)).digest("hex") }, {});
    await fsp.writeFile(META_PATH, JSON.stringify(metaOut, null, 2) + "\n", "utf8");
    log("FINISHED " + FINAL_PATH + " bytes=" + st.size + " probe=" + JSON.stringify(probe));
    return { __finish: true, content: toolResult({ ok: true, final: FINAL_PATH, bytes: st.size, probe }) };
  }
  throw new Error("unknown tool: " + name);
}

async function ffprobe(file) {
  const r = await runShellCapture("ffprobe -v error -print_format json -show_format -show_streams " + JSON.stringify(file), WORK_DIR, 60);
  if (r.exit_code !== 0) throw new Error("ffprobe failed: " + r.stderr.slice(0, 300));
  let j; try { j = JSON.parse(r.stdout); } catch { throw new Error("ffprobe returned non-JSON"); }
  const streams = j.streams || [];
  const v = streams.find((s) => s.codec_type === "video"); const a = streams.find((s) => s.codec_type === "audio");
  let fps = 0; if (v && v.r_frame_rate) { const [n, d] = v.r_frame_rate.split("/").map(Number); if (d) fps = Math.round((n / d) * 100) / 100; }
  return { duration: Number(j.format?.duration || v?.duration || 0), width: v?.width || 0, height: v?.height || 0, fps, videoCodec: v?.codec_name || "", audioCodec: a?.codec_name || "", hasVideo: Boolean(v), hasAudio: Boolean(a), bytes: Number(j.format?.size || 0) };
}

async function handleViewImage(args) {
  const fp = resolveUserPath(String(args.path || ""));
  const st = await fsp.stat(fp);
  if (!st.isFile()) throw new Error("view_image: not a file: " + fp);
  if (st.size > 6 * 1024 * 1024) throw new Error("view_image: image too large (>6MB); resize it first (e.g. ffmpeg scale)");
  const ext = path.extname(fp).toLowerCase();
  const mime = ext === ".png" ? "image/png" : (ext === ".webp" ? "image/webp" : "image/jpeg");
  const b64 = (await fsp.readFile(fp)).toString("base64");
  const q = String(args.question || "You are a strict video art director doing visual QA. Describe exactly what you see in this rendered frame: layout, legibility, subject, colour, any overlap, clipping, off-screen elements, empty areas, or low-contrast text. Then give concise actionable fixes if needed.");
  log("STEP view_image " + clipText(fp, 160) + " (" + Math.round(st.size / 1024) + " KB)");
  const body = { model: VISION_MODEL, messages: [{ role: "user", content: [{ type: "text", text: q }, { type: "image_url", image_url: { url: "data:" + mime + ";base64," + b64 } }] }], max_tokens: 1600, temperature: 0.1 };
  const resp = await requestChat(body, 4);
  const out = resp.choices?.[0]?.message?.content || "(vision model returned no text)";
  log("  vision: " + clipText(out.replace(/\s+/g, " "), 240));
  return "Visual QA of " + path.basename(fp) + ":\n" + clipText(out, 4500);
}

async function requestChat(body, tries = 8) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    if (Date.now() > DEADLINE + 90000) throw new Error("deadline exceeded while waiting for model");
    try {
      const res = await fetch(API_BASE + "/chat/completions", { method: "POST", headers: { Authorization: "Bearer " + API_KEY, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(900000) });
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { data = null; }
      if (res.ok && data && data.choices) return data;
      const msg = data && data.error ? (data.error.message || JSON.stringify(data.error)) : text.slice(0, 400);
      lastErr = new Error("model HTTP " + res.status + ": " + msg);
      if (res.status === 429 || res.status >= 500 || res.status === 408 || res.status === 409) { const wait = Math.min(90000, (i + 1) * 3000) + Math.floor(Math.random() * 1500); log("model retry " + (i + 1) + "/" + tries + " after HTTP " + res.status + ", wait " + Math.round(wait / 1000) + "s"); await new Promise((r) => setTimeout(r, wait)); continue; }
      throw lastErr;
    } catch (e) {
      lastErr = e;
      if (String(e.message || e).startsWith("model HTTP")) throw e;
      log("model network error attempt " + (i + 1) + "/" + tries + ": " + cleanError(e) + "; retrying");
      await new Promise((r) => setTimeout(r, Math.min(60000, 2000 * (i + 1))));
    }
  }
  throw lastErr || new Error("model request failed");
}

const toolsSpec = [
  { type: "function", function: { name: "run_shell", description: "Run a bash command in the project dir (or optional cwd). Returns exit_code, stdout (tail-preserving), stderr and timed_out. Each call starts a fresh shell. Use for ffmpeg, Python, node/npx, rendering, snapshots, file inspection. Keep commands non-interactive. Max timeout 1800s.", parameters: { type: "object", properties: { command: { type: "string" }, timeout_seconds: { type: "integer", minimum: 1, maximum: 1800 }, cwd: { type: "string", description: "Optional directory (relative to project dir or absolute)" } }, required: ["command"] } } },
  { type: "function", function: { name: "read_file", description: "Read a UTF-8 text file (skill docs, source, logs) with line numbers. Use offset/limit for big files.", parameters: { type: "object", properties: { path: { type: "string" }, offset: { type: "integer", minimum: 1 }, limit: { type: "integer", minimum: 1, maximum: 2000 } }, required: ["path"] } } },
  { type: "function", function: { name: "write_file", description: "Create or fully overwrite a text file (code, HTML, scripts, notes). Prefer this over shell heredocs for authoring files.", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } } },
  { type: "function", function: { name: "edit_file", description: "Replace an exact literal text snippet in a file. Returns error if old_text is not found. Use replace_all for every occurrence.", parameters: { type: "object", properties: { path: { type: "string" }, old_text: { type: "string" }, new_text: { type: "string" }, replace_all: { type: "boolean" } }, required: ["path", "old_text", "new_text"] } } },
  { type: "function", function: { name: "list_dir", description: "List files and subdirectories with sizes.", parameters: { type: "object", properties: { path: { type: "string" } }, required: [] } } },
  { type: "function", function: { name: "view_image", description: "Visually inspect a rendered PNG/JPG/WebP still (<=6MB). Sends it to a vision model and returns a description plus critique. Use after rendering snapshots; ask focused questions if you like.", parameters: { type: "object", properties: { path: { type: "string" }, question: { type: "string" } }, required: ["path"] } } },
  { type: "function", function: { name: "finish", description: "Call ONLY when the final MP4 exists at the exact FINAL_PATH and ffprobe confirms a valid video. Verifies the file, writes the metadata sidecar and ends your run. adaptation_notes must honestly list deviations/presenter substitution/product-concept handling.", parameters: { type: "object", properties: { summary: { type: "string" }, adaptation_notes: { type: "string" }, title: { type: "string" } }, required: ["summary", "adaptation_notes"] } } }
];

const messages = [{ role: "system", content: systemPrompt }, { role: "user", content: assignment }];
let finished = false, emptyTurns = 0, t0 = Date.now();
log("START model=" + MODEL + " vision=" + VISION_MODEL + " budgetMin=" + TIME_LIMIT_MIN + " steps=" + MAX_STEPS + " final=" + FINAL_PATH);
for (let step = 1; step <= MAX_STEPS && !finished; step++) {
  if (Date.now() > DEADLINE) { log("DEADLINE reached before finish at step " + step); break; }
  let data;
  try {
    const body = { model: MODEL, messages, tools: toolsSpec, tool_choice: "auto", max_tokens: MAX_TOKENS, temperature: 0.35 };
    data = await requestChat(body, 8);
  } catch (e) { log("MODEL FAILED: " + cleanError(e)); break; }
  const choice = data.choices && data.choices[0]; const msg = choice && choice.message;
  if (!msg) { log("MODEL returned no message"); break; }
  const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  const assistant = { role: "assistant", content: msg.content || "" };
  if (toolCalls.length) assistant.tool_calls = toolCalls;
  if (msg.reasoning_content) assistant.reasoning_content = msg.reasoning_content;
  if (!assistant.tool_calls && msg.reasoning_content) assistant.reasoning_content = msg.reasoning_content;
  messages.push(assistant);
  const usage = data.usage || {};
  log("STEP " + step + "/" + MAX_STEPS + " " + (choice.finish_reason || "?") + " tools=" + toolCalls.map((c) => c.function?.name).join(",") + " tokens=" + (usage.total_tokens || usage.prompt_tokens + usage.completion_tokens || "?") + " elapsed=" + Math.round((Date.now() - START) / 1000) + "s remaining=" + remainingMin() + "min msgs=" + messages.length);
  if (!toolCalls.length) {
    emptyTurns++;
    const note = msg.content ? clipText(msg.content.replace(/\s+/g, " "), 350) : "(empty)";
    log("  assistant text: " + note);
    if (emptyTurns >= 3) { log("three consecutive turns without a tool call; stopping"); break; }
    messages.push({ role: "user", content: "You did not call a tool. Continue with your next concrete tool call. If the final MP4 is complete at " + FINAL_PATH + ", call finish now; otherwise keep building." });
    continue;
  }
  emptyTurns = 0;
  for (const tc of toolCalls) {
    const name = tc.function?.name || ""; let args = {};
    try { args = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {}; } catch { args = null; }
    let content = "";
    if (args === null) content = "ERROR: could not parse tool arguments as JSON. Re-issue the call with valid JSON.";
    else {
      try { const result = await handleTool(name, args); if (result && typeof result === "object" && result.__finish) { content = result.content; finished = true; } else { content = typeof result === "string" ? result : JSON.stringify(result); } }
      catch (e) { content = "TOOL ERROR (" + name + "): " + cleanError(e); log("TOOL ERROR " + name + ": " + cleanError(e)); }
    }
    if (!finished) content = String(content) + "\n[tool=" + name + " step=" + step + "; ~" + remainingMin() + " min remaining]";
    messages.push({ role: "tool", tool_call_id: tc.id, content: clipText(String(content), 20000) });
    if (finished) break;
  }
  if (step === MAX_STEPS - 8 && !finished) messages.push({ role: "user", content: "You are near the step limit. Wrap up: if a playable H.264 MP4 is not already at the final path, export/copy your best complete version there NOW, verify with ffprobe, then call finish." });
}
if (!finished) {
  let st = null; try { st = fs.statSync(FINAL_PATH); } catch {}
  log("END incomplete (no finish call). final_exists=" + Boolean(st) + (st ? " bytes=" + st.size : "") + " elapsed=" + Math.round((Date.now() - START) / 1000) + "s");
  process.exitCode = 1;
} else {
  log("END ok elapsed=" + Math.round((Date.now() - START) / 1000) + "s");
  process.exitCode = 0;
}
