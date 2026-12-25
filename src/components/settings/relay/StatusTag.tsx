import type { RelayTone } from '@/components/sync/relayStatus';

export type TagTone = RelayTone | 'accent' | 'muted';

const TONES: Record<TagTone, string> = {
  ok: 'text-emerald-700 border-emerald-700/40 dark:text-emerald-400 dark:border-emerald-400/40',
  busy: 'text-sky-700 border-sky-700/40 dark:text-sky-400 dark:border-sky-400/40',
  warn: 'text-amber-700 border-amber-700/45 dark:text-amber-400 dark:border-amber-400/45',
  bad: 'text-red-700 border-red-700/45 dark:text-red-400 dark:border-red-400/45',
  accent: 'text-primary border-primary/40',
  muted: 'text-muted-foreground border-border',
};

/** Outline status tag: short uppercase text in a thin border, colour on text and border only. */
export function StatusTag({ tone, children, testId }: { tone: TagTone; children: React.ReactNode; testId?: string }) {
  return (
    <span
      data-testid={testId}
      className={`inline-flex shrink-0 items-center rounded-[4px] border px-1.5 uppercase ${TONES[tone]}`}
      style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', letterSpacing: '0.06em', height: '18px', lineHeight: 1 }}
    >
      {children}
    </span>
  );
}
