import * as React from 'react';
import { getProject, queryProjects } from '@/api/projects';
import { toApiError, type ApiError } from '@/api/client';
import { useAuthStore } from '@/stores/auth';
import type { Project, ProjectStatus } from '@/types/project';

interface ProjectOption {
  id: string;
  name: string;
  status: ProjectStatus;
}

function toOption(project: Project): ProjectOption {
  return { id: project.id, name: project.name, status: project.status };
}

const empty: ProjectOption[] = [];

export function useProjectOptions(enabled = true, name = '', selectedId = '') {
  const account = useAuthStore((state) => state.user?.id);
  const [reloadToken, setReloadToken] = React.useState(0);
  const [base, setBase] = React.useState<{ key: string; options: ProjectOption[]; error: ApiError | null }>();
  const [selected, setSelected] = React.useState<{ key: string; option?: ProjectOption; error?: ApiError }>();
  const key = JSON.stringify([account, name, reloadToken]);
  const current = base?.key === key ? base : undefined;
  const options = current?.options ?? empty;
  const needsVerification = current && !current.error && selectedId && !options.some(({ id }) => id === selectedId);
  const selectedKey = `${key}:${selectedId}`;
  const verified = selected?.key === selectedKey ? selected : undefined;

  React.useEffect(() => {
    if (!enabled || !account) return;
    const controller = new AbortController();
    void queryProjects({ page: 1, page_size: 100, sort: 'name', name: name || undefined }, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted) setBase({ key, options: page.data.map(toOption), error: null });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setBase({ key, options: [], error: toApiError(error) });
      });
    return () => controller.abort();
  }, [account, enabled, key, name]);

  React.useEffect(() => {
    if (!enabled || !needsVerification) return;
    const controller = new AbortController();
    void getProject(selectedId, controller.signal).then((project) => {
      if (controller.signal.aborted) return;
      const visible = !project.archived_at && project.status !== 'archived' &&
        project.name.toLocaleLowerCase().includes(name.toLocaleLowerCase());
      setSelected({ key: selectedKey, option: visible ? toOption(project) : undefined });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      const apiError = toApiError(error);
      setSelected({ key: selectedKey, error: apiError.isNotFound ? undefined : apiError });
    });
    return () => controller.abort();
  }, [enabled, needsVerification, selectedId, selectedKey, name]);

  const loading = enabled && (!current || Boolean(needsVerification && !verified));
  const error = current?.error ?? (needsVerification ? verified?.error : null) ?? null;
  const result = React.useMemo(() => needsVerification && verified?.option ? [...options, verified.option] : options,
    [needsVerification, options, verified]);
  const reload = React.useCallback(() => setReloadToken((token) => token + 1), []);

  return { options: result, loading, error, reload };
}
