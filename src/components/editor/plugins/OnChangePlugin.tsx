'use client';

import { useEffect, useRef } from 'react';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';

interface OnChangePluginProps {
  onChange: (state: string) => void;
  debounceMs?: number;
}

export function OnChangePlugin({ onChange, debounceMs = 500 }: OnChangePluginProps) {
  const [editor] = useLexicalComposerContext();
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);
  // Hold a ref to the latest onChange so pending flushes always call the
  // most up-to-date handler, but the target (bound at call-time below)
  // captures the editor state at the moment of the edit.
  const onChangeRef = useRef(onChange);
  const pendingStateRef = useRef<string | null>(null);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    return editor.registerUpdateListener(({ editorState, dirtyElements, dirtyLeaves }) => {
      // Only trigger if there are actual changes from user input
      if (dirtyElements.size === 0 && dirtyLeaves.size === 0) {
        return;
      }

      // Serialize immediately so the pending save snapshot is tied to the
      // edit that just happened — NOT whatever the editor state is when
      // the debounce fires (which may be after a task switch / remount).
      const serializedState = JSON.stringify(editorState.toJSON());
      pendingStateRef.current = serializedState;

      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }

      timeoutRef.current = setTimeout(() => {
        const state = pendingStateRef.current;
        pendingStateRef.current = null;
        timeoutRef.current = null;
        if (state !== null) {
          onChangeRef.current(state);
        }
      }, debounceMs);
    });
  }, [editor, debounceMs]);

  // Flush on unmount: if a debounced save is pending, fire it synchronously
  // so notes for the outgoing task are not lost when the user switches tasks
  // or closes the detail panel.
  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      const pending = pendingStateRef.current;
      pendingStateRef.current = null;
      if (pending !== null) {
        // Call the most recent onChange — it is a closure bound to the
        // task id that was active when this editor instance was mounted
        // (RightPanel keys the editor on task id).
        onChangeRef.current(pending);
      }
    };
  }, []);

  return null;
}
