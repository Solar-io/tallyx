import { Pencil } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Small drawings of the window, for picking a layout by looking rather than reading. Drawn from
 * the theme's own colours, so they follow a custom theme and dark mode.
 */

const Bar = ({ className }: { className?: string }) => (
  <span className={cn('block h-1 rounded-full bg-muted-foreground/35', className)} />
);
const Dot = () => <span className="h-1.5 w-1.5 shrink-0 rounded-full border border-muted-foreground/60" />;

function Frame({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span aria-hidden className={cn('flex h-24 w-full overflow-hidden rounded-md border border-border/80 bg-background', className)}>
      <span className="w-[13%] shrink-0 bg-sidebar" />
      {children}
    </span>
  );
}

export function PresetSketch({ preset }: { preset: 'simple' | 'full' }) {
  if (preset === 'simple') {
    return (
      <Frame>
        <span className="flex min-w-0 flex-1 flex-col gap-2 p-2.5">
          <Bar className="h-1.5 w-1/4 bg-foreground/60" />
          <span className="flex flex-1 flex-col justify-evenly rounded border border-border/70 bg-card px-2">
            {['w-2/5', 'w-1/2', 'w-1/3'].map((w) => (
              <span key={w} className="flex items-center gap-1.5">
                <Dot />
                <Bar className={cn(w, 'bg-foreground/45')} />
                <Bar className="ml-auto w-[12%]" />
              </span>
            ))}
          </span>
        </span>
      </Frame>
    );
  }
  return (
    <Frame>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5 p-2.5">
        <span className="flex items-center justify-between">
          <Bar className="h-1.5 w-1/4 bg-foreground/60" />
          <Bar className="h-2 w-[12%] rounded-sm bg-primary/80" />
        </span>
        <span className="flex gap-1">
          {[0, 1, 2, 3].map((i) => <span key={i} className="h-1.5 w-[9%] rounded-sm border border-muted-foreground/40" />)}
        </span>
        <span className="flex flex-1 flex-col justify-evenly rounded border border-border/70 bg-card px-2">
          {['w-1/4', 'w-1/3', 'w-1/5', 'w-1/4', 'w-1/3'].map((w, row) => (
            <span key={row} className={cn('flex items-center gap-1.5', row === 0 && 'opacity-50')}>
              <Dot />
              <Bar className={cn(w, 'bg-foreground/45')} />
              <span className="ml-auto flex w-[46%] justify-between">
                {[0, 1, 2, 3, 4, 5].map((i) => <Bar key={i} className="w-[11%]" />)}
              </span>
            </span>
          ))}
        </span>
      </span>
    </Frame>
  );
}

export function DetailsSketch({ mode }: { mode: 'click' | 'always' | 'hidden' }) {
  return (
    <Frame className="h-20">
      <span className="flex min-w-0 flex-1 flex-col justify-evenly p-2">
        {[0, 1, 2, 3].map((row) => (
          <span
            key={row}
            className={cn('flex h-3.5 items-center gap-1.5 rounded-sm px-1', row === 1 && mode !== 'always' && 'bg-primary/15')}
          >
            <Dot />
            <Bar className={cn(row % 2 ? 'w-1/2' : 'w-2/5', 'bg-foreground/45')} />
            {row === 1 && mode === 'hidden' && <Pencil className="ml-auto h-2.5 w-2.5 text-primary" />}
          </span>
        ))}
      </span>
      {mode !== 'hidden' && (
        <span
          className={cn(
            'm-1 flex w-[30%] shrink-0 flex-col gap-1.5 rounded border border-border/70 bg-card p-1.5',
            mode === 'click' && 'border-dashed border-primary/60',
          )}
        >
          <Bar className="w-3/4 bg-foreground/60" />
          <Bar className="w-1/2" />
          <Bar className="w-2/3" />
        </span>
      )}
    </Frame>
  );
}
