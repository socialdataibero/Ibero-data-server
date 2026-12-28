-- Codes of a column with the sample role `certainty` for the places without enough sample.
ALTER TABLE "harmonizer_mappings" ADD COLUMN "insufficientCodes" TEXT[] DEFAULT ARRAY[]::TEXT[];
