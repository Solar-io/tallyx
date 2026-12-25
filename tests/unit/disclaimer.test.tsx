// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FirstRunDisclaimer } from '@/components/legal/FirstRunDisclaimer';
import { DISCLAIMER_SECTIONS } from '@/lib/disclaimer';
import { SHELL_PATHS } from '@/lib/offline/shell';

afterEach(cleanup);
beforeEach(() => localStorage.clear());

describe('first-run disclaimer', () => {
  it('shows on first run without blocking the page or touching stored data', () => {
    localStorage.setItem('tallyx-ui', '{"kept":true}');
    render(
      <>
        <button>a task behind it</button>
        <FirstRunDisclaimer />
      </>,
    );
    expect(screen.getByTestId('first-run-disclaimer').textContent).toContain('No warranty.');
    // not a modal: the page behind stays reachable
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'a task behind it' })).toBeTruthy();
    expect(localStorage.getItem('tallyx-ui')).toBe('{"kept":true}');
  });

  it('is not shown again once accepted', () => {
    render(<FirstRunDisclaimer />);
    fireEvent.click(screen.getByRole('button', { name: 'I understand' }));
    expect(screen.queryByTestId('first-run-disclaimer')).toBeNull();
    cleanup();
    render(<FirstRunDisclaimer />);
    expect(screen.queryByTestId('first-run-disclaimer')).toBeNull();
  });

  it('comes back after a reload when it was not accepted', () => {
    render(<FirstRunDisclaimer />);
    cleanup();
    render(<FirstRunDisclaimer />);
    expect(screen.getByTestId('first-run-disclaimer')).toBeTruthy();
  });
});

describe('disclaimer text', () => {
  const all = DISCLAIMER_SECTIONS.map((s) => s.formal).join(' ');

  it('drops the hosted-service and usage-information terms and claims no nightly backup', () => {
    expect(DISCLAIMER_SECTIONS.map((s) => s.title)).toEqual([
      'No warranty.', 'No support.', 'Your data and backups.', 'Privacy.', 'Limitation of liability.',
    ]);
    expect(all).toContain('Tallyx sends no usage information.');
    expect(all).toContain('Backup files are not encrypted.');
    expect(all).not.toMatch(/every night|delete your account/);
  });

  it('is in the README word for word', () => {
    const readme = readFileSync(path.join(process.cwd(), 'README.md'), 'utf8').replace(/\s+/g, ' ');
    for (const s of DISCLAIMER_SECTIONS) {
      expect(readme).toContain(`**${s.title}** ${s.formal}`);
      if (s.light) expect(readme).toContain(`*${s.light}*`);
    }
  });

  it('is linked from Settings, on a page that opens offline', () => {
    expect(SHELL_PATHS).toContain('/settings/about');
  });
});
