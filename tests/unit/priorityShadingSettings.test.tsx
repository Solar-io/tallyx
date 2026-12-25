// @vitest-environment jsdom
/**
 * Settings > Appearance > Priority Shading: a switch saves at once, a colour change repaints at
 * once but saves only after the picker settles, and Reset puts the defaults back.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { PriorityShadingSettings, SHADING_SAVE_DELAY_MS } from '@/components/settings/PriorityShadingSettings';
import { useThemeStore } from '@/stores/themeStore';
import type { PriorityShading } from '@/types/theme';

const initial = useThemeStore.getInitialState();
let onSave: Mock<(shading: PriorityShading) => void>;

beforeEach(() => {
  localStorage.clear();
  useThemeStore.setState(initial, true);
  onSave = vi.fn<(shading: PriorityShading) => void>();
  vi.useFakeTimers();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('PriorityShadingSettings', () => {
  it('shows one line per priority with its switch state and a preview row wired to the shading CSS', () => {
    render(<PriorityShadingSettings onSave={onSave} />);
    expect(screen.getByRole('switch', { name: 'Shade high priority rows' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'Shade medium priority rows' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'Shade low priority rows' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('shade-preview-high').getAttribute('data-pri-row')).toBe('high');
    expect(screen.getByTestId('shade-preview-low').getAttribute('data-pri-row')).toBe('low');
    // Low is off, so its colour controls are disabled
    expect((screen.getByLabelText('Low priority shade color') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Reset to defaults' })).toBeNull();
  });

  it('a switch updates the store and saves straight away', () => {
    render(<PriorityShadingSettings onSave={onSave} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Shade low priority rows' }));
    expect(useThemeStore.getState().priorityShading.low.enabled).toBe(true);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].low).toEqual({ enabled: true, color: '#0ea5e9' });
  });

  it('a colour repaints at once and is saved once, after the picker settles', () => {
    render(<PriorityShadingSettings onSave={onSave} />);
    const picker = screen.getByLabelText('High priority shade color');
    fireEvent.input(picker, { target: { value: '#ef4444' } });
    fireEvent.input(picker, { target: { value: '#e11d48' } });
    expect(useThemeStore.getState().priorityShading.high.color).toBe('#e11d48');
    expect(onSave).not.toHaveBeenCalled();

    act(() => { vi.advanceTimersByTime(SHADING_SAVE_DELAY_MS); });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].high).toEqual({ enabled: true, color: '#e11d48' });
  });

  it('typing a full hex value sets the colour; a partial one does not', () => {
    render(<PriorityShadingSettings onSave={onSave} />);
    const hex = screen.getByLabelText('Medium priority shade hex value');
    fireEvent.change(hex, { target: { value: '#ea58' } });
    expect(useThemeStore.getState().priorityShading.medium.color).toBe('#f97316');
    fireEvent.change(hex, { target: { value: 'EA580C' } });
    expect(useThemeStore.getState().priorityShading.medium.color).toBe('#ea580c');
  });

  it('a pending colour is saved when the page is left', () => {
    const { unmount } = render(<PriorityShadingSettings onSave={onSave} />);
    fireEvent.input(screen.getByLabelText('High priority shade color'), { target: { value: '#be123c' } });
    unmount();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].high.color).toBe('#be123c');
  });

  it('Reset to defaults appears once something changed, and restores and saves the defaults', () => {
    render(<PriorityShadingSettings onSave={onSave} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Shade high priority rows' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(useThemeStore.getState().priorityShading.high).toEqual({ enabled: true, color: '#dc2626' });
    expect(onSave).toHaveBeenLastCalledWith({
      high: { enabled: true, color: '#dc2626' },
      medium: { enabled: true, color: '#f97316' },
      low: { enabled: false, color: '#0ea5e9' },
    });
    expect(screen.queryByRole('button', { name: 'Reset to defaults' })).toBeNull();
  });
});
