/**
 * 工作组下拉选项（项目列表的"工作组"筛选、以及后续项目表单都要用）。
 *
 * 数据源是 `POST /groups/query`（《A03》）。两个已知边界：
 * - 按服务端 has_next 读取全部分页，避免统计页把选项前 100 条误当作全部；
 * - 普通成员只会看到自己所在的工作组，系统管理员会看到全部——
 *   因此选项列表**不能**当作权限判断依据，能不能建项目由后端在 `POST /projects` 上判定。
 */

import * as React from 'react';
import { queryGroups } from '@/api/groups';
import { toApiError, type ApiError } from '@/api/client';
import type { GroupMemberRole, GroupMembershipStatus } from '@/types/group';
import { useAuthStore } from '@/stores/auth';

export interface GroupOption {
  id: string;
  name: string;
  /** 派生字段：当前用户在该组的角色，仅用于展示/排序 */
  membershipRole: GroupMemberRole | null;
  membershipStatus: GroupMembershipStatus | null;
}

export interface UseGroupOptionsResult {
  options: GroupOption[];
  /** id → 名称，列表里显示工作组名用 */
  nameById: Map<string, string>;
  loading: boolean;
  error: ApiError | null;
  ready: boolean;
  reload: () => void;
}

const PAGE_SIZE = 100;
const EMPTY_OPTIONS: GroupOption[] = [];

export function useGroupOptions(enabled = true, readableOnly = false): UseGroupOptionsResult {
  const account = useAuthStore((state) => state.user?.id);
  const isAdmin = useAuthStore((state) => state.user?.system_role === 'admin');
  const [reloadToken, setReloadToken] = React.useState(0);
  const key = JSON.stringify([account, isAdmin, readableOnly, reloadToken]);
  const [loaded, setLoaded] = React.useState<{ key: string; options: GroupOption[]; error: ApiError | null }>();
  const current = loaded?.key === key ? loaded : undefined;
  const options = current?.options ?? EMPTY_OPTIONS;

  React.useEffect(() => {
    if (!enabled || !account) {
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;

    void (async () => {
      try {
        const items: GroupOption[] = [];
        let pageNumber = 1;
        while (!cancelled) {
          const page = await queryGroups({ page: pageNumber, page_size: PAGE_SIZE, sort: 'name' }, controller.signal);
          const groups = readableOnly && !isAdmin
            ? page.data.filter((group) => group.status === 'active' && group.membership_status === 'active') : page.data;
          items.push(...groups.map(group => ({ id: group.id, name: group.name,
            membershipRole: group.membership_role, membershipStatus: group.membership_status })));
          if (!page.pagination.has_next) break;
          pageNumber++;
        }
        if (cancelled) {
          return;
        }
        setLoaded({ key, options: [...new Map(items.map(group => [group.id, group])).values()], error: null });
      } catch (caught) {
        if (cancelled) {
          return;
        }
        const apiError = toApiError(caught);
        if (apiError.code !== 'aborted') {
          setLoaded({ key, options: EMPTY_OPTIONS, error: apiError });
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [enabled, account, isAdmin, readableOnly, key]);

  const nameById = React.useMemo(
    () => new Map(options.map((option) => [option.id, option.name])),
    [options],
  );

  const reload = React.useCallback(() => setReloadToken((token) => token + 1), []);

  return {
    options,
    nameById,
    loading: enabled && Boolean(account) && !current,
    error: current?.error ?? null,
    ready: Boolean(current && !current.error),
    reload,
  };
}
