// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReportProblemButton } from '@/components/report/ReportProblemDialog';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const open = (settings: Parameters<typeof ReportProblemButton>[0]['settings']) => {
  render(<ReportProblemButton settings={settings} />);
  fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }));
};

describe('Report a problem', () => {
  it('without settings offers only Copy report text and makes no request', async () => {
    const fetch = vi.fn();
    const writeText = vi.fn(async (_: string) => {});
    vi.stubGlobal('fetch', fetch);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    open(null);
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    fireEvent.change(screen.getByLabelText('What happened?'), { target: { value: 'list is empty' } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy report text' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Copied.'));
    expect(writeText.mock.calls[0][0]).toContain('list is empty');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('with settings shows what is attached before Send: version, platform and errors only', () => {
    open({ endpoint: 'https://reports.example.com/v1/reports', publicKey: 'a2V5', keyId: 1, signingKey: 'ab'.repeat(32) });
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
    const shown = JSON.parse(screen.getByTestId('report-attached').textContent!);
    expect(Object.keys(shown)).toEqual(['version', 'platform', 'recentErrors']);
  });

  it('brings the result into view, which is below the fold of a small window', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true });
    open(null);
    expect(scroll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Copy report text' }));
    await waitFor(() => expect(scroll).toHaveBeenCalledWith({ block: 'nearest' }));
    expect((scroll.mock.contexts[0] as Element).textContent).toBe('Copied.');
  });
});
