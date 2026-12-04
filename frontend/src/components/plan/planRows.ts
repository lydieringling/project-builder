import type { PlanProject, PlanTask, PlanViewPayload } from '@/types/plan';
import type { ProjectOwner } from '@/types/project';

export type PlanRow =
  | { id: string; kind: 'project'; project: PlanProject; depth: number; sequence: string }
  | { id: string; kind: 'task'; task: PlanTask; depth: number; sequence: string };

export function isProjectRow(row: PlanRow): row is Extract<PlanRow, { kind: 'project' }> {
  return row.kind === 'project';
}

export function planRowOwner(row: PlanRow): ProjectOwner | null {
  return isProjectRow(row) ? row.project.owner : row.task.owner;
}

const statusOrder: readonly string[] = ['not_started', 'in_progress', 'paused', 'completed', 'cancelled', 'archived'];
const roleOrder: readonly string[] = ['owner', 'member', 'guest'];
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

function sortValue(row: PlanRow, field: string): string | number | null {
  const project = isProjectRow(row) ? row.project : null;
  const value = isProjectRow(row) ? row.project : row.task;
  switch (field) {
    case 'name': return value.name;
    case 'owner': return planRowOwner(row)?.display_name ?? null;
    case 'my_role': return project ? roleOrder.indexOf(project.my_role ?? 'guest') : null;
    case 'status': return statusOrder.indexOf(value.status);
    case 'priority': return isProjectRow(row) ? null : row.task.priority;
    case 'progress': return value.progress;
    case 'start_date': return value.start_date;
    case 'end_date': return value.end_date;
    case 'overdue': return project ? project.overdue_task_count : Number(!isProjectRow(row) && row.task.is_overdue);
    case 'members': return isProjectRow(row) || !row.task.members.length ? null
      : row.task.members.map((member) => member.display_name).sort(collator.compare).join('、');
    case 'updated_at':
      // Normalize the fractional seconds of UTC timestamps before comparing.
      return typeof value.updated_at === 'string'
        ? value.updated_at.replace(/(?:\.(\d+))?Z$/, (_match, fraction: string | undefined) => (fraction ?? '').padEnd(9, '0'))
        : null;
    default: return null;
  }
}

export function comparePlanRows(left: PlanRow, right: PlanRow, field: string, descending = false): number {
  const a = sortValue(left, field);
  const b = sortValue(right, field);
  if (a == null) return b == null ? 0 : 1;
  if (b == null) return -1;
  const order = typeof a === 'number' && typeof b === 'number' ? a - b : collator.compare(String(a), String(b));
  return descending ? -order : order;
}

export function buildPlanRows(
  payload: PlanViewPayload | null | undefined,
  matches: (row: PlanRow) => boolean = () => true,
  compare?: (left: PlanRow, right: PlanRow) => number,
): PlanRow[] {
  if (!payload) return [];

  const projects: PlanRow[] = payload.projects.map((project) => ({
    id: project.id, kind: 'project', project, depth: 0, sequence: '',
  }));
  const projectIds = new Set(projects.map((row) => row.id));
  const tasks = new Map<string, Extract<PlanRow, { kind: 'task' }>>();
  for (const task of payload.tasks) {
    if (projectIds.has(task.project_id)) {
      tasks.set(task.id, { id: task.id, kind: 'task', task, depth: 0, sequence: '' });
    }
  }

  const parents = new Map<string, string>();
  const children = new Map<string, PlanRow[]>();
  for (const row of tasks.values()) {
    const candidate = row.task.parent_id ? tasks.get(row.task.parent_id) : undefined;
    const parentId = candidate?.task.project_id === row.task.project_id ? candidate.id : row.task.project_id;
    parents.set(row.id, parentId);
    const siblings = children.get(parentId);
    if (siblings) siblings.push(row);
    else children.set(parentId, [row]);
  }

  const included = new Set(projects.filter(matches).map((row) => row.id));
  for (const row of tasks.values()) {
    if (!matches(row)) continue;
    let id: string | undefined = row.id;
    while (id && !included.has(id)) {
      included.add(id);
      id = parents.get(id);
    }
  }

  const result: PlanRow[] = [];
  const visited = new Set<string>();
  function appendSiblings(siblings: PlanRow[], depth: number, prefix: string) {
    if (compare) siblings.sort(compare);
    let position = 0;
    for (const row of siblings) {
      if (!included.has(row.id) || visited.has(row.id)) continue;
      visited.add(row.id);
      position += 1;
      const sequence = `${prefix}${position}`;
      result.push({ ...row, depth, sequence });
      const branch = children.get(row.id);
      if (branch) appendSiblings(branch, depth + 1, `${sequence}.`);
    }
  }

  appendSiblings(projects, 0, '');
  return result;
}

export function planPersonOptions(people: readonly (ProjectOwner | null | undefined)[]) {
  const unique = new Map<string, ProjectOwner>();
  for (const person of people) {
    if (person) unique.set(person.user_id, person);
  }
  const nameCounts = new Map<string, number>();
  for (const person of unique.values()) {
    nameCounts.set(person.display_name, (nameCounts.get(person.display_name) ?? 0) + 1);
  }
  return Array.from(unique.values(), (person) => ({
    value: person.user_id,
    label: (nameCounts.get(person.display_name) ?? 0) > 1
      ? `${person.display_name}（${person.username}）` : person.display_name,
  })).sort((left, right) => collator.compare(left.label, right.label));
}
