import { memo } from 'react';

import { UI } from './constants';

const tau = Math.PI * 2;
function orbit(index: number) {
  const angle = (index * tau) / UI.ringCount;
  const steps = Array.from({ length: UI.ringSteps + 1 }, (_, step) => {
    const phase = (step * tau) / UI.ringSteps;
    const lat = angle + phase * 2;
    const warp = UI.depth * Math.cos(phase * UI.short - angle);
    const radius = UI.dim + UI.fade * Math.cos(lat) + warp;
    const turn = phase + UI.depth * Math.sin(lat);
    const lift = UI.tilt * Math.sin(lat) + warp;
    const horizontal = radius * Math.cos(turn) + UI.theta * lift;
    const vertical = radius * Math.sin(turn) * UI.scale + lift * UI.bend;
    const unit = UI.field / 2;
    const left = unit + unit * horizontal;
    const top = unit + unit * vertical;
    return left.toFixed(1) + ' ' + top.toFixed(1);
  });
  return 'M' + steps.join('L') + 'Z';
}
export const Art = memo(function Art() {
  return (
    <aside className="art" aria-hidden="true">
      <div className="field" />
      <svg className="orbit" viewBox="0 0 1200 1200" fill="none">
        <defs>
          <linearGradient id="light" x1="0" y1="0" x2="1" y2=".85">
            <stop stopColor="#83beff" />
            <stop offset=".32" stopColor="#f1faff" />
            <stop offset=".55" stopColor="#88b4ff" />
            <stop offset=".8" stopColor="#fff" />
            <stop offset="1" stopColor="#6998ff" />
          </linearGradient>
        </defs>
        <g stroke="url(#light)" strokeWidth="1.25">
          {Array.from({ length: UI.ringCount }, (_, index) => (
            <path
              key={index}
              d={orbit(index)}
              opacity={
                UI.alpha + UI.fade * Math.cos((index * tau) / UI.ringCount)
              }
            />
          ))}
        </g>
      </svg>
      <div className="art-caption">
        <span>
          <i />
          Gyblos Network
        </span>
        <span>Decentralized inference</span>
      </div>
    </aside>
  );
});
