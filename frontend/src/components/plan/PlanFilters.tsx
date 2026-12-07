/** 个人计划与组内计划共用的筛选条件与表单。 */

import * as React from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import FormControlLabel from '@mui/material/FormControlLabel';
import Switch from '@mui/material/Switch';
import { DatePicker } from '@mui/x-date-pickers/DatePicker';
import type { Dayjs } from 'dayjs';
import DateLocalizationProvider from '@/components/common/DateLocalizationProvider';
import { TASK_PRIORITY_OPTIONS, TASK_STATUS_OPTIONS } from '@/components/task/taskMeta';
import { PROJECT_KIND_OPTIONS, PROJECT_STATUS_OPTIONS } from '@/components/project/projectMeta';
import type { PlanProject, PlanViewQuery } from '@/types/plan';
import type { ProjectKind, ProjectStatus } from '@/types/project';
import type { TaskPriority, TaskStatus } from '@/types/task';
import CheckboxFilter from '@/components/common/CheckboxFilter';
import FilterDrawer from '@/components/common/FilterDrawer';
import { dayjsToNaturalDate, naturalDateToDayjs } from '@/utils/datetime';

import { usePageFilters, type FilterSearch } from '@/hooks/usePageFilters';
import { filterBool, filterEnumParams, filterId, filterParam, filterSelections } from '@/utils/topFilterStorage';

/** "只看"的四种口径；后三种各自映射到一个查询参数 */
export type PlanScope = 'all' | 'task_owner' | 'task_member' | 'project_owner';

/** "只看"下拉的选项：菜单与 `renderValue` 共用一份文案，避免两处写得不一致 */
export const PLAN_SCOPE_OPTIONS: { value: PlanScope; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'task_owner', label: '我负责的任务' },
  { value: 'task_member', label: '我参与的任务' },
  { value: 'project_owner', label: '我持有的项目' },
];

export interface PlanFilterForm {
  project_id: string;
  scope: PlanScope;
  project_status: ProjectStatus[];
  project_kind: ProjectKind[];
  task_status: TaskStatus[];
  priority: TaskPriority[];
  due_from: Dayjs | null;
  due_to: Dayjs | null;
  overdue: boolean;
  include_archived: boolean;
}

export const DEFAULT_PLAN_FILTERS: PlanFilterForm = {
  project_id: '',
  scope: 'all',
  project_status: [],
  project_kind: [],
  task_status: [],
  priority: [],
  due_from: null,
  due_to: null,
  overdue: false,
  include_archived: false,
};

/** 表单 → 查询参数：空值一律省略（未知/空参数会被服务端拒绝） */
export function buildPlanQuery(form: PlanFilterForm, currentUserId: string | null): PlanViewQuery {
  const query: PlanViewQuery = {};
  if (form.project_id) {
    query.project_id = form.project_id;
  }
  if (form.scope !== 'all' && currentUserId) {
    if (form.scope === 'task_owner') {
      query.task_owner_id = currentUserId;
    } else if (form.scope === 'task_member') {
      query.task_member_id = currentUserId;
    } else {
      query.project_owner_id = currentUserId;
    }
  }
  if (form.project_kind.length) query.project_kind = form.project_kind;
  if (form.project_status.length) query.project_status = form.project_status;
  if (form.task_status.length) query.task_status = form.task_status;
  if (form.priority.length) query.priority = form.priority;
  const dueFrom = dayjsToNaturalDate(form.due_from);
  const dueTo = dayjsToNaturalDate(form.due_to);
  if (dueFrom) {
    query.due_from = dueFrom;
  }
  if (dueTo) {
    query.due_to = dueTo;
  }
  if (form.overdue) {
    query.overdue = true;
  }
  if (form.include_archived) {
    query.include_archived = true;
  }
  return query;
}

/** 本地校验：日期区间倒置（服务端会 400，这里先拦） */
export function planFilterDateError(form: PlanFilterForm): string | null {
  if (form.due_from && form.due_to && form.due_from.isAfter(form.due_to, 'day')) {
    return '截止区间倒置：开始不晚于结束';
  }
  return null;
}

/** 把一组查询参数还原成表单（"重置"与回填都用它） */
export function planFiltersFromQuery(query: PlanViewQuery, currentUserId: string | null): PlanFilterForm {
  const scope: PlanScope = !currentUserId
    ? 'all'
    : query.task_owner_id
      ? 'task_owner'
      : query.task_member_id
        ? 'task_member'
        : query.project_owner_id
          ? 'project_owner'
          : 'all';
  return {
    project_id: query.project_id ?? '',
    scope,
    project_status: filterSelections(query.project_status),
    project_kind: filterSelections(query.project_kind),
    task_status: filterSelections(query.task_status),
    priority: filterSelections(query.priority),
    due_from: naturalDateToDayjs(query.due_from),
    due_to: naturalDateToDayjs(query.due_to),
    overdue: query.overdue === true,
    include_archived: query.include_archived === true,
  };
}

export const planSearch: FilterSearch<PlanViewQuery> = {
  keys: ['project_id', 'projectId', 'project_status', 'project_kind', 'task_status', 'priority',
    'project_owner_id', 'task_owner_id', 'task_member_id', 'due_from', 'due_to', 'overdue', 'include_archived'],
  read(params, base) {
    const next = { ...base };
    const project = filterId(filterParam(params, 'project_id', 'projectId'));
    if (project !== undefined) next.project_id = project || undefined;
    for (const field of ['project_owner_id', 'task_owner_id', 'task_member_id'] as const) {
      const value = filterId(filterParam(params, field));
      if (value !== undefined) next[field] = value || undefined;
    }
    if (params.has('project_status')) next.project_status = filterEnumParams(params, 'project_status', PROJECT_STATUS_OPTIONS);
    if (params.has('project_kind')) next.project_kind = filterEnumParams(params, 'project_kind', PROJECT_KIND_OPTIONS);
    if (params.has('task_status')) next.task_status = filterEnumParams(params, 'task_status', TASK_STATUS_OPTIONS);
    if (params.has('priority')) next.priority = filterEnumParams(params, 'priority', TASK_PRIORITY_OPTIONS);
    for (const field of ['due_from', 'due_to'] as const) {
      const date = params.get(field);
      if (date !== null) next[field] = dayjsToNaturalDate(naturalDateToDayjs(date)) ?? undefined;
    }
    if (next.due_from && next.due_to && next.due_from > next.due_to) {
      next.due_from = base.due_from;
      next.due_to = base.due_to;
    }
    if (params.has('overdue')) next.overdue = filterBool(params.get('overdue') ?? '') || undefined;
    if (params.has('include_archived')) next.include_archived = filterBool(params.get('include_archived') ?? '') || undefined;
    return next;
  },
};

const defaultQuery: PlanViewQuery = {};

export function usePlanFilters(currentUserId: string | null, page: 'personal' | 'group', groupId = '') {
  const cache = usePageFilters(`plans/${page}`, defaultQuery, planSearch, groupId);
  const [draft, setDraft] = React.useState<{ identity: string; form: PlanFilterForm }>();
  const query = cache.value;
  const activeCount = Object.values(query).filter((value) =>
    Array.isArray(value) ? value.length > 0 : value != null && value !== false && value !== '',
  ).length;
  const form = draft?.identity === cache.identity ? draft.form : planFiltersFromQuery(query, currentUserId);

  function updateFilters(next: PlanFilterForm) {
    setDraft({ identity: cache.identity, form: next });
    const applied = buildPlanQuery(next, currentUserId);
    if (next.due_from?.isValid() === false || next.due_to?.isValid() === false || planFilterDateError(next)) {
      applied.due_from = query.due_from;
      applied.due_to = query.due_to;
    }
    cache.update(applied);
  }

  function resetFilters(options?: { additionalScope?: string; extraSearchKeys?: readonly string[] }) {
    setDraft(undefined);
    cache.reset(options);
  }

  function clearProject() {
    setDraft(undefined);
    cache.update((previous) => ({ ...previous, project_id: undefined }));
  }

  return { form, query, activeCount, updateFilters, resetFilters, clearProject, dateResetKey: `${cache.identity}:${cache.revision}` };
}

interface PlanFiltersProps {
  value: PlanFilterForm;
  onChange: (next: PlanFilterForm) => void;
  onReset: () => void;
  activeCount: number;
  dateResetKey: string;
  projectOptions: PlanProject[];
  groupSlot?: React.ReactNode;
  groupName?: string;
}

export default function PlanFilters({
  value,
  onChange,
  onReset,
  activeCount,
  dateResetKey,
  projectOptions,
  groupSlot,
  groupName,
}: PlanFiltersProps) {
  const dateError = planFilterDateError(value);
  const patch = (part: Partial<PlanFilterForm>) => onChange({ ...value, ...part });
  const selectedProject = projectOptions.find(({ id }) => id === value.project_id);

  return (
    <FilterDrawer activeCount={activeCount} context={groupName} onReset={onReset}>
      {groupSlot}
      <TextField
        select
        size="small"
        label="项目"
        value={selectedProject?.id ?? ''}
        onChange={(event) => patch({ project_id: event.target.value })}
        slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}
      >
        <MenuItem value="">全部项目</MenuItem>
        {projectOptions.map(({ id, name }) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
      </TextField>

      <TextField
        select
        size="small"
        label="只看"
        value={value.scope}
        onChange={(event) => patch({ scope: event.target.value as PlanScope })}
      >
        {PLAN_SCOPE_OPTIONS.map((option) => (
          <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
        ))}
      </TextField>

      <CheckboxFilter label="项目类型" options={PROJECT_KIND_OPTIONS} value={value.project_kind}
        onChange={(project_kind) => patch({ project_kind })} />
      <CheckboxFilter label="项目状态" options={PROJECT_STATUS_OPTIONS} value={value.project_status}
        onChange={(project_status) => patch({ project_status })} />
      <CheckboxFilter label="任务状态" options={TASK_STATUS_OPTIONS} value={value.task_status}
        onChange={(task_status) => patch({ task_status })} />
      <CheckboxFilter label="优先级" options={TASK_PRIORITY_OPTIONS} value={value.priority}
        onChange={(priority) => patch({ priority })} />

      <DateLocalizationProvider>
        <Stack key={dateResetKey} direction={{ xs: 'column', sm: 'row' }} spacing={2}>
          <DatePicker
            label="截止（起）"
            value={value.due_from}
            onChange={(next) => patch({ due_from: next })}
            format="YYYY-MM-DD"
            slotProps={{ textField: { fullWidth: true, size: 'small', error: dateError ? true : undefined } }}
          />
          <DatePicker
            label="截止（止）"
            value={value.due_to}
            onChange={(next) => patch({ due_to: next })}
            format="YYYY-MM-DD"
            slotProps={{
              textField: { fullWidth: true, size: 'small', error: dateError ? true : undefined, helperText: dateError ?? undefined },
            }}
          />
        </Stack>
      </DateLocalizationProvider>

      <Box>
        <FormControlLabel
          control={<Switch checked={value.overdue} onChange={(event) => patch({ overdue: event.target.checked })} />}
          label="只看逾期任务"
          sx={{ m: 0 }}
        />
        <FormControlLabel
          control={<Switch checked={value.include_archived} onChange={(event) => patch({ include_archived: event.target.checked })} />}
          label="含归档项目"
          sx={{ m: 0 }}
        />
      </Box>
    </FilterDrawer>
  );
}
