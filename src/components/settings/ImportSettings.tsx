'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { Loader2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { ImportError } from '@/lib/import/csv';
import type { ImportPlan } from '@/lib/import/plan';
import { applyImport, previewImport } from '@/lib/import/run';
import { IMPORT_SOURCES, type SourceId } from '@/lib/import/sources';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function ImportSettings() {
  const [source, setSource] = useState<SourceId>('todoist');
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [added, setAdded] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const chosen = IMPORT_SOURCES.find((s) => s.id === source)!;

  const reset = () => { setPlan(null); setAdded(null); setError(null); };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      console.error('Import failed:', e);
      setError(e instanceof ImportError ? e.message : 'The import failed. Nothing you already had was changed.');
    } finally {
      setBusy(false);
    }
  };

  const choose = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = ''; // so the same file can be chosen again
    if (files.length === 0) return;
    reset();
    void run(async () => setPlan(await previewImport(source, files)));
  };

  const confirm = () => {
    if (!plan) return;
    void run(async () => {
      setAdded(await applyImport(plan));
      setPlan(null);
    });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Upload className="h-5 w-5" />Import from another app</CardTitle>
        <CardDescription>{chosen.howTo}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Where are your tasks now?">
          {IMPORT_SOURCES.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={s.id === source}
              className={cn('ce-chip', s.id === source && 'is-on')}
              disabled={busy}
              onClick={() => { setSource(s.id); reset(); }}
            >
              {s.name}
            </button>
          ))}
        </div>

        <input
          ref={fileRef}
          type="file"
          accept={source === 'todoist' ? '.csv,.zip,text/csv,application/zip' : '.csv,.txt,.tsv,text/csv'}
          multiple={source === 'todoist' || source === 'mstodo'}
          className="hidden"
          aria-label="File to import"
          onChange={choose}
        />
        <Button variant="outline" disabled={busy} onClick={() => fileRef.current?.click()}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
          {source === 'todoist' ? 'Choose CSV or ZIP file' : 'Choose CSV file'}
        </Button>

        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

        {plan && (
          <div className="space-y-3 rounded-lg border p-3 text-sm" data-testid="import-preview">
            <p className="font-medium">
              {plan.counts.tasks === 0
                ? 'Everything in this file is already in Tallyx.'
                : `${plural(plan.counts.tasks, 'task')} to add`}
            </p>
            {plan.counts.tasks > 0 && (
              <p className="text-muted-foreground">
                {plural(plan.counts.subtasks, 'subtask')}, {plan.counts.completed} completed,{' '}
                {plan.counts.repeating} repeating,{' '}
                {plural(plan.counts.lists, 'new list')}, {plural(plan.counts.tags, 'new tag')}
              </p>
            )}
            {plan.counts.alreadyImported > 0 && (
              <p className="text-muted-foreground">
                {plural(plan.counts.alreadyImported, 'task')} already imported: skipped.
              </p>
            )}
            {plan.sample.length > 0 && (
              <ul className="list-disc pl-5">
                {plan.sample.map((t, i) => (
                  <li key={i}>
                    {t.title}
                    <span className="text-muted-foreground">
                      {t.list && ` · ${t.list}`}{t.dueDate && ` · due ${t.dueDate}`}{t.completed && ' · done'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {plan.warnings.map((w) => <p key={w} className="text-amber-600">{w}</p>)}
            <div className="flex gap-2">
              {plan.counts.tasks > 0 && (
                <Button disabled={busy} onClick={confirm}>Import {plural(plan.counts.tasks, 'task')}</Button>
              )}
              <Button variant="ghost" disabled={busy} onClick={reset}>Cancel</Button>
            </div>
          </div>
        )}

        {added !== null && (
          <p role="status" className="text-sm">
            Added {plural(added, 'task')}. <Link href="/" className="underline">Go to your tasks</Link>
          </p>
        )}
      </CardContent>
    </Card>
  );
}
