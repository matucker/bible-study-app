import { PrismaClient } from '@prisma/client';

// A single shared Prisma client for the process. In dev mode with
// --watch this can create duplicate clients on reload; that's fine for
// a small self-hosted app but if it ever bites you, stash this on
// globalThis the way Next.js docs recommend.
// Only the authenticated transfer route and local worker need archived rows.
export const syncDb = new PrismaClient();
function activeNotes({ args, query }) {
  args.where = { AND: [args.where ?? {}, {
    OR: [{ tuckerLinkId: null }, { tuckerLink: { trashed: false } }],
  }] };
  return query(args);
}

export const prisma = syncDb.$extends({
  query: { note: { findMany: activeNotes, findFirst: activeNotes, count: activeNotes } },
});
