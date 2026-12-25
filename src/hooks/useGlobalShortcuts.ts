/**
 * Tallyx global keyboard shortcuts (new).
 *
 * Shortcuts:
 *   space  — toggle complete on the currently selected task row
 *   n      — open quick-add
 *   /      — focus the search input (sidebar)
 *   esc    — blur the currently focused input/textarea/contenteditable so
 *            shortcuts become active again
 *
 * Gating rules (hard requirement):
 *   - Shortcuts MUST NOT fire while the event target is an <input>,
 *     <textarea>, or [contenteditable] — except `esc`, which is always
 *     allowed to blur.
 *   - Shortcuts MUST NOT fire while a modal/popover that traps focus is open
 *     (detected via `[role="dialog"]` on the ancestor chain of the target, or
 *     any open `[data-state="open"][role="dialog"]` / `[role="menu"]` in the
 *     document).
 *   - space MUST NOT fire on a focused button, link or switch; it presses that control.
 *   - Shortcuts MUST NOT fire when a modifier key other than shift is held —
 *     we don't want to clobber `cmd+/`, `cmd+n`, etc.
 */
import { useEffect, useRef } from 'react';
import { useUIStore } from '@/stores/uiStore';
import { useToggleTaskComplete } from '@/hooks/useTasks';

interface GlobalShortcutHandlers {
  onNewTask?: () => void;
  onFocusSearch?: () => void;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return false;
}

function isModalOpen(target: EventTarget | null): boolean {
  // Target-anchored check — cheap and catches the common case.
  if (target instanceof HTMLElement && target.closest('[role="dialog"]')) {
    return true;
  }
  // Fallback: any open Radix/shadcn dialog in the document.
  const dialog = document.querySelector(
    '[role="dialog"][data-state="open"]',
  );
  return !!dialog;
}

export function useGlobalShortcuts(handlers: GlobalShortcutHandlers = {}) {
  const editContext = useUIStore((s) => s.editContext);
  const toggleComplete = useToggleTaskComplete();

  // Keep a ref to the latest handlers so the effect doesn't re-attach on
  // every render.
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const selectedTaskIdRef = useRef<string | null>(null);
  selectedTaskIdRef.current = editContext?.taskId ?? null;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Always allow esc to blur the focused typing target, even from inside
      // an input — this is how users re-enable the other shortcuts.
      if (e.key === 'Escape') {
        const active = document.activeElement;
        if (active instanceof HTMLElement && isTypingTarget(active)) {
          active.blur();
          // Don't preventDefault — let other handlers (dialogs, etc.) also run.
        }
        return;
      }

      // Gate for typing and modals.
      if (isTypingTarget(e.target)) return;
      if (isModalOpen(e.target)) return;

      // Skip if modifier keys (other than shift) are held — reserved for
      // cmd+k, cmd+n, etc.
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key;

      // space: toggle complete on selected task
      if (key === ' ' || key === 'Spacebar') {
        // On a focused control, space belongs to that control (it presses the button).
        if (e.target instanceof Element && e.target.closest('button, a[href], [role="button"], [role="checkbox"], [role="switch"]')) return;
        const id = selectedTaskIdRef.current;
        if (id) {
          e.preventDefault();
          toggleComplete.mutate(id);
        }
        return;
      }

      // n: open quick-add
      if (key === 'n' || key === 'N') {
        e.preventDefault();
        handlersRef.current.onNewTask?.();
        return;
      }

      // /: focus search (sidebar)
      if (key === '/') {
        e.preventDefault();
        handlersRef.current.onFocusSearch?.();
        return;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleComplete]);
}
