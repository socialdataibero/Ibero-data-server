-- Optimistic concurrency for collaborative editing: additive, defaults keep existing rows valid.
ALTER TABLE "datasets" ADD COLUMN "editVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "analyses" ADD COLUMN "editVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "harmonizer_datasets" ADD COLUMN "editVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "harmonizer_canonical_variables" ADD COLUMN "editVersion" INTEGER NOT NULL DEFAULT 0;
