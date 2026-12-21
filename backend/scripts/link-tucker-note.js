// One reviewed existing import per invocation. Never infer a link from a title or path.
import 'dotenv/config';
import { syncDb } from '../src/db/prisma.js';
import { assertManaged, linkSource, whereSource } from '../src/services/tuckerSync.js';

const [id, sourceId, flag] = process.argv.slice(2);
try {
  if (!id || !/^[a-f0-9]{32}$/.test(sourceId) || (flag && flag !== '--apply'))
    throw Error('Usage: node scripts/link-tucker-note.js NOTE_ID SOURCE_ID [--apply]');
  await syncDb.$transaction(async tx => {
    const row = await tx.note.findUniqueOrThrow({ where: { id }, select: { userId: true } });
    const rows = await tx.note.findMany({
      where: whereSource(row.userId, sourceId), select: { id: true, tuckerLinkId: true, tags: true },
    });
    assertManaged(rows, sourceId);
    if (!rows.some(n => n.id === id) || rows.some(n => n.tuckerLinkId))
      throw Error('Not an unlinked, unambiguous Tucker import. Review manually.');
    console.log('Existing managed rows for this owner and source:', rows.length);
    if (flag === '--apply') await linkSource(tx, row.userId, sourceId, rows);
  }, { isolationLevel: 'Serializable' });
  console.log(flag === '--apply' ? 'Linked. Reconcile from Notes.' : 'Dry run. Verify the source and owner before applying.');
} finally {
  await syncDb.$disconnect();
}
