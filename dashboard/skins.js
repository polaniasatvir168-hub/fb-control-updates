// Solid-color palettes (v1.6.24): skin shop and wallpaper background removed.
// Palette selection is handled in app.js (#palette, localStorage
// 'dashboardPalette', default 清爽白). Clear any old skin/theme state so
// saved choices from older versions never error or leave a wallpaper behind.
(() => {
  const root = document.documentElement;
  delete root.dataset.skin;
  delete root.dataset.fabric;
  delete root.dataset.wall;
  root.classList.remove('light', 'animated', 'pack', 'sampled', 'river', 'earth', 'whale');
  root.style.removeProperty('--wall-scale');
  root.style.removeProperty('--panel-alpha');
  root.style.removeProperty('--intensity');
})();
