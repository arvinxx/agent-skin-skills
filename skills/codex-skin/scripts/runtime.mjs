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

  // ---- CodexSkin helper API (versioned; hot-swapped when API_V changes) ----
  const API_V = '2';
  if (!window.CodexSkin || window.CodexSkin._v !== API_V) {
    const hadOld = !!window.CodexSkin;
    const registry = new Map();
    const readyWaiters = [];
    function ensureMount(id) {
      const spec = registry.get(id);
      if (!spec) return null;
      // resolve the anchor FIRST: a mount whose anchor is gone must unmount
      // (e.g. the hero is anchored to the home greeting — on task/work pages
      // the anchor disappears and the hero must not fall back into the way).
      const parent = typeof spec.parent === 'function' ? spec.parent() : spec.parent;
      let el = document.querySelector('[data-codex-skin-id="' + id + '"]');
      if (!parent) { if (el) el.remove(); return null; }
      if (el && el.isConnected) {
        if (spec.update) { try { spec.update(el); } catch (e) {} }
        return el;
      }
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
      _v: API_V,
      asset(name) { return (window.__codexSkin.assets || {})[name] || ''; },
      // low-level: mount({ id, parent, factory|html, prepend, update }) — idempotent, self-healing
      mount(spec) { registry.set(spec.id, normalize(spec)); return ensureMount(spec.id); },
      // ---- immersive presets (author-friendly; anchors handled for you) ----
      // full-width hero banner — HOME ONLY: anchored above the empty-state
      // greeting, auto-unmounts on task/work pages so it never covers real work.
      // A theme that truly wants it elsewhere can pass its own {parent} in opts.
      hero(html, opts = {}) {
        return this.mount({
          id: 'hero', prepend: true, html,
          parent: () => document.querySelector('.heading-xl')?.parentElement || null,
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
    // API upgraded under a live theme: force runThemeJsNow() to tear down the
    // old skin DOM and re-register everything into the fresh registry.
    if (hadOld && window.__codexSkinJsSig !== undefined) window.__codexSkinJsSig = 'stale-api';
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

  // ---- in-app theme switcher: 🎨 button opens a gallery modal of theme cards ----
  const WIDGET_CSS = [
    '#codex-skin-fab{position:fixed;right:16px;bottom:16px;z-index:2147483600;width:38px;height:38px;',
    'border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:17px;cursor:pointer;',
    'background:linear-gradient(145deg,#ffffffee,#e8ecf2ee);box-shadow:0 4px 16px -4px #0006,inset 0 0 0 1px #ffffff80;',
    'backdrop-filter:blur(10px);user-select:none;transition:transform .15s ease;}',
    '#codex-skin-fab:hover{transform:scale(1.1);}',
    // modal overlay + panel
    '#codex-skin-panel{position:fixed;inset:0;z-index:2147483600;display:flex;align-items:center;justify-content:center;',
    'background:rgba(13,20,30,.52);backdrop-filter:blur(8px);animation:csw-fade .18s ease;}',
    '@keyframes csw-fade{from{opacity:0}to{opacity:1}}',
    '.csw-modal{width:min(760px,88vw);max-height:82vh;overflow:auto;border-radius:22px;padding:22px 22px 18px;',
    'background:#fbfcfe;box-shadow:0 30px 80px -20px #000a,inset 0 0 0 1px #ffffff40;',
    'font:13px/1.45 -apple-system,sans-serif;color:#1c2733;animation:csw-pop .2s ease;}',
    '@keyframes csw-pop{from{transform:scale(.96);opacity:0}to{transform:scale(1);opacity:1}}',
    '.csw-head{display:flex;align-items:baseline;gap:10px;margin:2px 6px 16px;}',
    '.csw-head .t{font-size:19px;font-weight:800;letter-spacing:.02em;}',
    '.csw-head .s{font-size:11px;font-weight:700;letter-spacing:.22em;opacity:.4;}',
    '.csw-head .x{margin-left:auto;width:28px;height:28px;border-radius:50%;display:flex;align-items:center;justify-content:center;',
    'cursor:pointer;background:#00000009;font-size:13px;}.csw-head .x:hover{background:#00000014;}',
    '.csw-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(212px,1fr));gap:14px;}',
    '.csw-card{position:relative;height:128px;border-radius:16px;overflow:hidden;cursor:pointer;',
    'background:linear-gradient(145deg,#e8ecf2,#d7dde6);box-shadow:0 2px 10px -4px #0004,inset 0 0 0 1px #00000010;',
    'transition:transform .16s ease,box-shadow .16s ease;}',
    '.csw-card:hover{transform:translateY(-3px) scale(1.015);box-shadow:0 14px 30px -12px #0007;}',
    '.csw-card.on{outline:3px solid #1273b8;outline-offset:1px;}',
    '.csw-card .bg{position:absolute;inset:0;background-size:cover;background-position:center;}',
    '.csw-card .em{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:44px;}',
    '.csw-card .info{position:absolute;left:0;right:0;bottom:0;padding:22px 12px 9px;',
    'background:linear-gradient(180deg,transparent,#000000b0);color:#fff;}',
    '.csw-card .info .n{font-weight:800;font-size:14px;letter-spacing:.02em;}',
    '.csw-card .info .d{font-size:11px;opacity:.85;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.csw-card .tick{position:absolute;right:9px;top:9px;width:24px;height:24px;border-radius:50%;',
    'background:#1273b8;color:#fff;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:800;',
    'box-shadow:0 2px 8px -2px #0008;}',
    '.csw-card.off{background:repeating-linear-gradient(45deg,#f2f4f7,#f2f4f7 10px,#e9edf2 10px,#e9edf2 20px);}',
    '.csw-card.off .em{font-size:34px;opacity:.7;}',
    '.csw-card.off .info{background:none;color:#4a5560;padding-bottom:12px;}',
  ].join('');

  function choose(name) {
    closeModal();
    if (window.__codexSkinSwitch) {
      try { window.__codexSkinSwitch(JSON.stringify({ theme: name })); } catch (e) {}
    }
  }
  function closeModal() { document.getElementById('codex-skin-panel')?.remove(); }
  function openModal() {
    closeModal();
    const themes = window.__codexSkin.themes || [];
    const cur = window.__codexSkin.name || '';
    const overlay = document.createElement('div');
    overlay.id = 'codex-skin-panel';
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });

    const modal = document.createElement('div');
    modal.className = 'csw-modal';
    const head = document.createElement('div');
    head.className = 'csw-head';
    head.innerHTML = '<span class="t">选择皮肤</span><span class="s">CODEX SKINS</span><span class="x">✕</span>';
    head.querySelector('.x').addEventListener('click', closeModal);
    modal.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'csw-grid';
    for (const t of themes) {
      const card = document.createElement('div');
      card.className = 'csw-card' + (t.name === cur ? ' on' : '');
      const emoji = (t.description || '').match(/\p{Extended_Pictographic}/u);
      const desc = (t.description || '').replace(/\p{Extended_Pictographic}/gu, '').replace(/[（(].*?[)）]/g, '').trim();
      if (t.preview) {
        const bg = document.createElement('div');
        bg.className = 'bg';
        bg.style.backgroundImage = 'url("' + t.preview + '")';
        card.appendChild(bg);
      } else {
        const em = document.createElement('div');
        em.className = 'em';
        em.textContent = emoji ? emoji[0] : '🎨';
        card.appendChild(em);
      }
      const info = document.createElement('div');
      info.className = 'info';
      info.innerHTML = '<div class="n"></div><div class="d"></div>';
      info.querySelector('.n').textContent = t.name;
      info.querySelector('.d').textContent = desc;
      card.appendChild(info);
      if (t.name === cur) {
        const tick = document.createElement('div');
        tick.className = 'tick';
        tick.textContent = '✓';
        card.appendChild(tick);
      }
      card.addEventListener('click', () => { if (t.name !== cur) choose(t.name); else closeModal(); });
      grid.appendChild(card);
    }
    // "no skin" card
    const off = document.createElement('div');
    off.className = 'csw-card off' + (cur ? '' : ' on');
    off.innerHTML = '<div class="em">🚫</div><div class="info"><div class="n">关闭皮肤</div><div class="d">恢复 Codex 原始外观</div></div>' + (cur ? '' : '<div class="tick">✓</div>');
    off.addEventListener('click', () => { if (cur) choose(null); else closeModal(); });
    grid.appendChild(off);

    modal.appendChild(grid);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
  }
  const WIDGET_V = '2'; // bump when the fab's click behavior changes
  function ensureSwitcher() {
    if (!(window.__codexSkin.themes || []).length || !document.body) return;
    let css = document.getElementById('codex-skin-widget-css');
    if (!css) {
      css = document.createElement('style');
      css.id = 'codex-skin-widget-css';
      (document.head || document.documentElement).appendChild(css);
    }
    if (css.textContent !== WIDGET_CSS) css.textContent = WIDGET_CSS;
    let fab = document.getElementById('codex-skin-fab');
    if (fab && fab.getAttribute('data-v') !== WIDGET_V) {
      // stale fab from an older runtime carries an old click handler
      fab.remove();
      document.getElementById('codex-skin-panel')?.remove();
      fab = null;
    }
    if (!fab) {
      fab = document.createElement('div');
      fab.id = 'codex-skin-fab';
      fab.setAttribute('data-v', WIDGET_V);
      fab.title = '切换 Codex 皮肤';
      fab.textContent = '🎨';
      fab.addEventListener('click', (e) => {
        e.stopPropagation();
        document.getElementById('codex-skin-panel') ? closeModal() : openModal();
      });
      document.body.appendChild(fab);
    }
    if (!window.__codexSkinEsc) {
      window.__codexSkinEsc = true;
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') document.getElementById('codex-skin-panel')?.remove();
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
