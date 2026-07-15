#!/usr/bin/env node
/**
 * codex-skin — one-command "skin" switcher for the OpenAI Codex desktop app (macOS).
 *
 * Signature-safe design (no asar patching, no re-signing, no re-auth):
 *   Codex is an Electron app. This tool launches it with `--remote-debugging-port`
 *   and runs a small background daemon that injects the active theme's CSS/JS over
 *   the Chrome DevTools Protocol. The app bundle is never modified, so the original
 *   Apple signature — and every TCC/keychain grant tied to it — stays intact, and
 *   Codex auto-updates never need re-patching.
 *
 * Themes live in ~/.codex/skins/themes/<name>/ (user) or the skill's themes/ (built-in):
 *   skin.css   required — injected as <style>; overrides design tokens + adds visuals
 *   skin.js    optional — runs in-page with a `CodexSkin` helper for immersive DOM
 *              (hero banners, background art, brand text, stickers)
 *   assets/    optional — images; referenced as url("asset:name.png") in CSS or
 *              CodexSkin.asset("name.png") in JS; inlined as data: URIs (CSP-safe)
 *   meta.json  optional — { "name": "...", "description": "..." }
 *
 * Commands:
 *   apply <theme>     set + live-apply a theme (starts the daemon / launches Codex if needed)
 *   list              list available themes
 *   status            show daemon / app / theme status
 *   start             start the daemon (launch or attach Codex with the debug port)
 *   stop              stop the daemon and remove the injected skin from the running app
 *   restart-app       quit + relaunch Codex with the debug port
 *   install           install a LaunchAgent so themes are always on (auto-start at login)
 *   uninstall         remove the LaunchAgent
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PORT, SKIN_HOME, STATE_FILE, ACTIVE_FILE, DAEMON_PID_FILE, DAEMON_LOG_FILE,
  HOME, log, fail, ensureHome, readJson, writeJson,
  appInfo, isRunning, quitApp, launchWithPort, probePort,
  themeDirs, resolveTheme, buildPayload,
} from './shared.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DAEMON = path.join(__dirname, 'daemon.mjs');
const AGENT_LABEL = 'com.codex-skin.daemon';
const AGENT_PLIST = path.join(HOME, 'Library/LaunchAgents', `${AGENT_LABEL}.plist`);
const NODE = process.execPath;

// --------------------------------------------------------------------------
// daemon lifecycle
// --------------------------------------------------------------------------
function daemonPid() {
  if (!fs.existsSync(DAEMON_PID_FILE)) return null;
  const pid = Number(fs.readFileSync(DAEMON_PID_FILE, 'utf8').trim());
  if (!pid) return null;
  try { process.kill(pid, 0); return pid; } catch { return null; }
}
function daemonRunning() { return daemonPid() != null; }

function startDaemon() {
  if (daemonRunning()) return false;
  ensureHome();
  const out = fs.openSync(DAEMON_LOG_FILE, 'a');
  const child = spawn(NODE, [DAEMON], { detached: true, stdio: ['ignore', out, out] });
  child.unref();
  return true;
}

function stopDaemon() {
  const pid = daemonPid();
  if (pid) { try { process.kill(pid, 'SIGTERM'); } catch { /* ignore */ } }
  try { fs.unlinkSync(DAEMON_PID_FILE); } catch { /* ignore */ }
  return pid != null;
}

// one-shot CDP eval into every page target (used by stop to strip the skin)
async function evalAllTargets(expression) {
  const port = DEFAULT_PORT;
  if (!(await probePort(port, 1000))) return 0;
  let targets;
  try { targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl); }
  catch { return 0; }
  let n = 0;
  for (const t of targets) {
    try {
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
      await new Promise((res) => {
        ws.onmessage = () => res();
        ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression } }));
        setTimeout(res, 1500);
      });
      ws.close(); n++;
    } catch { /* ignore */ }
  }
  return n;
}

const STRIP_JS = `(function(){try{document.getElementById('codex-skin-css')?.remove();document.querySelectorAll('[data-codex-skin-id]').forEach(n=>n.remove());if(window.__codexSkinTimer){clearInterval(window.__codexSkinTimer);window.__codexSkinTimer=null;}window.__codexSkinJsSig=undefined;document.documentElement.removeAttribute('data-codex-skin');}catch(e){}})();`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Make sure Codex is running WITH the debug port so the daemon can inject.
// `open --args` only passes the flag on a cold launch, so relaunch if it's
// already open without it.
async function ensureCodexWithPort() {
  const info = appInfo();
  const portOpen = await probePort(DEFAULT_PORT, 1000);
  if (portOpen) return;
  if (isRunning(info)) {
    log('Codex is open without the debug port — relaunching once to enable skinning…');
    quitApp(info);
    await sleep(600);
  } else {
    log('launching Codex with skin injection…');
  }
  launchWithPort(info, DEFAULT_PORT);
  for (let i = 0; i < 40; i++) { await sleep(500); if (await probePort(DEFAULT_PORT, 500)) break; }
}

// --------------------------------------------------------------------------
// commands
// --------------------------------------------------------------------------
function setActive(theme) {
  ensureHome();
  const info = appInfo();
  writeJson(ACTIVE_FILE, { theme, at: new Date().toISOString() });
  writeJson(STATE_FILE, { theme, version: info.version, at: new Date().toISOString() });
}

async function cmdApply(themeArg) {
  const theme = resolveTheme(themeArg);          // validates existence
  buildPayload(theme);                            // validates assets/CSS
  setActive(theme.name);

  const wasDaemon = daemonRunning();
  if (wasDaemon && await probePort(DEFAULT_PORT, 1000)) {
    // daemon picks up active.json via fs.watch and live-switches — no restart
    log(`theme "${theme.name}" applied live (no restart).`);
    return;
  }

  if (!wasDaemon) startDaemon();
  await ensureCodexWithPort();
  log(`done. theme "${theme.name}" is active and will persist across reloads/updates.`);
}

function cmdList() {
  const active = readJson(ACTIVE_FILE)?.theme;
  const themes = themeDirs();
  if (!themes.length) { log('no themes found'); return; }
  for (const t of themes) {
    let desc = '';
    try { desc = JSON.parse(fs.readFileSync(path.join(t.dir, 'meta.json'), 'utf8')).description ?? ''; } catch { /* optional */ }
    console.log(`  ${t.name}${t.user ? ' (user)' : ''}${active === t.name ? '  *ACTIVE*' : ''}  ${desc}`);
  }
}

async function cmdStatus() {
  const info = appInfo();
  const active = readJson(ACTIVE_FILE)?.theme || '(none)';
  const portOpen = await probePort(DEFAULT_PORT, 1000);
  console.log(`app:        ${info.app} (version ${info.version})`);
  console.log(`app running: ${isRunning(info) ? 'yes' : 'no'}`);
  console.log(`debug port:  ${portOpen ? `open (${DEFAULT_PORT})` : 'closed'}`);
  console.log(`daemon:      ${daemonRunning() ? `running (pid ${daemonPid()})` : 'stopped'}`);
  console.log(`theme:       ${active}`);
  console.log(`auto-start:  ${fs.existsSync(AGENT_PLIST) ? 'installed (LaunchAgent)' : 'not installed'}`);
}

async function cmdStart() {
  const started = startDaemon();
  log(started ? 'skin daemon started.' : 'skin daemon already running.');
  await ensureCodexWithPort();
  log('Codex is running with skin injection.');
}

async function cmdStop() {
  stopDaemon();
  const n = await evalAllTargets(STRIP_JS);
  log(`skin daemon stopped${n ? `; removed skin from ${n} window(s)` : ''}. App and its signature untouched.`);
}

function cmdRestartApp() {
  const info = appInfo();
  quitApp(info);
  launchWithPort(info, DEFAULT_PORT);
  log('Codex relaunched with the debug port.');
}

function cmdInstall() {
  fs.mkdirSync(path.dirname(AGENT_PLIST), { recursive: true });
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${NODE}</string><string>${DAEMON}</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${DAEMON_LOG_FILE}</string>
  <key>StandardErrorPath</key><string>${DAEMON_LOG_FILE}</string>
</dict></plist>
`;
  fs.writeFileSync(AGENT_PLIST, plist);
  try { execFileSync('launchctl', ['unload', AGENT_PLIST], { stdio: 'ignore' }); } catch { /* not loaded yet */ }
  execFileSync('launchctl', ['load', AGENT_PLIST]);
  log(`auto-start installed (${AGENT_LABEL}). The skin daemon now runs at login and keeps Codex themed.`);
}

function cmdUninstall() {
  if (fs.existsSync(AGENT_PLIST)) {
    try { execFileSync('launchctl', ['unload', AGENT_PLIST], { stdio: 'ignore' }); } catch { /* ignore */ }
    fs.unlinkSync(AGENT_PLIST);
  }
  stopDaemon();
  log('auto-start removed and daemon stopped.');
}

// --------------------------------------------------------------------------
const [cmd, ...rest] = process.argv.slice(2);
const args = rest.filter((a) => !a.startsWith('--'));

switch (cmd) {
  case 'apply': args[0] ? await cmdApply(args[0]) : fail('usage: apply <theme>'); break;
  case 'list': cmdList(); break;
  case 'status': await cmdStatus(); break;
  case 'start': await cmdStart(); break;
  case 'stop': await cmdStop(); break;
  case 'restart-app': cmdRestartApp(); break;
  case 'install': cmdInstall(); break;
  case 'uninstall': cmdUninstall(); break;
  case 'revert': await cmdStop(); try { fs.unlinkSync(ACTIVE_FILE); } catch {} log('reverted to unthemed (daemon stopped, skin removed).'); break;
  default:
    console.log('usage: codex-skin.mjs <apply <theme>|list|status|start|stop|restart-app|install|uninstall|revert>');
    process.exit(cmd ? 1 : 0);
}
