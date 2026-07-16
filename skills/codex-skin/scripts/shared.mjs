// Shared helpers for codex-skin: app discovery/launch, theme loading, state.
// No third-party deps — Node built-ins + global fetch/WebSocket (Node >= 20).

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, execSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SKILL_ROOT = path.resolve(__dirname, '..');
export const HOME = os.homedir();
export const SKIN_HOME = path.join(HOME, '.codex', 'skins');
export const STATE_FILE = path.join(SKIN_HOME, 'state.json');
export const ACTIVE_FILE = path.join(SKIN_HOME, 'active.json'); // watched by the daemon for live switching
export const USER_THEMES_DIR = path.join(SKIN_HOME, 'themes');
export const BUILTIN_THEMES_DIR = path.join(SKILL_ROOT, 'themes');
// Canonical home for user-made themes (kept out of the skill repo so personal
// material — e.g. celebrity photos — never lands in git). Override: AGENT_SKINS_DIR.
export const AGENT_SKINS_THEMES_DIR = path.join(
  process.env.AGENT_SKINS_DIR || path.join(HOME, 'agent-skins'), 'themes');
export const BUNDLE_ID = 'com.openai.codex';
export const DEFAULT_PORT = Number(process.env.CODEX_SKIN_PORT || 9333);
export const DAEMON_PID_FILE = path.join(SKIN_HOME, 'daemon.pid');
export const DAEMON_LOG_FILE = path.join(SKIN_HOME, 'daemon.log');

export const log = (m) => console.log(`[codex-skin] ${m}`);
export const fail = (m) => { console.error(`[codex-skin] ERROR: ${m}`); process.exit(1); };

export function ensureHome() { fs.mkdirSync(SKIN_HOME, { recursive: true }); }

export function readJson(file, dflt = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return dflt; }
}
export function writeJson(file, obj) {
  ensureHome();
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}

// --------------------------------------------------------------------------
// app discovery / lifecycle
// --------------------------------------------------------------------------

function plistRaw(plist, key) {
  return execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist], { encoding: 'utf8' }).trim();
}

export function findApp() {
  const candidates = [
    process.env.CODEX_APP_PATH,
    '/Applications/ChatGPT.app',
    '/Applications/Codex.app',
    path.join(HOME, 'Applications/ChatGPT.app'),
    path.join(HOME, 'Applications/Codex.app'),
  ].filter(Boolean);
  for (const app of candidates) {
    const plist = path.join(app, 'Contents/Info.plist');
    if (!fs.existsSync(plist)) continue;
    try { if (plistRaw(plist, 'CFBundleIdentifier') === BUNDLE_ID) return app; } catch { /* ignore */ }
  }
  fail(`Codex desktop app (bundle id ${BUNDLE_ID}) not found. Set CODEX_APP_PATH to the .app path.`);
}

export function appInfo(app = findApp()) {
  const plist = path.join(app, 'Contents/Info.plist');
  return {
    app, plist,
    version: plistRaw(plist, 'CFBundleVersion'),
    executable: plistRaw(plist, 'CFBundleExecutable'),
    execPath: path.join(app, 'Contents/MacOS', plistRaw(plist, 'CFBundleExecutable')),
  };
}

export function isRunning(info = appInfo()) {
  try {
    execSync(`pgrep -f ${JSON.stringify(info.execPath)}`, { stdio: 'pipe' });
    return true;
  } catch { return false; }
}

export function quitApp(info = appInfo(), { hard = false } = {}) {
  if (!isRunning(info)) return;
  try { execSync(`osascript -e 'tell application id "${BUNDLE_ID}" to quit'`, { stdio: 'pipe' }); } catch { /* ignore */ }
  for (let i = 0; i < 40 && isRunning(info); i++) execSync('sleep 0.25');
  if (hard && isRunning(info)) {
    try { execSync(`pkill -f ${JSON.stringify(info.execPath)}`, { stdio: 'pipe' }); } catch { /* ignore */ }
    for (let i = 0; i < 20 && isRunning(info); i++) execSync('sleep 0.25');
  }
}

// Launch the app fresh with the CDP debug port. `open --args` only passes args
// on a COLD launch, so callers must quit first if the app is already running.
export function launchWithPort(info = appInfo(), port = DEFAULT_PORT) {
  spawn('open', ['-a', info.app, '--args', `--remote-debugging-port=${port}`], {
    detached: true, stdio: 'ignore',
  }).unref();
}

export function launchPlain(info = appInfo()) {
  spawn('open', ['-a', info.app], { detached: true, stdio: 'ignore' }).unref();
}

// Is the CDP endpoint reachable on `port`?
export async function probePort(port = DEFAULT_PORT, timeoutMs = 1500) {
  try {
    const ctrl = AbortSignal.timeout(timeoutMs);
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctrl });
    return r.ok;
  } catch { return false; }
}

// --------------------------------------------------------------------------
// theme loading
// --------------------------------------------------------------------------

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.avif': 'image/avif',
};

// Scan order = precedence order (later wins on name clash):
// builtin (skill repo) < ~/agent-skins/themes (user-made) < ~/.codex/skins/themes (local overrides).
const THEME_SOURCES = [
  { base: BUILTIN_THEMES_DIR, source: 'builtin', priority: 0 },
  { base: AGENT_SKINS_THEMES_DIR, source: 'agent-skins', priority: 1 },
  { base: USER_THEMES_DIR, source: 'codex-user', priority: 2 },
];

export function themeDirs() {
  const byName = new Map();
  for (const { base, source, priority } of THEME_SOURCES) {
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base)) {
      if (name.startsWith('_') || name.startsWith('.')) continue;
      const dir = path.join(base, name);
      if (!fs.existsSync(path.join(dir, 'skin.css'))) continue;
      const prev = byName.get(name);
      if (!prev || priority > prev.priority) {
        byName.set(name, { name, dir, source, priority, user: priority > 0 });
      }
    }
  }
  return [...byName.values()];
}

// [{name, description, preview?}] for the in-app switcher gallery.
// Preview resolution: <theme>/preview.svg|png, else meta.preview (a file in
// assets/), inlined as a data URI.
export function listThemesWithMeta() {
  return themeDirs().map((t) => {
    let meta = {};
    try { meta = JSON.parse(fs.readFileSync(path.join(t.dir, 'meta.json'), 'utf8')); } catch { /* optional */ }
    let preview = null;
    const candidates = [
      path.join(t.dir, 'preview.svg'),
      path.join(t.dir, 'preview.png'),
      meta.preview ? path.join(t.dir, 'assets', meta.preview) : null,
    ].filter(Boolean);
    for (const f of candidates) {
      if (fs.existsSync(f)) {
        const mime = MIME[path.extname(f).toLowerCase()] || 'image/svg+xml';
        preview = `data:${mime};base64,${fs.readFileSync(f).toString('base64')}`;
        break;
      }
    }
    return { name: t.name, description: meta.description ?? '', preview };
  });
}

export function resolveTheme(arg) {
  if (arg.endsWith('.css') && fs.existsSync(arg)) return { name: path.basename(arg, '.css'), dir: path.dirname(arg), cssFile: arg };
  if (fs.existsSync(path.join(arg, 'skin.css'))) return { name: path.basename(arg), dir: arg, cssFile: path.join(arg, 'skin.css') };
  const all = themeDirs();
  const found = all.find((t) => t.name === arg); // themeDirs already dedupes by precedence
  if (found) return { ...found, cssFile: path.join(found.dir, 'skin.css') };
  fail(`Theme "${arg}" not found. Available: ${all.map((t) => t.name).join(', ') || '(none)'}`);
}

function assetDataUri(dir, name) {
  const p = path.join(dir, 'assets', name);
  if (!fs.existsSync(p)) fail(`Theme asset not found: ${p}`);
  const mime = MIME[path.extname(name).toLowerCase()] || 'application/octet-stream';
  return `data:${mime};base64,${fs.readFileSync(p).toString('base64')}`;
}

// Build the full injectable payload for a theme. Assets referenced as
// `asset:filename` inside skin.css (and available to skin.js via
// CodexSkin.asset('filename')) are inlined as data: URIs — CSP allows img-src data:.
export function buildPayload(theme) {
  let css = fs.readFileSync(theme.cssFile, 'utf8');
  const assets = {};
  const assetsDir = path.join(theme.dir, 'assets');
  if (fs.existsSync(assetsDir)) {
    for (const f of fs.readdirSync(assetsDir)) {
      if (fs.statSync(path.join(assetsDir, f)).isFile()) assets[f] = assetDataUri(theme.dir, f);
    }
  }
  css = css.replace(/(["'(])asset:([^"')]+)(["')])/g, (_m, open, name, close) => {
    const uri = assets[name] || assetDataUri(theme.dir, name);
    return `${open}${uri}${close}`;
  });
  const jsFile = path.join(theme.dir, 'skin.js');
  const js = fs.existsSync(jsFile) ? fs.readFileSync(jsFile, 'utf8') : '';
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(path.join(theme.dir, 'meta.json'), 'utf8')); } catch { /* optional */ }
  return { name: theme.name, css, js, assets, meta };
}
