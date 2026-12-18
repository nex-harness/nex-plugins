// Link graph view: force-directed layout rendered into a modal canvas.

import { closeModal, h, openModal } from './dom.js';
import { basename, stripMd } from './fs.js';
import { getIndex, resolveTargetInFiles } from './indexer.js';
import { activeVault, toScope } from './vaults.js';

const WIDTH = 660;
const HEIGHT = 440;

function cssVar(name, fallback) {
  const value = getComputedStyle(document.body).getPropertyValue(name);
  return (value && value.trim()) || fallback;
}

function layout(nodes, edges) {
  const cx = WIDTH / 2;
  const cy = HEIGHT / 2;
  const radius = Math.min(WIDTH, HEIGHT) * 0.34;
  nodes.forEach((node, i) => {
    const angle = (i / Math.max(nodes.length, 1)) * Math.PI * 2;
    node.x = cx + Math.cos(angle) * radius * (0.55 + Math.random() * 0.45);
    node.y = cy + Math.sin(angle) * radius * (0.55 + Math.random() * 0.45);
    node.vx = 0;
    node.vy = 0;
  });
  const k = Math.sqrt((WIDTH * HEIGHT) / Math.max(nodes.length, 1)) * 0.55;
  const iterations = nodes.length > 160 ? 80 : 260;
  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) {
          dx = Math.random() - 0.5;
          dy = Math.random() - 0.5;
          d2 = 1;
        }
        const d = Math.sqrt(d2);
        const f = (k * k) / d2;
        const fx = (dx / d) * f;
        const fy = (dy / d) * f;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }
    }
    for (const { a, b } of edges) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
      const f = (d - k * 1.5) * 0.02;
      const fx = (dx / d) * f;
      const fy = (dy / d) * f;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;
    }
    for (const node of nodes) {
      node.vx += (cx - node.x) * 0.002;
      node.vy += (cy - node.y) * 0.002;
      node.vx *= 0.82;
      node.vy *= 0.82;
      node.x = Math.min(WIDTH - 24, Math.max(24, node.x + node.vx));
      node.y = Math.min(HEIGHT - 24, Math.max(24, node.y + node.vy));
    }
  }
}

export function openGraphView({ onOpenPath, toast }) {
  const vault = activeVault();
  const index = getIndex(vault);
  const files = (index && index.files) || {};
  const rels = Object.keys(files);
  if (!rels.length) {
    if (toast) toast('当前 Vault 还没有笔记');
    return;
  }

  const nodes = rels.map((rel) => ({
    rel,
    label: stripMd(basename(rel)),
    degree: 0,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
  }));
  const byRel = new Map(nodes.map((n) => [n.rel, n]));
  const edges = [];
  const seen = new Set();
  rels.forEach((rel) => {
    (files[rel].links || []).forEach((link) => {
      const target = resolveTargetInFiles(files, link.target, rel);
      if (!target || target === rel) return;
      const key = rel < target ? `${rel}|${target}` : `${target}|${rel}`;
      if (seen.has(key)) return;
      seen.add(key);
      const a = byRel.get(rel);
      const b = byRel.get(target);
      if (!a || !b) return;
      edges.push({ a, b });
      a.degree += 1;
      b.degree += 1;
    });
  });

  layout(nodes, edges);

  const canvas = h('canvas', { class: 'graph-canvas', width: WIDTH, height: HEIGHT });
  const ctx = canvas.getContext('2d');
  const colors = {
    bg: cssVar('--bg', '#ffffff'),
    border: cssVar('--border', '#e4e4e7'),
    text: cssVar('--text', '#18181b'),
    muted: cssVar('--muted', '#71717a'),
    accent: cssVar('--accent', '#2563eb'),
    surface: cssVar('--surface', '#f5f5f7'),
  };

  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  ctx.strokeStyle = colors.border;
  ctx.lineWidth = 1;
  edges.forEach(({ a, b }) => {
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  });

  const showLabels = nodes.length <= 90;
  nodes.forEach((node) => {
    const radius = 4 + Math.min(6, node.degree * 1.3);
    ctx.beginPath();
    ctx.arc(node.x, node.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = node.degree > 0 ? colors.accent : colors.muted;
    ctx.fill();
    ctx.strokeStyle = colors.border;
    ctx.stroke();
    if (showLabels || node.degree >= 3) {
      ctx.fillStyle = colors.text;
      ctx.font = '11px -apple-system, system-ui, sans-serif';
      const text = node.label.length > 18 ? node.label.slice(0, 17) + '…' : node.label;
      ctx.fillText(text, node.x + radius + 3, node.y + 4);
    }
  });

  canvas.addEventListener('click', (event) => {
    const rect = canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const y = ((event.clientY - rect.top) / rect.height) * HEIGHT;
    let best = null;
    let bestDist = 16;
    nodes.forEach((node) => {
      const d = Math.hypot(node.x - x, node.y - y);
      if (d < bestDist) {
        bestDist = d;
        best = node;
      }
    });
    if (best) {
      closeModal();
      onOpenPath(toScope(best.rel, vault));
    }
  });

  openModal({
    title: '图谱视图',
    subtitle: `${nodes.length} 篇笔记 · ${edges.length} 条链接（点击节点打开）`,
    width: 720,
    body: h('div', { class: 'graph-wrap' }, canvas),
    footer: [h('button', { class: 'btn', text: '关闭', onclick: closeModal })],
  });
}
