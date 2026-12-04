import * as React from 'react';

export function useProjectNameFilter(name: string, identity: string, apply: (value: string) => void, disabled = false) {
  const [draft, setDraft] = React.useState({ identity, applied: name, value: name });
  const composition = React.useRef(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const applyRef = React.useRef(apply);
  applyRef.current = apply;

  const value = draft.identity === identity && draft.applied === name ? draft.value : name;
  const cancel = React.useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  React.useLayoutEffect(() => {
    composition.current = false;
    return cancel;
  }, [cancel, identity, name, disabled]);

  function commit(next: string) {
    cancel();
    const trimmed = next.trim();
    setDraft({ identity, applied: name, value: trimmed });
    if (!disabled && trimmed !== name) applyRef.current(trimmed);
  }

  function change(next: string) {
    setDraft({ identity, applied: name, value: next });
    cancel();
    if (!disabled && !composition.current && next.trim() !== name) {
      if (next.trim() === '') commit(next);
      else timer.current = setTimeout(() => commit(next), 500);
    }
  }

  function reset() {
    cancel();
    composition.current = false;
    setDraft({ identity, applied: name, value: '' });
  }

  return {
    value, change, reset,
    onBlur: () => { if (!composition.current) commit(value); },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key === 'Enter' && !event.nativeEvent.isComposing && !composition.current) {
        event.preventDefault();
        commit(value);
      }
    },
    onCompositionStart: () => {
      composition.current = true;
      cancel();
    },
    onCompositionEnd: (event: React.CompositionEvent<HTMLElement>) => {
      composition.current = false;
      change((event.target as HTMLInputElement).value);
    },
  };
}
