// codex-skin daemon — injects the active theme into Codex over the Chrome
// DevTools Protocol. Never touches app.asar, the bundle, or the signature.
//
// Responsibilities:
//   1. Keep Codex running WITH the CDP debug port (relaunch once if it was
//      opened without it), so injection is always possible.
//   2. Inject the active theme into every page target, self-healing across
//      React re-renders, and re-inject when targets change (reload/new window).
//   3. Live-switch themes when active.json changes — no restart, no reload.
//
// Run: node daemon.mjs   (foreground; the CLI spawns it detached)

import fs from 'node:fs';
import {
  DEFAULT_PORT, ACTIVE_FILE, STATE_FILE, DAEMON_PID_FILE, DAEMON_LOG_FILE, SKIN_HOME,
  appInfo, isRunning, quitApp, launchWithPort, probePort, resolveTheme, buildPayload,
  readJson, ensureHome,
} from './shared.mjs';
import { buildBootstrap } from './runtime.mjs';

const PORT = DEFAULT_PORT;
const INFO = appInfo();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString().slice(11, 19);
// The CLI/LaunchAgent redirect our stdout to DAEMON_LOG_FILE, so just write there.
function logline(m) { process.stdout.write(`${now()} ${m}\n`); }

// --------------------------------------------------------------------------
// minimal CDP session (one WebSocket per page target)
// --------------------------------------------------------------------------
class Session {
  constructor(target) {
    this.target = target;
    this.id = target.id;
    this.ws = null;
    this.msgId = 0;
    this.pending = new Map();
    this.injectScriptId = null;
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
let bootstrap = '';         // current injectable script
let themeName = '(none)';
let relaunchedForPort = false;

function loadPayload() {
  const active = readJson(ACTIVE_FILE) || readJson(STATE_FILE) || {};
  const name = active.theme;
  if (!name) { bootstrap = ''; themeName = '(none)'; return false; }
  try {
    const payload = buildPayload(resolveTheme(name));
    bootstrap = buildBootstrap(payload);
    themeName = name;
    return true;
  } catch (e) {
    logline(`failed to load theme "${name}": ${e.message}`);
    bootstrap = ''; themeName = '(none)';
    return false;
  }
}

async function pageTargets() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(2000) });
    return (await r.json()).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  } catch { return []; }
}

async function injectSession(s) {
  if (!bootstrap) return;
  // persist across the app's own full reloads...
  try {
    if (s.injectScriptId == null) {
      await s.send('Page.enable');
      const res = await s.send('Page.addScriptToEvaluateOnNewDocument', { source: bootstrap });
      s.injectScriptId = res?.identifier ?? 'set';
    }
  } catch (e) { /* Page domain optional */ }
  // ...and apply to the currently-loaded document now.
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
    s = new Session(t);
    try {
      await s.connect();
      await injectSession(s);
      sessions.set(t.id, s);
      logline(`injected "${themeName}" into target ${t.id.slice(0, 8)}`);
    } catch (e) {
      s.close();
    }
  }
  // prune sessions whose target vanished
  for (const [id, s] of sessions) {
    if (!seen.has(id)) { s.close(); sessions.delete(id); }
  }
}

// push a (possibly new) theme to all live sessions without reloading the page
async function pushToAll() {
  for (const s of sessions.values()) {
    if (!s.alive) continue;
    try {
      // refresh the doc-start script too
      if (s.injectScriptId != null && s.injectScriptId !== 'set') {
        try { await s.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: s.injectScriptId }); } catch {}
        s.injectScriptId = null;
      } else { s.injectScriptId = null; }
      await injectSession(s);
    } catch (e) { /* will re-inject on next sweep */ }
  }
}

// keep Codex alive with the debug port
async function reconcileApp() {
  const running = isRunning(INFO);
  const portOpen = await probePort(PORT, 1200);
  if (running && portOpen) { relaunchedForPort = false; return; }
  if (running && !portOpen && !relaunchedForPort) {
    // opened without our flag → relaunch once with the port (one-time blip)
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

  // live theme switching: watch active.json
  let debounce = null;
  try {
    fs.watch(SKIN_HOME, (_ev, file) => {
      if (file !== 'active.json') return;
      clearTimeout(debounce);
      debounce = setTimeout(async () => {
        const prev = themeName;
        if (loadPayload() && themeName !== prev) {
          logline(`theme changed: ${prev} -> ${themeName} (live)`);
          await pushToAll();
        } else if (themeName !== prev) {
          logline(`theme cleared`);
        }
      }, 150);
    });
  } catch (e) { logline(`watch failed: ${e.message}`); }

  let tick = 0;
  for (;;) {
    try {
      if (tick % 2 === 0) await reconcileApp(); // every ~1.4s
      if (await probePort(PORT, 800)) await sweepTargets();
    } catch (e) { logline(`loop error: ${e.message}`); }
    tick++;
    await sleep(700);
  }
}

process.on('SIGTERM', () => { try { fs.unlinkSync(DAEMON_PID_FILE); } catch {} process.exit(0); });
process.on('SIGINT', () => { try { fs.unlinkSync(DAEMON_PID_FILE); } catch {} process.exit(0); });

main().catch((e) => { logline(`fatal: ${e.stack || e}`); process.exit(1); });
