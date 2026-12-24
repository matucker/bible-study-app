import { uniquePublishedNotes } from '../services/referenceOverlap.mjs';
import { Router } from 'express';
import { prisma } from '../db/prisma.js';
import { requireLogin } from '../middleware/auth.js';
import { findScriptureNotes } from '../services/scriptureNoteService.js';
import { withScriptureWarnings } from '../services/markdownScripture.js';

export const notesRouter = Router();

// Require login here and scope all private data to req.user.id.
notesRouter.use(requireLogin);

notesRouter.get('/scripture', async (req, res, next) => {
  try {
    const { reference, details } = req.query;
    // The indicator lookup is bounded to one chapter and the popup to one verse.
    if (typeof reference !== 'string' || !reference.trim() || reference.length > 500 ||
        (details !== 'true' && !/^[\p{L}\d .]+ \d+(?::\d+)?$/u.test(reference))) {
      return res.status(400).json({ error: 'A chapter or verse reference is required' });
    }
    res.set('Cache-Control', 'private, no-store');
    const timing = res.locals.beginRead?.();
    const start = timing && performance.now();
    const notes = await findScriptureNotes(req.user.id, reference, details === 'true' || reference.includes(':'), timing);
    if (timing) timing.lookupMs = Math.round(performance.now() - start);
    res.json(notes);
  } catch (err) {
    next(err);
  }
});

// GET /api/notes?reference=John.3.16       -> notes anchored to that passage
// GET /api/notes?q=grace                   -> search title/body across ALL notes
// GET /api/notes?freestanding=true         -> only notes with no reference (excludes commentary notes)
// GET /api/notes                           -> everything, most recent first
notesRouter.get('/', async (req, res, next) => {
  try {
    const timing = res.locals.beginRead?.();
    const { reference, prefix, q, freestanding } = req.query;
    const where = { userId: req.user.id };
    if (freestanding === 'true') where.reference = null;
    else if (reference) where.reference = reference;
    else if (prefix) where.reference = { startsWith: prefix };
    if (q) {
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { body: { contains: q, mode: 'insensitive' } },
        { quote: { contains: q, mode: 'insensitive' } },
      ];
    }
    const start = timing && performance.now();
    const notes = await prisma.note.findMany({ where, orderBy: { updatedAt: 'desc' } });
    if (timing) timing.lookupMs = Math.round(performance.now() - start);
    res.json(uniquePublishedNotes(notes));
  } catch (err) {
    next(err);
  }
});

// A note can be anchored (reference + module) or freestanding (neither).
// body is required unless tags includes a highlight type (highlight-only records have no body).
notesRouter.post('/', async (req, res, next) => {
  try {
    const { title, reference, module, quote, body, tags = [], fromAssistant = false } = req.body;
    if (!Array.isArray(tags) || tags.includes('tucker-notes-published')) return res.status(400).json({ error: 'Reserved import tag' });
    const isHighlight = tags.includes('book-highlight') || tags.includes('pdf-highlight');
    if (!isHighlight && !body) return res.status(400).json({ error: 'body is required' });
    res.status(201).json(
      withScriptureWarnings(await prisma.note.create({
        data: {
          userId: req.user.id,
          title: title || null,
          reference: reference || null,
          module: module || null,
          quote: quote || null,
          body: body ?? '',
          tags,
          fromAssistant,
        },
      }))
    );
  } catch (err) {
    next(err);
  }
});

// --- Highlights (registered before /:id below so "highlights" isn't
// swallowed as a note id) ---
notesRouter.get('/highlights', async (req, res, next) => {
  try {
    const where = { userId: req.user.id };
    if (req.query.reference) where.reference = req.query.reference;
    else if (req.query.prefix) where.reference = { startsWith: req.query.prefix };
    res.json(await prisma.highlight.findMany({ where }));
  } catch (err) {
    next(err);
  }
});

notesRouter.patch('/highlights/:id', async (req, res, next) => {
  try {
    const { color } = req.body;
    if (!['yellow', 'blue', 'green', 'pink', 'purple'].includes(color)) {
      return res.status(400).json({ error: 'Invalid highlight color' });
    }
    const { count } = await prisma.highlight.updateMany({
      where: { id: req.params.id, userId: req.user.id },
      data: { color },
    });
    if (!count) return res.status(404).json({ error: 'Not found' });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

notesRouter.delete('/highlights/:id', async (req, res, next) => {
  try {
    const existing = await prisma.highlight.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.userId !== req.user.id) return res.status(404).json({ error: 'Not found' });
    await prisma.highlight.delete({ where: { id: req.params.id } });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

notesRouter.post('/highlights', async (req, res, next) => {
  try {
    const { reference, module, color = 'yellow' } = req.body;
    res.status(201).json(await prisma.highlight.create({ data: { userId: req.user.id, reference, module, color } }));
  } catch (err) {
    next(err);
  }
});

// --- Bookmarks ---
notesRouter.get('/bookmarks', async (req, res, next) => {
  try {
    const where = { userId: req.user.id };
    if (req.query.reference) where.reference = req.query.reference;
    if (req.query.module) where.module = req.query.module;
    res.json(await prisma.bookmark.findMany({ where, orderBy: { createdAt: 'asc' } }));
  } catch (err) {
    next(err);
  }
});

notesRouter.post('/bookmarks', async (req, res, next) => {
  try {
    const { reference, module, label } = req.body;
    res.status(201).json(await prisma.bookmark.create({ data: { userId: req.user.id, reference, module, label } }));
  } catch (err) {
    next(err);
  }
});

notesRouter.put('/bookmarks/:id', async (req, res, next) => {
  try {
    const existing = await prisma.bookmark.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.userId !== req.user.id) return res.status(404).json({ error: 'Not found' });
    const { label } = req.body;
    res.json(await prisma.bookmark.update({ where: { id: req.params.id }, data: { label } }));
  } catch (err) {
    next(err);
  }
});

notesRouter.delete('/bookmarks/:id', async (req, res, next) => {
  try {
    const existing = await prisma.bookmark.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.userId !== req.user.id) return res.status(404).json({ error: 'Not found' });
    await prisma.bookmark.delete({ where: { id: req.params.id } });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// --- Single note (GET/PUT/DELETE by id) — must come after the static
// /highlights and /bookmarks routes above, or ":id" would swallow them.
//
// IMPORTANT: ownership is checked here, not just filtered in the list
// queries above. Without this, a logged-in user could view, edit, or
// delete another user's note just by guessing or enumerating an id —
// filtering the list endpoints alone does nothing to protect direct
// access by id. 404 (not 403) on a mismatch deliberately, so a user
// probing ids can't even learn that a given id belongs to someone else
// — it looks identical to the id simply not existing. ---

async function loadOwnedNote(req) {
  const note = await prisma.note.findFirst({ where: { id: req.params.id } });
  if (!note || note.userId !== req.user.id) return null;
  return note;
}

notesRouter.get('/:id', async (req, res, next) => {
  try {
    const note = await loadOwnedNote(req);
    if (!note) return res.status(404).json({ error: 'not found' });
    res.json(note);
  } catch (err) {
    next(err);
  }
});

notesRouter.put('/:id', async (req, res, next) => {
  try {
    const existing = await loadOwnedNote(req);
    if (!existing) return res.status(404).json({ error: 'not found' });
    if (existing.tags.includes('tucker-notes-published')) return res.status(409).json({ error: 'Update or remove this note through Tucker Network Notes.' });
    const { title, body, tags, reference, module, quote } = req.body;
    const data = {};
    if (title !== undefined) data.title = title;
    if (body !== undefined) data.body = body;
    if (tags !== undefined) {
      if (!Array.isArray(tags) || tags.includes('tucker-notes-published')) return res.status(400).json({ error: 'Invalid or reserved tags' });
      data.tags = tags;
    }
    if (reference !== undefined) data.reference = reference;
    if (module !== undefined) data.module = module;
    if (quote !== undefined) data.quote = quote;
    res.json(withScriptureWarnings(await prisma.note.update({ where: { id: req.params.id }, data })));
  } catch (err) {
    next(err);
  }
});

notesRouter.delete('/:id', async (req, res, next) => {
  try {
    const existing = await loadOwnedNote(req);
    if (!existing) return res.status(404).json({ error: 'not found' });
    if (existing.tags.includes('tucker-notes-published')) return res.status(409).json({ error: 'Update or remove this note through Tucker Network Notes.' });
    await prisma.note.delete({ where: { id: req.params.id } });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
