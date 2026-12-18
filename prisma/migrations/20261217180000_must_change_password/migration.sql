-- Set when the account gets a password someone else wrote (account created by an admin or the sysadmin, or a reset):
-- until the person chooses their own, the API only lets them see their account and change it. Existing accounts keep false.
ALTER TABLE "users" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;
