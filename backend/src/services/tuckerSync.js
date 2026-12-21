import { randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import express from 'express';
import { syncDb } from '../db/prisma.js';
import { getMarkdownScripture } from './markdownScripture.js';
import { parseExplicitScripture, splitOsisSequence } from './referenceParser.js';

const managed = 'tucker-notes-published';
const sourceTag = id => 'tucker-note-' + id;
export const whereSource = (userId, id) => ({ userId, tags: { hasEvery: [managed, sourceTag(id)] } });
export const conflict = () => Object.assign(Error('ScriptKata notes changed. Start again in Notes.'), { status: 409 });

export function inspectSource(data) {
  if (!data || typeof data.id !== 'string' || !/^[a-f0-9]{32}$/.test(data.id) || typeof data.title !== 'string' || data.title.length > 160 ||
      (data.date != null && typeof data.date !== 'string') ||
      typeof data.preview !== 'string' || Buffer.byteLength(data.preview) > 256000)
    throw Object.assign(Error('Invalid source note'), { status: 400 });
  const { references, invalid: invalidScriptureTags } = getMarkdownScripture(data.title + '\n\n' + data.preview, true);
  const detectedRefs = [...new Set(references.values())];
  let invalid = null;
  if (!Array.isArray(data.refs) || data.refs.length > 100) invalid = 'At most 100 scripture references';
  else for (const ref of data.refs) {
    const osis = typeof ref === 'string' && ref.length <= 100 && parseExplicitScripture(ref);
    if (!osis) { invalid = 'Check the saved Scripture references in Organize.'; break; }
    for (const item of splitOsisSequence(osis)) references.set(item, ref);
  }
  return { references, detectedRefs, invalidScriptureTags, invalid };
}

// Ambiguous legacy tags must never let one source update or delete another.
export function assertManaged(rows, sourceId) {
  if (rows.some(row => !row.tags.includes(managed) || !row.tags.includes(sourceTag(sourceId)) ||
      row.tags.filter(t => /^tucker-note-[a-f0-9]{32}$/.test(t)).length !== 1 ||
      !row.tags.some(tag => ['personal-commentary', 'tucker-markdown'].includes(tag))) ||
      rows.filter(row => row.tags.includes('tucker-markdown')).length > 1) throw conflict();
}

// Only the authenticated approval route and reviewed legacy adoption can establish links.
export async function linkSource(tx, userId, sourceId, rows) {
  const where = { userId_sourceId: { userId, sourceId } };
  const link = await tx.tuckerNoteLink.upsert({ where, create: { userId, sourceId }, update: {} });
  assertManaged(rows, sourceId);
  if (rows.some(row => row.tuckerLinkId && row.tuckerLinkId !== link.id)) throw conflict();
  if (rows.length) await tx.note.updateMany({
    where: { ...whereSource(userId, sourceId), tuckerLinkId: null },
    data: { tuckerLinkId: link.id },
  });
  return link;
}

export async function writeSource(tx, link, rows, data, references) {
  const imported = rows.find(n => n.tags.includes('tucker-markdown'));
  if (data.id !== link.sourceId) throw conflict();
  const tags = [managed, sourceTag(data.id), 'tucker-markdown'];
  if (data.date) tags.push('tucker-date:' + data.date);
  for (const [osis, label] of references) tags.push('tucker-ref:' + osis + ':' + label);
  const fields = { title: data.title, body: data.preview, tags };
  if (imported) await tx.note.update({ where: { id: imported.id }, data: fields });
  else await tx.note.create({ data: { userId: link.userId, tuckerLinkId: link.id, ...fields } });
  await tx.tuckerNoteLink.update({ where: { id: link.id }, data: {
    revision: data.revision ?? null, path: data.path ?? null, trashed: false, version: randomUUID(),
    metadata: { tags: data.tags ?? [], date: data.date ?? '', scripture_refs: data.refs },
  } });
}

// Versions are single-use and scoped to one owner. No account identifiers cross the socket.
export async function syncSource(data) {
  if (!data || typeof data.id !== 'string' || typeof data.version !== 'string' || !/^[a-f0-9]{32}$/.test(data.id)) throw conflict();
  const trash = data.trashed === true;
  if (!trash && (!/^[a-f0-9]{64}$/.test(data.revision) || typeof data.path !== 'string' || !data.path)) throw conflict();
  const analysis = trash ? null : inspectSource(data);
  if (analysis?.invalid) throw Object.assign(Error('Invalid references'), { status: 422 });
  await syncDb.$transaction(async tx => {
    const link = await tx.tuckerNoteLink.findFirst({
      where: { sourceId: data.id, version: data.version, user: { suspended: false } },
      include: { notes: { select: { id: true, tags: true, userId: true } } },
    });
    if (!link || !link.notes.length || link.notes.some(n => n.userId !== link.userId)) throw conflict();
    assertManaged(link.notes, data.id);
    if (trash) {
      await tx.tuckerNoteLink.update({ where: { id: link.id }, data: { trashed: true, version: randomUUID() } });
    } else {
      await writeSource(tx, link, link.notes, data, analysis.references);
    }
  }, { isolationLevel: 'Serializable' });
}

export function startTuckerSync(path) {
  // Dedicated, service-owned runtime directory. Never mount this app on the public server.
  const dir = lstatSync(dirname(path));
  if (!isAbsolute(path) || !dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077))
    throw Error('Tucker sync needs a private runtime directory');
  const local = express();
  local.use(express.json({ limit: '2mb' }));
  local.get('/links', async (_req, res, next) => {
    try {
      res.json(await syncDb.tuckerNoteLink.findMany({
        where: { user: { suspended: false } },
        select: { sourceId: true, version: true, revision: true, path: true, trashed: true },
      }));
    } catch (err) { next(err); }
  });
  local.post('/sync', async (req, res, next) => {
    try { await syncSource(req.body); res.json({ ok: true }); }
    catch (err) { next(err); }
  });
  local.use((err, _req, res, _next) => res.status(err.status || 503).json({ error: 'Sync failed' }));
  const server = createServer(local);
  const unavailable = err => console.error('Tucker sync unavailable', err.code);
  server.on('error', unavailable);
  server.on('listening', () => {
    try { chmodSync(path, 0o600); }
    catch (err) { server.close(); unavailable(err); }
  });

  // A crash can leave the socket on disk. Probe before binding so a routine
  // recovery does not emit a startup error or replace a running listener.
  const prior = lstatSync(path, { throwIfNoEntry: false });
  if (!prior) return server.listen(path);
  if (!prior.isSocket()) throw Error('Unexpected file at Tucker sync path');
  const probe = createConnection(path, () => {
    probe.end();
    console.error('Tucker sync socket already active');
  });
  probe.on('error', err => {
    if (err.code !== 'ECONNREFUSED' && err.code !== 'ENOENT') return unavailable(err);
    try {
      const current = lstatSync(path, { throwIfNoEntry: false });
      if (current) {
        if (current.dev !== prior.dev || current.ino !== prior.ino || !current.isSocket()) return unavailable(err);
        unlinkSync(path);
      }
      server.listen(path);
    } catch (error) { unavailable(error); }
  });
  return server;
}
