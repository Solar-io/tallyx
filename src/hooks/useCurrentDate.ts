import { useEffect, useState, useRef, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { taskKeys } from './useTasks';

/**
 * Returns today's local date as YYYY-MM-DD and updates automatically when
 * the calendar day changes. Handles three cases:
 *
 *  1. Tab open through midnight — a setTimeout fires at the next local
 *     midnight and updates state.
 *  2. Tab hidden / window blurred through midnight — visibilitychange and
 *     focus listeners check the calendar date and update if it changed.
 *  3. Machine asleep — wake fires visibilitychange/focus.
 *
 * On any rollover the React Query task caches are invalidated so views like
 * "Today", "Overdue", and "Next 7 days" repopulate from the server.
 */
function todayString(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function msUntilNextMidnight(): number {
  const now = new Date();
  const next = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    1, // 1s past midnight to dodge clock skew at the boundary
    0,
  );
  return next.getTime() - now.getTime();
}

export function useCurrentDate(): string {
  const [date, setDate] = useState<string>(() => todayString());
  const dateRef = useRef(date);
  dateRef.current = date;
  const queryClient = useQueryClient();

  const refresh = useCallback(() => {
    const t = todayString();
    if (t !== dateRef.current) {
      setDate(t);
      // Date-bucketed views (today / overdue / next 7) are computed
      // server-side from the request's clock, so refetch.
      queryClient.invalidateQueries({ queryKey: taskKeys.lists() });
      queryClient.invalidateQueries({ queryKey: taskKeys.counts() });
    }
  }, [queryClient]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;

    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        refresh();
        schedule();
      }, msUntilNextMidnight());
    };

    schedule();

    const onWake = () => refresh();
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);

    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
    };
  }, [refresh]);

  return date;
}
