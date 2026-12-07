import * as React from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import SubdirectoryArrowRightIcon from '@mui/icons-material/SubdirectoryArrowRight';
import FlagOutlinedIcon from '@mui/icons-material/FlagOutlined';
import GroupOutlinedIcon from '@mui/icons-material/GroupOutlined';
import {
  GridLogicOperator,
  getGridNumericOperators,
  getGridSingleSelectOperators,
  getGridStringOperators,
  useGridApiRef,
  type GridApi,
  type GridColDef,
  type GridColumnVisibilityModel,
  type GridFilterModel,
  type GridFilterOperator,
  type GridSortModel,
} from '@mui/x-data-grid';
import LocalDataGrid from '@/components/common/LocalDataGrid';
import CellText from '@/components/common/CellText';
import DataTooltip, { textCell } from '@/components/common/DataTooltip';
import ProgressCell from '@/components/common/ProgressCell';
import StatusTag from '@/components/common/StatusTag';
import UserAvatar from '@/components/common/UserAvatar';
import { buildPlanRows, comparePlanRows, isProjectRow, planPersonOptions, planRowOwner, type PlanRow } from './planRows';
import { PROJECT_STATUS_OPTIONS, projectStatusMeta } from '@/components/project/projectMeta';
import { TASK_PRIORITY_OPTIONS, taskPriorityMeta, taskStatusMeta } from '@/components/task/taskMeta';
import { formatForDisplay, formatNaturalDate } from '@/utils/datetime';
import type { PlanViewPayload } from '@/types/plan';

interface PlanTableProps {
  payload: PlanViewPayload | null;
  loading: boolean;
  onOpenTask: (taskId: string) => void;
  onOpenProject: (projectId: string) => void;
  activeTaskId?: string | null;
  timeZone?: string;
  emptyHint?: string;
}

const roleOptions = [
  { value: 'owner', label: '持有者' },
  { value: 'member', label: '成员' },
  { value: 'guest', label: '组内访客' },
];
const statusOptions = PROJECT_STATUS_OPTIONS.map((option) => ({
  ...option,
  label: option.value === 'in_progress' ? '进行中 / 运行中'
    : option.value === 'completed' ? '已完成 / 已结束' : option.label,
}));
const singleSelect = getGridSingleSelectOperators();
const memberOperators: GridFilterOperator[] = singleSelect.filter((op) => op.value !== 'not').map((op) => ({
  ...op,
  getApplyFilterFn: (item, column) => {
    const matches = op.getApplyFilterFn(item, column);
    return matches && ((members, row, column, apiRef) =>
      Array.isArray(members) && members.some((id) => matches(id, row, column, apiRef)));
  },
}));

function planStatusMeta(row: PlanRow) {
  return isProjectRow(row) ? projectStatusMeta(row.project.status) : taskStatusMeta(row.task.status);
}

function rowData(row: PlanRow) {
  return isProjectRow(row) ? row.project : row.task;
}

export default function PlanTable({
  payload, loading, onOpenTask, onOpenProject, activeTaskId, timeZone,
  emptyHint = '当前筛选下没有项目或任务。',
}: PlanTableProps) {
  const apiRef = useGridApiRef() as React.RefObject<GridApi>;
  const [sort, setSort] = React.useState<GridSortModel>([]);
  const [filters, setFilters] = React.useState<GridFilterModel>({ items: [] });
  const [visibility, setVisibility] = React.useState<GridColumnVisibilityModel>({ members: false, updated_at: false });

  const ownerOptions = React.useMemo(() => planPersonOptions([
    ...(payload?.projects.map((project) => project.owner) ?? []),
    ...(payload?.tasks.map((task) => task.owner) ?? []),
  ]), [payload]);
  const memberOptions = React.useMemo(() => planPersonOptions(payload?.tasks.flatMap((task) => task.members) ?? []), [payload]);

  const columns = React.useMemo<GridColDef<PlanRow>[]>(() => [
    {
      field: 'sequence', headerName: '序号', width: 88, sortable: false, filterable: false,
      disableColumnMenu: true, hideable: false, disableExport: false,
    },
    {
      field: 'name', headerName: '项目 / 任务', flex: 1, minWidth: 198, hideable: false,
      valueGetter: (_, row) => rowData(row).name,
      renderCell: ({ row }) => {
        if (isProjectRow(row)) {
          const project = row.project;
          return <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', height: '100%', minWidth: 0 }}>
            <Box sx={{ width: 9, height: 9, borderRadius: '50%', flexShrink: 0, bgcolor: project.color ?? 'primary.main' }} />
            <DataTooltip title={project.name}>
              <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap>{project.name}</Typography>
            </DataTooltip>
            {project.kind === 'open_ended' && <StatusTag label="无期限" tone="info" variant="outlined" />}
          </Stack>;
        }
        return <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', height: '100%', minWidth: 0, pl: (row.depth - 1) * 2.5 }}>
          {row.depth > 1 && <SubdirectoryArrowRightIcon fontSize="inherit" sx={{ color: 'text.disabled' }} />}
          <DataTooltip title={row.task.name}><Typography variant="body2" noWrap>{row.task.name}</Typography></DataTooltip>
          {row.task.is_milestone && <DataTooltip title="里程碑"><FlagOutlinedIcon fontSize="inherit" color="warning" /></DataTooltip>}
          {row.task.is_shared && <DataTooltip title="已共享给工作组"><GroupOutlinedIcon fontSize="inherit" sx={{ color: 'text.disabled' }} /></DataTooltip>}
        </Stack>;
      },
    },
    {
      field: 'owner', headerName: '负责人', width: 120, type: 'singleSelect', valueOptions: ownerOptions,
      valueGetter: (_, row) => planRowOwner(row)?.user_id ?? null,
      valueFormatter: (_, row) => planRowOwner(row)?.display_name ?? '未指定',
      renderCell: ({ row }) => {
        const owner = planRowOwner(row);
        if (!owner) return <CellText muted>未指定</CellText>;
        return <DataTooltip title={`${owner.display_name}（${owner.username}）`}>
          <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', height: '100%', minWidth: 0 }}>
            <UserAvatar user={owner} size={22} />
            <Typography variant="body2" noWrap>{owner.display_name}</Typography>
          </Stack>
        </DataTooltip>;
      },
    },
    {
      field: 'my_role', headerName: '我的角色', width: 88, type: 'singleSelect', valueOptions: roleOptions,
      valueGetter: (_, row) => isProjectRow(row) ? row.project.my_role ?? 'guest' : null,
      renderCell: ({ value, formattedValue }) => value
        ? <StatusTag label={formattedValue} tone={value === 'owner' ? 'primary' : value === 'guest' ? 'info' : 'default'} variant="outlined" />
        : <CellText muted>—</CellText>,
    },
    {
      field: 'status', headerName: '状态', width: 86, type: 'singleSelect', valueOptions: statusOptions,
      valueGetter: (_, row) => rowData(row).status,
      valueFormatter: (_, row) => planStatusMeta(row).label,
      renderCell: ({ row }) => {
        const meta = planStatusMeta(row);
        return <StatusTag label={meta.label} tone={meta.tone} />;
      },
    },
    {
      field: 'priority', headerName: '优先级', width: 76, type: 'singleSelect', valueOptions: TASK_PRIORITY_OPTIONS,
      valueGetter: (_, row) => isProjectRow(row) ? null : row.task.priority,
      renderCell: ({ row }) => {
        if (isProjectRow(row)) return <CellText muted>—</CellText>;
        const meta = taskPriorityMeta(row.task.priority);
        return <StatusTag label={meta.label} tone={meta.tone} variant="outlined" />;
      },
    },
    {
      field: 'progress', headerName: '进度', width: 121, type: 'number', align: 'left', headerAlign: 'left',
      valueGetter: (_, row) => rowData(row).progress,
      valueFormatter: (value: number | null, row) => value == null && isProjectRow(row)
        ? `不适用 · 在办 ${row.project.open_task_count ?? 0} · 里程碑 ${row.project.milestone_count ?? 0}`
        : value == null ? '不适用' : `${value}%`,
      renderCell: ({ row, value }) => value == null && isProjectRow(row)
        ? <Stack sx={{ height: '100%', justifyContent: 'center' }}>
          <CellText muted>不适用</CellText>
          <Typography variant="caption" color="text.secondary" noWrap>
            在办 {row.project.open_task_count} · 里程碑 {row.project.milestone_count}
          </Typography>
        </Stack>
        : value == null ? <CellText muted>不适用</CellText> : <ProgressCell value={value} />,
    },
    {
      field: 'start_date', headerName: '开始', width: 98,
      valueGetter: (_, row) => rowData(row).start_date, valueFormatter: (value) => formatNaturalDate(value), renderCell: textCell<PlanRow>(),
    },
    {
      field: 'end_date', headerName: '结束', width: 98,
      valueGetter: (_, row) => rowData(row).end_date,
      valueFormatter: (value) => value == null ? '无期限' : formatNaturalDate(value), renderCell: textCell<PlanRow>(),
    },
    {
      field: 'overdue', headerName: '逾期', width: 90,
      valueGetter: (_, row) => isProjectRow(row)
        ? row.project.is_overdue ? '项目逾期'
          : row.project.overdue_task_count ? `任务 ${row.project.overdue_task_count} 个` : null
        : row.task.is_overdue ? '已逾期' : null,
      renderCell: ({ value }) => value ? <StatusTag label={value} tone="error" /> : <CellText muted>—</CellText>,
    },
    {
      field: 'members', headerName: '成员', width: 170, type: 'singleSelect', valueOptions: memberOptions,
      filterOperators: memberOperators,
      valueGetter: (_, row) => isProjectRow(row) ? null : row.task.members.map((member) => member.user_id),
      valueFormatter: (_, row) => isProjectRow(row) ? '' : row.task.members.map((member) => member.display_name).join('、'),
      renderCell: ({ row, formattedValue }) => isProjectRow(row) || row.task.members.length === 0
        ? <CellText muted>—</CellText>
        : <DataTooltip title={formattedValue}><Typography variant="body2" noWrap>{formattedValue}</Typography></DataTooltip>,
    },
    {
      field: 'updated_at', headerName: '最近更新', width: 160,
      valueGetter: (_, row) => rowData(row).updated_at,
      valueFormatter: (value: string) => formatForDisplay(value, timeZone), renderCell: textCell<PlanRow>(),
    },
    {
      field: 'actions', headerName: '操作', width: 56, sortable: false, disableColumnMenu: true,
      renderCell: ({ row, hasFocus }) => <DataTooltip title={isProjectRow(row) ? '打开项目详情' : '打开任务详情'}>
        <IconButton
          size="small"
          tabIndex={hasFocus ? 0 : -1}
          aria-label={`打开${isProjectRow(row) ? '项目' : '任务'} ${rowData(row).name}`}
          onClick={(event) => {
            event.stopPropagation();
            (isProjectRow(row) ? onOpenProject : onOpenTask)(row.id);
          }}
        >
          <OpenInNewIcon fontSize="small" />
        </IconButton>
      </DataTooltip>,
    },
  ], [ownerOptions, memberOptions, timeZone, onOpenProject, onOpenTask]);

  const rows = React.useMemo(() => {
    function readValue(column: GridColDef<PlanRow>, row: PlanRow) {
      return column.valueGetter?.(undefined as never, row, column, apiRef);
    }
    const tests = filters.items.flatMap((item) => {
      const column = columns.find((candidate) => candidate.field === item.field);
      if (!column || column.filterable === false) return [];
      const operators = column.filterOperators ?? (column.type === 'singleSelect' ? singleSelect
        : column.type === 'number' ? getGridNumericOperators() : getGridStringOperators());
      const test = operators.find((op) => op.value === item.operator)?.getApplyFilterFn(item, column);
      return test ? [(row: PlanRow) => test(readValue(column, row), row, column, apiRef)] : [];
    });
    const tokens = (filters.quickFilterValues ?? []).map((value: unknown) => String(value).trim().toLocaleLowerCase()).filter(Boolean);
    const searchColumns = columns.filter((column) => column.valueGetter && column.filterable !== false &&
      (filters.quickFilterExcludeHiddenColumns === false || visibility[column.field] !== false));
    const matches = (row: PlanRow) => {
      if (tests.length && !(filters.logicOperator === GridLogicOperator.Or ? tests.some((test) => test(row)) : tests.every((test) => test(row)))) return false;
      if (!tokens.length) return true;
      const values = searchColumns.map((column) => {
        const value = readValue(column, row);
        if (column.field === 'owner') {
          const owner = planRowOwner(row);
          return owner ? `${owner.display_name} ${owner.username}`.toLocaleLowerCase() : '未指定';
        }
        if (column.field === 'my_role') return roleOptions.find((role) => role.value === value)?.label ?? '';
        if (column.field === 'priority') return isProjectRow(row) ? '' : taskPriorityMeta(row.task.priority).label;
        return String(column.valueFormatter?.(value as never, row, column, apiRef) ?? value ?? '').toLocaleLowerCase();
      });
      const hasToken = (token: string) => values.some((value) => value.includes(token));
      return filters.quickFilterLogicOperator === GridLogicOperator.Or ? tokens.some(hasToken) : tokens.every(hasToken);
    };
    const item = sort[0];
    return buildPlanRows(payload, matches, item?.sort
      ? (left, right) => comparePlanRows(left, right, item.field, item.sort === 'desc') : undefined);
  }, [payload, filters, sort, columns, visibility, apiRef]);

  const getRowsToExport = () => rows.map((row) => row.id);

  return <LocalDataGrid<PlanRow>
    apiRef={apiRef}
    rows={rows}
    columns={columns}
    loading={loading}
    filterMode="server"
    filterModel={filters}
    onFilterModelChange={setFilters}
    sortingMode="server"
    sortModel={sort}
    onSortModelChange={setSort}
    columnVisibilityModel={visibility}
    onColumnVisibilityModelChange={setVisibility}
    rowSelection={false}
    hideFooter
    onRowClick={({ row }) => (isProjectRow(row) ? onOpenProject : onOpenTask)(row.id)}
    getRowClassName={({ row }) => isProjectRow(row) ? 'plan-row-project' : row.id === activeTaskId ? 'plan-row-active' : ''}
    slots={{
      noRowsOverlay: () => (
        <Stack sx={{ alignItems: 'center', justifyContent: 'center', height: '100%' }}>
          <Typography variant="body2" color="text.secondary">{payload?.projects.length ? '没有匹配的行。' : emptyHint}</Typography>
        </Stack>
      ),
    }}
    slotProps={{
      toolbar: { csvOptions: { utf8WithBom: true, getRowsToExport }, printOptions: { getRowsToExport } },
    }}
    sx={{
      '& .plan-row-project': { bgcolor: 'action.hover' },
      '& .plan-row-active': { bgcolor: 'action.selected' },
      '& .MuiDataGrid-row': { cursor: 'pointer' },
      border: 0,
    }}
  />;
}
