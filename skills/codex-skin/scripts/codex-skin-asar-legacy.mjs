#!/usr/bin/env node
/**
 * codex-skin — one-command theme (skin) switcher for the OpenAI Codex desktop app (macOS).
 *
 * How it works
 * ------------
 * The Codex app is an Electron app whose UI lives in Resources/app.asar (webview/index.html).
 * Electron's "EmbeddedAsarIntegrityValidation" fuse is enabled, so the SHA256 of the asar
 * header is pinned in Info.plist (ElectronAsarIntegrity) and every file inside the asar
 * carries its own SHA256 in the header. This tool:
 *
 *   1. Backs up the pristine app.asar / Info.plist / main executable / CodeResources
 *      (per app version, so auto-updates are handled).
 *   2. Rewrites app.asar *from the pristine backup*: the themed webview/index.html is
 *      appended to the data region and the header entry (size/offset/integrity) is updated.
 *   3. Updates the ElectronAsarIntegrity hash in Info.plist.
 *   4. Re-signs the bundle ad-hoc (`codesign --force --sign -`) so macOS accepts the change.
 *   5. Restarts the app.
 *
 * `revert` restores the four backed-up files byte-for-byte, which restores the original
 * Apple signature exactly.
 *
 * Theme format (a directory):
 *   skin.css   required — CSS injected as <style> into the app (style-src 'unsafe-inline' is allowed)
 *   skin.js    optional — JS injected as <script>; its sha256 is appended to the CSP meta tag
 *   assets/    optional — images referenced from skin.css as url("asset:filename.png"),
 *              inlined as data: URIs at apply time (CSP allows img-src data: https:)
 *   meta.json  optional — { "name": "...", "description": "..." }
 *
 * Usage:
 *   node codex-skin.mjs list
 *   node codex-skin.mjs status
 *   node codex-skin.mjs apply <theme-name | /path/to/theme-dir | /path/to/skin.css> [--no-restart]
 *   node codex-skin.mjs revert [--no-restart]
 *   node codex-skin.mjs restart
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = path.resolve(__dirname, '..');
const HOME = os.homedir();
const SKIN_HOME = path.join(HOME, '.codex', 'skins');
const STATE_FILE = path.join(SKIN_HOME, 'state.json');
const USER_THEMES_DIR = path.join(SKIN_HOME, 'themes');
const BUILTIN_THEMES_DIR = path.join(SKILL_ROOT, 'themes');
const BUNDLE_ID = 'com.openai.codex';
const ASAR_REL = 'Contents/Resources/app.asar';
const TARGET_FILE = 'webview/index.html';

// ---------------------------------------------------------------------------
// small utils
// ---------------------------------------------------------------------------

const log = (m) => console.log(`[codex-skin] ${m}`);
const fail = (m) => { console.error(`[codex-skin] ERROR: ${m}`); process.exit(1); };
const sha256hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sha256b64 = (buf) => crypto.createHash('sha256').update(buf).digest('base64');

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return null; }
}
function writeState(s) {
  fs.mkdirSync(SKIN_HOME, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
}

// ---------------------------------------------------------------------------
// app discovery
// ---------------------------------------------------------------------------

function plistRaw(plist, key) {
  return execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist], { encoding: 'utf8' }).trim();
}

function findApp() {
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
    try {
      if (plistRaw(plist, 'CFBundleIdentifier') === BUNDLE_ID) return app;
    } catch { /* ignore */ }
  }
  fail(`Codex desktop app (bundle id ${BUNDLE_ID}) not found. Set CODEX_APP_PATH to the .app path.`);
}

function appInfo(app) {
  const plist = path.join(app, 'Contents/Info.plist');
  const version = plistRaw(plist, 'CFBundleVersion');
  const executable = plistRaw(plist, 'CFBundleExecutable');
  return { app, plist, version, executable, asar: path.join(app, ASAR_REL) };
}

function isPristineSignature(app) {
  const out = execSync(`codesign -dv ${JSON.stringify(app)} 2>&1 || true`, { encoding: 'utf8' });
  return /TeamIdentifier=\w{6,}/.test(out) && !/TeamIdentifier=not set/.test(out);
}

// ---------------------------------------------------------------------------
// asar format
// ---------------------------------------------------------------------------

function readAsarHeader(file) {
  const fd = fs.openSync(file, 'r');
  const pickle = Buffer.alloc(16);
  fs.readSync(fd, pickle, 0, 16, 0);
  const headerLen = pickle.readUInt32LE(12);
  const headerBuf = Buffer.alloc(headerLen);
  fs.readSync(fd, headerBuf, 0, headerLen, 16);
  fs.closeSync(fd);
  const alignedLen = headerLen + ((4 - (headerLen % 4)) % 4);
  return {
    header: JSON.parse(headerBuf.toString('utf8')),
    headerBuf,
    dataStart: 16 + alignedLen,
  };
}

function asarEntry(header, filePath) {
  let node = header;
  for (const part of filePath.split('/')) {
    node = node.files?.[part];
    if (!node) fail(`"${filePath}" not found inside app.asar`);
  }
  return node;
}

function readAsarFile(file, filePath) {
  const { header, dataStart } = readAsarHeader(file);
  const entry = asarEntry(header, filePath);
  if (entry.unpacked) fail(`"${filePath}` + '" is unpacked; not supported');
  const buf = Buffer.alloc(entry.size);
  const fd = fs.openSync(file, 'r');
  fs.readSync(fd, buf, 0, entry.size, dataStart + Number(entry.offset));
  fs.closeSync(fd);
  return buf;
}

function fileIntegrity(buf) {
  const blockSize = 4 * 1024 * 1024;
  const blocks = [];
  for (let i = 0; i < buf.length; i += blockSize) {
    blocks.push(sha256hex(buf.subarray(i, Math.min(i + blockSize, buf.length))));
  }
  if (blocks.length === 0) blocks.push(sha256hex(Buffer.alloc(0)));
  return { algorithm: 'SHA256', hash: sha256hex(buf), blockSize, blocks };
}

/**
 * Produce a new asar at destPath: identical to srcPath except `filePath` now
 * contains `newContent` (appended at the end of the data region; the header
 * entry is repointed). Returns the new header hash for Info.plist.
 */
function rewriteAsar(srcPath, destPath, filePath, newContent) {
  const { header, dataStart } = readAsarHeader(srcPath);
  const srcSize = fs.statSync(srcPath).size;
  const entry = asarEntry(header, filePath);
  entry.size = newContent.length;
  entry.offset = String(srcSize - dataStart); // append position, relative to data region
  entry.integrity = fileIntegrity(newContent);

  const headerStr = Buffer.from(JSON.stringify(header), 'utf8');
  const headerHash = sha256hex(headerStr);
  const padding = (4 - (headerStr.length % 4)) % 4;
  const pickle = Buffer.alloc(16);
  pickle.writeUInt32LE(4, 0);
  pickle.writeUInt32LE(headerStr.length + padding + 8, 4);
  pickle.writeUInt32LE(headerStr.length + padding + 4, 8);
  pickle.writeUInt32LE(headerStr.length, 12);

  const out = fs.openSync(destPath, 'w');
  fs.writeSync(out, pickle);
  fs.writeSync(out, headerStr);
  if (padding) fs.writeSync(out, Buffer.alloc(padding));
  // stream-copy the original data region, then append the new file content
  const src = fs.openSync(srcPath, 'r');
  const CHUNK = 16 * 1024 * 1024;
  const chunk = Buffer.alloc(CHUNK);
  let pos = dataStart;
  while (pos < srcSize) {
    const n = fs.readSync(src, chunk, 0, Math.min(CHUNK, srcSize - pos), pos);
    fs.writeSync(out, chunk, 0, n);
    pos += n;
  }
  fs.writeSync(out, newContent);
  fs.closeSync(src);
  fs.closeSync(out);
  return headerHash;
}

// ---------------------------------------------------------------------------
// backup / restore
// ---------------------------------------------------------------------------

const BACKUP_FILES = (info) => ([
  ['Contents/Resources/app.asar', 'app.asar'],
  ['Contents/Info.plist', 'Info.plist'],
  [`Contents/MacOS/${info.executable}`, 'executable'],
  ['Contents/_CodeSignature/CodeResources', 'CodeResources'],
]);

function backupDir(info) {
  return path.join(SKIN_HOME, 'backup', info.version);
}

function ensureBackup(info) {
  const dir = backupDir(info);
  if (fs.existsSync(path.join(dir, 'app.asar'))) return dir;
  if (!isPristineSignature(info.app)) {
    fail(`No backup for version ${info.version} and the app signature is not the original one.\n` +
      `Reinstall/update the Codex app first, then re-run.`);
  }
  log(`backing up pristine app files (version ${info.version}) -> ${dir}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, name] of BACKUP_FILES(info)) {
    fs.copyFileSync(path.join(info.app, rel), path.join(dir, name));
  }
  // prune backups of older versions (superseded by app auto-update)
  for (const v of fs.readdirSync(path.join(SKIN_HOME, 'backup'))) {
    if (v !== info.version) fs.rmSync(path.join(SKIN_HOME, 'backup', v), { recursive: true, force: true });
  }
  return dir;
}

function restoreBackup(info) {
  const dir = backupDir(info);
  if (!fs.existsSync(path.join(dir, 'app.asar'))) {
    fail(`No backup found for version ${info.version}. If the app misbehaves, reinstall it from openai.com.`);
  }
  for (const [rel, name] of BACKUP_FILES(info)) {
    const tmp = path.join(info.app, rel + '.skin-tmp');
    fs.copyFileSync(path.join(dir, name), tmp);
    fs.renameSync(tmp, path.join(info.app, rel));
  }
}

// ---------------------------------------------------------------------------
// theme handling
// ---------------------------------------------------------------------------

function themeDirs() {
  const dirs = [];
  for (const base of [BUILTIN_THEMES_DIR, USER_THEMES_DIR]) {
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base)) {
      const dir = path.join(base, name);
      if (fs.existsSync(path.join(dir, 'skin.css'))) dirs.push({ name, dir, user: base === USER_THEMES_DIR });
    }
  }
  return dirs;
}

function resolveTheme(arg) {
  // path to a css file
  if (arg.endsWith('.css') && fs.existsSync(arg)) {
    return { name: path.basename(arg, '.css'), dir: path.dirname(arg), cssFile: arg };
  }
  // path to a theme dir
  if (fs.existsSync(path.join(arg, 'skin.css'))) {
    return { name: path.basename(arg), dir: arg, cssFile: path.join(arg, 'skin.css') };
  }
  // named theme (user themes shadow built-ins)
  const all = themeDirs();
  const found = all.filter((t) => t.name === arg).sort((a, b) => Number(a.user) - Number(b.user)).pop();
  if (found) return { ...found, cssFile: path.join(found.dir, 'skin.css') };
  fail(`Theme "${arg}" not found. Available: ${all.map((t) => t.name).join(', ') || '(none)'}`);
}

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.avif': 'image/avif',
};

function loadThemeCss(theme) {
  let css = fs.readFileSync(theme.cssFile, 'utf8');
  // inline `asset:xxx` references as data: URIs
  css = css.replace(/(["'(])asset:([^"')]+)(["')])/g, (m, open, name, close) => {
    const assetPath = path.join(theme.dir, 'assets', name);
    if (!fs.existsSync(assetPath)) fail(`Theme asset not found: ${assetPath}`);
    const mime = MIME[path.extname(name).toLowerCase()] || 'application/octet-stream';
    const data = fs.readFileSync(assetPath).toString('base64');
    return `${open}data:${mime};base64,${data}${close}`;
  });
  return css;
}

function buildInjectedHtml(pristineHtml, theme) {
  const css = loadThemeCss(theme);
  const jsFile = path.join(theme.dir, 'skin.js');
  const js = fs.existsSync(jsFile) ? fs.readFileSync(jsFile, 'utf8') : null;

  let inject = `\n<style id="agent-skin-css" data-skin="${theme.name}">\n${css}\n</style>\n`;
  let html = pristineHtml;

  if (js) {
    const wrapped = `document.documentElement.classList.add("skin-${theme.name}");` +
      `window.addEventListener("DOMContentLoaded",()=>{try{\n${js}\n}catch(e){console.error("[skin]",e)}});`;
    // allow our inline script through the CSP meta tag
    const hash = `'sha256-${sha256b64(Buffer.from(wrapped, 'utf8'))}'`;
    html = html.replace(/(script-src )/, `$1${hash} `);
    if (!html.includes(hash)) fail('Could not add script hash to the CSP meta tag');
    inject += `<script id="agent-skin-js">${wrapped}</script>\n`;
  }

  if (!html.includes('</head>')) fail('index.html has no </head>; app layout changed?');
  return html.replace('</head>', `${inject}</head>`);
}

// ---------------------------------------------------------------------------
// sign / restart
// ---------------------------------------------------------------------------

function setPlistAsarHash(plist, hexHash) {
  execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :ElectronAsarIntegrity:Resources/app.asar:hash ${hexHash}`, plist]);
}

function resign(app) {
  execFileSync('codesign', ['--force', '--sign', '-', app], { stdio: 'pipe' });
  execFileSync('codesign', ['--verify', app], { stdio: 'pipe' });
}

function isRunning() {
  try {
    const out = execSync(`osascript -e 'application id "${BUNDLE_ID}" is running'`, { encoding: 'utf8' }).trim();
    return out === 'true';
  } catch { return false; }
}

function restartApp(info) {
  if (isRunning()) {
    log('quitting Codex app...');
    try { execSync(`osascript -e 'tell application id "${BUNDLE_ID}" to quit'`, { stdio: 'pipe' }); } catch { /* ignore */ }
    for (let i = 0; i < 30 && isRunning(); i++) execSync('sleep 0.5');
  }
  log('launching Codex app...');
  execFileSync('open', [info.app]);
}

// ---------------------------------------------------------------------------
// commands
// ---------------------------------------------------------------------------

function cmdList() {
  const state = readState();
  const themes = themeDirs();
  if (themes.length === 0) { log('no themes found'); return; }
  for (const t of themes) {
    let desc = '';
    try { desc = JSON.parse(fs.readFileSync(path.join(t.dir, 'meta.json'), 'utf8')).description ?? ''; } catch { /* optional */ }
    const active = state?.theme === t.name ? ' *ACTIVE*' : '';
    console.log(`  ${t.name}${t.user ? ' (user)' : ''}${active}  ${desc}`);
  }
}

function cmdStatus() {
  const info = appInfo(findApp());
  const state = readState();
  console.log(`app:       ${info.app} (version ${info.version})`);
  console.log(`signature: ${isPristineSignature(info.app) ? 'original (pristine)' : 'ad-hoc (patched)'}`);
  console.log(`theme:     ${state?.version === info.version && state?.theme ? state.theme : '(none)'}`);
  console.log(`backup:    ${fs.existsSync(path.join(backupDir(info), 'app.asar')) ? backupDir(info) : '(none yet)'}`);
}

function cmdApply(themeArg, opts) {
  const info = appInfo(findApp());
  const theme = resolveTheme(themeArg);
  const backup = ensureBackup(info);

  log(`applying theme "${theme.name}" to Codex ${info.version}`);
  const pristineAsar = path.join(backup, 'app.asar');
  const pristineHtml = readAsarFile(pristineAsar, TARGET_FILE).toString('utf8');
  const themedHtml = Buffer.from(buildInjectedHtml(pristineHtml, theme), 'utf8');

  // restore pristine Info.plist first so we always patch from a known base
  fs.copyFileSync(path.join(backup, 'Info.plist'), info.plist);

  const tmpAsar = info.asar + '.skin-tmp';
  const headerHash = rewriteAsar(pristineAsar, tmpAsar, TARGET_FILE, themedHtml);
  fs.renameSync(tmpAsar, info.asar);
  setPlistAsarHash(info.plist, headerHash);
  log('re-signing app (ad-hoc)...');
  resign(info.app);

  writeState({ version: info.version, theme: theme.name, appliedAt: new Date().toISOString() });
  log(`theme "${theme.name}" applied.`);
  if (!opts.noRestart) restartApp(info);
  else log('restart the Codex app to see it.');
}

function cmdRevert(opts) {
  const info = appInfo(findApp());
  log(`restoring pristine app files for version ${info.version}...`);
  restoreBackup(info);
  execFileSync('codesign', ['--verify', info.app], { stdio: 'pipe' });
  writeState({ version: info.version, theme: null, revertedAt: new Date().toISOString() });
  log('original app (and its Apple signature) fully restored.');
  if (!opts.noRestart) restartApp(info);
}

// ---------------------------------------------------------------------------

const [cmd, ...rest] = process.argv.slice(2);
const opts = { noRestart: rest.includes('--no-restart') };
const args = rest.filter((a) => !a.startsWith('--'));

switch (cmd) {
  case 'list': cmdList(); break;
  case 'status': cmdStatus(); break;
  case 'apply': args[0] ? cmdApply(args[0], opts) : fail('usage: apply <theme>'); break;
  case 'revert': cmdRevert(opts); break;
  case 'restart': restartApp(appInfo(findApp())); break;
  default:
    console.log('usage: codex-skin.mjs <list|status|apply <theme>|revert|restart> [--no-restart]');
    process.exit(cmd ? 1 : 0);
}
