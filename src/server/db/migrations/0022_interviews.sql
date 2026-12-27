-- Adaptive interviews: rounds of four tappable questions that refine Memory instead of replacing it.
-- interview_key marks a Memory row written by an interview (a taste slot like sea:pos, or a constraint key),
-- so a changed answer updates only its own row and contradicting rows are resolved.
ALTER TABLE tastes ADD COLUMN IF NOT EXISTS interview_key TEXT;
ALTER TABLE tastes ADD COLUMN IF NOT EXISTS interview_keywords TEXT;
ALTER TABLE constraints ADD COLUMN IF NOT EXISTS interview_key TEXT;
ALTER TABLE tastes DROP CONSTRAINT IF EXISTS tastes_source_check;
ALTER TABLE tastes ADD CONSTRAINT tastes_source_check CHECK (source IN ('stated', 'onboarding', 'promoted', 'onboarding_quiz', 'web', 'interview'));
ALTER TABLE constraints DROP CONSTRAINT IF EXISTS constraints_source_check;
ALTER TABLE constraints ADD CONSTRAINT constraints_source_check CHECK (source IN ('typed', 'chat', 'onboarding_quiz', 'web', 'interview'));
CREATE UNIQUE INDEX IF NOT EXISTS tastes_interview_key_uq ON tastes (user_id, interview_key) WHERE interview_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS constraints_interview_key_uq ON constraints (user_id, interview_key) WHERE interview_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS interview_rounds (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  topic TEXT,
  redo BOOLEAN NOT NULL DEFAULT false,
  lang TEXT NOT NULL DEFAULT 'en',
  source TEXT NOT NULL CHECK (source IN ('fixed', 'bank', 'ai')),
  questions JSONB NOT NULL,
  guesses JSONB NOT NULL DEFAULT '[]'::jsonb,
  guess_wording JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed', 'expired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  answered_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS interview_rounds_user_idx ON interview_rounds (user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS interview_answers (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL,
  round_id TEXT,
  kind TEXT NOT NULL DEFAULT 'q' CHECK (kind IN ('q', 'g')),
  option_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  effects JSONB NOT NULL DEFAULT '[]'::jsonb,
  constraints JSONB NOT NULL DEFAULT '[]'::jsonb,
  dims JSONB NOT NULL DEFAULT '[]'::jsonb,
  topic TEXT,
  answered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, question_id)
);
