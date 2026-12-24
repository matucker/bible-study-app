import { syncSource } from '../src/services/tuckerSync.js';
import { prisma, syncDb } from '../src/db/prisma.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { bootstrapTestAdmin, createTestUser, loginAs, createAuthAgent, getApp } from './helpers.js';

function postTransfer(agent, path) {
  return agent.post('/api/notes-publication/' + path)
    .set('Host', 'staging.test')
    .set('Origin', 'http://staging.test')
    .set('X-Notes-Publish', '1');
}

async function publish(agent) {
  const { body } = await postTransfer(agent, 'preview').send({ ticket: 'b'.repeat(64) }).expect(200);
  await postTransfer(agent, 'apply').send({ approval: body.approval, action: 'publish' }).expect(200);
  return body;
}

describe('Scripture-tagged publishing', () => {
  let app;
  beforeAll(async () => { app = await getApp(); });

  it('syncs only approved links, hides trash, restores and rejects queued work after unlink', async () => {
    const agent = createAuthAgent(app);
    const admin = await bootstrapTestAdmin(agent);
    await createTestUser(agent, { username: 'other' });
    const other = createAuthAgent(app);
    await loginAs(other, 'other', 'userpass123');
    const source = { id: 'e'.repeat(32), title: 'Linked', preview: '1 Peter 2:9',
      refs: ['Luke 6'], revision: '1'.repeat(64), path: 'Study.md' };
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
      ok: true, json: async () => structuredClone(source),
    }));
    const current = () => syncDb.tuckerNoteLink.findFirstOrThrow({ where: { userId: admin.id } });
    const list = async who => (await who.get('/api/notes').expect(200)).body;
    const counts = async chapter => (await agent.get('/api/notes/scripture')
      .query({ reference: chapter }).expect(200)).body;
    try {
      await expect(syncSource({ ...source, version: 'unknown' })).rejects.toMatchObject({ status: 409 });
      await agent.post('/api/notes').send({ title: 'Native', body: 'Untouched' }).expect(201);
      await publish(agent);
      await publish(other);
      const original = (await list(agent)).find(n => n.title === 'Linked');
      const update = { ...source, version: (await current()).version, revision: '2'.repeat(64),
        title: 'Moved', path: 'Folder/Moved.md', preview: '# Heading\n**John 3:16**',
        tags: ['study'], date: '2026-12-20' };
      await syncSource(update);
      await expect(syncSource(update)).rejects.toMatchObject({ status: 409 });
      expect(await current()).toMatchObject({ path: update.path, metadata: { tags: ['study'], date: update.date } });
      expect((await list(other))[0].body).toBe(source.preview);
      expect(await counts('1 Peter 2')).toEqual({});
      expect(await counts('John 3')).toEqual({ 16: 1 });
      expect(Object.keys(await counts('Luke 6'))).toHaveLength(49);

      await syncSource({ id: source.id, version: (await current()).version, trashed: true });
      expect((await list(agent)).map(n => n.title)).toEqual(['Native']);
      expect(await counts('John 3')).toEqual({});
      expect((await agent.get('/api/notes/scripture')
        .query({ reference: 'John 3:16', details: '1' }).expect(200)).body).toEqual([]);
      expect((await agent.get('/api/search?q=Moved').expect(200)).body.notes).toEqual([]);
      expect((await agent.get('/api/auth/me/export').expect(200)).body.notes).toHaveLength(1);
      expect(await syncDb.note.count({ where: { id: original.id } })).toBe(1);

      const links = async who => (await postTransfer(who, 'links').send({}).expect(200)).body;
      const [archived] = await links(agent);
      expect(archived).toMatchObject({ path: update.path, trashed: true });
      expect(await links(other)).toHaveLength(1);
      await postTransfer(other, 'unlink').send(archived).expect(409);
      await syncSource({ ...update, version: (await current()).version });
      await postTransfer(agent, 'unlink').send(archived).expect(409);
      expect((await list(agent)).find(n => n.id === original.id)).toMatchObject({ body: update.preview });
      expect(await counts('John 3')).toEqual({ 16: 1 });
      const queued = { ...update, version: (await current()).version };
      const { body } = await postTransfer(agent, 'preview').send({ ticket: 'b'.repeat(64) }).expect(200);
      await postTransfer(agent, 'apply').send({ approval: body.approval, action: 'unpublish' }).expect(200);
      await expect(syncSource(queued)).rejects.toMatchObject({ status: 409 });
      expect((await list(agent)).map(n => n.title)).toEqual(['Native']);
      expect(await list(other)).toHaveLength(1);
      await syncSource({ id: source.id, version: (await links(other))[0].version, trashed: true });
      const [ownLink] = await links(other);
      await postTransfer(other, 'unlink').send(ownLink).expect(200);
      expect(await links(other)).toEqual([]);
      expect(await syncDb.note.count()).toBe(1);
    } finally {
      fetch.mockRestore();
    }
  });

  it('rejects a changed source at approval and preserves ambiguous legacy imports on removal', async () => {
    const agent = createAuthAgent(app);
    const admin = await bootstrapTestAdmin(agent);
    const source = { id: 'a'.repeat(32), title: 'Original', preview: 'Luke 6', refs: [],
      path: 'Study.md', revision: 'a'.repeat(64) };
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => ({
      ok: !url.endsWith('/publication-check'), json: async () => source,
    }));
    const preview = async () => (await postTransfer(agent, 'preview')
      .send({ ticket: 'b'.repeat(64) }).expect(200)).body.approval;
    try {
      const approval = await preview();
      await postTransfer(agent, 'apply').send({ approval, action: 'publish' }).expect(409);
      expect(await syncDb.tuckerNoteLink.count()).toBe(0);
      const tags = ['personal-commentary', 'tucker-notes-published', 'tucker-note-' + source.id,
        'tucker-note-' + 'f'.repeat(32)];
      const legacy = await syncDb.note.create({ data: { userId: admin.id, body: 'Legacy', tags } });
      const removal = await preview();
      await postTransfer(agent, 'apply').send({ approval: removal, action: 'unpublish' }).expect(409);
      expect(await syncDb.note.findUnique({ where: { id: legacy.id } })).toEqual(legacy);
    } finally {
      fetch.mockRestore();
    }
  });

  it('separates detected verses from saved chapters on a Tucker note update', async () => {
    const agent = createAuthAgent(app);
    await bootstrapTestAdmin(agent);
    // Citation sequence from the 12-20-26 report, without personal prose or attachment paths.
    const source = {
      id: 'd'.repeat(32), title: 'Study', refs: ['1 Peter 2', 'Acts 1:1'],
      preview: [
        '12-20-26', '', '# Study', '1 Peter 2:9', 'Deuteronomy 4:9-10',
        '## A', 'Judges 2', 'Deut 6:7-9', 'Deut 6:10', '## B', 'Amos 6:6', 'Luke 6',
        '## C', 'Deut 13:6-11', 'Deut 12:30', '## D', 'Deut 7:1', '', '2 Cor 6:14-18',
      ].join('\n'),
    };
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
      ok: true, json: async () => structuredClone(source),
    }));
    const lookup = async (reference, details = false) =>
      (await agent.get('/api/notes/scripture').query({ reference, details }).expect(200)).body;
    const verses = async (chapter) => Object.keys(await lookup(chapter)).map(Number);
    try {
      const original = await publish(agent);
      expect(original.detectedRefs).toContain('1 Peter 2:9');
      expect(original.detectedRefs).not.toContain('1 Peter 2');
      expect(original.manualRefs).toEqual(source.refs);
      expect(await verses('1 Peter 2')).toHaveLength(25);
      const [first] = await lookup('1 Peter 2:1', true);

      // Simulate the reviewed metadata correction. Keep an unrelated manual verse.
      source.refs = ['Acts 1:1'];
      await publish(agent);
      expect(await verses('1 Peter 2')).toEqual([9]);
      expect(await lookup('1 Peter 2:1', true)).toEqual([]);
      const [note] = await lookup('1 Peter 2:9', true);
      expect(note.id).toBe(first.id);
      expect(note.tags).toContain('tucker-ref:1Pet.2.9:1 Peter 2:9');
      expect(note.scriptureAssociations).toEqual(expect.arrayContaining(['Deut 6:7-9', 'Deut 6:10']));
      expect(await verses('Deuteronomy 4')).toEqual([9, 10]);
      expect(await verses('Judges 2')).toHaveLength(23);
      expect(await verses('Luke 6')).toHaveLength(49);
      expect(await verses('2 Corinthians 6')).toEqual([14, 15, 16, 17, 18]);
      expect(await lookup('2 Corinthians 6:13', true)).toEqual([]);
      expect(await lookup('2 Corinthians 6:18', true)).toHaveLength(1);

      source.preview = '1 Peter 2:3; 1 Peter 2:4; 1 Peter 2:16';
      const updated = await publish(agent);
      expect(updated.detectedRefs).toEqual(['1 Peter 2:3', '1 Peter 2:4', '1 Peter 2:16']);
      expect(await verses('1 Peter 2')).toEqual([3, 4, 16]);
      expect(await verses('Luke 6')).toEqual([]);
      expect(await verses('Acts 1')).toEqual([1]);
    } finally {
      fetch.mockRestore();
    }
  });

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
    const post = (path) => postTransfer(agent, path);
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
