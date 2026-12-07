-- Reject rollback while any task still lacks an end date.
ALTER TABLE tasks ALTER COLUMN end_date SET NOT NULL;
DROP TRIGGER protect_open_ended_tasks ON projects;
DROP FUNCTION protect_open_ended_tasks();
DROP TRIGGER validate_task_deadline ON tasks;
DROP FUNCTION validate_task_deadline();
ALTER TABLE tasks DROP CONSTRAINT ck_tasks_open_ended_shape;
