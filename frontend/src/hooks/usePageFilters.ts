import * as React from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useAuthStore } from '@/stores/auth';
import { filterCacheKey, readTopFilters, removeTopFilters, writeTopFilters } from '@/utils/topFilterStorage';

export interface FilterSearch<T> {
  keys: readonly string[];
  read: (params: URLSearchParams, base: T) => T;
}

// A cache entry is used on menu navigation. A separate entry follows each
// history location so Back and Forward can restore the conditions seen there.
export function usePageFilters<T extends object>(
  page: string,
  defaults: T,
  search: FilterSearch<T>,
  scope = '',
) {
  const account = useAuthStore((state) => state.user?.id);
  const location = useLocation();
  const navigate = useNavigate();
  const cacheKey = account ? filterCacheKey(account, page, scope) : '';
  // The router uses the same default key on every fresh document load.
  const historyKey = location.key === 'default' ? `initial:${performance.timeOrigin}` : location.key;
  const entryKey = `${cacheKey}:history:${historyKey}:${location.search}`;
  const [entry, setEntry] = React.useState<{ key: string; value: T; revision: number }>();
  const params = new URLSearchParams(location.search);
  const explicit = search.keys.some((name) => params.has(name));
  const stored = cacheKey ? readTopFilters<T>(entryKey) : undefined;
  const cached = cacheKey ? readTopFilters<T>(cacheKey) : undefined;
  const value = entry?.key === entryKey ? entry.value
    : stored ?? (explicit ? search.read(params, { ...defaults, ...cached }) : { ...defaults, ...cached });
  const revision = entry?.key === entryKey ? entry.revision : 0;
  const current = React.useRef(value);
  current.current = value;

  React.useEffect(() => {
    if (!cacheKey || stored) return;
    writeTopFilters(entryKey, value);
    if (explicit) writeTopFilters(cacheKey, value);
  }, [cacheKey, entryKey, explicit, stored, value]);

  function update(next: T | ((previous: T) => T)) {
    const resolved = typeof next === 'function' ? next(current.current) : next;
    if (JSON.stringify(resolved) === JSON.stringify(current.current)) return;
    current.current = resolved;
    if (cacheKey) {
      writeTopFilters(cacheKey, resolved);
      writeTopFilters(entryKey, resolved);
    }
    setEntry({ key: entryKey, value: resolved, revision });
  }

  function reset(options: { additionalScope?: string; extraSearchKeys?: readonly string[]; replaceUrl?: boolean } = {}) {
    current.current = defaults;
    if (cacheKey) {
      removeTopFilters(cacheKey);
      writeTopFilters(entryKey, defaults);
      if (account && options.additionalScope !== undefined && options.additionalScope !== scope) {
        const other = filterCacheKey(account, page, options.additionalScope);
        removeTopFilters(other);
        writeTopFilters(`${other}:history:${historyKey}:${location.search}`, defaults);
      }
    }
    setEntry({ key: entryKey, value: defaults, revision: revision + 1 });
    if (options.replaceUrl !== false && (explicit || options.extraSearchKeys?.some((key) => params.has(key)))) {
      const next = new URLSearchParams(location.search);
      for (const name of search.keys) next.delete(name);
      for (const name of options.extraSearchKeys ?? []) next.delete(name);
      navigate({ search: next.toString() }, { replace: true, state: location.state });
    }
  }

  return { value, update, reset, identity: entryKey, revision };
}

export function useManualPageFilters<T extends object>(page: string, defaults: T, search: FilterSearch<T>) {
  const cache = usePageFilters(page, { draft: defaults, applied: defaults }, {
    keys: search.keys,
    read: (params, base) => ({
      draft: search.read(params, base.draft),
      applied: search.read(params, base.applied),
    }),
  });
  return {
    ...cache,
    draft: cache.value.draft,
    applied: cache.value.applied,
    setDraft: (draft: T) => cache.update((previous) => ({ ...previous, draft })),
    apply: () => cache.update((previous) => ({ ...previous, applied: previous.draft })),
  };
}
