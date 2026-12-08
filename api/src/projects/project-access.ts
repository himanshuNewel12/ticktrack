import { Prisma } from '@prisma/client';

/**
 * Which projects a user may see. Non-admins see projects they manage (pmId),
 * created (createdById) or are allocated to; ADMIN sees all (no filter).
 * Single source of truth for every module that scopes data by project access.
 */
export function projectAccessWhere(user: {
  id: string;
  role: string;
}): Prisma.ProjectWhereInput | undefined {
  if (user.role === 'ADMIN') return undefined;
  return {
    OR: [
      { pmId: user.id },
      { createdById: user.id },
      { allocations: { some: { userId: user.id } } },
    ],
  };
}
