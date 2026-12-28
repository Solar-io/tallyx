/**
 * @vitest-environment jsdom
 */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { ReleaseNotes } from '@/components/changelog/ReleaseNotes';
import { lanOnlyLine } from '@/components/sync/relayStatus';
import type { EngineStatus } from '@/lib/localdb/engine';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('what is new, outside the iPhone app', () => {
  it('puts iPhone-only items after what changed here', async () => {
    const root = createRoot(document.body.appendChild(document.createElement('div')));
    const releases = [{ version: '1.0.0', date: '', features: ['On iPhone, tags.', 'A new view.'], fixes: ['iPhone: a swipe.', 'A fix.'] }];
    await act(async () => { root.render(createElement(ReleaseNotes, { releases })); });
    expect([...document.querySelectorAll('h4')].map((h) => h.textContent)).toEqual(['New features', 'Bug fixes', 'On iPhone']);
    expect([...document.querySelectorAll('li')].map((l) => l.textContent)).toEqual(['A new view.', 'A fix.', 'On iPhone, tags.', 'iPhone: a swipe.']);
    await act(async () => root.unmount());
  });
});

describe('a browser that cannot reach its host', () => {
  it('names the allowed-address list as well as the network', () => {
    const status = { state: 'error', pending: 0, failures: 1 } as unknown as EngineStatus;
    expect(lanOnlyLine(status, 0).text).toContain(`It must also still allow ${window.location.origin} under Sync through this Mac.`);
  });
});
