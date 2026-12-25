'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { isDesktop } from '@/lib/desktop/bridge';
import { connectCall, type ClientId, type ConnectStatus } from '@/lib/mcp/connect';

const NAMES: Record<ClientId, string> = {
  'claude-desktop': 'Claude',
  'claude-code': 'Claude Code',
  codex: 'Codex',
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What a program that is set up by hand needs: the command and its arguments. */
const manualText = ({ command, args }: ConnectStatus['manual']) =>
  JSON.stringify({ mcpServers: { tallyx: { command, args } } }, null, 2);

export function ConnectAi() {
  // Read after mounting: the pre-rendered page has no window.
  const [desktop, setDesktop] = useState<boolean | undefined>(undefined);
  const [status, setStatus] = useState<ConnectStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDesktop(isDesktop());
    if (isDesktop()) connectCall('status').then(setStatus, (e) => setError(message(e)));
  }, []);

  const change = async (action: 'connect' | 'disconnect', client: ClientId | 'other' | 'all') => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await connectCall(action, client));
    } catch (e) {
      setError(message(e));
      // A partial change is still a change: show what is true now.
      await connectCall('status').then(setStatus, () => {});
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-foreground" style={{ fontSize: '15px', fontWeight: 500 }}>Connect my AI</h2>
        <p className="text-muted-foreground" style={{ fontSize: '13px' }}>
          Let an AI assistant on this computer read, add and change your tasks, lists and tags. Ask it to
          &ldquo;add milk to my list&rdquo; and the task appears here.
        </p>
      </div>

      {desktop === false && (
        <p className="rounded-md border border-border/60 bg-card px-4 py-3 text-sm text-muted-foreground" data-testid="ai-browser">
          This works in the Tallyx app for Mac. A web browser cannot be reached by other programs on your computer.
        </p>
      )}

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {status?.blocked && <p role="alert" className="text-sm text-destructive">{status.blocked}</p>}

      {status && (
        <>
          <ul className="divide-y divide-border/60 rounded-md border border-border/60 bg-card">
            {status.clients.map(({ id, state, configPath }) => (
              <li key={id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-foreground">{NAMES[id]}</div>
                  <div className="text-muted-foreground" style={{ fontSize: '12px' }}>
                    {state === 'connected' ? `Connected. Restart ${NAMES[id]} if it does not see Tallyx yet.`
                      : state === 'taken' ? `Its settings already have another entry called tallyx: ${configPath}`
                      : state === 'unreadable' ? `Its settings file could not be read, so it was left alone: ${configPath}`
                      : 'Not connected'}
                  </div>
                </div>
                {state === 'connected' ? (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void change('disconnect', id)} aria-label={`Disconnect ${NAMES[id]}`}>
                    Disconnect
                  </Button>
                ) : (
                  <Button size="sm" disabled={busy || state === 'unreadable' || state === 'taken' || !!status.blocked} onClick={() => void change('connect', id)} aria-label={`Connect ${NAMES[id]}`}>
                    Connect
                  </Button>
                )}
              </li>
            ))}
          </ul>

          {!status.blocked && (
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground">Another program</summary>
              <p className="mt-2 text-muted-foreground">Add this to its MCP settings, then allow it here.</p>
              <pre className="mt-2 overflow-x-auto rounded-md border border-border/60 bg-muted/40 p-3 text-xs">{manualText(status.manual)}</pre>
              <Button
                size="sm"
                variant="ghost"
                className="mt-2"
                onClick={() => void navigator.clipboard.writeText(manualText(status.manual)).catch((e) => setError(message(e)))}
              >
                Copy
              </Button>
              <Button
                size="sm"
                variant={status.other ? 'ghost' : 'default'}
                className="mt-2 ml-2"
                disabled={busy}
                onClick={() => void change(status.other ? 'disconnect' : 'connect', 'other')}
              >
                {status.other ? 'Stop allowing it' : 'Allow it'}
              </Button>
            </details>
          )}

          {status.enabled && (
            <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
              <span className="flex-1">AI access is on.</span>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void change('disconnect', 'all')}>
                Disconnect all
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
