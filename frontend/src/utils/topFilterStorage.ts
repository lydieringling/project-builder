const PREFIX = 'worklane:top-filters:';
const fallback = new Map<string, string>();

export function filterCacheKey(userId: string, page: string, scope: string) {
  return `${PREFIX}${userId}:${page}:${scope}`;
}

export function readTopFilters<T>(key: string): T | undefined {
  try {
    const saved = fallback.get(key) ?? sessionStorage.getItem(key);
    return saved ? JSON.parse(saved) as T : undefined;
  } catch {
    return undefined;
  }
}

export function writeTopFilters<T>(key: string, value: T) {
  const serialized = JSON.stringify(value);
  try {
    sessionStorage.setItem(key, serialized);
    fallback.delete(key);
  } catch {
    fallback.set(key, serialized);
  }
}

export function removeTopFilters(key: string) {
  fallback.delete(key);
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Storage can be disabled for this tab.
  }
}

export function clearAccountTopFilters(userId: string | undefined) {
  if (!userId) return;
  const prefix = `${PREFIX}${userId}:`;
  for (const key of fallback.keys()) {
    if (key.startsWith(prefix)) fallback.delete(key);
  }
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(prefix)) sessionStorage.removeItem(key);
    }
  } catch {
    // The in-memory records have already been cleared.
  }
}

export function filterParam(params: URLSearchParams, ...names: string[]) {
  for (const name of names) {
    if (params.has(name)) return params.get(name) ?? '';
  }
  return undefined;
}

export function filterEnum<T extends string>(value: string | undefined, options: readonly T[]) {
  return value !== undefined && options.includes(value as T) ? value as T : undefined;
}

export function filterEnumParams<T extends string | number>(
  params: URLSearchParams,
  name: string,
  options: readonly { value: T }[],
) {
  const values = new Set(params.getAll(name));
  return options.map(({ value }) => value).filter((value) => values.has(String(value)));
}

/** 从旧的单值缓存和当前的多选缓存读取同一份选中值。 */
export function filterSelections<T extends string | number>(value: T | T[] | '' | undefined): T[] {
  if (Array.isArray(value)) return value;
  return value === '' || value === undefined ? [] : [value];
}

export function filterBool(value: string | undefined) {
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return undefined;
}

export function filterId(value: string | undefined) {
  if (value === '' || (value && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value))) return value;
  return undefined;
}
