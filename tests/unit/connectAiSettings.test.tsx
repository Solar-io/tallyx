// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { ConnectAi } from '@/app/(app)/settings/ai/ConnectAi';
import type { ConnectStatus } from '@/lib/mcp/connect';

afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const status = (over: Partial<ConnectStatus> = {}): ConnectStatus => ({
  enabled: false,
  other: false,
  blocked: null,
  clients: [
    { id: 'claude-desktop', state: 'not_connected', configPath: '/c.json' },
    { id: 'codex', state: 'unreadable', configPath: '/codex.toml' },
  ],
  manual: { command: '/Applications/Tallyx.app/x', args: ['mcp'] },
  ...over,
});

const shell = (invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>) => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = { invoke };
};

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('Connect my AI settings', () => {
  it('is inert in a browser: an explanation and no buttons', () => {
    render(<ConnectAi />);
    expect(screen.getByTestId('ai-browser').textContent).toContain('Tallyx app for Mac');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('connects through the desktop shell and leaves an unreadable settings file alone', async () => {
    const invoke = vi.fn(async (_command: string, args?: Record<string, unknown>) =>
      args?.action === 'status' ? status() : status({ enabled: true, clients: [{ id: 'claude-desktop', state: 'connected', configPath: '/c.json' }] }));
    shell(invoke);
    render(<ConnectAi />);
    await screen.findByRole('button', { name: 'Connect Claude' });
    expect(button('Connect Codex').disabled).toBe(true);
    fireEvent.click(button('Connect Claude'));
    await screen.findByRole('button', { name: 'Disconnect Claude' });
    expect(invoke).toHaveBeenLastCalledWith('connect', { action: 'connect', args: { client: 'claude-desktop' } });
    fireEvent.click(button('Disconnect all'));
    await vi.waitFor(() => expect(invoke).toHaveBeenLastCalledWith('connect', { action: 'disconnect', args: { client: 'all' } }));
  });

  it('shows why connecting is refused', async () => {
    shell(async () => status({ blocked: 'Move Tallyx to Applications first' }));
    render(<ConnectAi />);
    expect((await screen.findByRole('alert')).textContent).toBe('Move Tallyx to Applications first');
    expect(button('Connect Claude').disabled).toBe(true);
  });
});
