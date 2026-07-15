// grand-line — immersive skin runtime.
// Builds the hero poster, top brand mark and corner compass. All idempotent &
// self-healing via the CodexSkin helpers (they re-mount if React wipes them).

CodexSkin.hero(`
  <div class="cs-hero">
    <div class="cs-hero__scrim"></div>
    <div class="cs-hero__brand">
      <div class="kicker">⚓ Codex · 限定版</div>
      <div class="title">GRAND&nbsp;LINE</div>
      <div class="sub">扬帆伟大航路，把每一个疯狂点子写成能跑的代码。</div>
    </div>
    <div class="cs-hero__badge">
      <div class="b1">EXCLUSIVE</div>
      <div class="b2">航海王</div>
      <div class="b3">LIMITED</div>
    </div>
  </div>
`);

CodexSkin.brand(`<div class="cs-brand">GRAND LINE</div>`);

CodexSkin.sticker('compass', `<div class="cs-compass"></div>`);
