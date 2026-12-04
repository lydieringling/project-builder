import * as React from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import AddIcon from '@mui/icons-material/Add';
import RefreshIcon from '@mui/icons-material/Refresh';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import VisibilityIcon from '@mui/icons-material/Visibility';
import type { GridColDef, GridRenderCellParams } from '@mui/x-data-grid';
import LocalDataGrid from '@/components/common/LocalDataGrid';
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router';
import { createProject, queryProjects } from '@/api/projects';
import { toApiError, type ApiError } from '@/api/client';
import CellText from '@/components/common/CellText';
import ProgressCell from '@/components/common/ProgressCell';
import DataTooltip, { textCell } from '@/components/common/DataTooltip';
import { filterItemSx, filterRowSx } from '@/components/common/filterLayout';
import ProjectFormDialog, {
  type ProjectFormValues,
} from '@/components/project/ProjectFormDialog';
import StatusTag from '@/components/common/StatusTag';
import PageContainer from '@/components/common/PageContainer';
import {
  PROJECT_KIND_OPTIONS,
  PROJECT_STATUS_OPTIONS,
  projectMembershipMeta,
  projectStatusMeta,
  projectVisibilityMeta,
} from '@/components/project/projectMeta';
import { useApiError } from '@/hooks/useApiError';
import { useGroupOptions } from '@/hooks/useGroupOptions';
import { useListQuery } from '@/hooks/useListQuery';
import { useNotifications } from '@/hooks/useNotifications';
import { useAuthStore } from '@/stores/auth';
import type { CreateProjectBody, Project, ProjectKind, ProjectQueryBody, ProjectStatus } from '@/types/project';
import { formatForDisplay, formatNaturalDate } from '@/utils/datetime';

/** 页面自有的筛选状态（与 DataGrid 的 filterModel 无关） */
import { usePageFilters, type FilterSearch } from '@/hooks/usePageFilters';
import { useProjectNameFilter } from '@/hooks/useProjectNameFilter';
import { filterBool, filterEnum, filterId, filterParam } from '@/utils/topFilterStorage';

type ProjectListRow = Project & { sequence: number };
const groupDefaults = { groupId: '' };
const groupSearch: FilterSearch<typeof groupDefaults> = {
  keys: ['group_id', 'groupId'],
  read: (params, base) => ({ groupId: filterId(filterParam(params, 'group_id', 'groupId')) ?? base.groupId }),
};

interface ProjectFilters {
  /** 名称包含匹配（大小写不敏感），提交前 trim，空串不发送 */
  name: string;
  /** 空串 = 不按工作组筛选 */
  groupId: string;
  kind: ProjectKind | '';
  /** 空串 = 不按状态筛选 */
  status: ProjectStatus | '';
  includeArchived: boolean;
}

const INITIAL_FILTERS: ProjectFilters = {
  name: '',
  groupId: '',
  kind: '',
  status: '',
  includeArchived: false,
};

const projectSearch: FilterSearch<ProjectFilters> = {
  keys: ['name', 'projectName', 'status', 'kind', 'include_archived', 'includeArchived'],
  read: (params, base) => ({
    ...base,
    name: filterParam(params, 'name', 'projectName')?.trim() ?? base.name,
    status: filterEnum(filterParam(params, 'status'), PROJECT_STATUS_OPTIONS.map(({ value }) => value)) ?? (params.has('status') ? '' : base.status),
    kind: filterEnum(filterParam(params, 'kind'), PROJECT_KIND_OPTIONS.map(({ value }) => value)) ?? (params.has('kind') ? '' : base.kind),
    includeArchived: filterBool(filterParam(params, 'include_archived', 'includeArchived')) ?? base.includeArchived,
  }),
};

/**
 * 排序字段白名单：与《A04》的 `ProjectQueryBody.sort` 逐一对应。
 * 漏掉一个会让用户点那一列就 400；多写一个同样 400——两边必须严格一致。
 */
const SORT_WHITELIST = [
  'name',
  'status',
  'kind',
  'visibility',
  'start_date',
  'end_date',
  'created_at',
  'updated_at',
] as const;

export default function ProjectListView() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const account = useAuthStore((state) => state.user?.id);
  const { handle, describe } = useApiError();
  const userTimeZone = useAuthStore((state) => state.user?.timezone);
  const { options: groupOptions, nameById: groupNameById, loading: groupsLoading, ready: groupsReady, error: groupsError } =
    useGroupOptions();

  const { show } = useNotifications();
  const group = usePageFilters('projects/group', groupDefaults, groupSearch);
  const groupId = groupsReady && !groupNameById.has(group.value.groupId) ? '' : group.value.groupId;
  const cache = usePageFilters('projects', INITIAL_FILTERS, projectSearch, groupId);
  const filters = { ...cache.value, groupId };
  const nameInput = useProjectNameFilter(filters.name, cache.identity, (name) => cache.update((previous) => ({ ...previous, name })));

  React.useEffect(() => {
    if (groupsReady && group.value.groupId !== groupId) group.update(groupDefaults);
  }, [group, groupsReady, groupId]);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<ApiError | null>(null);

  const {
    rows,
    rowCount,
    loading,
    error,
    paginationModel,
    onPaginationModelChange,
    sortModel,
    onSortModelChange,
    reload,
  } = useListQuery<ProjectListRow, ProjectFilters>({
    query: async ({ filters: active, page, pageSize, sort, signal }) => {
      const body: ProjectQueryBody = {
        page,
        page_size: pageSize,
        include_archived: active.includeArchived,
      };
      const name = active.name.trim();
      if (name) {
        body.name = name;
      }
      if (active.groupId) {
        body.group_id = active.groupId;
      }
      if (active.status) {
        body.status = active.status;
      }
      if (active.kind) body.kind = active.kind;
      if (sort) {
        // `useListQuery` 已按 SORT_WHITELIST 过滤过，这里只是把 string 收窄回契约的字面量联合
        body.sort = sort as ProjectQueryBody['sort'];
      }
      const result = await queryProjects(body, signal);
      return { ...result, data: result.data.map((project, index) => ({
        ...project, sequence: (page - 1) * pageSize + index + 1,
      })) };

    },
    activeFilters: filters,
    enabled: Boolean(account) && (!groupId || groupsReady || Boolean(groupsError)),
    sortWhitelist: SORT_WHITELIST,
    deps: [account],
  });

  // 401（会话失效）等由统一映射处理：跳登录页；其余错误在页面内用 Alert 呈现
  React.useEffect(() => {
    if (error) {
      handle(error, { silent: true });
    }
  }, [error, handle]);

  /**
   * 新建项目：`POST /projects`。
   *
   * 只把有值的字段放进请求体（空的 `description` / `color` 省略而不是发空串，
   * 避免"创建时顺手清空"这种无意义语义）；`422` 的 `fields` 由表单对话框回填到字段。
   */
  const handleCreate = React.useCallback(
    async (values: ProjectFormValues) => {
      setCreating(true);
      setCreateError(null);
      const body: CreateProjectBody = {
        name: values.name,
        group_id: values.group_id,
        start_date: values.start_date,
        kind: values.kind,
        end_date: values.kind === 'open_ended' ? null : values.end_date,
        visibility: values.visibility,
      };
      if (values.description.trim()) {
        body.description = values.description;
      }
      if (values.color.trim()) {
        body.color = values.color;
      }
      try {
        const created = await createProject(body);
        setCreateOpen(false);
        show(`项目「${created.name}」已创建。`, { severity: 'success' });
        // 直接进入新项目详情：创建后最可能要做的事就是加任务
        navigate(`/projects/${created.id}`);
      } catch (error) {
        const apiError = toApiError(error);
        setCreateError(apiError);
        // 没有字段明细时（403/409/网络）额外给一次全局提示，避免对话框里只有一句话不明显
        if (Object.keys(apiError.fields).length === 0) {
          handle(apiError, { silent: false });
        }
      } finally {
        setCreating(false);
      }
    },
    [handle, navigate, show],
  );

  function commitFilters(patch: Partial<ProjectFilters>) {
    cache.update((previous) => ({ ...previous, ...patch }));
  }

  function changeGroup(nextGroup: string) {
    group.update({ groupId: nextGroup });
    const next = new URLSearchParams(searchParams);
    for (const key of [...groupSearch.keys, ...projectSearch.keys]) next.delete(key);
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
  }

  function handleReset() {
    group.reset({ replaceUrl: false });
    cache.reset({ additionalScope: '', extraSearchKeys: groupSearch.keys });
    nameInput.reset();
    onPaginationModelChange({ ...paginationModel, page: 0 });
  }

  /**
   * 列宽经过一次实测调整：默认可见列的宽度之和要能放进 1440 视口的内容区
   * （侧边栏 240 + 间距），否则"最近更新 / 操作"会被挤到横向滚动之外。
   * 「开始日期」「我的角色」默认隐藏，需要时用列菜单（⋮ → 管理列）打开。
   */
  const columns = React.useMemo<GridColDef<ProjectListRow>[]>(
    () => [
      {
        field: 'sequence', headerName: '序号', width: 66,
        sortable: false, filterable: false, hideable: false, disableColumnMenu: true,
        getApplyQuickFilterFn: () => null,
      },
      {
        field: 'name',
        headerName: '项目名称',
        flex: 1,
        minWidth: 200,
        // 名称列承担"打开详情"的入口，渲染成链接便于键盘操作
        renderCell: (params: GridRenderCellParams<ProjectListRow, string>) => (
          <Box
            component={RouterLink}
            to={`/projects/${params.row.id}`}
            tabIndex={params.hasFocus ? 0 : -1}
            onClick={(event) => event.stopPropagation()}
            sx={{ fontWeight: 500, color: 'inherit', textDecoration: 'none', '&:hover': { textDecoration: 'underline' } }}
          >
            {params.value}
          </Box>
        ),
      },
      {
        field: 'owner', headerName: '负责人', width: 135, sortable: false,
        valueGetter: (_, row) => row.owner?.display_name ?? '未指定',
        renderCell: ({ row, value }) => row.owner
          ? <DataTooltip title={`${value}（${row.owner.username}）`}><CellText>{value}</CellText></DataTooltip>
          : <CellText muted>未指定</CellText>,
      },
      {
        field: 'kind', headerName: '项目类型', width: 104, type: 'singleSelect', valueOptions: PROJECT_KIND_OPTIONS,
        renderCell: ({ formattedValue }) => <CellText>{formattedValue ?? '有期限'}</CellText>,
      },
      {
        field: 'status',
        valueGetter: (_value, row) => projectStatusMeta(row.status).label,
        headerName: '状态',
        width: 110,
        renderCell: (params: GridRenderCellParams<ProjectListRow>) => {
          const meta = projectStatusMeta(params.row.status);
          const tag = <StatusTag label={meta.label} tone={meta.tone} />;
          // 归档的精确时间放在 tooltip 里，避免再占一列（状态列已经显示"已归档"）
          return params.row.archived_at ? (
            <DataTooltip title={`归档于 ${formatForDisplay(params.row.archived_at, userTimeZone)}`}>
              <Box component="span">{tag}</Box>
            </DataTooltip>
          ) : (
            tag
          );
        },
      },
      {
        field: 'is_overdue', headerName: '项目逾期', width: 102, sortable: false,
        valueGetter: (_, row) => row.is_overdue ? '项目逾期' : '',
        renderCell: ({ value }) => value ? <StatusTag label={value} tone="error" /> : <CellText muted>—</CellText>,
      },
      {
        field: 'visibility',
        valueGetter: (_value, row) => projectVisibilityMeta(row.visibility).label,
        headerName: '共享级别',
        width: 110,
        renderCell: (params: GridRenderCellParams<ProjectListRow>) => {
          const meta = projectVisibilityMeta(params.row.visibility);
          return <StatusTag label={meta.label} tone={meta.tone} variant="outlined" />;
        },
      },
      {
        field: 'group_id',
        headerName: '工作组',
        width: 140,
        sortable: false, // 不在排序白名单里
        valueGetter: (_value, row) =>
          groupNameById.get(row.group_id) ?? `${row.group_id.slice(0, 8)}…`,
        // 写了 renderCell 才会去掉 DataGrid 自动塞的原生 title（F01 §6 第 34 条）
        renderCell: textCell<ProjectListRow>(),
      },
      {
        field: 'start_date',
        headerName: '开始日期',
        width: 110,
        // 自然日：原样展示，不做任何时区换算（《F01》§5.1）
        valueFormatter: (value) => formatNaturalDate(value as string | null),
        renderCell: textCell<ProjectListRow>(),
      },
      {
        field: 'end_date',
        headerName: '结束日期',
        width: 110,
        valueFormatter: (value) => value == null ? '无期限' : formatNaturalDate(value),
        renderCell: textCell<ProjectListRow>(),
      },
      {
        field: 'progress',
        type: 'number',
        align: 'left',
        headerAlign: 'left',
        headerName: '进度',
        width: 130,
        sortable: false, // 派生字段，不在白名单里
        valueFormatter: (value: number | null) => value == null ? '不适用' : `${value}%`,
        renderCell: (params: GridRenderCellParams<ProjectListRow, number>) => (
          params.value == null ? <CellText muted>不适用</CellText> : <ProgressCell value={params.value} />
        ),
      },
      {
        field: 'overdue_task_count',
        type: 'number',
        align: 'left',
        headerAlign: 'left',
        headerName: '逾期任务',
        width: 100,
        sortable: false,
        renderCell: (params: GridRenderCellParams<ProjectListRow, number>) =>
          (params.value ?? 0) > 0 ? (
            <StatusTag label={String(params.value)} tone="error" />
          ) : (
            <CellText muted>0</CellText>
          ),
      },
      {
        field: 'membership_role',
        valueGetter: (_value, row) => projectMembershipMeta(row.membership_role)?.label,
        headerName: '我的角色',
        width: 100,
        sortable: false,
        renderCell: (params: GridRenderCellParams<ProjectListRow>) => {
          const meta = projectMembershipMeta(params.row.membership_role);
          return meta ? (
            <StatusTag label={meta.label} tone={meta.tone} variant="outlined" />
          ) : (
            <CellText muted>—</CellText>
          );
        },
      },
      {
        field: 'updated_at',
        headerName: '最近更新',
        width: 140,
        // 版本字段原样透传，这里只是**展示**格式化（提交时仍走 useVersionedForm）
        valueFormatter: (value: string) => formatForDisplay(value, userTimeZone),
        renderCell: textCell<ProjectListRow>(),
      },
      {
        field: 'actions',
        headerName: '操作',
        width: 70,
        sortable: false,
        filterable: false,
        disableColumnMenu: true,
        renderCell: (params: GridRenderCellParams<ProjectListRow>) => (
          <DataTooltip title="打开详情">
            <IconButton
              size="small"
              tabIndex={params.hasFocus ? 0 : -1}
            aria-label={`打开项目 ${params.row.name}`}
              onClick={(event) => {
                event.stopPropagation();
                navigate(`/projects/${params.row.id}`);
              }}
            >
              <VisibilityIcon fontSize="small" />
            </IconButton>
          </DataTooltip>
        ),
      },
    ],
    [groupNameById, navigate, userTimeZone],
  );

  return (
    <PageContainer
      title="项目"
      breadcrumbs={[{ title: '工作台', path: '/projects' }, { title: '项目' }]}
      actions={
        <Stack direction="row" spacing={1}>
          <Button
            variant="contained"
            startIcon={<AddIcon />}
            onClick={() => {
              setCreateError(null);
              setCreateOpen(true);
            }}
          >
            新建项目
          </Button>
          <Button
            variant="outlined"
            startIcon={<RefreshIcon />}
            onClick={reload}
            disabled={loading}
          >
            刷新
          </Button>
        </Stack>
      }
    >
      <Stack spacing={2} sx={{ flex: 1, minHeight: 0, minWidth: 0 }}>
        <Box
          sx={{ pb: 2, borderBottom: 1, borderColor: 'divider' }}
        >
          <Stack spacing={1.5}>
            {/* ① 三个筛选条件：动态宽度铺满一行（与提醒/计划页同一套 filterLayout） */}
            <Box sx={filterRowSx(false)}>
              <TextField
                size="small"
                label="项目名称"
                placeholder="包含匹配"
                value={nameInput.value}
                onChange={(event) => nameInput.change(event.target.value)}
                onBlur={nameInput.onBlur}
                onKeyDown={nameInput.onKeyDown}
                slotProps={{ htmlInput: { onCompositionStart: nameInput.onCompositionStart, onCompositionEnd: nameInput.onCompositionEnd } }}
                sx={filterItemSx(220, 440)}
              />
              <TextField
                select
                size="small"
                label="工作组"
                value={groupsReady ? groupId : ''}
                onChange={(event) => changeGroup(event.target.value)}
                disabled={groupsLoading || !groupsReady}
                sx={filterItemSx(200, 400)}
                slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}
              >
                <MenuItem value="">全部</MenuItem>
                {groupOptions.map((option) => (
                  <MenuItem key={option.id} value={option.id}>
                    {option.name}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                select
                size="small"
                label="状态"
                value={filters.status}
                onChange={(event) =>
                  commitFilters({ status: event.target.value as ProjectStatus | '' })
                }
                sx={filterItemSx(160, 320)}
                slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}
              >
                <MenuItem value="">全部</MenuItem>
                {PROJECT_STATUS_OPTIONS.map((option) => (
                  <MenuItem key={option.value} value={option.value}>
                    {option.label}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                select size="small" label="项目类型" value={filters.kind}
                onChange={(event) => commitFilters({ kind: event.target.value as ProjectKind | '' })}
                sx={filterItemSx(150, 280)}
                slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}
              >
                <MenuItem value="">全部</MenuItem>
                {PROJECT_KIND_OPTIONS.map(({ value, label }) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
              </TextField>
            </Box>

            {/* ② 含归档 + 查询/重置：全部下移一行，靠右（与提醒页第二层一致） */}
            <Box sx={filterRowSx(true)}>
              <FormControlLabel
                control={
                  <Switch
                    checked={filters.includeArchived}
                    onChange={(event) =>
                      commitFilters({ includeArchived: event.target.checked })
                    }
                  />
                }
                label="含归档项目"
                sx={{ m: 0 }}
              />
              <Button
                type="button"
                variant="outlined"
                startIcon={<RestartAltIcon />}
                onMouseDown={(event) => event.preventDefault()}
                onClick={handleReset}
              >
                重置
              </Button>
            </Box>
          </Stack>
        </Box>

        {error ? (
          <Alert
            severity="error"
            action={
              <Button color="inherit" size="small" onClick={reload}>
                重试
              </Button>
            }
          >
            {describe(error)}
          </Alert>
        ) : null}

        {/*
          表格自己滚：高度跟着视口走，保证**分页条始终可见**。
          若让页面整体滚动（由内容撑开），20 行会把分页条推到屏幕外，
          用户看不到"共 N 条"，也就无法确认服务器模式分页是否正确。
        */}
        <Box
          sx={{
            height: 'clamp(360px, calc(100dvh - 320px), 900px)',
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <LocalDataGrid<ProjectListRow>
            rows={rows}
            columns={columns}
            getRowId={(row) => row.id}
            loading={loading}
            sortingMode="server"
            // 全量条数来自服务端；用 rows.length 会让分页条错乱
            rowCount={rowCount}
            paginationModel={paginationModel}
            onPaginationModelChange={onPaginationModelChange}
            pageSizeOptions={[10, 20, 50, 100]}
            sortModel={sortModel}
            onSortModelChange={onSortModelChange}
            disableRowSelectionOnClick
            // 默认列集合：把"开始日期 / 我的角色"收进列菜单，保证常用列在 1440 视口内不横向滚动
            initialState={{
              columns: {
                columnVisibilityModel: { start_date: false },
              },
            }}
            onRowClick={(params) => navigate(`/projects/${params.row.id}`)}
            sx={{
              flex: 1,
              '& .MuiDataGrid-row': { cursor: 'pointer' },
              // 让浏览器**始终**为纵向滚动条预留位置：DataGrid 的 flex 列按 clientWidth 计算宽度，
              // 纵向滚动条晚一步出现时会挤掉约 15px，凭空多出一条横向滚动条
              '& .MuiDataGrid-virtualScroller': { scrollbarGutter: 'stable' },
            }}
          />
        </Box>
      </Stack>

      <ProjectFormDialog
        open={createOpen}
        mode="create"
        groups={groupOptions}
        submitting={creating}
        serverError={createError}
        onClose={() => setCreateOpen(false)}
        onSubmit={(values) => void handleCreate(values)}
      />
    </PageContainer>
  );
}
