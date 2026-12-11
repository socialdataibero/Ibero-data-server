-- Optional name of a resource, apart from its filename: additive, existing rows keep NULL.
ALTER TABLE "resources" ADD COLUMN "title" TEXT;
