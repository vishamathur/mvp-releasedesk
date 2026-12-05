-- Public Release Desk summary (stages and counts only). One row, id = 1.
-- summary_json is the validated desk-summary.v1 object built by the worker from allowlisted fields.
-- generated_at (Unix seconds, UTC) only moves forward: an older or replayed payload cannot replace a newer one.
CREATE TABLE IF NOT EXISTS desk_summary (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  summary_json TEXT NOT NULL,
  generated_at INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
