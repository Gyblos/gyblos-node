type Press = Pick<
  KeyboardEvent,
  'key' | 'repeat' | 'shiftKey' | 'preventDefault' | 'stopPropagation'
> & { target: unknown };

const writes = (target: unknown) =>
  typeof target === 'object' &&
  target !== null &&
  'tagName' in target &&
  target.tagName === 'TEXTAREA';

export function ignoreHeldEnter(event: Press) {
  if (event.key !== 'Enter' || !event.repeat) return;
  if (event.shiftKey && writes(event.target)) return;
  event.preventDefault();
  event.stopPropagation();
}
