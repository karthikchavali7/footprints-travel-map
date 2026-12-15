// Footprints share links.
//   POST   /api/share               body: base64 of a gzipped snapshot (text/plain) -> { id, deleteKey }
//   GET    /api/share?id=ID         -> the base64 snapshot
//   DELETE /api/share?id=ID&key=KEY -> deletes the snapshot (only with the key returned at creation)
import { put, list, del } from '@vercel/blob';
import crypto from 'node:crypto';

const MAX_BYTES = 4 * 1024 * 1024;
const ID_RE = /^[A-Za-z0-9_-]{12}$/;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Storage housekeeping: when shares use more than HIGH of the store's limit, delete the oldest
// shares until usage is back under LOW. The limit defaults to 1 GB (Vercel Hobby); override it
// with the SHARE_STORAGE_LIMIT_MB environment variable.
const LIMIT_BYTES = (Number(process.env.SHARE_STORAGE_LIMIT_MB) || 1024) * 1024 * 1024;
const HIGH = 0.9;
const LOW = 0.6;

async function allShareBlobs(blob) {
  const out = [];
  let cursor;
  do {
    const r = await blob.list({ prefix: 'shares/', cursor, limit: 1000 });
    out.push(...r.blobs);
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return out;
}

/** Deletes the oldest shares if storage is nearly full. `force` cleans up regardless (used after a failed upload). */
export async function freeUpIfNeeded(blob, incomingBytes = 0, force = false, limit = LIMIT_BYTES) {
  const blobs = await allShareBlobs(blob);
  const total = blobs.reduce((a, b) => a + (b.size || 0), 0);
  if (!force && total + incomingBytes < limit * HIGH) return { total, freed: 0, deletedShares: 0 };

  const byId = new Map();
  for (const b of blobs) {
    const m = /^shares\/([A-Za-z0-9_-]{12})\./.exec(b.pathname);
    if (!m) continue;
    const e = byId.get(m[1]) || { urls: [], size: 0, at: Infinity };
    e.urls.push(b.url);
    e.size += b.size || 0;
    e.at = Math.min(e.at, new Date(b.uploadedAt).getTime());
    byId.set(m[1], e);
  }
  const oldestFirst = [...byId.values()].sort((a, b) => a.at - b.at);
  const target = limit * LOW - incomingBytes;
  const urls = [];
  let freed = 0, deletedShares = 0;
  for (const e of oldestFirst) {
    if (total - freed <= target) break;
    urls.push(...e.urls);
    freed += e.size;
    deletedShares++;
  }
  for (let i = 0; i < urls.length; i += 100) await blob.del(urls.slice(i, i + 100));
  if (deletedShares) console.log(`Storage cleanup: deleted ${deletedShares} oldest shares, freed ${freed} bytes (was ${total}).`);
  return { total, freed, deletedShares };
}

async function findBlob(pathname) {
  const { blobs } = await list({ prefix: pathname, limit: 1 });
  return blobs.find((b) => b.pathname === pathname) || null;
}

export default async function handler(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? req.body.trim() : '';
      if (!body || body.length > MAX_BYTES || !/^[A-Za-z0-9+/=]+$/.test(body)) {
        return res.status(400).json({ error: 'Invalid or too large snapshot.' });
      }
      const raw = Buffer.from(body, 'base64');
      if (raw[0] !== 0x1f || raw[1] !== 0x8b) return res.status(400).json({ error: 'Snapshot must be gzip data.' });

      const id = crypto.randomBytes(9).toString('base64url');
      const deleteKey = crypto.randomBytes(18).toString('base64url');
      const blob = { list, del };
      const save = async () => {
        await put(`shares/${id}.txt`, body, { access: 'public', addRandomSuffix: false, contentType: 'text/plain' });
        await put(`shares/${id}.meta.json`, JSON.stringify({ keyHash: sha(deleteKey), createdAt: Date.now() }), {
          access: 'public', addRandomSuffix: false, contentType: 'application/json',
        });
      };
      try {
        await freeUpIfNeeded(blob, body.length);
      } catch (e) {
        console.error('Cleanup check failed', e); // never block a share because the check failed
      }
      try {
        await save();
      } catch (e) {
        // Storage full or paused: clear old shares and try once more.
        console.error('Upload failed, cleaning up and retrying', e);
        await freeUpIfNeeded(blob, body.length, true);
        await save();
      }
      return res.status(201).json({ id, deleteKey });
    }

    const id = String(req.query.id || '');
    if (!ID_RE.test(id)) return res.status(400).json({ error: 'Bad id.' });

    if (req.method === 'GET') {
      const blob = await findBlob(`shares/${id}.txt`);
      if (!blob) return res.status(404).json({ error: 'This shared timeline was deleted or never existed.' });
      const r = await fetch(blob.url);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=60');
      return res.status(200).send(await r.text());
    }

    if (req.method === 'DELETE') {
      const key = String(req.query.key || '');
      const metaBlob = await findBlob(`shares/${id}.meta.json`);
      if (!metaBlob) return res.status(404).json({ error: 'Not found.' });
      const meta = await (await fetch(metaBlob.url)).json();
      const ok = key && crypto.timingSafeEqual(Buffer.from(sha(key)), Buffer.from(meta.keyHash));
      if (!ok) return res.status(403).json({ error: 'Wrong delete key.' });
      const dataBlob = await findBlob(`shares/${id}.txt`);
      await del([metaBlob.url, dataBlob && dataBlob.url].filter(Boolean));
      return res.status(200).json({ deleted: true });
    }

    res.setHeader('Allow', 'GET, POST, DELETE');
    return res.status(405).json({ error: 'Method not allowed.' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Server error.' });
  }
}
