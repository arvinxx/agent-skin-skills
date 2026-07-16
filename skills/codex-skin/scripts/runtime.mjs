// The in-page runtime injected into Codex via CDP. Everything here runs inside
// the Electron renderer. It is built into a single self-executing string by
// buildBootstrap() and (re)evaluated by the daemon.
//
// Design goals:
//  - self-healing: a 1s tick + MutationObserver re-applies the <style> and
//    re-mounts immersive DOM whenever React re-renders wipe them.
//  - live-switchable: when the theme signature changes, old skin DOM is torn
//    down and the new theme's JS runs fresh.
//  - immersive-ready: exposes a small `CodexSkin` API so theme JS can mount
//    hero banners, background art, brand text, stickers — all idempotent.
//  - in-app switcher: a 🎨 button (bottom-right) opens a theme panel; picking
//    one calls the CDP binding `__codexSkinSwitch`, which the daemon handles.

import crypto from 'node:crypto';

// The runtime function, stringified and shipped to the renderer.
//
// CSP nuance that shapes the structure below: the page has no 'unsafe-eval',
// but code evaluated through CDP (Runtime.evaluate) is exempt. So theme JS
// (`new Function`) MUST run during this direct evaluation — never from the
// keep-alive timer (a timer task is normal page context and eval is blocked).
// The timer only maintains styles/mounts, and it dispatches through
// window.__codexSkinFns so each re-injection swaps in fresh closures (no
// stale-signature flip-flops from old timers).
function RUNTIME() {
  const P = window.__codexSkin;
  const SIG = P.sig;

  // ---- CodexSkin helper API (stable across ticks) ----
  if (!window.CodexSkin) {
    const registry = new Map();
    const readyWaiters = [];
    function ensureMount(id) {
      const spec = registry.get(id);
      if (!spec) return null;
      let el = document.querySelector('[data-codex-skin-id="' + id + '"]');
      if (el && el.isConnected) {
        if (spec.update) { try { spec.update(el); } catch (e) {} }
        return el;
      }
      const parent = typeof spec.parent === 'function' ? spec.parent() : spec.parent;
      if (!parent) return null;
      el = spec.factory();
      if (!el) return null;
      el.setAttribute('data-codex-skin-id', id);
      if (spec.prepend) parent.insertBefore(el, parent.firstChild);
      else parent.appendChild(el);
      return el;
    }
    function elFromHtml(html) {
      const t = document.createElement('template');
      t.innerHTML = typeof html === 'function' ? html() : html;
      return t.content.firstElementChild;
    }
    function normalize(spec) {
      if (spec.html && !spec.factory) spec.factory = () => elFromHtml(spec.html);
      return spec;
    }
    window.CodexSkin = {
      asset(name) { return (window.__codexSkin.assets || {})[name] || ''; },
      // low-level: mount({ id, parent, factory|html, prepend, update }) — idempotent, self-healing
      mount(spec) { registry.set(spec.id, normalize(spec)); return ensureMount(spec.id); },
      // ---- immersive presets (author-friendly; anchors handled for you) ----
      // full-width hero banner — sits above the home empty-state greeting when
      // present, otherwise at the top of the main content area
      hero(html, opts = {}) {
        return this.mount({
          id: 'hero', prepend: true, html,
          parent: () => {
            const h = document.querySelector('.heading-xl');
            if (h && h.parentElement) return h.parentElement;
            return document.querySelector('.app-shell-main-content-frame') || document.querySelector('main.main-surface') || document.querySelector('main');
          },
          ...opts,
        });
      },
      // a brand label pinned to the top-center of the window (title bar area)
      brand(html, opts = {}) { return this.mount({ id: 'brand', parent: () => document.body, html, ...opts }); },
      // a fixed decorative element (corner sticker, mascot, badge). id namespaced.
      sticker(id, html, opts = {}) { return this.mount({ id: 'sticker-' + id, parent: () => document.body, html, ...opts }); },
      onReady(selector, cb) { readyWaiters.push({ selector, cb, done: false }); },
      q(s) { return document.querySelector(s); },
      _tick() {
        for (const id of registry.keys()) ensureMount(id);
        for (const w of readyWaiters) {
          if (w.done) continue;
          const el = document.querySelector(w.selector);
          if (el) { w.done = true; try { w.cb(el); } catch (e) {} }
        }
      },
      _reset() { registry.clear(); readyWaiters.length = 0; },
    };
  }

  // ---- style application (reads live window.__codexSkin, safe from any tick) ----
  function ensureStyle() {
    const D = window.__codexSkin;
    let s = document.getElementById('codex-skin-css');
    if (!s) {
      s = document.createElement('style');
      s.id = 'codex-skin-css';
      (document.head || document.documentElement).appendChild(s);
    }
    if (s.getAttribute('data-sig') !== D.sig || s.textContent !== D.css) {
      s.textContent = D.css;
      s.setAttribute('data-sig', D.sig);
    }
    // keep it last in <head> so it wins the cascade
    const head = document.head;
    if (head && s.parentNode === head && head.lastElementChild !== s) head.appendChild(s);
    if (D.name) document.documentElement.setAttribute('data-codex-skin', D.name);
    else document.documentElement.removeAttribute('data-codex-skin');
  }

  // ---- theme JS: ONLY from this direct CDP evaluation (eval is CSP-blocked in
  // timer context). Runs once per signature; tears down old skin DOM on switch.
  function runThemeJsNow() {
    if (window.__codexSkinJsSig === SIG) return;
    if (window.__codexSkinJsSig !== undefined) {
      document.querySelectorAll('[data-codex-skin-id]').forEach((n) => n.remove());
      if (window.CodexSkin._reset) window.CodexSkin._reset();
    }
    window.__codexSkinJsSig = SIG;
    const code = window.__codexSkin.js;
    if (code) {
      try { new Function('CodexSkin', code)(window.CodexSkin); }
      catch (e) { console.error('[codex-skin] theme JS error:', e); }
    }
  }

  // ---- in-app theme switcher (🎨 button + panel, bottom-right) ----
  const WIDGET_CSS = [
    '#codex-skin-fab{position:fixed;right:16px;bottom:16px;z-index:2147483600;width:38px;height:38px;',
    'border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:17px;cursor:pointer;',
    'background:linear-gradient(145deg,#ffffffee,#e8ecf2ee);box-shadow:0 4px 16px -4px #0006,inset 0 0 0 1px #ffffff80;',
    'backdrop-filter:blur(10px);user-select:none;transition:transform .15s ease;}',
    '#codex-skin-fab:hover{transform:scale(1.1);}',
    '#codex-skin-panel{position:fixed;right:16px;bottom:62px;z-index:2147483600;width:232px;padding:8px;',
    'border-radius:14px;background:#fffffff2;box-shadow:0 12px 36px -8px #0007,inset 0 0 0 1px #00000014;',
    'backdrop-filter:blur(16px);font:13px/1.4 -apple-system,sans-serif;color:#1c2733;}',
    '#codex-skin-panel .csw-title{font-size:11px;font-weight:700;letter-spacing:.08em;opacity:.55;padding:4px 8px 6px;}',
    '#codex-skin-panel .csw-item{display:flex;align-items:center;gap:8px;padding:7px 8px;border-radius:9px;cursor:pointer;}',
    '#codex-skin-panel .csw-item:hover{background:#0000000d;}',
    '#codex-skin-panel .csw-item.on{background:#e8f1fb;}',
    '#codex-skin-panel .csw-emoji{width:20px;text-align:center;flex:none;}',
    '#codex-skin-panel .csw-name{font-weight:600;flex:none;}',
    '#codex-skin-panel .csw-desc{opacity:.55;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '#codex-skin-panel .csw-check{margin-left:auto;flex:none;color:#1273b8;font-weight:700;}',
    '#codex-skin-panel .csw-off{border-top:1px solid #00000012;margin-top:6px;padding-top:8px;opacity:.75;}',
  ].join('');

  function choose(name) {
    closePanel();
    if (window.__codexSkinSwitch) {
      try { window.__codexSkinSwitch(JSON.stringify({ theme: name })); } catch (e) {}
    }
  }
  function closePanel() { document.getElementById('codex-skin-panel')?.remove(); }
  function openPanel() {
    closePanel();
    const themes = window.__codexSkin.themes || [];
    const cur = window.__codexSkin.name || '';
    const panel = document.createElement('div');
    panel.id = 'codex-skin-panel';
    const title = document.createElement('div');
    title.className = 'csw-title'; title.textContent = 'CODEX 皮肤';
    panel.appendChild(title);
    for (const t of themes) {
      const row = document.createElement('div');
      row.className = 'csw-item' + (t.name === cur ? ' on' : '');
      const emoji = (t.description || '').match(/\p{Extended_Pictographic}/u);
      row.innerHTML = '<span class="csw-emoji"></span><span class="csw-name"></span><span class="csw-desc"></span>' + (t.name === cur ? '<span class="csw-check">✓</span>' : '');
      row.querySelector('.csw-emoji').textContent = emoji ? emoji[0] : '🎨';
      row.querySelector('.csw-name').textContent = t.name;
      row.querySelector('.csw-desc').textContent = (t.description || '').replace(/\p{Extended_Pictographic}/gu, '').split('：')[0].slice(0, 8);
      row.addEventListener('click', () => { if (t.name !== cur) choose(t.name); else closePanel(); });
      panel.appendChild(row);
    }
    const off = document.createElement('div');
    off.className = 'csw-item csw-off';
    off.innerHTML = '<span class="csw-emoji">🚫</span><span class="csw-name">关闭皮肤</span>' + (cur ? '' : '<span class="csw-check">✓</span>');
    off.addEventListener('click', () => { if (cur) choose(null); else closePanel(); });
    panel.appendChild(off);
    document.body.appendChild(panel);
  }
  function ensureSwitcher() {
    if (!(window.__codexSkin.themes || []).length || !document.body) return;
    let css = document.getElementById('codex-skin-widget-css');
    if (!css) {
      css = document.createElement('style');
      css.id = 'codex-skin-widget-css';
      css.textContent = WIDGET_CSS;
      (document.head || document.documentElement).appendChild(css);
    }
    let fab = document.getElementById('codex-skin-fab');
    if (!fab) {
      fab = document.createElement('div');
      fab.id = 'codex-skin-fab';
      fab.title = '切换 Codex 皮肤';
      fab.textContent = '🎨';
      fab.addEventListener('click', (e) => {
        e.stopPropagation();
        document.getElementById('codex-skin-panel') ? closePanel() : openPanel();
      });
      document.body.appendChild(fab);
    }
    if (!window.__codexSkinOutside) {
      window.__codexSkinOutside = true;
      document.addEventListener('click', (e) => {
        const panel = document.getElementById('codex-skin-panel');
        if (panel && !panel.contains(e.target) && e.target.id !== 'codex-skin-fab') closePanel();
      });
    }
  }

  // publish fresh closures; the (single) timer/observer dispatch through this
  // indirection, so every re-injection replaces what they run — old evaluations
  // can never fight the current theme with a stale signature.
  window.__codexSkinFns = {
    tick() { ensureStyle(); ensureSwitcher(); window.CodexSkin._tick(); },
  };

  ensureStyle();
  runThemeJsNow();
  ensureSwitcher();
  window.CodexSkin._tick();

  if (!window.__codexSkinTimer) {
    window.__codexSkinTimer = setInterval(() => {
      try { window.__codexSkinFns.tick(); } catch (e) {}
    }, 1000);
    try {
      new MutationObserver(() => {
        try { window.__codexSkinFns.tick(); } catch (e) {}
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
  }
}

// payload: {name, css, js, assets}; themes: [{name, description}] for the switcher.
export function buildBootstrap(payload, themes = []) {
  const data = {
    name: payload.name || '',
    css: payload.css || '',
    js: payload.js || '',
    assets: payload.assets || {},
    themes,
  };
  data.sig = crypto.createHash('sha256')
    .update(data.name + ' ' + data.css + ' ' + data.js + ' ' + JSON.stringify(Object.keys(data.assets).sort()))
    .digest('hex').slice(0, 16);
  const body = RUNTIME.toString();
  return `(function(){window.__codexSkin=${JSON.stringify(data)};(${body})();})();`;
}
