ALTER TABLE tasks ALTER COLUMN end_date DROP NOT NULL;
ALTER TABLE tasks ADD CONSTRAINT ck_tasks_open_ended_shape CHECK (
  end_date IS NOT NULL OR (
    parent_id IS NULL AND NOT is_milestone AND NOT has_children
    AND progress = CASE WHEN status = 'completed' THEN 100 ELSE 0 END
  )
);

CREATE FUNCTION validate_task_deadline() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.end_date IS NULL) <> (OLD.end_date IS NULL) THEN
    RAISE EXCEPTION 'task kind is immutable' USING ERRCODE = '23514', CONSTRAINT = 'ck_tasks_kind_immutable';
  END IF;
  IF NEW.end_date IS NULL AND NOT EXISTS (
    SELECT 1 FROM projects WHERE id = NEW.project_id AND kind = 'open_ended'
  ) THEN
    RAISE EXCEPTION 'task requires an open-ended project' USING ERRCODE = '23514', CONSTRAINT = 'ck_tasks_open_ended_project';
  END IF;
  IF NEW.parent_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM tasks WHERE id = NEW.parent_id AND end_date IS NULL
  ) THEN
    RAISE EXCEPTION 'open-ended task cannot have children' USING ERRCODE = '23514', CONSTRAINT = 'ck_rollup_parent';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER validate_task_deadline BEFORE INSERT OR UPDATE OF end_date, project_id, parent_id ON tasks
FOR EACH ROW EXECUTE FUNCTION validate_task_deadline();

CREATE FUNCTION protect_open_ended_tasks() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.kind = 'open_ended' AND NEW.kind <> OLD.kind AND EXISTS (
    SELECT 1 FROM tasks WHERE project_id = NEW.id AND end_date IS NULL
  ) THEN
    RAISE EXCEPTION 'project has open-ended tasks' USING ERRCODE = '23514', CONSTRAINT = 'ck_tasks_open_ended_project';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER protect_open_ended_tasks BEFORE UPDATE OF kind ON projects
FOR EACH ROW EXECUTE FUNCTION protect_open_ended_tasks();
