import { EventEmitter } from 'node:events';
import { bootstrapTestAdmin, createAuthAgent, getApp, loginAs } from './helpers.js';
import { trackApi, readerTimings } from '../src/middleware/readerTiming.js';
import { swordService } from '../src/services/swordService.js';

const header = 'X-Reader-Trace';
const token = 'ab'.repeat(16);
const endpoint = '/api/bible/reader-timings';

it('returns only opted-in numeric passage measurements to the originating session', async () => {
  const app = await getApp();
  const agent = createAuthAgent(app);
  const other = createAuthAgent(app);
  await bootstrapTestAdmin(agent);
  await other.get(endpoint).set(header, token).expect(401);
  await loginAs(other, 'admin', 'adminpass123');
  const verses = [{ verseNr: 36, content: '', absoluteVerseNr: 35 }, { verseNr: 37, content: 'private' }];
  const sword = vi.spyOn(swordService, 'getPassage').mockReturnValue(verses);
  try {
    const url = '/api/bible/ESV2011/passage?ref=Luke%2017';
    await agent.get(url).expect(200);
    await agent.get(url).set(header, 'bad').expect(200);
    const result = await agent.get(url).set(header, token + ':7').expect(200);
    expect(result.body.verses).toEqual(verses);
    await agent.get(endpoint).set(header, 'bad').expect(400);
    const report = await agent.get(endpoint).set(header, token).expect(200);
    expect(report.headers['cache-control']).toBe('no-store');
    expect(report.body.samples).toEqual([{
      seq: 7, receivedAt: expect.any(Number), otherApi: 0, otherPassages: 0, closedEarly: false, status: 200,
      swordMs: expect.any(Number), beforeRouteMs: expect.any(Number), totalMs: expect.any(Number),
    }]);
    expect((await other.get(endpoint).set(header, token).expect(200)).body.samples).toEqual([]);
  } finally {
    sword.mockRestore();
  }
});

it('correlates linked note lookup time without exposing reference or content', async () => {
  const agent = createAuthAgent(await getApp());
  await bootstrapTestAdmin(agent);
  await agent.post('/api/notes').send({ body: 'private', reference: 'John 3:16' });
  await agent.get('/api/notes/scripture?reference=John%203:16&details=true').set(header, token + ':8').expect(200);
  const { body } = await agent.get(endpoint).set(header, token).expect(200);
  expect(body.samples).toMatchObject([{ seq: 8, notesChecked: 1, lookupMs: expect.any(Number), status: 200 }]);
  expect(JSON.stringify(body)).not.toMatch(/John|private/);
  await agent.get('/api/personal-modules/commentary-entry?reference=John%203:16')
    .set(header, token + ':9').expect(204);
  const personal = await agent.get(endpoint).set(header, token).expect(200);
  expect(personal.body.samples[1]).toMatchObject({ seq: 9, status: 204, totalMs: expect.any(Number) });
});

it('counts concurrent requests, distinguishes disconnects and expires the recording', () => {
  vi.useFakeTimers();
  try {
    const req = { method: 'GET', path: '/bible/BSB/passage', user: {}, sessionID: 'test' };
    function begin(seq) {
      const res = Object.assign(new EventEmitter(), { locals: {} });
      trackApi({ ...req, get: () => token + ':' + seq }, res, () => res.locals.beginRead());
      return res;
    }
    const samples = () => readerTimings({ ...req, get: () => token }, { set() {}, json: data => data.samples });
    const first = begin(1);
    const second = begin(2);
    first.emit('close');
    second.emit('close');
    expect(samples()[1]).toMatchObject({ seq: 2, otherApi: 1, otherPassages: 1, closedEarly: true, status: null });
    const third = begin(3);
    third.emit('close');
    expect(samples()[2].otherApi).toBe(0);
    vi.advanceTimersByTime(360000);
    expect(samples()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});
