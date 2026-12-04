/**
 * 组内计划（`/plans/group`，F05 §7.2 第 4 步）。
 *
 * 与个人计划**同一个组件形态**，只有三处不同（《A06》§2）：
 * 1. 路径带 `group_id`：工作组取自 `uiStore.currentGroupId`（跨页面窄状态，F01 §4），
 *    本页自带选择器（工作组管理页还没做，这里先用下拉把链路跑通）；
 * 2. 内容只含**已共享**的项目（`group_readonly` / `group_editable`）与**已共享**任务；
 * 3. `projects[].my_role` 可能是 `null`——表示"我不是这个项目的成员，是通过组内共享看到的"（组内访客）。
 *
 * 还没选工作组时**不发请求**（避免拿一个空 id 去打 404），只给提示。
 */

import * as React from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import RefreshIcon from '@mui/icons-material/Refresh';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router';
import PageContainer from '@/components/common/PageContainer';
import PlanFilters, { planSearch, usePlanFilters } from '@/components/plan/PlanFilters';
import PlanSummaryTiles from '@/components/plan/PlanSummaryTiles';
import PlanTable from '@/components/plan/PlanTable';
import PlanTableSection from '@/components/plan/PlanTableSection';
import TaskDetailDrawer from '@/components/task/TaskDetailDrawer';
import { describeApiError } from '@/hooks/useApiError';
import { useGroupOptions } from '@/hooks/useGroupOptions';
import { usePlanView } from '@/hooks/usePlanView';
import { useAuthStore } from '@/stores/auth';
import { usePageFilters, type FilterSearch } from '@/hooks/usePageFilters';
import { filterId, filterParam } from '@/utils/topFilterStorage';

const defaultGroup = { groupId: '' };
const groupSearch: FilterSearch<typeof defaultGroup> = {
  keys: ['group_id', 'groupId'],
  read: (params, base) => ({ groupId: filterId(filterParam(params, 'group_id', 'groupId')) ?? base.groupId }),
};

export default function GroupPlanView() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const currentUserId = useAuthStore((state) => state.user?.id ?? null);
  const userTimeZone = useAuthStore((state) => state.user?.timezone);
  const groups = useGroupOptions(true, true);
  const groupFilter = usePageFilters('plans/group-selection', defaultGroup, groupSearch);
  const groupOptions = groups.options;
  const defaultGroupId = groupOptions[0]?.id ?? '';
  const currentGroupId = groupOptions.some(({ id }) => id === groupFilter.value.groupId)
    ? groupFilter.value.groupId : defaultGroupId;

  React.useEffect(() => {
    if (groups.ready && groupFilter.value.groupId && groupFilter.value.groupId !== currentGroupId) {
      groupFilter.update(defaultGroup);
    }
  }, [groups.ready, groupFilter, currentGroupId]);

  const { form, query, updateFilters, resetFilters, clearProject, dateResetKey } = usePlanFilters(currentUserId, 'group', currentGroupId);

  const { payload, loading, error, projectOptions, projectOptionsReady, reload } = usePlanView({
    groupId: currentGroupId || null,
    query,
    loadProjectOptions: true,
    enabled: Boolean(currentGroupId),
  });

  React.useEffect(() => {
    if (query.project_id && projectOptionsReady && !projectOptions.some(({ id }) => id === query.project_id)) clearProject();
  }, [query.project_id, projectOptionsReady, projectOptions, clearProject]);

  const taskId = currentGroupId ? searchParams.get('taskId') : null;
  const openTask = React.useCallback(
    (nextTaskId: string) => {
      const next = new URLSearchParams(searchParams);
      next.set('taskId', nextTaskId);
      setSearchParams(next, { replace: false });
    },
    [searchParams, setSearchParams],
  );
  const closeTask = React.useCallback(() => {
    const next = new URLSearchParams(searchParams);
    next.delete('taskId');
    setSearchParams(next, { replace: false });
  }, [searchParams, setSearchParams]);

  const activeTask = React.useMemo(
    () => payload?.tasks.find((task) => task.id === taskId) ?? null,
    [payload, taskId],
  );

  const groupSlot = (
    <TextField
      select
      size="small"
      label="工作组"
      value={currentGroupId ?? ''}
      onChange={(event) => {
        groupFilter.update({ groupId: event.target.value });
        const next = new URLSearchParams(searchParams);
        for (const name of [...groupSearch.keys, ...planSearch.keys, 'taskId']) next.delete(name);
        if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
      }}
      disabled={!groups.ready || groups.loading}
      // 宽度交给 PlanFilters 的容器决定（可伸缩），这里撑满即可
      fullWidth
      // 与筛选区里的其它下拉保持同一套观感：标签常驻凹槽、空值也显示占位文案
      slotProps={{
        inputLabel: { shrink: true },
        select: {
          displayEmpty: true,
          renderValue: (selected: unknown) =>
            // 占位文案要短：筛选区第一层的下拉宽度是可伸缩的（最窄约 130px），
            // 写"（请选择工作组）"会被截断成"（请选…"
            groupOptions.find((group) => group.id === selected)?.name ?? '请选择',
        },
      }}
    >
      {!groupOptions.length && <MenuItem value="">（请选择工作组）</MenuItem>}
      {groupOptions.map((group) => (
        <MenuItem key={group.id} value={group.id}>
          {group.name}
        </MenuItem>
      ))}
    </TextField>
  );

  const noGroup = !currentGroupId;

  return (
    <PageContainer
      title="组内计划"
      breadcrumbs={[
        { title: '工作台', path: '/' },
        { title: '计划', path: '/plans/personal' },
        { title: '组内计划' },
      ]}
      actions={
        <>
          <Button variant="contained" startIcon={<RestartAltIcon />} onClick={() => {
            groupFilter.reset({ replaceUrl: false });
            resetFilters({ additionalScope: defaultGroupId, extraSearchKeys: groupSearch.keys });
          }}>
            重置
          </Button>
          <Button
            variant="outlined"
            startIcon={<RefreshIcon />}
            onClick={reload}
            disabled={loading || noGroup}
          >
            刷新
          </Button>
        </>
      }
    >
      <Stack spacing={2}>
        <PlanSummaryTiles summary={payload?.summary} />

        <Stack component="nav" aria-label="计划统计" direction="row" sx={{ justifyContent: 'flex-end', flexWrap: 'wrap', gap: 1 }}>
          <Button component={RouterLink} to={currentGroupId ? `/statistics/overview?groupId=${currentGroupId}` : '/statistics/overview'}>查看数据概览</Button>
          <Button component={RouterLink} to={currentGroupId ? `/statistics/reports?groupId=${currentGroupId}` : '/statistics/reports'}>生成本周汇报</Button>
        </Stack>

        <PlanFilters
          value={form}
          onChange={updateFilters}
          dateResetKey={dateResetKey}
          projectOptions={projectOptions}
          groupSlot={groupSlot}
        />

        {noGroup ? (
          <Alert severity="info" variant="outlined">
            请选择工作组，查看组内已共享的项目与任务。未共享的内容不会出现在这里。
          </Alert>
        ) : null}

        {error ? (
          <Alert
            severity={error.isNotFound ? 'info' : 'error'}
            action={
              <Button color="inherit" size="small" onClick={reload}>
                重试
              </Button>
            }
          >
            {describeApiError(error)}
          </Alert>
        ) : null}

        <Divider />

        <PlanTableSection>
          <PlanTable
            key={`${currentUserId}:${currentGroupId}`}
            payload={payload}
            loading={loading}
            timeZone={userTimeZone}
            activeTaskId={taskId}
            onOpenTask={openTask}
            onOpenProject={(projectId) => navigate(`/projects/${projectId}`)}
            emptyHint={error ? '组内计划暂不可用。' : query.overdue && !noGroup
              ? '当前筛选下没有逾期任务。'
              : '这个工作组里还没有共享出来的项目或任务。'}
          />
        </PlanTableSection>
      </Stack>

      <TaskDetailDrawer
        key={taskId ?? 'none'}
        taskId={taskId}
        canEdit={activeTask?.can_edit}
        onChanged={reload}
        onClose={closeTask}
      />
    </PageContainer>
  );
}
