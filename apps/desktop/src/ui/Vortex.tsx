import { useEffect, useRef } from 'react';

import { VORTEX_ROWS, VORTEX_SIZE } from './brand-vortex';

const HEX = 16;
const BITS = 4;
const TURN = Math.PI * 2;
const SECOND = 1000;
const MAX_SCALE = 1.5;
const RING = { SPEED: 0.95, WIDTH: 7 } as const;
const HALF = 0.5;
const WAVE = { ARMS: 2, RINGS: 7, SPEED: 1.1, STILL: 0.6 } as const;
const ALPHA = { REST: 0.26, WAVE: 0.6 } as const;
const SIZE = { REST: 0.26, WAVE: 0.34, HIT: 0.36 } as const;
const CENTER = VORTEX_SIZE / 2;

type Dot = { x: number; y: number; radius: number; angle: number };
const DOTS: Dot[] = VORTEX_ROWS.flatMap((row, y) =>
  [...row]
    .map((digit) => parseInt(digit, HEX).toString(2).padStart(BITS, '0'))
    .join('')
    .split('')
    .flatMap((bit, x) => {
      if (bit !== '1') return [];
      const dx = x - CENTER;
      const dy = y - CENTER;
      return [
        {
          x,
          y,
          radius: Math.hypot(dx, dy) / CENTER,
          angle: Math.atan2(dy, dx),
        },
      ];
    }),
);

function paint(
  context: CanvasRenderingContext2D,
  seconds: number,
  ring: number,
  still: boolean,
) {
  const size = context.canvas.width;
  const cell = size / VORTEX_SIZE;
  context.clearRect(0, 0, size, size);
  context.fillStyle = 'white';
  for (const dot of DOTS) {
    const wave = still
      ? WAVE.STILL
      : HALF +
        HALF *
          Math.sin(
            dot.angle * WAVE.ARMS +
              dot.radius * WAVE.RINGS -
              seconds * WAVE.SPEED,
          );
    const hit = still
      ? 0
      : Math.max(0, 1 - Math.abs(ring - dot.radius) * RING.WIDTH);
    context.globalAlpha = Math.min(1, ALPHA.REST + ALPHA.WAVE * wave + hit);
    context.beginPath();
    context.arc(
      (dot.x + HALF) * cell,
      (dot.y + HALF) * cell,
      cell * (SIZE.REST + SIZE.WAVE * wave + SIZE.HIT * hit),
      0,
      TURN,
    );
    context.fill();
  }
}

export function Vortex({ pulse }: { pulse: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pulsed = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    if (pulse) pulsed.current = performance.now();
  }, [pulse]);
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const started = performance.now();
    let frame = 0;
    const draw = (now: number) => {
      paint(
        context,
        (now - started) / SECOND,
        ((now - pulsed.current) / SECOND) * RING.SPEED,
        still,
      );
      if (!still) frame = requestAnimationFrame(draw);
    };
    const observer = new ResizeObserver(() => {
      canvas.width = canvas.height = Math.round(
        canvas.clientWidth * Math.min(window.devicePixelRatio, MAX_SCALE),
      );
      if (still) draw(started);
    });
    observer.observe(canvas);
    if (!still) frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
  return <canvas ref={ref} className="key-vortex" aria-hidden="true" />;
}
