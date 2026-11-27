ALTER TABLE minutes_records ADD COLUMN pending_artifacts TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(pending_artifacts) AND json_type(pending_artifacts) = 'array');
