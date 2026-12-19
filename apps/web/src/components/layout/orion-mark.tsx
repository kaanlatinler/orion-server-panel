/** Orion logosu: takımyıldızın kemer yıldızları. */
export function OrionMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden>
      <rect x="1.5" y="1.5" width="21" height="21" rx="5" stroke="currentColor" strokeWidth="1.5" opacity="0.35" />
      <circle cx="7" cy="15.5" r="1.6" fill="currentColor" />
      <circle cx="12" cy="12" r="1.6" fill="currentColor" />
      <circle cx="17" cy="8.5" r="1.6" fill="currentColor" />
    </svg>
  );
}
