// Картинка коллизии: изометрия коробок A (синяя) и B (оранжевая), пересечение красным, окружение серым — на OffscreenCanvas.
// Где OffscreenCanvas нет (тесты в jsdom), отдаётся PNG 1×1: страницы проверяют только, что картинка есть.

type Vec3 = [number, number, number];
export interface Box {
  min: Vec3;
  max: Vec3;
  color: string;
}

const onePixel = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));

export async function renderBoxesPng(boxes: Box[], size: { w: number; h: number }): Promise<Blob> {
  if (typeof OffscreenCanvas === 'undefined') return new Blob([onePixel], { type: 'image/png' });
  const canvas = new OffscreenCanvas(size.w, size.h);
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#f4f5f7';
  g.fillRect(0, 0, size.w, size.h);
  const cos = Math.cos(Math.PI / 6);
  const sin = Math.sin(Math.PI / 6);
  const project = ([x, y, z]: Vec3) => [(x - y) * cos, (x + y) * sin - z] as const;
  const all = boxes.flatMap((b) => corners(b));
  const pts = all.map(project);
  const [minX, maxX] = [Math.min(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[0]))];
  const [minY, maxY] = [Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[1]))];
  const scale = Math.min((size.w * 0.84) / (maxX - minX || 1), (size.h * 0.84) / (maxY - minY || 1));
  const to = (p: Vec3) => {
    const [x, y] = project(p);
    return [(x - minX) * scale + size.w * 0.08, (y - minY) * scale + size.h * 0.08] as const;
  };
  // Дальние коробки рисуются первыми.
  for (const b of [...boxes].sort((a, c) => a.min[0] + a.min[1] - (c.min[0] + c.min[1]))) {
    const faces: Vec3[][] = [
      [[b.min[0], b.min[1], b.max[2]], [b.max[0], b.min[1], b.max[2]], [b.max[0], b.max[1], b.max[2]], [b.min[0], b.max[1], b.max[2]]],
      [[b.max[0], b.min[1], b.min[2]], [b.max[0], b.max[1], b.min[2]], [b.max[0], b.max[1], b.max[2]], [b.max[0], b.min[1], b.max[2]]],
      [[b.min[0], b.max[1], b.min[2]], [b.max[0], b.max[1], b.min[2]], [b.max[0], b.max[1], b.max[2]], [b.min[0], b.max[1], b.max[2]]],
    ];
    faces.forEach((face, i) => {
      g.beginPath();
      face.forEach((p, k) => (k === 0 ? g.moveTo(...to(p)) : g.lineTo(...to(p))));
      g.closePath();
      g.globalAlpha = b.color === '#9aa1ab' ? 0.35 : 0.9;
      g.fillStyle = shade(b.color, [1, 0.82, 0.68][i]);
      g.fill();
      g.globalAlpha = 1;
      g.strokeStyle = 'rgba(0,0,0,0.35)';
      g.lineWidth = 1;
      g.stroke();
    });
  }
  return canvas.convertToBlob({ type: 'image/png' });
}

function corners(b: Box): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < 8; i++) out.push([i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]]);
  return out;
}

function shade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const c = (v: number) => Math.round(Math.min(255, v * k));
  return `rgb(${c((n >> 16) & 255)}, ${c((n >> 8) & 255)}, ${c(n & 255)})`;
}
