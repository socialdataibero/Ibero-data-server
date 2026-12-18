import type { Prisma } from '@prisma/client';

/**
 * The id of the account with that email, whatever its case: `Ana@…` and `ana@…` are the same person. The exact
 * spelling wins if both exist (accounts from before this rule).
 */
export async function findAccountId(db: Prisma.TransactionClient, email: string): Promise<string | null> {
  const similar = await db.user.findMany({
    where: { email: { equals: email, mode: 'insensitive' } },
    select: { id: true, email: true },
  });
  // The database compares with ILIKE, where `_` in an email matches any character.
  const same = similar.filter((user) => user.email.toLowerCase() === email.toLowerCase());
  return (same.find((user) => user.email === email) ?? same[0])?.id ?? null;
}
