-- The universe of the indicator (`{ variable, min }`), apart from the age the question is asked from.
ALTER TABLE "harmonizer_canonical_variables" ADD COLUMN "indicatorRule" JSONB;
