interface ScoreDisplayProps {
  score: number | null;
  label: string;
  threshold?: number;
}

export function ScoreDisplay({ score, label, threshold = 70 }: ScoreDisplayProps) {
  if (score === null) {
    return (
      <div className="inline-flex items-center gap-2 whitespace-nowrap">
        <span className="font-mono tabular-nums text-xs font-medium px-2 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700">
          N/A
        </span>
        <span className="text-xs text-slate-500 dark:text-slate-400">{label}</span>
      </div>
    );
  }

  // Aturan ketat blueprint: warna hijau HANYA untuk skor yang memenuhi ambang >= 70%
  const meetsGreen = score >= threshold;

  if (meetsGreen) {
    return (
      <div className="inline-flex items-center gap-2 whitespace-nowrap">
        <span className="font-mono tabular-nums text-xs font-semibold px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800">
          {score}%
        </span>
        <span className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
          {label}
        </span>
      </div>
    );
  }

  return (
    <div className="inline-flex items-center gap-2 whitespace-nowrap">
      <span className="font-mono tabular-nums text-xs font-medium px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700">
        {score}%
      </span>
      <span className="text-xs text-slate-600 dark:text-slate-400">{label}</span>
    </div>
  );
}
