import * as React from 'react';
import { DataGrid } from '@mui/x-data-grid';
import type { DataGridProps, GridPaginationModel, GridValidRowModel } from '@mui/x-data-grid';
import { zhCN } from '@mui/x-data-grid/locales';

type LocalDataGridProps<R extends GridValidRowModel> = Omit<
  DataGridProps<R>,
  'paginationMode' | 'onPaginationModelChange' | 'showToolbar'
> & {
  onPaginationModelChange?: (model: GridPaginationModel) => void;
};

const currentPageText = {
  toolbarFilters: '筛选当前页',
  toolbarQuickFilterLabel: '搜索当前页',
  toolbarQuickFilterPlaceholder: '搜索当前页…',
  toolbarExport: '导出当前页',
  toolbarExportCSV: '下载当前页 CSV',
  toolbarExportPrint: '打印当前页',
  noResultsOverlayLabel: '当前页没有匹配的记录。',
};

/** 分页列表只筛当前页，全量表格筛选全部已加载的行。 */
export default function LocalDataGrid<R extends GridValidRowModel>({
  columns,
  rows,
  rowCount = rows?.length ?? 0,
  paginationModel,
  onPaginationModelChange,
  pageSizeOptions,
  loading,
  label,
  localeText,
  slotProps,
  filterMode = 'client',
  ...props
}: LocalDataGridProps<R>) {
  const gridColumns = React.useMemo(() => columns.map((column) => column.field === 'actions'
    ? { ...column, filterable: false, disableExport: true, getApplyQuickFilterFn: () => null }
    : column), [columns]);

  const pageSize = paginationModel?.pageSize ?? 100;
  const requestedPage = paginationModel?.page ?? 0;
  const page = Math.min(requestedPage, Math.max(0, Math.ceil(rowCount / pageSize) - 1));
  const paginated = Boolean(paginationModel && onPaginationModelChange);

  React.useEffect(() => {
    if (!loading && page !== requestedPage) {
      onPaginationModelChange?.({ page, pageSize });
    }
  }, [loading, onPaginationModelChange, page, pageSize, requestedPage]);

  return (
    <DataGrid<R>
      {...props}
      columns={gridColumns}
      rows={rows}
      rowCount={rowCount}
      loading={loading}
      paginationMode="server"
      filterMode={filterMode}
      showToolbar
      label={label ?? (paginated ? '当前页搜索与筛选' : undefined)}
      localeText={{ ...zhCN.components.MuiDataGrid.defaultProps.localeText, ...(paginated ? currentPageText : {}), ...localeText }}
      slotProps={{
        ...slotProps,
        toolbar: {
          csvOptions: { utf8WithBom: true },
          sx: { flex: '0 0 auto', flexWrap: 'wrap' },
          ...slotProps?.toolbar,
        },
        filterPanel: {
          sx: (theme) => ({
            [theme.breakpoints.down('sm')]: {
              width: 'min(320px, calc(100vw - 32px))',
              '& .MuiDataGrid-filterForm': {
                display: 'grid',
                gridTemplateColumns: 'auto minmax(0, 1fr)',
              },
              '& :is(.MuiDataGrid-filterFormColumnInput, .MuiDataGrid-filterFormOperatorInput, .MuiDataGrid-filterFormValueInput)': {
                gridColumn: 2,
                width: '100%',
                minWidth: 0,
              },
            },
          }),
          ...slotProps?.filterPanel,
        },
        // 服务端分页由页脚直接控制，DataGrid 的本地筛选不会把它跳回第一页。
        basePagination: paginated ? {
          ...slotProps?.basePagination,
          count: rowCount,
          page,
          rowsPerPage: pageSize,
          rowsPerPageOptions: pageSizeOptions,
          onPageChange: (_event, nextPage) => onPaginationModelChange?.({ page: nextPage, pageSize }),
          onRowsPerPageChange: (nextSize) => onPaginationModelChange?.({
            page: Math.min(page, Math.max(0, Math.ceil(rowCount / nextSize) - 1)),
            pageSize: nextSize,
          }),
        } : slotProps?.basePagination,
      }}
    />
  );
}
