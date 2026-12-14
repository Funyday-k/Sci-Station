export function RoundtableIcon({ size = 17 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    className="shrink-0 text-accent" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
    <circle cx="12" cy="12" r="6" fill="currentColor" fillOpacity=".13" />
    <path d="M9.2 2.45q2.8-.9 5.6 0M9.2 21.55q2.8.9 5.6 0M2.45 9.2q-.9 2.8 0 5.6M21.55 9.2q.9 2.8 0 5.6" />
  </svg>;
}
