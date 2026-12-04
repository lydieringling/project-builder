BEGIN;

-- Restoring NOT NULL fails transactionally while any open-ended projects exist.
ALTER TABLE projects ALTER COLUMN end_date SET NOT NULL;

CREATE OR REPLACE FUNCTION refresh_project_rollup(target uuid, actor uuid DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE node record; n integer; live integer; value numeric; result text;
BEGIN
  PERFORM 1 FROM projects WHERE id = target FOR UPDATE;
  -- Leaves retain their last effective value on losing their final child.
  UPDATE tasks t SET has_children = false, precise_progress = progress,
    updated_by = CASE WHEN has_children THEN COALESCE(actor, updated_by) ELSE updated_by END,
    updated_at = CASE WHEN has_children THEN clock_timestamp() ELSE updated_at END
  WHERE project_id = target AND NOT EXISTS
    (SELECT 1 FROM tasks c WHERE c.parent_id = t.id AND c.deleted_at IS NULL);

  FOR node IN
    WITH RECURSIVE tree AS (
      SELECT id, 1 AS depth FROM tasks WHERE project_id = target AND parent_id IS NULL
      UNION ALL SELECT c.id, tree.depth + 1 FROM tasks c JOIN tree ON c.parent_id = tree.id
      WHERE tree.depth < 32
    ) SELECT t.id FROM tree JOIN tasks t USING (id)
      WHERE EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = t.id AND c.deleted_at IS NULL)
      ORDER BY tree.depth DESC
  LOOP
    SELECT count(*), count(*) FILTER (WHERE status <> 'cancelled'),
      avg(precise_progress) FILTER (WHERE status <> 'cancelled'),
      CASE WHEN bool_and(status = 'cancelled') THEN 'cancelled'
        WHEN bool_and(status = 'completed' AND precise_progress = 100) FILTER (WHERE status <> 'cancelled') THEN 'completed'
        WHEN bool_or(status <> 'not_started' OR precise_progress > 0) FILTER (WHERE status <> 'cancelled') THEN 'in_progress'
        ELSE 'not_started' END
      INTO n, live, value, result FROM tasks WHERE parent_id = node.id AND deleted_at IS NULL;
    value := COALESCE(value, 0);
    UPDATE tasks SET status = result, progress = round(value), precise_progress = value,
      has_children = true, updated_by = COALESCE(actor, updated_by), updated_at = clock_timestamp()
    WHERE id = node.id AND (status, progress, precise_progress, has_children)
      IS DISTINCT FROM (result, round(value)::integer, value, true);
  END LOOP;

  SELECT count(*) INTO n FROM tasks WHERE project_id = target AND deleted_at IS NULL;
  IF n > 0 THEN
    -- Children of a deleted parent contribute as roots until that parent is restored.
    SELECT COALESCE(avg(t.precise_progress) FILTER (WHERE t.status <> 'cancelled'), 0),
      CASE WHEN bool_and(t.status = 'cancelled') THEN 'cancelled'
        WHEN bool_and(t.status = 'completed' AND t.precise_progress = 100) FILTER (WHERE t.status <> 'cancelled') THEN 'completed'
        WHEN bool_or(t.status <> 'not_started' OR t.precise_progress > 0) FILTER (WHERE t.status <> 'cancelled') THEN 'in_progress'
        ELSE 'not_started' END INTO value, result
    FROM tasks t WHERE t.project_id = target AND t.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM tasks p WHERE p.id = t.parent_id AND p.deleted_at IS NULL);
    UPDATE projects SET progress = round(value), precise_progress = value, has_tasks = true,
      status = CASE WHEN archived_at IS NOT NULL OR status = 'archived' THEN 'archived' ELSE result END,
      updated_at = clock_timestamp() WHERE id = target;
  ELSE
    UPDATE projects SET has_tasks = false, updated_at = clock_timestamp()
      WHERE id = target AND has_tasks;
  END IF;
END $$;

DROP TRIGGER project_completion ON projects;
DROP FUNCTION sync_project_completion();
DROP TRIGGER project_archive_metadata ON projects;
DROP FUNCTION set_project_archive_metadata();
DROP INDEX ix_projects_auto_archive;
DROP INDEX ix_projects_auto_start;
DROP TABLE project_system_operations;
ALTER TABLE projects
  DROP CONSTRAINT ck_projects_project_date_range,
  DROP COLUMN kind,
  DROP COLUMN auto_start_blocked,
  DROP COLUMN completed_at,
  DROP COLUMN completion_active,
  DROP COLUMN auto_archive_exempt_at,
  DROP COLUMN archive_source,
  DROP COLUMN pre_archive_status,
  ADD CONSTRAINT ck_projects_project_date_range CHECK (end_date >= start_date);

COMMIT;
