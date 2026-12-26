-- Memory confirmed after a web answer records a 'web' origin. It still counts in plans: a confirmed allergy is never ignored.
ALTER TABLE tastes DROP CONSTRAINT IF EXISTS tastes_source_check;
ALTER TABLE tastes ADD CONSTRAINT tastes_source_check CHECK (source IN ('stated', 'onboarding', 'promoted', 'onboarding_quiz', 'web'));
ALTER TABLE constraints DROP CONSTRAINT IF EXISTS constraints_source_check;
ALTER TABLE constraints ADD CONSTRAINT constraints_source_check CHECK (source IN ('typed', 'chat', 'onboarding_quiz', 'web'));
