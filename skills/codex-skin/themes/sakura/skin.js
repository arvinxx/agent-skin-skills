// gently falling sakura petals (registry-mounted so theme switches clean up)
CodexSkin.mount({
  id: 'petals',
  parent: () => document.body,
  factory() {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'pointer-events:none';
    const N = 14;
    for (let i = 0; i < N; i++) {
      const p = document.createElement('div');
      p.className = 'sakura-petal';
      p.style.left = (i * 100 / N + (i % 3) * 2.4) + 'vw';
      p.style.setProperty('--drift', ((i % 5) - 2) * 4 + 'vw');
      p.style.animationDuration = 9 + (i % 7) * 1.7 + 's';
      p.style.animationDelay = -(i * 1.9) + 's';
      p.style.transform = 'scale(' + (0.7 + (i % 4) * 0.18) + ')';
      wrap.appendChild(p);
    }
    return wrap;
  },
});
