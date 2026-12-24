// Numeric samples only. A client may time out before receiving any headers,
// so keep the measurements briefly for the same signed-in browser session.
const recordings = new Map();
let active = 0;
let passages = 0;

function recording(key) {
  if (!recordings.has(key)) {
    if (recordings.size >= 32) return null;
    recordings.set(key, []);
    setTimeout(() => recordings.delete(key), 6 * 60_000).unref();
  }
  return recordings.get(key);
}

// Mounted before session lookup to include authentication and database waits.
// A proxy can finish reading a response even after its own client disconnected.
export function trackApi(req, res, next) {
  const passage = req.method === 'GET' && /^\/bible\/[^/]+\/passage$/.test(req.path);
  const notes = req.method === 'GET' && [
    '/notes/scripture', '/notes', '/notes/', '/personal-modules/entries',
    '/personal-modules/commentary-entry', '/personal-modules/commentary-matches',
  ].includes(req.path);
  const header = (passage || notes) && req.get('X-Reader-Trace');
  const match = header && /^([a-f0-9]{32}):(\d{1,8})$/.exec(header);
  const start = match && performance.now();
  const sample = match && { seq: Number(match[2]), receivedAt: Date.now(), otherApi: active, otherPassages: passages };
  active++;
  if (passage) passages++;
  res.once('close', () => {
    active--;
    if (passage) passages--;
    if (sample) {
      sample.totalMs = Math.round(performance.now() - start);
      sample.closedEarly = !res.writableFinished;
      sample.status = res.headersSent ? res.statusCode : null;
    }
  });
  if (sample) {
    res.locals.beginRead = () => {
      if (!req.user || req.user.suspended) return;
      const rows = recording(req.sessionID + ':' + match[1]);
      if (!rows || rows.length >= 512) return;
      sample.beforeRouteMs = Math.round(performance.now() - start);
      rows.push(sample);
      return sample;
    };
  }
  next();
}

export function readerTimings(req, res) {
  res.set('Cache-Control', 'no-store');
  const token = req.get('X-Reader-Trace');
  if (!/^[a-f0-9]{32}$/.test(token)) return res.sendStatus(400);
  const rows = recordings.get(req.sessionID + ':' + token);
  return res.json({ samples: rows || [], atCapacity: rows?.length === 512 });
}
