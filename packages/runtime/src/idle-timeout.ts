export function idleTimeout(expire: () => void, milliseconds: number) {
  let active = true;
  const fire = () => {
    if (!active) return;
    active = false;
    expire();
  };
  let timer = setTimeout(fire, milliseconds);
  return {
    refresh() {
      if (!active) return;
      clearTimeout(timer);
      timer = setTimeout(fire, milliseconds);
    },
    pause: () => clearTimeout(timer),
    close() {
      active = false;
      clearTimeout(timer);
    },
  };
}
