-- Memory added from a web-influenced chat turn keeps a 'web' origin so planners and system prompts can exclude its text.
ALTER TABLE tastes DROP CONSTRAINT IF EXISTS tastes_source_check;
ALTER TABLE tastes ADD CONSTRAINT tastes_source_check CHECK (source IN ('stated', 'onboarding', 'promoted', 'onboarding_quiz', 'web'));
ALTER TABLE constraints DROP CONSTRAINT IF EXISTS constraints_source_check;
ALTER TABLE constraints ADD CONSTRAINT constraints_source_check CHECK (source IN ('typed', 'chat', 'onboarding_quiz', 'web'));
