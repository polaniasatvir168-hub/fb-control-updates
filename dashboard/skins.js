// Fixed console appearance (skin shop removed in v1.6.23 at Alex's request).
// Keeps the previous default look (冰雪王国) with no shop UI or API calls.
// Old saved skin choices in localStorage are ignored, never an error.
(() => {
  const root = document.documentElement;
  root.dataset.skin = 's9';
  root.dataset.fabric = 'glass';
  root.dataset.wall = 'fit';
  root.style.setProperty('--wall-scale', '1');
  root.style.setProperty('--panel-alpha', '65%');
  root.style.setProperty('--intensity', '0.8');
  const palette = document.getElementById('palette');
  if (palette) palette.hidden = true;
  if (typeof wallpaperFX !== 'undefined') wallpaperFX.set({ base: 9, name: '冰雪王国' });
})();
