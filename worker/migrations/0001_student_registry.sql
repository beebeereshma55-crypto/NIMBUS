-- Permanent campus-wide student directory.
-- Apply with: wrangler d1 migrations apply nimbus-students --env <environment>
CREATE TABLE IF NOT EXISTS students (
  student_id TEXT PRIMARY KEY NOT NULL,
  full_name TEXT NOT NULL,
  roll_number TEXT,
  branch TEXT,
  section TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_students_name ON students(full_name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_students_roll ON students(branch, section, roll_number);
CREATE INDEX IF NOT EXISTS idx_students_branch ON students(branch, section, is_active);

CREATE TABLE IF NOT EXISTS student_import_batches (
  batch_id TEXT PRIMARY KEY NOT NULL,
  imported_by TEXT NOT NULL,
  total_rows INTEGER NOT NULL,
  inserted_rows INTEGER NOT NULL,
  updated_rows INTEGER NOT NULL,
  skipped_rows INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL
);
