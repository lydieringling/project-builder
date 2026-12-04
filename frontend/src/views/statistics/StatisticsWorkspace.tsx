import * as React from 'react';
import { Alert, Box, Button, Checkbox, FormControlLabel, MenuItem, Stack, TextField, Typography } from '@mui/material';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import { useSearchParams } from 'react-router';
import PageContainer from '@/components/common/PageContainer';
import { getOverview, type InsightQuery } from '@/api/insights';
import { getProject } from '@/api/projects';
import { useInsights } from '@/hooks/useInsights';
import { useGroupOptions } from '@/hooks/useGroupOptions';
import { usePageFilters, type FilterSearch } from '@/hooks/usePageFilters';
import { useStatisticsDay } from '@/hooks/useStatisticsSnapshot';
import { useAuthStore } from '@/stores/auth';
import { todayIn } from '@/utils/datetime';
import { filterBool, filterEnum, filterId, filterParam } from '@/utils/topFilterStorage';
import StatisticsDateRange from '@/components/statistics/StatisticsDateRange';
import { statisticsRangeError } from '@/components/statistics/statisticsModel';
import InsightOverview from '@/components/statistics/InsightOverview';
import ReportBuilder from '@/components/statistics/ReportBuilder';
import { periodRange, type PeriodPreset } from '@/components/statistics/insightModel';

type Scope = 'self' | 'group' | 'member';
const defaultScope = { scope: 'group' as Scope, groupId: '' };
const scopeSearch: FilterSearch<typeof defaultScope> = {
  keys: ['scope', 'tab', 'groupId', 'group_id'],
  read: (params, base) => ({
    scope: filterEnum(filterParam(params, 'scope'), ['self', 'group', 'member']) ??
      (params.get('tab') === 'members' ? 'member' : params.has('groupId') || params.has('group_id') ? 'group' : base.scope),
    groupId: filterId(filterParam(params, 'groupId', 'group_id')) ?? base.groupId,
  }),
};

interface Filters {
  memberId: string;
  projectId: string;
  includeArchived: boolean;
  dueFrom: string;
  dueTo: string;
  from: string;
  to: string;
  bucket: 'day' | 'week';
  timezone: string;
}
const defaultFilters: Filters = {
  memberId: '', projectId: '', includeArchived: false, dueFrom: '', dueTo: '',
  from: '', to: '', bucket: 'day', timezone: '',
};
const shortcuts: [PeriodPreset, string][] = [['week', '本周'], ['lastWeek', '上周'], ['month', '本月'], ['lastMonth', '上月']];
const overviewKeys = ['memberId', 'member_id', 'projectId', 'project_id', 'includeArchived', 'include_archived', 'dueFrom', 'due_from', 'dueTo', 'due_to'];
const reportKeys = ['memberId', 'member_id', 'projectId', 'project_id', 'from', 'to', 'bucket', 'timezone'];

function usableZone(value: string) {
  if (!value || value === 'Local' || !/^[A-Za-z][A-Za-z\d_.+-]*(?:\/[A-Za-z\d_.+-]+)*$/.test(value)) return false;
  try { new Intl.DateTimeFormat('zh-CN', { timeZone: value }); return true; }
  catch { return false; }
}

function filtersSearch(report: boolean, userZone: string): FilterSearch<Filters> {
  return {
    keys: report ? reportKeys : overviewKeys,
    read(params, base) {
      const next = {
        ...base,
        memberId: filterId(filterParam(params, 'memberId', 'member_id')) ?? base.memberId,
        projectId: filterId(filterParam(params, 'projectId', 'project_id')) ?? base.projectId,
      };
      if (report) {
        const timezone = params.get('timezone');
        if (timezone && usableZone(timezone)) next.timezone = timezone;
        next.bucket = filterEnum(params.get('bucket') ?? undefined, ['day', 'week']) ?? base.bucket;
        const today = todayIn(next.timezone || userZone);
        const defaults = periodRange('week', today);
        const from = params.get('from') ?? (base.from || defaults.from);
        const to = params.get('to') ?? (base.to || defaults.to);
        if ((params.has('from') || params.has('to')) && !statisticsRangeError(from, to, today)) {
          Object.assign(next, { from, to });
        }
      } else {
        next.includeArchived = filterBool(filterParam(params, 'includeArchived', 'include_archived')) ?? base.includeArchived;
        const from = filterParam(params, 'dueFrom', 'due_from') ?? base.dueFrom;
        const to = filterParam(params, 'dueTo', 'due_to') ?? base.dueTo;
        if (!statisticsRangeError(from, to)) Object.assign(next, { dueFrom: from, dueTo: to });
      }
      return next;
    },
  };
}

export default function StatisticsWorkspace({ page }: { page: 'overview' | 'report' }) {
  const report = page === 'report';
  const pageKey = report ? 'statistics/reports' : 'statistics/overview';
  const [params, setParams] = useSearchParams();
  const rawZone = useAuthStore((state) => state.user?.timezone);
  const userZone = rawZone && usableZone(rawZone) ? rawZone : 'UTC';
  const groups = useGroupOptions(true, true);
  const selection = usePageFilters(`${pageKey}/scope`, defaultScope, scopeSearch);
  const { scope, groupId: requestedGroup } = selection.value;
  const groupOptions = groups.options;
  const defaultGroupId = groupOptions[0]?.id ?? '';
  const groupId = scope === 'self' ? '' : groupOptions.some(({ id }) => id === requestedGroup) ? requestedGroup : defaultGroupId;
  const filterScope = scope === 'self' ? 'self' : `${scope}:${groupId}`;
  const search = filtersSearch(report, userZone);
  const cache = usePageFilters(pageKey, defaultFilters, search, filterScope);
  const filters = cache.value;
  const timezone = report ? filters.timezone || userZone : userZone;
  const today = useStatisticsDay(timezone, () => undefined);
  const localWeek = periodRange('week', today);
  const from = filters.from || localWeek.from;
  const to = filters.to || localWeek.to;
  const [dateRevision, setDateRevision] = React.useState(0);
  const [zoneDraft, setZoneDraft] = React.useState<{ identity: string; text: string }>();
  const zoneText = zoneDraft?.identity === cache.identity ? zoneDraft.text : timezone;
  const reportZoneError = !usableZone(zoneText.trim()) ? '请输入有效的 IANA 时区。'
    : filters.from || filters.to ? statisticsRangeError(from, to, todayIn(zoneText.trim())) : '';

  function update(patch: Partial<Filters>, changeUrl = true) {
    if (Object.entries(patch).every(([key, value]) => filters[key as keyof Filters] === value)) return;
    cache.update((previous) => ({ ...previous, ...patch }));
    if (changeUrl && Object.keys(patch).some((key) => search.keys.includes(key))) {
      const next = new URLSearchParams(params);
      for (const [key, value] of Object.entries(patch)) {
        const alias = key.replace(/[A-Z]/g, (letter) => '_' + letter.toLowerCase());
        if (alias !== key) next.delete(alias);
        next.set(key, String(value));
      }
      setParams(next);
    }
  }

  function changeScope(nextScope: Scope, nextGroup: string) {
    selection.update({ scope: nextScope, groupId: nextGroup });
    const next = new URLSearchParams(params);
    for (const key of [...scopeSearch.keys, ...search.keys]) next.delete(key);
    next.set('scope', nextScope);
    if (nextScope !== 'self' && nextGroup) next.set('groupId', nextGroup);
    setParams(next);
  }

  function reset() {
    selection.reset({ replaceUrl: false });
    cache.reset({ additionalScope: `group:${defaultGroupId}`, extraSearchKeys: scopeSearch.keys });
    setDateRevision((revision) => revision + 1);
    setZoneDraft(undefined);
  }

  const canRead = scope === 'self' || Boolean(groupId);
  const baseQuery: InsightQuery = {
    scope: scope === 'self' ? 'self' : 'group',
    timezone,
    ...(groupId ? { group_id: groupId } : {}),
    include_archived: report || filters.includeArchived,
  };
  const options = useInsights(canRead ? baseQuery : null, (signal) => getOverview(baseQuery, signal), timezone);
  const member = options.data?.member_options.find(({ user_id }) => user_id === filters.memberId);
  const memberId = scope === 'member' ? member?.user_id ?? '' : '';

  const knownProjectName = filters.projectId ? options.data?.project_options[filters.projectId] : undefined;
  const verifyProject = canRead && options.data && filters.projectId && !knownProjectName;
  const verified = useInsights(verifyProject ? { groupId, scope, projectId: filters.projectId, archived: baseQuery.include_archived } : null,
    async (signal) => {
      try {
        const project = await getProject(filters.projectId, signal);
        return (scope === 'self' || (project.group_id === groupId && project.visibility !== 'private')) &&
          (baseQuery.include_archived || (!project.archived_at && project.status !== 'archived')) ? project.name : '';
      } catch (cause) {
        if (typeof cause === 'object' && cause && 'isNotFound' in cause && cause.isNotFound) return '';
        throw cause;
      }
    }, timezone);
  const projectName = knownProjectName ?? verified.data ?? '';
  const projectWaiting = Boolean(filters.projectId && !projectName && verified.data !== '');
  const projectId = projectName ? filters.projectId : '';

  React.useEffect(() => {
    if (groups.ready && requestedGroup && scope !== 'self' && requestedGroup !== groupId) {
      selection.update((previous) => ({ ...previous, groupId: '' }));
    }
    if (options.data && filters.memberId && scope === 'member' && !memberId) update({ memberId: '' }, false);
    if (verifyProject && verified.data === '') update({ projectId: '' }, false);
  }, [groups.ready, requestedGroup, scope, groupId, options.data, filters.memberId, memberId, verifyProject, verified.data]);

  const query: InsightQuery = {
    ...baseQuery, scope, ...(memberId ? { member_id: memberId } : {}), ...(projectId ? { project_id: projectId } : {}),
    include_archived: report ? undefined : filters.includeArchived,
  };
  const ready = canRead && !projectWaiting && (scope !== 'member' || Boolean(memberId));
  const reportQuery: InsightQuery = { ...query, from, to, bucket: filters.bucket };
  const scopeName = scope === 'self' ? '本人承担'
    : scope === 'member' ? `${groups.nameById.get(groupId) ?? '指定组'} · ${member?.display_name ?? '指定成员'}`
    : `${groups.nameById.get(groupId) ?? '指定工作组'} · 共享计划`;
  const title = report ? '周期汇报' : '数据概览';
  const projectOptions = { ...options.data?.project_options, ...(projectId ? { [projectId]: projectName } : {}) };

  return <PageContainer
    title={title}
    breadcrumbs={[{ title: '工作台', path: '/' }, { title: '统计', path: '/statistics/overview' }, { title }]}
    actions={<Button variant="outlined" startIcon={<RestartAltIcon />} onClick={reset}>重置</Button>}
  >
    <Stack className="insights-workspace" spacing={2}>
      <Box className="report-workspace-controls" sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0,1fr)', sm: 'repeat(2,minmax(0,1fr))', lg: 'repeat(4,minmax(0,1fr))' }, gap: 1.5 }}>
        <TextField select label="查看范围" size="small" value={scope} onChange={(event) => changeScope(event.target.value as Scope, groupId || requestedGroup)}>
          <MenuItem value="self">本人承担</MenuItem><MenuItem value="group">组内共享</MenuItem><MenuItem value="member">组内成员</MenuItem>
        </TextField>
        {scope !== 'self' && <TextField select label="工作组" size="small" value={groupId}
          onChange={(event) => changeScope(scope, event.target.value)} disabled={!groups.ready}
          slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}>
          {!groupId && <MenuItem value="">请选择</MenuItem>}
          {groupOptions.map((group) => <MenuItem key={group.id} value={group.id}>{group.name}</MenuItem>)}
        </TextField>}
        {scope === 'member' && <TextField select label="成员" size="small" value={memberId}
          onChange={(event) => update({ memberId: event.target.value })} disabled={options.loading}
          slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}>
          <MenuItem value="">请选择成员</MenuItem>
          {options.data?.member_options.map((option) => <MenuItem key={option.user_id} value={option.user_id}>{option.display_name}（{option.username}）</MenuItem>)}
        </TextField>}
        <TextField select label="项目" size="small" value={projectId}
          onChange={(event) => update({ projectId: event.target.value })} disabled={options.loading}
          slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}>
          <MenuItem value="">全部项目</MenuItem>
          {Object.entries(projectOptions).map(([id, name]) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
        </TextField>
      </Box>
      <Stack className="report-workspace-controls" spacing={1}>
        <Typography variant="body2" color="text.secondary">{scopeName} · {timezone}</Typography>
        {report ? <>
          <Stack direction="row" sx={{ gap: 1, flexWrap: 'wrap' }}>
            {shortcuts.map(([preset, label]) => <Button key={preset} variant="outlined" onClick={() => {
              setDateRevision((revision) => revision + 1);
              update({ ...periodRange(preset, today), bucket: preset === 'month' || preset === 'lastMonth' ? 'week' : 'day' });
            }}>{label}</Button>)}
          </Stack>
          <StatisticsDateRange key={`${filterScope}:${dateRevision}`} today={today} from={from} to={to} onChange={(start, end) => update({ from: start, to: end })} />
          <Stack direction={{ xs: 'column', sm: 'row' }} sx={{ gap: 1 }}>
            <TextField select label="分桶" value={filters.bucket} onChange={(event) => update({ bucket: event.target.value as Filters['bucket'] })} size="small">
              <MenuItem value="day">按日</MenuItem><MenuItem value="week">按自然周</MenuItem>
            </TextField>
            <TextField label="报告时区（IANA）" size="small" value={zoneText}
              error={Boolean(reportZoneError)}
              helperText={reportZoneError || undefined}
              onChange={(event) => {
                const text = event.target.value;
                setZoneDraft({ identity: cache.identity, text });
                if (usableZone(text.trim()) && (!(filters.from || filters.to) || !statisticsRangeError(from, to, todayIn(text.trim())))) {
                  update({ timezone: text.trim() });
                }
              }} />
          </Stack>
        </> : <>
          <FormControlLabel control={<Checkbox checked={filters.includeArchived} onChange={(_, value) => update({ includeArchived: value })} />} label="当前概览纳入归档" />
          <StatisticsDateRange key={`${filterScope}:${dateRevision}`} from={filters.dueFrom} to={filters.dueTo}
            onChange={(start, end) => update({ dueFrom: start, dueTo: end })} />
        </>}
      </Stack>
      {groups.error && <Alert severity="warning">工作组选项暂不可用。</Alert>}
      {(options.error || verified.error) && <Alert severity="warning">成员或项目选项暂不可用。</Alert>}
      {!ready && !projectWaiting && <Alert severity="info">请选择有权限的工作组和成员范围。</Alert>}
      {ready && (report ? <ReportBuilder key={JSON.stringify(reportQuery)} query={reportQuery} title={scopeName} />
        : <InsightOverview query={query} dueFrom={filters.dueFrom} dueTo={filters.dueTo} />)}
    </Stack>
  </PageContainer>;
}
