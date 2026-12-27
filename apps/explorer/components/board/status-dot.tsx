export function StatusDot({ label }: { label?: string }) {
  return (
    <span
      {...(label
        ? { role: 'img', 'aria-label': label, title: label }
        : { 'aria-hidden': true })}
      className="inline-block size-[7px] shrink-0 rounded-full bg-good"
    />
  );
}
