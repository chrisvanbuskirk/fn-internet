import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { api } from './api.ts';
import { useApp } from './context.ts';

/** Loads a first page and appends more, ignoring any response a newer request replaced. */
export function usePage<T extends { items: { id: string }[]; nextAfter?: string | null; nextOffset?: number | null }>(path: string, collecting = false): {
  data: T | null; setData: Dispatch<SetStateAction<T | null>>; loading: boolean; failed: boolean; loadingMore: boolean;
  reload(): Promise<void>; loadMore(): Promise<void>;
} {
  const { fail, epoch } = useApp();
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const request = useRef<AbortController | null>(null);
  const pathRef = useRef(path);
  pathRef.current = path;

  const reload = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    try {
      const page = await api<T>(pathRef.current, { signal: controller.signal });
      if (request.current !== controller) return;
      setData(page);
      setFailed(false);
    } catch (error) {
      if ((error as Error).name === 'AbortError' || request.current !== controller) return;
      setFailed(true);
      fail(error);
    } finally {
      if (request.current === controller) setLoading(false);
    }
  }, [fail]);

  const previousPath = useRef<string | null>(null);
  useEffect(() => {
    // A different list starts clean; refreshing the same list keeps what is on screen.
    if (previousPath.current !== path) setData(null);
    previousPath.current = path;
    if (!collecting) void reload();
    return () => request.current?.abort();
  }, [path, reload, epoch, collecting]);

  // A list that gives a position continues from it, so items read along the way, which leave an unread list, skip nothing.
  const after = data?.nextAfter;
  const loadMore = useCallback(async () => {
    const offset = data?.nextOffset;
    const more = after === undefined ? offset !== null && offset !== undefined : after !== null;
    if (!more || loadingMore) return;
    setLoadingMore(true);
    const controller = request.current;
    const [base, search = ''] = pathRef.current.split('?');
    const params = new URLSearchParams(search);
    params.delete('offset');
    params.delete('after');
    if (after) params.set('after', after);
    else params.set('offset', String(offset));
    const nextPath = `${base}?${params}`;
    try {
      const page = await api<T>(nextPath, { signal: controller?.signal });
      if (request.current !== controller) return;
      setData(current => {
        if (!current) return page;
        const seen = new Set(current.items.map(item => item.id));
        return { ...page, items: [...current.items, ...page.items.filter(item => !seen.has(item.id))] };
      });
    } catch (error) {
      if ((error as Error).name !== 'AbortError') fail(error);
    } finally {
      setLoadingMore(false);
    }
  }, [after, data?.nextOffset, fail, loadingMore]);

  return { data, setData, loading, failed, loadingMore, reload, loadMore };
}
