// codex-skin daemon — injects the active theme into Codex over the Chrome
// DevTools Protocol. Never touches app.asar, the bundle, or the signature.
//
// Responsibilities:
//   1. Keep Codex running WITH the CDP debug port (relaunch once if it was
//      opened without it), so injection is always possible.
//   2. Inject the active theme (and the in-app 🎨 switcher) into every page
//      target, self-healing across React re-renders, and re-inject when
//      targets change (reload/new window).
//   3. Live-switch themes when active.json changes — no restart, no reload.
//   4. Handle the in-app switcher: the page calls the CDP binding
//      `__codexSkinSwitch({theme})`; the daemon persists + pushes it.
//
// Run: node daemon.mjs   (foreground; the CLI spawns it detached)

import fs from 'node:fs';
import { execSync } from 'node:child_process';
import {
  DEFAULT_PORT, ACTIVE_FILE, DAEMON_PID_FILE, SKIN_HOME,
  appInfo, isRunning, quitApp, launchWithPort, probePort, resolveTheme, buildPayload,
  listThemesWithMeta, readJson, writeJson, ensureHome,
} from './shared.mjs';
import { buildBootstrap } from './runtime.mjs';

const PORT = DEFAULT_PORT;
const INFO = appInfo();
const BINDING = '__codexSkinSwitch';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString().slice(11, 19);
// The CLI/LaunchAgent redirect our stdout to the log file, so just write there.
function logline(m) { process.stdout.write(`${now()} ${m}\n`); }

// --------------------------------------------------------------------------
// minimal CDP session (one WebSocket per page target)
// --------------------------------------------------------------------------
class Session {
  constructor(target, onEvent) {
    this.target = target;
    this.id = target.id;
    this.onEvent = onEvent;
    this.ws = null;
    this.msgId = 0;
    this.pending = new Map();
    this.primed = false; // Page/Runtime domains + binding installed
    this.alive = false;
  }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.target.webSocketDebuggerUrl);
      this.ws = ws;
      ws.onopen = () => { this.alive = true; resolve(); };
      ws.onerror = (e) => { this.alive = false; reject(e?.error || new Error('ws error')); };
      ws.onclose = () => { this.alive = false; };
      ws.onmessage = (m) => {
        let d; try { d = JSON.parse(m.data); } catch { return; }
        if (d.id && this.pending.has(d.id)) {
          const { resolve, reject } = this.pending.get(d.id);
          this.pending.delete(d.id);
          d.error ? reject(new Error(d.error.message)) : resolve(d.result);
        } else if (d.method) {
          try { this.onEvent?.(this, d.method, d.params); } catch { /* ignore */ }
        }
      };
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!this.alive) return reject(new Error('dead'));
      const id = ++this.msgId;
      this.pending.set(id, { resolve, reject });
      try { this.ws.send(JSON.stringify({ id, method, params })); }
      catch (e) { this.pending.delete(id); return reject(e); }
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 6000);
    });
  }
  close() { try { this.ws?.close(); } catch { /* ignore */ } this.alive = false; }
}

// --------------------------------------------------------------------------
// state
// --------------------------------------------------------------------------
const sessions = new Map(); // target.id -> Session
let bootstrap = '';         // current injectable script (theme + switcher)
let themeName = '(none)';
let relaunchedForPort = false;
let lastHealthyAt = Date.now(); // last time any renderer answered an evaluate
let lastWedgeRestartAt = 0;

function loadPayload() {
  const active = readJson(ACTIVE_FILE) || {};
  const name = active.theme || null;
  const themes = listThemesWithMeta();
  let payload = { name: '', css: '', js: '', assets: {} };
  if (name) {
    try { payload = buildPayload(resolveTheme(name)); }
    catch (e) { logline(`failed to load theme "${name}": ${e.message}`); }
  }
  bootstrap = buildBootstrap(payload, themes);
  themeName = payload.name || '(none)';
}

async function pageTargets() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(2000) });
    return (await r.json()).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  } catch { return []; }
}

// in-app switcher clicked → persist only; the active.json watcher does the
// single push (avoids double-evaluating the bootstrap in quick succession,
// which is gentler on the renderer's inspector)
function onSessionEvent(_s, method, params) {
  if (method !== 'Runtime.bindingCalled' || params?.name !== BINDING) return;
  let req = {};
  try { req = JSON.parse(params.payload || '{}'); } catch { /* ignore */ }
  const name = req.theme || null;
  logline(`switcher: ${themeName} -> ${name || '(none)'}`);
  writeJson(ACTIVE_FILE, { theme: name, at: new Date().toISOString() });
}

async function injectSession(s) {
  if (!s.primed) {
    try { await s.send('Runtime.enable'); } catch { /* ignore */ }
    try { await s.send('Runtime.addBinding', { name: BINDING }); } catch { /* may exist */ }
    // best-effort persistence across the app's own reloads (flaky on app://,
    // the sweep loop below is the real safety net)
    try { await s.send('Page.enable'); await s.send('Page.addScriptToEvaluateOnNewDocument', { source: bootstrap }); } catch { /* optional */ }
    s.primed = true;
  }
  await s.send('Runtime.evaluate', { expression: bootstrap, awaitPromise: false, returnByValue: false });
}

async function sweepTargets() {
  const targets = await pageTargets();
  const seen = new Set();
  for (const t of targets) {
    seen.add(t.id);
    let s = sessions.get(t.id);
    if (s && s.alive) continue;
    if (s) { s.close(); sessions.delete(t.id); }
    s = new Session(t, onSessionEvent);
    try {
      await s.connect();
      await injectSession(s);
      sessions.set(t.id, s);
      lastHealthyAt = Date.now();
      logline(`injected "${themeName}" into target ${t.id.slice(0, 8)}`);
    } catch (e) {
      s.close();
    }
  }
  for (const [id, s] of sessions) {
    if (!seen.has(id)) { s.close(); sessions.delete(id); }
  }
}

// While the display sleeps, macOS may suspend the renderer entirely — CDP goes
// quiet but recovers on wake. Don't count that as a wedge.
function displayAwake() {
  try {
    const out = execSync(
      `python3 -c "import Quartz,sys;sys.stdout.write(str(Quartz.CGDisplayIsAsleep(Quartz.CGMainDisplayID())))"`,
      { encoding: 'utf8', timeout: 4000 },
    ).trim();
    return out === '0';
  } catch { return true; } // if unsure, assume awake
}

// Renderers can wedge (e.g. App Nap suspension gone wrong): the target still
// lists in /json but never answers CDP commands. Ping periodically; if nothing
// has answered for 90s while the app claims to be up (and the display is on),
// relaunch it once.
async function healthCheck() {
  let anyOk = false;
  for (const s of sessions.values()) {
    if (!s.alive) continue;
    try { await s.send('Runtime.evaluate', { expression: '1', returnByValue: true }); anyOk = true; }
    catch { /* unresponsive */ }
  }
  if (anyOk || sessions.size === 0) { if (anyOk) lastHealthyAt = Date.now(); return; }
  if (!displayAwake()) { lastHealthyAt = Date.now(); return; } // suspended, not wedged
  const wedgedFor = Date.now() - lastHealthyAt;
  if (wedgedFor > 90_000 && Date.now() - lastWedgeRestartAt > 10 * 60_000 && isRunning(INFO)) {
    logline(`renderer unresponsive for ${Math.round(wedgedFor / 1000)}s — relaunching Codex`);
    lastWedgeRestartAt = Date.now();
    lastHealthyAt = Date.now();
    for (const [id, s] of sessions) { s.close(); sessions.delete(id); }
    quitApp(INFO, { hard: true });
    await sleep(800);
    launchWithPort(INFO, PORT);
  }
}

// push the current bootstrap to all live sessions without reloading anything
async function pushToAll() {
  for (const s of sessions.values()) {
    if (!s.alive) continue;
    try { await s.send('Runtime.evaluate', { expression: bootstrap, awaitPromise: false, returnByValue: false }); }
    catch { /* will re-inject on next sweep */ }
  }
}

// keep Codex alive with the debug port
async function reconcileApp() {
  const running = isRunning(INFO);
  const portOpen = await probePort(PORT, 1200);
  if (running && portOpen) { relaunchedForPort = false; return; }
  if (running && !portOpen && !relaunchedForPort) {
    logline('Codex running without debug port — relaunching with it once');
    relaunchedForPort = true;
    quitApp(INFO);
    await sleep(800);
    launchWithPort(INFO, PORT);
  } else if (!running) {
    relaunchedForPort = false;
  }
}

// --------------------------------------------------------------------------
// main loop
// --------------------------------------------------------------------------
async function main() {
  ensureHome();
  fs.writeFileSync(DAEMON_PID_FILE, String(process.pid));
  loadPayload();
  logline(`daemon up (pid ${process.pid}, port ${PORT}, theme "${themeName}")`);

  // live theme switching from the CLI: watch active.json
  let debounce = null;
  try {
    fs.watch(SKIN_HOME, (_ev, file) => {
      if (file !== 'active.json') return;
      clearTimeout(debounce);
      debounce = setTimeout(async () => {
        const prev = bootstrap;
        loadPayload();
        if (bootstrap !== prev) {
          logline(`theme now "${themeName}" (live)`);
          await pushToAll();
        }
      }, 150);
    });
  } catch (e) { logline(`watch failed: ${e.message}`); }

  let tick = 0;
  for (;;) {
    try {
      if (tick % 2 === 0) await reconcileApp(); // every ~1.4s
      if (await probePort(PORT, 800)) await sweepTargets();
      if (tick % 12 === 0) await healthCheck(); // every ~8.4s
    } catch (e) { logline(`loop error: ${e.message}`); }
    tick++;
    await sleep(700);
  }
}

process.on('SIGTERM', () => { try { fs.unlinkSync(DAEMON_PID_FILE); } catch {} process.exit(0); });
process.on('SIGINT', () => { try { fs.unlinkSync(DAEMON_PID_FILE); } catch {} process.exit(0); });

main().catch((e) => { logline(`fatal: ${e.stack || e}`); process.exit(1); });
