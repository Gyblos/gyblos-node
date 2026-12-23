import type { CSSProperties } from 'react';

import { sellerFace } from '../lib/seller-identity';

const COLORS = ['#b7e577', '#b5a2f6', '#f0b97b', '#8cd0ce'] as const;
const LOST_COLOR = '#8d929c';
const LOST_SIZE = 48;
const HEAD_RADIUS = { antenna: 6, plain: 4 } as const;
const MOUTHS = [
  'M11 18q3 4 6 0',
  'M12 19q3 1 5-2',
  'M12 18.5h4',
  'M12 18h4q0 4-4 0z',
] as const;
const FACE_SHARE = 0.9;
const STROKE = { strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

type Face = ReturnType<typeof sellerFace>;
const LOST: Face = { color: 0, mouth: 2, wink: false, antenna: true };

function Eyes({ wink, lost }: { wink: boolean; lost: boolean }) {
  if (lost)
    return (
      <path
        d="M8 14.5h3.5M16.5 14.5H20"
        stroke="white"
        strokeWidth="1.6"
        {...STROKE}
      />
    );
  return (
    <>
      {wink ? (
        <path
          d="m8 14 1.5-1 1.5 1"
          stroke="white"
          strokeWidth="1.7"
          {...STROKE}
        />
      ) : (
        <rect
          className="robot-eye"
          x="8"
          y="11.5"
          width="3.5"
          height="4.5"
          rx="1.6"
          fill="white"
        />
      )}
      <rect
        className="robot-eye"
        x="16.5"
        y="11.5"
        width="3.5"
        height="4.5"
        rx="1.6"
        fill="white"
      />
    </>
  );
}

function Head({
  face,
  color,
  lost = false,
  className,
  size,
}: {
  face: Face;
  color: string;
  lost?: boolean;
  className?: string;
  size?: number;
}) {
  return (
    <svg
      viewBox="0 0 28 28"
      fill="none"
      aria-hidden
      className={className}
      width={size}
      height={size}
    >
      <g stroke="#242532" strokeWidth="2" strokeLinecap="round">
        <path d={face.antenna ? 'm14 9 2-5' : 'm8 10-2-4m14 4 2-4'} />
      </g>
      <rect x="2" y="13" width="24" height="5" rx="2.5" fill="#454452" />
      <rect
        x="4"
        y="8"
        width="20"
        height="15"
        rx={HEAD_RADIUS[face.antenna ? 'antenna' : 'plain']}
        fill="#242532"
      />
      <Eyes wink={face.wink} lost={lost} />
      <path
        d={MOUTHS[face.mouth]}
        stroke={color}
        strokeWidth="1.7"
        {...STROKE}
      />
    </svg>
  );
}

const colorOf = (face: Face) => COLORS[face.color] ?? COLORS[0];

export function Robot({
  nodeId,
  size = 24,
}: {
  nodeId: string;
  size?: number;
}) {
  const face = sellerFace(nodeId);
  const color = colorOf(face);
  return (
    <span
      aria-hidden
      className="inline-grid shrink-0 place-items-center rounded-[22%]"
      style={{ background: color, width: size, height: size }}
    >
      <Head face={face} color={color} size={size * FACE_SHARE} />
    </span>
  );
}

export function LostRobot() {
  return (
    <span
      aria-hidden
      className="inline-grid place-items-center rounded-[22%]"
      style={{ background: LOST_COLOR, width: LOST_SIZE, height: LOST_SIZE }}
    >
      <Head face={LOST} color={LOST_COLOR} lost size={LOST_SIZE * FACE_SHARE} />
    </span>
  );
}

export function RobotPortrait({
  nodeId,
  delay,
}: {
  nodeId: string;
  delay: number;
}) {
  const face = sellerFace(nodeId);
  const color = colorOf(face);
  const style: CSSProperties & { '--blink': string } = {
    background: color,
    '--blink': `${-delay}s`,
  };
  return (
    <span
      aria-hidden
      className="grid h-20 place-items-end justify-center overflow-hidden md:h-24"
      style={style}
    >
      <Head
        face={face}
        color={color}
        className="-mb-[21px] size-24 transition-transform duration-200 group-hover:-translate-y-[5px] md:-mb-[25px] md:size-28"
      />
    </span>
  );
}
