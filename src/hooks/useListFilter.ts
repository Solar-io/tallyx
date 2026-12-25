import { NO_FILTER } from '@/lib/listFilter';
import { useLayoutStore } from '@/stores/layoutStore';
import { useUIStore } from '@/stores/uiStore';

/** The filter in force. With its chip switched off (Settings > Layout) it could not be cleared, so there is none. */
export function useListFilter() {
  const shown = useLayoutStore((s) => s.layout.above.filter);
  const filter = useUIStore((s) => s.listFilter);
  return shown ? filter : NO_FILTER;
}
