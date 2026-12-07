/**
 * 视图 / 甘特图（`/gantt`，P03 日期与进度编辑）。
 *
 * 两类图放在**同一个一级路由**里，用页内 Tab 切换（与 F05 记录的方案一致）：
 * - **项目视图**：选定一个项目，展示项目周期与任务层级/进度；
 * - **成员视图**：选定工作组，按任务成员拆分泳道，展示成员的工作分布与进度。
 *
 * 图形编辑默认锁定，页面控制器串行管理草稿、确认、保存及权威刷新。
 * 时间尺度（日/周/月）是纯客户端展示参数，服务端不提供（《A06》§3 备注）。
 *
 * URL 参数：`view=members`、`projectId`、`groupId`、`memberId`、`scale=day|month`、
 * `taskId`（任务抽屉）。默认 `view=projects`、`scale=week`，因此默认值不写进地址栏。
 */

import * as React from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import OpenInFullIcon from '@mui/icons-material/OpenInFull';
import RefreshIcon from '@mui/icons-material/Refresh';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import { useNavigate, useSearchParams } from 'react-router';
import PageContainer from '@/components/common/PageContainer';
import { projectStatusMeta } from '@/components/project/projectMeta';
import { filterItemSx, filterRowSx } from '@/components/common/filterLayout';
import GanttChart from '@/components/gantt/GanttChart';
import GanttEditDialog from '@/components/gantt/GanttEditDialog';
import GanttPreviewDialog from '@/components/gantt/GanttPreviewDialog';
import { useGanttEdit } from '@/hooks/useGanttEdit';
import {
  buildMemberGanttRows,
  buildProjectGanttRows,
  collectGanttMembers,
  filterCollapsedRows,
  GANTT_SCALE_META,
  type GanttScale,
} from '@/components/gantt/ganttModel';
import TaskDetailDrawer from '@/components/task/TaskDetailDrawer';
import { describeApiError, useApiError } from '@/hooks/useApiError';
import { useGroupOptions } from '@/hooks/useGroupOptions';
import { usePlanView } from '@/hooks/usePlanView';
import { useProjectGantt } from '@/hooks/useProjectGantt';
import { useProjectOptions } from '@/hooks/useProjectOptions';
import { useAuthStore } from '@/stores/auth';
import { usePageFilters, type FilterSearch } from '@/hooks/usePageFilters';
import { useProjectNameFilter } from '@/hooks/useProjectNameFilter';
import { filterId, filterParam } from '@/utils/topFilterStorage';
import type { PlanViewQuery } from '@/types/plan';
import { todayIn } from '@/utils/datetime';

type GanttViewMode = 'projects' | 'members';

const GANTT_PLAN_QUERY: PlanViewQuery = {};
const SCALE_VALUES: GanttScale[] = ['day', 'week', 'month'];

const projectDefaults = { projectId: '', projectName: '' };
const groupDefaults = { groupId: '' };
const memberDefaults = { memberId: '' };
const projectSearch: FilterSearch<typeof projectDefaults> = {
  keys: ['projectId', 'project_id', 'projectName', 'project_name'],
  read: (params, base) => ({
    projectId: filterId(filterParam(params, 'projectId', 'project_id')) ?? base.projectId,
    projectName: filterParam(params, 'projectName', 'project_name')?.trim() ?? base.projectName,
  }),
};
const groupSearch: FilterSearch<typeof groupDefaults> = {
  keys: ['groupId', 'group_id'],
  read: (params, base) => ({ groupId: filterId(filterParam(params, 'groupId', 'group_id')) ?? base.groupId }),
};
const memberSearch: FilterSearch<typeof memberDefaults> = {
  keys: ['memberId', 'member_id'],
  read: (params, base) => ({ memberId: filterId(filterParam(params, 'memberId', 'member_id')) ?? base.memberId }),
};

function parseScale(value: string | null): GanttScale {
  return SCALE_VALUES.includes(value as GanttScale) ? (value as GanttScale) : 'week';
}

export default function GanttView() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const userTimeZone = useAuthStore((state) => state.user?.timezone);
  const { handle } = useApiError();
  const interactionBusy = React.useRef(false);
  const chartScroll = React.useRef<HTMLDivElement>(null);
  const [{ previewHeight, initialScroll }, setChartLayout] = React.useState<{
    previewHeight?: number;
    initialScroll?: { left: number; top: number };
  }>({});

  const view: GanttViewMode = searchParams.get('view') === 'members' ? 'members' : 'projects';
  const scale = parseScale(searchParams.get('scale'));
  const projectFilter = usePageFilters('gantt/projects', projectDefaults, projectSearch);
  const groupFilter = usePageFilters('gantt/members/group', groupDefaults, groupSearch);
  const { projectId: projectParam, projectName: projectNameParam } = projectFilter.value;
  const taskId = searchParams.get('taskId');

  const [collapsedIds, setCollapsedIds] = React.useState<Set<string>>(() => new Set());

  const patchParams = React.useCallback(
    (patch: Record<string, string | null>, replace = false) => {
      if (interactionBusy.current) return;
      const next = new URLSearchParams(searchParams);
      for (const [key, value] of Object.entries(patch)) {
        if (value === null || value === '') {
          next.delete(key);
        } else {
          next.set(key, value);
        }
      }
      setSearchParams(next, { replace });
    },
    [searchParams, setSearchParams],
  );

  const {
    options: projectOptions,
    loading: projectsLoading,
    error: projectsError,
    reload: reloadProjects,
  } = useProjectOptions(view === 'projects', projectNameParam, projectParam);

  const {
    options: groupOptions,
    loading: groupsLoading,
    ready: groupsReady,
    error: groupsError,
    reload: reloadGroups,
  } = useGroupOptions(view === 'members', true);

  const defaultGroupId = groupOptions[0]?.id ?? '';
  const effectiveProjectId = projectsLoading || projectsError ? ''
    : projectOptions.some((project) => project.id === projectParam) ? projectParam : projectOptions[0]?.id ?? '';
  const effectiveGroupId = !groupsReady || groupsLoading || groupsError ? ''
    : groupOptions.some((group) => group.id === groupFilter.value.groupId) ? groupFilter.value.groupId : defaultGroupId;
  const memberFilter = usePageFilters('gantt/members', memberDefaults, memberSearch, effectiveGroupId);

  React.useEffect(() => {
    if (view === 'projects' && projectParam && !projectsLoading && !projectsError && projectParam !== effectiveProjectId) {
      projectFilter.update((previous) => ({ ...previous, projectId: '' }));
    }
  }, [view, projectParam, projectsLoading, projectsError, effectiveProjectId, projectFilter]);

  React.useEffect(() => {
    if (view === 'members' && groupsReady && !groupsLoading && !groupsError && groupFilter.value.groupId &&
        groupFilter.value.groupId !== effectiveGroupId) groupFilter.update(groupDefaults);
  }, [view, groupsReady, groupsLoading, groupsError, effectiveGroupId, groupFilter]);

  const {
    payload: projectPayload,
    loading: projectLoading,
    error: projectError,
    reload: reloadProject,
    reloadAsync: reloadProjectAsync,
  } = useProjectGantt(view === 'projects' && effectiveProjectId ? effectiveProjectId : null);

  const {
    payload: planPayload,
    loading: planLoading,
    error: planError,
    reload: reloadPlan,
    reloadAsync: reloadPlanAsync,
  } = usePlanView({
    groupId: effectiveGroupId || null,
    query: GANTT_PLAN_QUERY,
    enabled: view === 'members' && Boolean(effectiveGroupId),
  });

  const memberOptions = React.useMemo(
    () => collectGanttMembers(planPayload?.tasks ?? []),
    [planPayload],
  );

  const memberParam = memberOptions.some((member) => member.id === memberFilter.value.memberId)
    ? memberFilter.value.memberId : '';
  React.useEffect(() => {
    if (planPayload && !planLoading && memberFilter.value.memberId && !memberParam) memberFilter.update(memberDefaults);
  }, [planPayload, planLoading, memberParam, memberFilter]);

  const rows = React.useMemo(() => {
    if (view === 'projects') {
      return projectPayload
        ? buildProjectGanttRows(projectPayload.project, projectPayload.tasks)
        : [];
    }
    return buildMemberGanttRows(planPayload?.tasks ?? [], memberParam || null);
  }, [view, projectPayload, planPayload, memberParam]);

  const visibleRows = React.useMemo(
    () => filterCollapsedRows(rows, collapsedIds),
    [rows, collapsedIds],
  );

  const dataKey =
    view === 'projects'
      ? `project:${projectPayload?.project.id ?? ''}:${scale}`
      : `group:${effectiveGroupId}:${memberParam}:${scale}`;

  React.useEffect(() => {
    setCollapsedIds(new Set());
  }, [dataKey]);

  const toggleRow = React.useCallback((rowId: string) => {
    if (interactionBusy.current) return;
    setCollapsedIds((previous) => {
      const next = new Set(previous);
      if (next.has(rowId)) {
        next.delete(rowId);
      } else {
        next.add(rowId);
      }
      return next;
    });
  }, []);

  const openTask = React.useCallback(
    (nextTaskId: string) => patchParams({ taskId: nextTaskId }),
    [patchParams],
  );
  const closeTask = React.useCallback(
    () => patchParams({ taskId: null }, true),
    [patchParams],
  );

  const summary = view === 'projects' ? projectPayload?.summary : planPayload?.summary;
  const loading = view === 'projects' ? projectLoading : planLoading;
  const dataError = view === 'projects' ? projectError : planError;
  const optionsError = view === 'projects' ? projectsError : groupsError;
  const reload = view === 'projects' ? reloadProject : reloadPlan;
  const today = todayIn(userTimeZone);
  const editableAvailable = !loading && !(view === 'projects' && projectsLoading) && !dataError && !optionsError && rows.some((row) => row.kind === 'task' && row.task.can_edit);
  const editKey = `${view}:${effectiveProjectId}:${projectNameParam}:${effectiveGroupId}:${memberParam}:${scale}`;
  const edit = useGanttEdit(editKey, editableAvailable, view === 'projects' ? reloadProjectAsync : reloadPlanAsync);
  interactionBusy.current = edit.busy;
  React.useEffect(() => { if (taskId && edit.enabled && !edit.busy) edit.lock(); }, [taskId, edit.enabled, edit.busy, edit.lock]);
  const openTaskFromChart = (id: string) => { if (!edit.busy) { edit.lock(); openTask(id); } };

  const nameInput = useProjectNameFilter(
    projectNameParam, `${projectFilter.identity}:${view}`,
    (projectName) => {
      if (interactionBusy.current) return;
      projectFilter.update((previous) => ({ ...previous, projectName }));
      patchParams({ projectName, project_name: null, taskId: null }, true);
    },
    view !== 'projects' || edit.busy,
  );

  function resetFilters() {
    if (edit.busy) return;
    edit.lock();
    if (view === 'projects') {
      projectFilter.reset();
      nameInput.reset();
      reloadProjects();
    } else {
      groupFilter.reset({ replaceUrl: false });
      memberFilter.reset({ additionalScope: defaultGroupId, extraSearchKeys: groupSearch.keys });
      reloadGroups();
    }
  }

  React.useEffect(() => {
    if (dataError) {
      handle(dataError, { silent: true });
    }
  }, [dataError, handle]);

  const activeTask = React.useMemo(() => {
    if (!taskId) {
      return null;
    }
    const tasks = view === 'projects' ? (projectPayload?.tasks ?? []) : (planPayload?.tasks ?? []);
    return tasks.find((task) => task.id === taskId) ?? null;
  }, [taskId, view, projectPayload, planPayload]);

  const editTaskPath = React.useMemo(() => {
    if (!edit.draft) return '';
    const tasks = view === 'projects' ? projectPayload?.tasks ?? [] : planPayload?.tasks ?? [];
    const names = [edit.draft.task.name];
    const seen = new Set([edit.draft.task.id]);
    let parentId = edit.draft.task.parent_id;
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = tasks.find(task => task.id === parentId);
      if (!parent) break; // Never fetch or reveal a hidden ancestor for the label.
      names.unshift(parent.name); parentId = parent.parent_id;
    }
    return names.join(' / ');
  }, [edit.draft, view, projectPayload, planPayload]);

  const noProject = view === 'projects' && !projectsLoading && projectOptions.length === 0;
  const noGroup = view === 'members' && !groupsLoading && groupOptions.length === 0;
  const editHint = [
    edit.enabled ? '已启用编辑模式，每笔修改均需确认。' : '只读模式，开启后可编辑有权限的任务。',
    edit.busy ? '当前修改确认、保存或刷新完成后，才能切换模式。' : '',
    !editableAvailable ? loading ? '数据加载中，暂不可编辑。' : '当前没有可编辑任务或数据不可用。' : '',
  ].filter(Boolean).join(' ');

  const previewTitle = view === 'projects'
    ? (projectPayload?.project.name ?? '项目视图')
    : [groupOptions.find(({ id }) => id === effectiveGroupId)?.name, memberOptions.find(({ id }) => id === memberParam)?.display_name]
        .filter(Boolean).join(' / ') || '成员视图';
  const canPreview = !loading && !optionsError && !dataError && (view === 'projects' ? projectPayload != null : planPayload != null);

  function switchPreview(open: boolean) {
    const node = chartScroll.current;
    setChartLayout({
      previewHeight: open ? (node?.getBoundingClientRect().height ?? 0) : undefined,
      initialScroll: node ? { left: node.scrollLeft, top: node.scrollTop } : undefined,
    });
  }

  const scaleControl = (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      <Typography variant="caption" color="text.secondary">
        时间尺度
      </Typography>
      <ToggleButtonGroup
        exclusive
        disabled={edit.busy}
        size="small"
        value={scale}
        onChange={(_event, next: GanttScale | null) => {
          if (next) {
            patchParams({ scale: next === 'week' ? null : next });
          }
        }}
        aria-label="时间尺度"
      >
        {SCALE_VALUES.map((value) => (
          <ToggleButton key={value} value={value} sx={{ px: 1.5 }}>
            {GANTT_SCALE_META[value].label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </Box>
  );
  const editControl = (
    <Tooltip title={editHint} describeChild>
      <Box component="span" sx={{ display: 'inline-flex', whiteSpace: 'nowrap' }}>
        <FormControlLabel label="允许编辑" labelPlacement="start" sx={{ m: 0, gap: 0.5, '& .MuiFormControlLabel-label': { fontSize: '0.875rem', color: edit.enabled ? 'warning.main' : 'text.secondary' } }}
          control={<Switch size="small" color="warning" checked={edit.enabled} disabled={edit.busy || !editableAvailable}
            slotProps={{ input: { role: 'switch', 'aria-label': '允许编辑', 'aria-description': editHint, ...{ 'data-gantt-edit-toggle': '' } } }}
            onChange={() => { if (taskId) closeTask(); edit.toggle(); }} />} />
      </Box>
    </Tooltip>
  );
  const chart = (fillHeight: boolean) => (
    <GanttChart
      fillHeight={fillHeight}
      scrollRef={chartScroll}
      initialScroll={initialScroll}
      edit={edit}
      rows={visibleRows}
      timelineRows={rows}
      scale={scale}
      labelHeader={view === 'projects' ? '项目 / 任务' : '成员 / 任务'}
      today={today}
      collapsedIds={collapsedIds}
      onToggleRow={toggleRow}
      onOpenTask={openTaskFromChart}
      onOpenProject={
        view === 'projects' ? (projectId) => { if (!edit.busy) { edit.lock(); navigate(`/projects/${projectId}`); } } : undefined
      }
      activeTaskId={taskId}
      emptyHint={
        view === 'projects'
          ? noProject
            ? projectNameParam
              ? '没有匹配的项目。'
              : '暂无可查看的项目。'
            : '这个项目还没有可见任务。'
          : '这个工作组还没有已共享的任务。'
      }
    />
  );
  const editMessage = edit.message
    ? <Alert severity={edit.message.startsWith('修改已保存') ? 'success' : 'info'}>{edit.message}</Alert>
    : null;

  return (
    <PageContainer
      title="进度视图"
      breadcrumbs={[{ title: '工作台', path: '/projects' }, { title: '进度视图' }]}
      actions={
        <Stack direction="row" sx={{ justifyContent: 'flex-end', flexWrap: 'wrap', gap: 1 }}>
          <Button
            variant="outlined"
            startIcon={<OpenInFullIcon />}
            disabled={!canPreview || edit.busy}
            onClick={() => switchPreview(true)}
            aria-haspopup="dialog"
          >
            预览视图
          </Button>
          <Button variant="outlined" startIcon={<RestartAltIcon />} onMouseDown={(event) => event.preventDefault()} onClick={resetFilters} disabled={edit.busy}>重置</Button>
          <Button
            variant="outlined"
            startIcon={<RefreshIcon />}
            onClick={() => { edit.lock(); reload(); }}
            disabled={edit.busy || loading || noProject || noGroup}
          >
            刷新
          </Button>
        </Stack>
      }
    >
      <Stack spacing={2}>
        <Box
          sx={{ pb: 2, borderBottom: 1, borderColor: 'divider' }}
        >
          <Box component="fieldset" disabled={edit.busy} sx={{ border: 0, p: 0, m: 0, minWidth: 0 }}>
          <Stack spacing={1.5}>
            <Tabs
              value={view}
              onChange={(_event, next: GanttViewMode) =>
                patchParams({ view: next === 'members' ? 'members' : null, taskId: null })
              }
              aria-label="甘特图类型"
            >
              <Tab value="projects" label="项目视图" disabled={edit.busy} />
              <Tab value="members" label="成员视图" disabled={edit.busy} />
            </Tabs>

            <Box sx={filterRowSx(false)}>
              {view === 'projects' ? (
                <>
                  <TextField
                    select
                    size="small"
                    label="项目"
                    value={effectiveProjectId}
                    onChange={(event) => {
                      const projectId = event.target.value;
                      projectFilter.update((previous) => ({ ...previous, projectId }));
                      patchParams({ projectId, project_id: null, taskId: null });
                    }}
                    disabled={edit.busy || projectsLoading || projectOptions.length === 0}
                    sx={filterItemSx(220, 360)}
                    slotProps={{
                      inputLabel: { shrink: true },
                      select: {
                        displayEmpty: true,
                        renderValue: (selected: unknown) =>
                          projectOptions.find((project) => project.id === selected)?.name ??
                          (projectsLoading ? '加载中…' : '暂无项目'),
                      },
                    }}
                  >
                    {projectOptions.map((project) => (
                      <MenuItem key={project.id} value={project.id}>
                        {project.name}
                      </MenuItem>
                    ))}
                  </TextField>
                  <TextField
                    size="small"
                    label="项目名称"
                    disabled={edit.busy}
                    placeholder="输入后自动筛选"
                    value={nameInput.value}
                    onChange={(event) => nameInput.change(event.target.value)}
                    onBlur={nameInput.onBlur}
                    onKeyDown={nameInput.onKeyDown}
                    slotProps={{ htmlInput: { onCompositionStart: nameInput.onCompositionStart, onCompositionEnd: nameInput.onCompositionEnd } }}
                    sx={filterItemSx(200, 380)}
                  />
                </>
              ) : (
                <>
                  <TextField
                    select
                    size="small"
                    label="工作组"
                    value={effectiveGroupId}
                    onChange={(event) => {
                      const nextGroupId = event.target.value;
                      groupFilter.update({ groupId: nextGroupId });
                      patchParams({ groupId: nextGroupId, group_id: null, memberId: null, member_id: null, taskId: null });
                    }}
                    disabled={edit.busy || groupsLoading || groupOptions.length === 0}
                    sx={filterItemSx(180, 300)}
                    slotProps={{
                      inputLabel: { shrink: true },
                      select: {
                        displayEmpty: true,
                        renderValue: (selected: unknown) =>
                          groupOptions.find((group) => group.id === selected)?.name ??
                          (groupsLoading ? '加载中…' : '暂无工作组'),
                      },
                    }}
                  >
                    {groupOptions.map((group) => (
                      <MenuItem key={group.id} value={group.id}>
                        {group.name}
                      </MenuItem>
                    ))}
                  </TextField>

                  <TextField
                    select
                    size="small"
                    label="成员"
                    value={memberParam}
                    onChange={(event) => {
                      const memberId = event.target.value;
                      memberFilter.update({ memberId });
                      patchParams({ memberId, member_id: null, taskId: null });
                    }}
                    disabled={edit.busy || planLoading || memberOptions.length === 0}
                    sx={filterItemSx(160, 260)}
                    slotProps={{
                      inputLabel: { shrink: true },
                      select: {
                        displayEmpty: true,
                        renderValue: (selected: unknown) =>
                          memberOptions.find((member) => member.id === selected)?.display_name ??
                          '全部成员',
                      },
                    }}
                  >
                    <MenuItem value="">全部成员</MenuItem>
                    {memberOptions.map((member) => (
                      <MenuItem key={member.id} value={member.id}>
                        {member.display_name}
                        {member.username ? `（${member.username}）` : ''}
                      </MenuItem>
                    ))}
                  </TextField>
                </>
              )}

              <Box sx={{ ml: 'auto' }}>{scaleControl}</Box>
            </Box>
          </Stack>
          </Box>
        </Box>

        {previewHeight === undefined ? editMessage : null}
        <Alert severity="info" variant="outlined" icon={false}>
          点击任务条或左侧任务名查看详情；开启“允许编辑”后，条外手柄改日期，条内竖柄改进度，主体拖动平移。短条和触屏使用行内编辑入口；每笔修改均需确认。
        </Alert>

        {optionsError ? (
          <Alert
            severity="error"
            action={
              <Button
                color="inherit"
                size="small"
                onClick={view === 'projects' ? reloadProjects : reloadGroups}
              >
                重试
              </Button>
            }
          >
            {describeApiError(optionsError)}
          </Alert>
        ) : null}

        {dataError ? (
          <Alert
            severity={dataError.isNotFound ? 'info' : 'error'}
            action={
              <Button color="inherit" size="small" onClick={reload}>
                重试
              </Button>
            }
          >
            {describeApiError(dataError)}
          </Alert>
        ) : null}

        {noProject ? (
          <Alert severity="info" variant="outlined">
            {projectNameParam
              ? `没有名称包含「${projectNameParam}」的可查看项目。修改或清空名称会自动更新列表。`
              : '当前没有可查看的项目。项目甘特图只列出你有读权限的项目。'}
          </Alert>
        ) : null}

        {noGroup ? (
          <Alert severity="info" variant="outlined">
            当前没有可查看的工作组。成员视图按工作组的已共享任务展示。
          </Alert>
        ) : null}

        <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) max-content', gap: 2, alignItems: 'start' }}>
          <Stack direction="row" sx={{ minWidth: 0, flexWrap: 'wrap', alignItems: 'center', gap: 1, '& .MuiChip-root': { maxWidth: '100%' } }}>
            {view === 'projects' && projectPayload?.project.kind === 'scheduled' && (
              <Chip size="small" label={`项目${projectStatusMeta(projectPayload.project.status).label}`} variant="outlined" />
            )}
            {view === 'projects' && projectPayload?.project.is_overdue && <Chip size="small" label="项目逾期" color="error" />}
            <Chip size="small" label={`任务 ${summary?.task_count ?? 0}`} />
            <Chip size="small" label={`进行中 ${summary?.in_progress_task_count ?? 0}`} color="primary" variant="outlined" />
            <Chip
              size="small"
              label={`逾期任务 ${summary?.overdue_task_count ?? 0}`}
              color={(summary?.overdue_task_count ?? 0) > 0 ? 'error' : 'default'}
              variant="outlined"
            />
            <Chip size="small" label={summary && (summary.progress_project_count ?? summary.project_count) > 0 ? `总体进度 ${summary.overall_progress}%` : '总体进度不适用'} />
            <Typography variant="caption" color="text.secondary" sx={{ ml: 1 }}>
              灰=未开始　蓝=进行中　绿=已完成　红框=逾期　◆=里程碑
            </Typography>
          </Stack>
          {editControl}
        </Box>

        {previewHeight === undefined ? chart(false) : <Box aria-hidden sx={{ height: previewHeight }} />}

        <Box sx={{ pt: 0.5, pb: { xs: 2, md: 3 } }}>
          <Typography variant="caption" color="text.secondary" component="p">
            {view === 'projects'
              ? '项目视图按父子任务层级展示；任务条颜色表示状态，深色覆盖部分为已完成进度，菱形为里程碑。'
              : '多人参与的任务会在每位成员名下显示；顶部任务总数不重复计算。'}
          </Typography>
          <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5 }}>
            编辑时拖动仅预览；松开后确认才保存。父任务进度由下级汇总，修改日期不会自动移动子任务。
          </Typography>
        </Box>
      </Stack>

      {previewHeight !== undefined ? (
        <GanttPreviewDialog
          title={previewTitle}
          busy={edit.busy}
          onClose={() => switchPreview(false)}
          controls={<>{scaleControl}{editControl}</>}
        >
          {editMessage}
          {chart(true)}
        </GanttPreviewDialog>
      ) : null}
      <GanttEditDialog edit={edit} taskPath={editTaskPath} projectName={view === 'projects' ? projectPayload?.project.name ?? '' : planPayload?.projects.find((project) => project.id === edit.draft?.task.project_id)?.name ?? ''} />
      <TaskDetailDrawer
        key={taskId ?? 'none'}
        taskId={taskId}
        canEdit={activeTask?.can_edit}
        layout={previewHeight !== undefined ? 'viewport' : 'below-header'}
        onChanged={reload}
        onClose={closeTask}
      />
    </PageContainer>
  );
}
