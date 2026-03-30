CREATE TABLE IF NOT EXISTS quiz_results (
  id BIGSERIAL PRIMARY KEY,
  quiz_id TEXT NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  participant_key_hash TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT 'Unknown',

  completion_type TEXT NOT NULL CHECK (completion_type IN ('part1', 'full')),
  answered_questions INTEGER NOT NULL CHECK (answered_questions IN (20, 40)),
  total_questions INTEGER NOT NULL CHECK (total_questions IN (20, 40)),

  blaming_score INTEGER NOT NULL DEFAULT 0,
  super_reasonable_score INTEGER NOT NULL DEFAULT 0,
  irrelevant_score INTEGER NOT NULL DEFAULT 0,
  placating_score INTEGER NOT NULL DEFAULT 0,
  congruent_score INTEGER NOT NULL DEFAULT 0,

  is_duplicate_window BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_quiz_results_quiz_id
  ON quiz_results (quiz_id);

CREATE INDEX IF NOT EXISTS idx_quiz_results_completion_type
  ON quiz_results (completion_type);

CREATE INDEX IF NOT EXISTS idx_quiz_results_country
  ON quiz_results (country);

CREATE INDEX IF NOT EXISTS idx_quiz_results_submitted_at
  ON quiz_results (submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_quiz_results_participant_hash
  ON quiz_results (participant_key_hash);