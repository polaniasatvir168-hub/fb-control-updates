export function tileBounds(area, index, { columns = 3, rows = 3 } = {}) {
  if (![columns,rows].every(n => Number.isInteger(n) && n >= 1 && n <= 4)) throw new Error('排列参数无效。');
  if (!Number.isInteger(index) || index < 0 || index >= columns * rows) {
    throw new Error('超出所选排列容量。');
  }
  const width = Math.floor(area.width / columns);
  const height = Math.floor(area.height / rows);
  if (width < 360 || height < 240) throw new Error("屏幕空间不足，请减少行数或列数。");
  const horizontalStep = width;
  const verticalStep = height;
  return {
    width, height,
    left: area.left + Math.round(index % columns * horizontalStep),
    top: area.top + Math.round(Math.floor(index / columns) * verticalStep)
  };
}
