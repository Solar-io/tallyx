// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpdateNotice } from '@/lib/desktop/UpdateNotice';
import { UpdateSetting } from '@/lib/desktop/UpdateSetting';
import { findUpdate, isNewer } from '@/lib/desktop/updates';

const release = (tag: string) => new Response(JSON.stringify({ tag_name: tag }), { status: 200 });
let fetchMock: ReturnType<typeof vi.fn>;
const invoke = vi.fn(async (_command: string, _args?: Record<string, unknown>): Promise<unknown> => undefined);

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  fetchMock = vi.fn(async () => release('v0.3.0'));
  vi.stubGlobal('fetch', fetchMock);
  invoke.mockClear();
  window.__TAURI_INTERNALS__ = { invoke };
});

afterEach(() => {
  cleanup();
  delete window.__TAURI_INTERNALS__;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('version comparison', () => {
  it('compares number by number', () => {
    expect(isNewer('v0.2.6', '0.2.5')).toBe(true);
    expect(isNewer('0.10.0', '0.9.9')).toBe(true);
    expect(isNewer('1.0.0', '0.9.9')).toBe(true);
    expect(isNewer('0.2.5', '0.2.5')).toBe(false);
    expect(isNewer('0.2.4', '0.2.5')).toBe(false);
  });

  it('never announces something it cannot read', () => {
    expect(isNewer('nightly', '0.2.5')).toBe(false);
    expect(isNewer('0.3.0-beta.1', '0.2.5')).toBe(false);
    expect(isNewer('0.3.0', '')).toBe(false);
  });

  it('is silent when offline, rate limited or not yet published', async () => {
    expect(await findUpdate('0.2.5', async () => { throw new TypeError('offline'); })).toBeNull();
    expect(await findUpdate('0.2.5', async () => new Response('{}', { status: 404 }))).toBeNull();
    expect(await findUpdate('0.2.5', async () => new Response('not json', { status: 200 }))).toBeNull();
  });
});

describe('UpdateNotice', () => {
  it('announces a newer release and opens the fixed download page', async () => {
    render(<UpdateNotice current="0.2.5" />);
    await settle();
    expect(screen.getByText('Tallyx 0.3.0 is available')).toBeTruthy();
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.github.com/repos/solar-io/tallyx/releases/latest');
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(invoke).toHaveBeenCalledWith('open_external', { url: 'https://github.com/solar-io/tallyx/releases/latest' });
  });

  it('says nothing when this is the latest version', async () => {
    render(<UpdateNotice current="0.3.0" />);
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('update-notice')).toBeNull();
  });

  it('does not ask at all in a browser', async () => {
    delete window.__TAURI_INTERNALS__;
    render(<UpdateNotice current="0.2.5" />);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('update-notice')).toBeNull();
  });

  it('"Later" hides that version but not the one after it', async () => {
    render(<UpdateNotice current="0.2.5" />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByTestId('update-notice')).toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('update-notice')).toBeNull();

    fetchMock.mockImplementation(async () => release('v0.3.1'));
    await act(async () => { await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000); });
    expect(screen.getByText('Tallyx 0.3.1 is available')).toBeTruthy();
  });

  it('can be switched off in settings, which stops the requests', async () => {
    render(<><UpdateNotice current="0.2.5" /><UpdateSetting /></>);
    await settle();
    fireEvent.click(screen.getByRole('switch', { name: 'Tell me when a new version is available' }));
    await settle();
    expect(screen.queryByTestId('update-notice')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
