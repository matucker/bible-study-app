import { beforeAll, describe, expect, it, vi } from 'vitest';
import { bootstrapTestAdmin, createAuthAgent, getApp } from './helpers.js';

describe('Scripture-tagged publishing', () => {
  let app;
  beforeAll(async () => { app = await getApp(); });

  it('groups overlapping rows, preserves protections and removes obsolete associations on republish', async () => {
    const agent = createAuthAgent(app);
    await bootstrapTestAdmin(agent);
    const source = {
      id: 'a'.repeat(32),
      title: 'Published fixture',
      preview: '[[John 3:16-4:3]]',
      body: '<p>Published fixture body</p>',
      refs: ['John 3:16-4:3', 'John 3:17', 'Romans 5:8'],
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
      expect((await approve('publish')).body.published).toBe(3);
      const matches = (await notes('John 3:17')).body;
      expect(matches).toHaveLength(1);
      expect(matches[0].scriptureAssociations).toEqual(expect.arrayContaining(source.refs));
      const counts = await agent.get('/api/notes/scripture').query({ reference: 'John 3' }).expect(200);
      expect(counts.body['17']).toBe(1);
      await agent.put('/api/notes/' + matches[0].id).send({ body: 'change' }).expect(409);
      await agent.delete('/api/notes/' + matches[0].id).expect(409);

      source.refs = ['Romans 5:8'];
      expect((await approve('publish')).body).toEqual({ published: 1, removed: 2 });
      expect((await notes('John 3:17')).body).toEqual([]);
      expect((await notes('Romans 5:8')).body).toHaveLength(1);
      expect((await approve('unpublish')).body).toEqual({ removed: 1, published: 0 });
      expect((await notes('Romans 5:8')).body).toEqual([]);
    } finally {
      fetch.mockRestore();
    }
  });
});
