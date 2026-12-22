export type MenuLayout = { x: number; y: number; size: number; width: number; height: number };
type Point = { x: number; y: number };

const circle = Math.PI * 2;
const margin = 35;
const spacing = 58;

// Search clockwise for the longest uninterrupted arc inside the work area.
// Starting at an excluded point keeps arcs crossing zero degrees intact.
function availableArc(layout: MenuLayout, radius: number) {
  const { x, y, width, height } = layout;
  const step = circle / 180;
  const fits = (i: number) => {
    const cx = x + radius * Math.cos(i * step);
    const cy = y + radius * Math.sin(i * step);
    return cx >= margin && cy >= margin && cx <= width - margin && cy <= height - margin;
  };
  let start = 0;
  while (start < 180 && fits(start)) start++;
  if (start === 180) return { start: -Math.PI / 2, span: circle };

  let best = 0, end = 0, run = 0;
  for (let i = start + 1; i < start + 180; i++) {
    run = fits(i) ? run + 1 : 0;
    if (run > best) {
      best = run;
      end = i;
    }
  }
  return { start: (end - best + 1) * step, span: (best - 1) * step };
}

export function menuOrbit(layout: MenuLayout, count: number) {
  const { x, y, width, height, size } = layout;
  for (let radius = Math.max(100, size / 2 + 48); radius <= 300; radius += 4) {
    const { start, span } = availableArc(layout, radius);
    const full = span === circle;
    const step = span / (full ? count : count - 1);
    if (2 * radius * Math.sin(step / 2) < spacing) continue;
    const point = (angle: number): Point => ({
      x: x + radius * Math.cos(angle), y: y + radius * Math.sin(angle),
    });
    return Array.from({ length: count }, (_, i) => point(start + i * step));
  }

  // Compact preview windows may have too little room for even a quarter circle.
  const columns = Math.max(1, Math.min(4, Math.floor(width / spacing)));
  const rows = Math.ceil(count / columns);
  return Array.from({ length: count }, (_, i) => ({
    x: width / 2 + (i % columns - (columns - 1) / 2) * spacing,
    y: height / 2 + (Math.floor(i / columns) - (rows - 1) / 2) * Math.min(height / rows, spacing),
  }));
}
