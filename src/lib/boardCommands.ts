// AI çizim komutları: sunucu (api/debug-thinking.js → normalizeDrawingCommand)
// 0-1000 normalize koordinatlarla gönderir; burada tuval boyutuna göre temel
// şekillere açılır. script.js içindeki expandAiBoardCommand ile aynı sözlüktür.

export type DrawingCommand =
  | { type: 'text'; text: string; x: number; y: number; color?: string; size?: number }
  | { type: 'line' | 'arrow'; x1: number; y1: number; x2: number; y2: number; color?: string; width?: number }
  | { type: 'rect' | 'highlight'; x: number; y: number; width: number; height: number; color?: string }
  | { type: 'circle'; x: number; y: number; radius: number; color?: string }
  | { type: 'erase'; x: number; y: number; w: number; h: number }
  | { type: 'clear' }
  | { type: 'unit_circle'; radius?: number; showAxes?: boolean; angleDeg?: number; label?: string; color?: string }
  | { type: 'coordinate_plane'; xLabel?: string; yLabel?: string; color?: string }
  | { type: 'formula_box'; lines: string[]; position?: 'left' | 'right'; color?: string };

export type BoardShape =
  | { kind: 'text'; x: number; y: number; text: string; size: number; color: string }
  | { kind: 'line' | 'arrow'; x1: number; y1: number; x2: number; y2: number; lineWidth: number; color: string }
  | { kind: 'rect' | 'highlight'; x: number; y: number; w: number; h: number; lineWidth: number; color: string }
  | { kind: 'circle'; x: number; y: number; r: number; lineWidth: number; color: string }
  | { kind: 'erase'; x: number; y: number; w: number; h: number };

const DEFAULT_INK = '#1e293b';
const MAX_AI_COMMANDS = 24;

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.max(min, Math.min(max, number));
}

// Koyu tahtada koyu mürekkep okunmaz; açık renge çevrilir.
function readableInk(color: string | undefined, dark: boolean): string {
  const hex = color && /^#[0-9a-f]{6}$/i.test(color) ? color : DEFAULT_INK;
  if (!dark) return hex;
  const [r, g, b] = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 < 110 ? '#f8fafc' : hex;
}

/** `clear` önceki AI çizimlerini kaldırır; diğer komutlar sona eklenir. */
export function appendDrawingCommands(
  previous: DrawingCommand[],
  commands: DrawingCommand[],
): DrawingCommand[] {
  let next = previous;
  for (const command of commands) {
    next = command.type === 'clear' ? [] : [...next, command];
  }
  return next.slice(-MAX_AI_COMMANDS);
}

export function expandDrawingCommand(
  command: DrawingCommand,
  width: number,
  height: number,
  dark = false,
): BoardShape[] {
  const px = (value: number): number => (width * clamp(value, 0, 1000, 0)) / 1000;
  const py = (value: number): number => (height * clamp(value, 0, 1000, 0)) / 1000;
  const color = readableInk('color' in command ? command.color : undefined, dark);
  const axisColor = dark ? '#94a3b8' : '#64748b';
  const label = (x: number, y: number, text: string, size = 18, ink = color): BoardShape => ({
    kind: 'text', x, y, text, size, color: ink,
  });

  switch (command.type) {
    case 'text':
      return [label(px(command.x), py(command.y), command.text, clamp(command.size, 10, 64, 24))];
    case 'line':
    case 'arrow':
      return [{
        kind: command.type,
        x1: px(command.x1),
        y1: py(command.y1),
        x2: px(command.x2),
        y2: py(command.y2),
        lineWidth: clamp(command.width, 1, 20, 4),
        color,
      }];
    case 'rect':
    case 'highlight':
      return [{
        kind: command.type,
        x: px(command.x),
        y: py(command.y),
        w: px(command.width),
        h: py(command.height),
        lineWidth: 4,
        color,
      }];
    case 'circle':
      return [{
        kind: 'circle',
        x: px(command.x),
        y: py(command.y),
        r: Math.max(1, (Math.min(width, height) * clamp(command.radius, 1, 1000, 20)) / 1000),
        lineWidth: 4,
        color,
      }];
    case 'erase':
      return [{ kind: 'erase', x: px(command.x), y: py(command.y), w: px(command.w), h: py(command.h) }];
    case 'unit_circle': {
      const cx = width * 0.36;
      const cy = height * 0.52;
      const r = (Math.min(width, height) * clamp(command.radius, 220, 360, 300)) / 1000;
      const accent = dark ? '#60a5fa' : '#2563eb';
      const shapes: BoardShape[] = [
        { kind: 'line', x1: cx - r * 1.35, y1: cy, x2: cx + r * 1.35, y2: cy, lineWidth: 2, color: axisColor },
        { kind: 'line', x1: cx, y1: cy - r * 1.35, x2: cx, y2: cy + r * 1.35, lineWidth: 2, color: axisColor },
        { kind: 'circle', x: cx, y: cy, r, lineWidth: 3, color },
        label(cx + r + 6, cy + 20, '1'),
        label(cx - r - 22, cy + 20, '-1'),
        label(cx + 8, cy - r - 12, '1'),
        label(cx + 8, cy + r + 20, '-1'),
      ];
      if (command.showAxes !== false) {
        shapes.push(label(cx + r * 1.35 + 6, cy + 6, 'x', 20), label(cx - 18, cy - r * 1.35 + 8, 'y', 20));
      }
      if (typeof command.angleDeg === 'number' && Number.isFinite(command.angleDeg)) {
        const radians = (command.angleDeg * Math.PI) / 180;
        const x = cx + r * Math.cos(radians);
        const y = cy - r * Math.sin(radians);
        shapes.push(
          { kind: 'line', x1: cx, y1: cy, x2: x, y2: y, lineWidth: 4, color: accent },
          { kind: 'circle', x, y, r: 5, lineWidth: 3, color: accent },
          label(
            x + (Math.cos(radians) < 0 ? -48 : 12),
            y + (Math.sin(radians) < 0 ? 24 : -8),
            `${command.angleDeg}°`,
            20,
            accent,
          ),
        );
      }
      if (command.label) shapes.push(label(width * 0.04, height * 0.1, command.label, 20));
      return shapes;
    }
    case 'coordinate_plane': {
      const cx = width * 0.36;
      const cy = height * 0.52;
      return [
        { kind: 'arrow', x1: width * 0.05, y1: cy, x2: width * 0.66, y2: cy, lineWidth: 2, color: axisColor },
        { kind: 'arrow', x1: cx, y1: height * 0.94, x2: cx, y2: height * 0.08, lineWidth: 2, color: axisColor },
        label(width * 0.67, cy + 6, command.xLabel ?? 'x', 20),
        label(cx + 12, height * 0.12, command.yLabel ?? 'y', 20),
      ];
    }
    case 'formula_box': {
      const lines = Array.isArray(command.lines) ? command.lines.slice(0, 8) : [];
      if (lines.length === 0) return [];
      const w = Math.min(width * 0.3, 320);
      const h = Math.min(height * 0.84, 24 + lines.length * 30);
      const x = command.position === 'left' ? width * 0.02 : width * 0.98 - w;
      const y = height * 0.08;
      const longest = Math.max(...lines.map((line) => line.length));
      const size = clamp((w - 28) / (longest * 0.6), 11, 22, 18);
      return [
        { kind: 'erase', x: x - 6, y: y - 6, w: w + 12, h: h + 12 },
        { kind: 'rect', x, y, w, h, lineWidth: 3, color },
        ...lines.map((line, index) =>
          label(x + 14, y + 12 + ((h - 24) / lines.length) * (index + 0.72), line, size)),
      ];
    }
    default:
      return [];
  }
}
