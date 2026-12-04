BEGIN;

ALTER TABLE projects
  ADD COLUMN kind text NOT NULL DEFAULT 'scheduled',
  ADD COLUMN auto_start_blocked boolean NOT NULL DEFAULT false,
  ADD COLUMN completed_at timestamptz,
  ADD COLUMN completion_active boolean NOT NULL DEFAULT false,
  ADD COLUMN auto_archive_exempt_at timestamptz,
  ADD COLUMN archive_source text CHECK (archive_source IN ('manual', 'automatic')),
  ADD COLUMN pre_archive_status text CHECK (pre_archive_status IN ('not_started','in_progress','paused','completed','cancelled')),
  ALTER COLUMN end_date DROP NOT NULL,
  DROP CONSTRAINT ck_projects_project_date_range,
  ADD CONSTRAINT ck_projects_project_date_range CHECK (
    (kind = 'scheduled' AND end_date IS NOT NULL AND end_date >= start_date)
    OR (kind = 'open_ended' AND end_date IS NULL)
  );

CREATE INDEX ix_projects_auto_start ON projects (start_date, id)
  WHERE status = 'not_started' AND archived_at IS NULL AND NOT auto_start_blocked
    AND (kind = 'open_ended' OR NOT has_tasks);
CREATE INDEX ix_projects_auto_archive ON projects (completed_at, id)
  WHERE status = 'completed' AND archived_at IS NULL AND completed_at IS NOT NULL
    AND auto_archive_exempt_at IS NULL;

CREATE TABLE project_system_operations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  operation text NOT NULL CHECK (operation IN ('auto_start','auto_archive')),
  reason text NOT NULL,
  previous_status text NOT NULL,
  next_status text NOT NULL,
  completed_at timestamptz,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX ix_project_system_operations_project ON project_system_operations (project_id, occurred_at, id);

CREATE FUNCTION set_project_archive_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'archived' AND OLD.archived_at IS NULL AND NEW.status = 'archived' THEN
    NEW.pre_archive_status := OLD.status;
    NEW.archive_source := COALESCE(NEW.archive_source, 'manual');
    NEW.archived_at := COALESCE(NEW.archived_at, reminder_now());
  ELSIF (OLD.status = 'archived' OR OLD.archived_at IS NOT NULL)
      AND NEW.status <> 'archived' AND NEW.archived_at IS NULL THEN
    NEW.pre_archive_status := NULL;
    NEW.archive_source := NULL;
    NEW.auto_archive_exempt_at := COALESCE(OLD.auto_archive_exempt_at, reminder_now());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER project_archive_metadata BEFORE UPDATE OF status, archived_at ON projects
  FOR EACH ROW EXECUTE FUNCTION set_project_archive_metadata();

-- The marker tracks the last committed completion state, including legacy rows
-- whose completion time is unknown. Deferred reconciliation sees the final state
-- after all writes and rollups in the transaction.
CREATE FUNCTION sync_project_completion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE projects p
    SET completion_active = (p.status = 'completed' AND p.archived_at IS NULL),
        completed_at = CASE WHEN p.status = 'completed' AND p.archived_at IS NULL THEN reminder_now() END
    WHERE p.id = NEW.id
      AND p.completion_active IS DISTINCT FROM (p.status = 'completed' AND p.archived_at IS NULL);
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER project_completion AFTER INSERT OR UPDATE OF status, archived_at ON projects
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_project_completion();

-- Task hierarchy is shared by both types. Only scheduled projects derive
-- their effective lifecycle and percentage from their task tree.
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
    UPDATE projects SET has_tasks = true,
      progress = CASE WHEN kind = 'scheduled' THEN round(value) ELSE progress END,
      precise_progress = CASE WHEN kind = 'scheduled' THEN value ELSE precise_progress END,
      status = CASE WHEN archived_at IS NOT NULL OR status = 'archived' THEN 'archived'
        WHEN kind = 'open_ended' THEN status ELSE result END,
      auto_start_blocked = CASE WHEN kind = 'scheduled' THEN false ELSE auto_start_blocked END,
      updated_at = clock_timestamp() WHERE id = target;
  ELSE
    UPDATE projects SET has_tasks = false, updated_at = clock_timestamp()
      WHERE id = target AND has_tasks;
  END IF;
END $$;

-- Preserve existing completion with an unknown time. Run the data update
-- after the DDL so deferred reminder triggers cannot block schema changes.
UPDATE projects SET completion_active = true WHERE status = 'completed' AND archived_at IS NULL;

COMMIT;
