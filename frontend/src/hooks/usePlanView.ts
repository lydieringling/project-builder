/**
 * 计划视图的数据加载（个人计划与组内计划共用，F05 §7.2 第 4 步）。
 *
 * 与列表页的 `useListQuery` **刻意不同**：三个计划视图端点都**不分页**（《A06》），
 * 所以这里没有分页/排序状态机，只有"参数 → 一次 GET → payload"。
 *
 * 两件容易踩的事在这里集中处理：
 * 1. **项目下拉的选项来源**：筛选一旦带上 `project_id`，响应里的 `projects` 就只剩一个，
 *    拿它当下拉选项会让用户"选完就没了别的选项"。因此这里把**未带 `project_id` 那次**的
 *    `projects` 留作选项（`projectOptions`），与当前响应解耦。
 * 2. **竞态**：快速改筛选会连发多个请求，用 `AbortController` + 序号双保险，
 *    只认最后一次的结果（和 `useListQuery` 同款做法）。
 */

import * as React from 'react';
import { getGroupPlan, getPersonalPlan } from '@/api/planViews';
import { toApiError, type ApiError } from '@/api/client';
import type { PlanProject, PlanViewPayload, PlanViewQuery } from '@/types/plan';
import { useAuthStore } from '@/stores/auth';
import { useReloadCompletion } from './useReloadCompletion';

export interface UsePlanViewOptions {
  /** `null` = 个人计划；给值 = 组内计划（该组的共享计划） */
  groupId: string | null;
  /** 已应用的查询参数（参数值变化时重新加载） */
  query: PlanViewQuery;
  /** 组内计划在"还没选工作组"时传 false，避免发出没有 id 的请求 */
  enabled?: boolean;
  loadProjectOptions?: boolean;
}

export interface UsePlanViewResult {
  payload: PlanViewPayload | null;
  loading: boolean;
  error: ApiError | null;
  /** 项目下拉选项：来自**未按项目筛选**的那次响应 */
  projectOptions: PlanProject[];
  projectOptionsReady: boolean;
  reload: () => void;
  reloadAsync: () => Promise<boolean>;
}

function filterOverdueProjects(payload: PlanViewPayload): PlanViewPayload {
  // 服务端已筛选任务，项目逾期数基于本次返回的任务计算。
  const projects = payload.projects.filter((project) => project.overdue_task_count > 0);
  const progressProjects = projects.filter((project) => project.status !== 'cancelled' && project.progress != null);
  const totalProgress = progressProjects.reduce((total, project) => total + (project.progress ?? 0), 0);

  return {
    ...payload,
    projects,
    summary: {
      ...payload.summary,
      project_count: projects.length,
      progress_project_count: progressProjects.length,
      overall_progress: progressProjects.length ? Math.round(totalProgress / progressProjects.length) : 0,
    },
  };
}

export function usePlanView({
  groupId,
  query,
  enabled = true,
  loadProjectOptions = false,
}: UsePlanViewOptions): UsePlanViewResult {
  const actor = useAuthStore((state) => state.user?.id);
  const scope = `${actor ?? ''}:${groupId ?? ''}`;
  const [loaded, setLoaded] = React.useState<{ scope: string; payload: PlanViewPayload } | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<ApiError | null>(null);
  const [projectOptions, setProjectOptions] = React.useState<{
    scope: string;
    projects: PlanProject[];
  } | null>(null);
  const { token: reloadToken, reload, reloadAsync, settle } = useReloadCompletion();
  const requestSeq = React.useRef(0);

  /**
   * **依赖用"查询参数的序列化值"，而不是对象身份**（2026-10-16 修）：
   * 概览页传的是 `query: {}` 这种**每次渲染都新建**的字面量，若直接把它放进 effect 依赖，
   * 就会出现"请求 → setState → 重渲染 → 依赖变了 → 再请求"的无限循环
   * （实测 8 秒内发出 404 次 `GET /plan-views/personal`）。
   * 序列化后内容相同的对象得到同一个 key，循环被切断；
   * 真正要用参数时从 ref 读最新的那一份，避免闭包拿到旧值。
   */
  const queryKey = React.useMemo(() => JSON.stringify(query), [query]);
  const queryRef = React.useRef(query);
  queryRef.current = query;

  React.useEffect(() => {
    if (!enabled) {
      setLoaded(null);
      setError(null);
      setLoading(false);
      settle(reloadToken, false);
      return undefined;
    }
    const controller = new AbortController();
    const seq = requestSeq.current + 1;
    requestSeq.current = seq;

    setLoading(true);
    setError(null);

    void (async () => {
      try {
        const current = queryRef.current;
        const next =
          groupId === null
            ? await getPersonalPlan(current, controller.signal)
            : await getGroupPlan(groupId, current, controller.signal);
        if (controller.signal.aborted || requestSeq.current !== seq) {
          return; // 已有更新的请求发出，丢弃本次结果
        }
        setLoaded({ scope, payload: current.overdue ? filterOverdueProjects(next) : next });
        settle(reloadToken, true);
      } catch (caught) {
        if (requestSeq.current !== seq) {
          return;
        }
        const apiError = toApiError(caught);
        settle(reloadToken, false);
        if (apiError.code !== 'aborted') {
          setError(apiError);
          setLoaded(null);
        }
      } finally {
        if (requestSeq.current === seq) {
          setLoading(false);
        }
      }
    })();

    return () => { controller.abort(); settle(reloadToken, false); };
    // 依赖里用 queryKey（序列化值）而不是 query 对象本身，见上方注释
  }, [enabled, groupId, scope, queryKey, reloadToken, settle]);

  const optionsScope = `${scope}:${Boolean(query.include_archived)}`;
  React.useEffect(() => {
    if (!enabled || !loadProjectOptions) return;
    const controller = new AbortController();
    const filters: PlanViewQuery = query.include_archived ? { include_archived: true } : {};
    setProjectOptions(null);
    const request = groupId === null ? getPersonalPlan(filters, controller.signal) : getGroupPlan(groupId, filters, controller.signal);
    void request.then((response) => {
      if (!controller.signal.aborted) setProjectOptions({ scope: optionsScope, projects: response.projects });
    }).catch(() => undefined);
    return () => controller.abort();
  }, [enabled, loadProjectOptions, groupId, optionsScope, query.include_archived, reloadToken]);


  return {
    payload: enabled && loaded?.scope === scope ? loaded.payload : null,
    loading,
    error,
    projectOptions: projectOptions?.scope === optionsScope ? projectOptions.projects : [],
    projectOptionsReady: projectOptions?.scope === optionsScope,
    reload,
    reloadAsync,
  };
}
