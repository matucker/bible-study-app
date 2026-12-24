import { prisma } from '../db/prisma.js';
import { toOsis, splitOsisSequence, osisVerseOrder } from './referenceParser.js';
import { getMarkdownScripture } from './markdownScripture.js';
import { publishedNoteSource } from './referenceOverlap.mjs';

function toBounds(item) {
  const [start, end = start] = item.split('-');
  return [osisVerseOrder(start), osisVerseOrder(end)];
}

// Cache associations only, never bodies, titles, quotes or complete results.
// PostgreSQL xmin changes on writes including imports that preserve updatedAt.
const parsed = new Map();

function associations(note) {
  const source = publishedNoteSource(note);
  const references = source ? new Map() : getMarkdownScripture(note.body).references;
  if (source) for (const tag of note.tags) {
    if (!tag.startsWith('tucker-ref:')) continue;
    const separator = tag.indexOf(':', 11);
    references.set(tag.slice(11, separator), tag.slice(separator + 1));
  }
  const stored = [];
  if (note.reference && !/^(book|book-highlight|pdf-highlight):/i.test(note.reference)) {
    const osis = toOsis(note.reference);
    if (osis) for (const item of splitOsisSequence(osis)) stored.push([item, note.reference]);
  }
  if (!source) for (const [item, label] of stored) references.set(item, label);
  return { source, primary: note.tags.includes('tucker-markdown'), references, stored,
    bounds: source ? null : [...references.keys()].map(toBounds) };
}

async function noteGroups(db, userId, timing) {
  // Raw SQL must mirror Prisma's activeNotes filter even on cache hits.
  const rows = await db.$queryRaw`
    SELECT n.id, n.xmin::text AS revision FROM "Note" n
    LEFT JOIN "TuckerNoteLink" link ON link.id = n."tuckerLinkId"
    WHERE n."userId" = ${userId} AND (n."tuckerLinkId" IS NULL OR link.trashed = false)
    ORDER BY n."updatedAt" DESC, n.id ASC`;
  const missing = [];
  for (const row of rows) {
    const hit = parsed.get(row.id);
    if (hit?.userId === userId && hit.revision === row.revision) row.data = hit.data;
    else missing.push(row);
  }
  if (timing) Object.assign(timing, { notesChecked: rows.length, cacheMisses: missing.length });
  for (let i = 0; i < missing.length; i += 64) {
    const batch = missing.slice(i, i + 64);
    // Only bodies with possible Markdown tags need to reach the parser.
    const ids = batch.map(row => row.id);
    const notes = await db.$queryRaw`
      SELECT id, reference, COALESCE(tags, '{}'::text[]) AS tags,
        CASE WHEN strpos(body, '[[') > 0 THEN body ELSE '' END AS body
      FROM "Note" WHERE "userId" = ${userId} AND id = ANY(${ids}::text[])
      AND (reference IS NOT NULL OR 'tucker-markdown' = ANY(tags) OR strpos(body, '[[') > 0)`;
    const byId = new Map(notes.map(note => [note.id, associations(note)]));
    for (const row of batch) {
      row.data = byId.get(row.id);
      const data = row.data;
      // Large association lists remain valid for this lookup without occupying the cache.
      if (data && (data.references.size + data.stored.length > 64 ||
        [...data.references, ...data.stored].reduce((n, [item, label]) => n + item.length + label.length, 0) > 2048)) continue;
      if (parsed.size >= 4096) parsed.delete(parsed.keys().next().value);
      parsed.set(row.id, { userId, revision: row.revision, data });
    }
  }

  const groups = new Map();
  for (const { id, data } of rows) {
    if (!data) continue;
    if (!data.source) {
      if (data.bounds.length) groups.set(id, { id, data });
      continue;
    }
    const key = data.source;
    if (!groups.has(key)) groups.set(key, { id, data, stored: new Map(), labels: new Set() });
    const group = groups.get(key);
    if (data.primary) Object.assign(group, { id, data });
    if (data.stored.length && !group.labels.has(data.stored[0][1])) {
      group.labels.add(data.stored[0][1]);
      for (const [item, label] of data.stored) group.stored.set(item, label);
    }
  }
  return groups;
}

export async function findScriptureNotes(userId, reference, includeBody = false, timing) {
  const passage = toOsis(reference);
  if (!passage) return includeBody ? [] : {};
  const queryBounds = splitOsisSequence(passage).map(toBounds);
  const [[first, last]] = queryBounds;
  if (!includeBody && (queryBounds.length !== 1 || Math.floor(first / 1000) !== Math.floor(last / 1000))) return {};

  // Keep version checks, association reads and matching detail rows on one snapshot.
  return prisma.$transaction(async db => {
    const groups = await noteGroups(db, userId, timing);
    const matches = [];
    const counts = {};
    for (const { id, data, stored } of groups.values()) {
      const references = stored ? new Map([...data.references, ...stored]) : data.references;
      const noteBounds = data.bounds ?? [...references.keys()].map(toBounds);
      if (includeBody) {
        if (noteBounds.some(([from, to]) => queryBounds.some(([start, end]) => from <= end && start <= to))) {
          matches.push({ id, scriptureAssociations: [...new Set(references.values())] });
        }
        continue;
      }
      const verses = new Set();
      for (const [from, to] of noteBounds) {
        for (let verse = Math.max(first, from); verse <= Math.min(last, to); verse += 1) verses.add(verse % 1000);
      }
      for (const verse of verses) counts[verse] = (counts[verse] ?? 0) + 1;
    }
    if (!includeBody) return counts;
    if (!matches.length) return [];
    const notes = await db.note.findMany({
      where: { userId, id: { in: matches.map(match => match.id) } },
      select: { id: true, reference: true, title: true, body: true, quote: true, tags: true },
    });
    const byId = new Map(notes.map(note => [note.id, note]));
    return matches.map(({ id, scriptureAssociations }) => {
      const note = byId.get(id);
      const invalidScriptureTags = publishedNoteSource(note) ? [] : getMarkdownScripture(note.body).invalid;
      return { ...note, scriptureAssociations, invalidScriptureTags };
    });
  }, { isolationLevel: 'RepeatableRead', timeout: 15000 });
}
