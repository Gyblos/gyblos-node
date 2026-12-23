export function Swap({ children }: { children: string }) {
  return (
    <span key={children} className="preview-swap">
      {children}
    </span>
  );
}
