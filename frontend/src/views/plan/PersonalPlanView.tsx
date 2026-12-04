/**
 * 个人计划（`/plans/personal`，F05 §7.2 第 4 步）。
 *
 * 数据来自 `GET /plan-views/personal`（《A06》§1）：一次拿到
 * `projects` + `tasks` + `summary`，**没有分页**；筛选通过查询参数传给服务端。
 *
 * 表格里的"项目行"是**分组头**：服务端把项目和任务分成两个数组返回，
 * 层级关系只有任务侧的 `parent_id`，所以合成一张表是客户端的活（`planRows.ts`）。
 *
 * 抽屉走 `?taskId=`（与项目详情同一套：F01 §5.7 的三处复用），
 * 可编辑性直接用投影里的 `can_edit`（服务端已按归档/只读共享算好）。
 */

import * as React from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import RefreshIcon from '@mui/icons-material/Refresh';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import Divider from '@mui/material/Divider';
import Stack from '@mui/material/Stack';
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router';
import PageContainer from '@/components/common/PageContainer';
import PlanFilters, { usePlanFilters } from '@/components/plan/PlanFilters';
import PlanSummaryTiles from '@/components/plan/PlanSummaryTiles';
import PlanTable from '@/components/plan/PlanTable';
import PlanTableSection from '@/components/plan/PlanTableSection';
import TaskDetailDrawer from '@/components/task/TaskDetailDrawer';
import { describeApiError } from '@/hooks/useApiError';
import { usePlanView } from '@/hooks/usePlanView';
import { useAuthStore } from '@/stores/auth';

export default function PersonalPlanView() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const currentUserId = useAuthStore((state) => state.user?.id ?? null);
  const userTimeZone = useAuthStore((state) => state.user?.timezone);

  const { form, query, updateFilters, resetFilters, clearProject, dateResetKey } = usePlanFilters(currentUserId, 'personal');

  const { payload, loading, error, projectOptions, projectOptionsReady, reload } = usePlanView({
    groupId: null,
    query,
    loadProjectOptions: true,
  });

  React.useEffect(() => {
    if (query.project_id && projectOptionsReady && !projectOptions.some(({ id }) => id === query.project_id)) clearProject();
  }, [query.project_id, projectOptionsReady, projectOptions, clearProject]);

  const taskId = searchParams.get('taskId');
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

  return (
    <PageContainer
      title="个人计划"
      breadcrumbs={[
        { title: '工作台', path: '/' },
        { title: '计划', path: '/plans/personal' },
        { title: '个人计划' },
      ]}
      actions={
        <>
          <Button variant="contained" startIcon={<RestartAltIcon />} onClick={() => resetFilters()}>
            重置
          </Button>
          <Button variant="outlined" startIcon={<RefreshIcon />} onClick={reload} disabled={loading}>
            刷新
          </Button>
        </>
      }
    >
      <Stack spacing={2}>
        <PlanSummaryTiles summary={payload?.summary} />

        <Stack component="nav" aria-label="计划统计" direction="row" sx={{ justifyContent: 'flex-end', flexWrap: 'wrap', gap: 1 }}>
          <Button component={RouterLink} to="/statistics/overview?scope=self">查看数据概览</Button>
          <Button component={RouterLink} to="/statistics/reports?scope=self">生成本周汇报</Button>
        </Stack>

        <PlanFilters
          value={form}
          onChange={updateFilters}
          dateResetKey={dateResetKey}
          projectOptions={projectOptions}
        />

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
            key={currentUserId}
            payload={payload}
            loading={loading}
            timeZone={userTimeZone}
            activeTaskId={taskId}
            onOpenTask={openTask}
            onOpenProject={(projectId) => navigate(`/projects/${projectId}`)}
            emptyHint={error ? '个人计划暂不可用。' : query.overdue
              ? '当前筛选下没有逾期任务。'
              : '你还没有参与任何项目（个人计划只包含你是项目成员的项目）。'}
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
