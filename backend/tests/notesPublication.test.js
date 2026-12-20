import { prisma } from '../src/db/prisma.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { bootstrapTestAdmin, createTestUser, loginAs, createAuthAgent, getApp } from './helpers.js';

describe('Scripture-tagged publishing', () => {
  let app;
  beforeAll(async () => { app = await getApp(); });

  it('stores a single private Markdown note, updates associations and supports general notes', async () => {
    const agent = createAuthAgent(app);
    const admin = await bootstrapTestAdmin(agent);
    const source = {
      id: 'a'.repeat(32),
      title: 'Published fixture',
      preview: '# Study\n\n[[John 3:16-4:3]] and Jn 3:17; Romans 5:8; Psalm 23; Rom 5:8\n\n`Mark 4:1`',
      date: '2026-12-20',
      body: '<p>Published fixture body</p>',
      refs: ['Acts 1:1'],
    };
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
      ok: true, json: async () => source,
    }));
    const post = (path) => agent.post('/api/notes-publication/' + path)
      .set('Host', 'staging.test')
      .set('Origin', 'http://staging.test')
      .set('X-Notes-Publish', '1');
    async function approve(action) {
      const preview = await post('preview').send({ ticket: 'b'.repeat(64) }).expect(200);
      expect(preview.body.invalid).toBeNull();
      return post('apply').send({ approval: preview.body.approval, action }).expect(200);
    }
    const notes = (reference) => agent.get('/api/notes/scripture')
      .query({ reference, details: 'true' }).expect(200);
    try {
      expect((await approve('publish')).body.published).toBe(1);
      const matches = (await notes('John 3:17')).body;
      expect(matches).toHaveLength(1);
      expect(matches[0].scriptureAssociations).toEqual(expect.arrayContaining(source.refs));
      expect(matches[0].body).toBe(source.preview);
      expect(matches[0].tags).toContain('tucker-date:2026-12-20');
      expect((await notes('Psalm 23:5')).body[0].id).toBe(matches[0].id);
      expect((await notes('Mark 4:1')).body).toEqual([]);
      expect((await notes('Romans 5:8')).body[0].id).toBe(matches[0].id);
      const counts = await agent.get('/api/notes/scripture').query({ reference: 'John 3' }).expect(200);
      expect(counts.body['17']).toBe(1);
      await agent.put('/api/notes/' + matches[0].id).send({ body: 'change' }).expect(409);
      await agent.delete('/api/notes/' + matches[0].id).expect(409);

      source.preview = 'Topical note';
      source.refs = [];
      expect((await approve('publish')).body).toEqual({ published: 1, removed: 0 });
      expect((await notes('John 3:17')).body).toEqual([]);
      expect((await notes('Romans 5:8')).body).toEqual([]);
      const list = (await agent.get('/api/notes?freestanding=true').expect(200)).body;
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id: matches[0].id, body: source.preview });
      await createTestUser(agent, { username: 'reader' });
      const other = createAuthAgent(app);
      await loginAs(other, 'reader', 'userpass123');
      expect((await other.get('/api/notes').expect(200)).body).toEqual([]);

      // A pre-existing multi-row import is retained, including the original HTML.
      source.id = 'c'.repeat(32);
      const tags = ['personal-commentary', 'tucker-notes-published', 'tucker-note-' + source.id];
      for (const reference of ['Acts 9:1', 'Acts 9:2']) {
        await prisma.note.create({ data: { userId: admin.id, reference, tags, body: '<p>Legacy</p>' } });
      }
      const search = await agent.get('/api/search').query({ q: 'Legacy' }).expect(200);
      expect(search.body.notes).toHaveLength(1);
      const stale = await post('preview').send({ ticket: 'b'.repeat(64) }).expect(200);
      await approve('publish');
      await post('apply').send({ approval: stale.body.approval, action: 'unpublish' }).expect(409);
      await approve('publish');
      for (const verse of ['Acts 9:1', 'Acts 9:2']) {
        const results = (await notes(verse)).body;
        expect(results).toHaveLength(1);
        expect(results[0].body).toBe(source.preview);
        expect((await other.get('/api/notes/scripture').query({ reference: verse }).expect(200)).body).toEqual([]);
      }
      expect(await prisma.note.count({ where: { body: '<p>Legacy</p>' } })).toBe(2);
      source.id = 'a'.repeat(32);
      expect((await approve('unpublish')).body).toEqual({ removed: 1, published: 0 });
      const remaining = (await agent.get('/api/notes').expect(200)).body;
      expect(remaining).toHaveLength(1);
      expect(remaining[0].id).not.toBe(matches[0].id);
      expect(remaining[0].body).toBe(source.preview);
    } finally {
      fetch.mockRestore();
    }
  });
});
