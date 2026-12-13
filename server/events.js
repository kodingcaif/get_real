import { Router } from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod/v4';
import { requireUser, requireVerified } from './auth.js';
import { CATEGORIES } from './classify.js';
import { HttpError, limit, parse } from './util.js';

const PAGE = 8;
const REPORTS_TO_HIDE = 3;

const blankToUndefined = (v) => (v === '' ? undefined : v);
const optionalNumber = (min, max) => z.preprocess(blankToUndefined, z.coerce.number().min(min).max(max).optional());
const DateTime = z.iso.datetime({ offset: true }).transform((s) => new Date(s).toISOString());

const NewEvent = z.object({
  title: z.string().trim().min(3).max(100),
  description: z.string().trim().min(10).max(2000),
  venue: z.string().trim().min(2).max(150),
  starts_at: DateTime,
  ends_at: z.preprocess(blankToUndefined, DateTime.optional()),
  lat: optionalNumber(-90, 90),
  lng: optionalNumber(-180, 180),
  category: z.preprocess(blankToUndefined, z.enum(CATEGORIES).optional()),
});

const Query = z.object({
  category: z.enum(CATEGORIES).optional(),
  q: z.string().max(80).optional(),
  lat: optionalNumber(-90, 90),
  lng: optionalNumber(-180, 180),
  radius: optionalNumber(1, 500),
  mine: z.enum(['posted', 'going', 'interested']).optional(),
  offset: z.coerce.number().int().min(0).default(0),
});

const Rsvp = z.object({ status: z.enum(['interested', 'going']).nullable() });

export function distanceKm(aLat, aLng, bLat, bLng) {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(bLat - aLat) / 2) ** 2 +
    Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLng - aLng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

// Trust the file's first bytes, not the name or content type the client sends.
function imageExtension(buf) {
  if (buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

export function eventRoutes(db, { classify, uploadDir }) {
  const router = Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });

  const SELECT = `
    SELECT e.*, u.name AS host,
      (SELECT COUNT(*) FROM rsvps r WHERE r.event_id=e.id AND r.status='going') AS going,
      (SELECT COUNT(*) FROM rsvps r WHERE r.event_id=e.id AND r.status='interested') AS interested,
      (SELECT status FROM rsvps r WHERE r.event_id=e.id AND r.user_id=:me) AS my_status
    FROM events e JOIN users u ON u.id=e.user_id`;
  const VISIBLE = `(SELECT COUNT(*) FROM reports p WHERE p.event_id=e.id) < ${REPORTS_TO_HIDE}`;

  function shape(row, me, at) {
    const { user_id, tags, ...event } = row;
    const km = at && row.lat != null && row.lng != null ? distanceKm(at.lat, at.lng, row.lat, row.lng) : null;
    return { ...event, tags: JSON.parse(tags), distance_km: km, mine: user_id === me };
  }

  function find(id, me) {
    const row = db.prepare(`${SELECT} WHERE e.id=:id AND (${VISIBLE} OR e.user_id=:me)`).get({ id: Number(id), me });
    if (!row) throw new HttpError(404, 'Event not found');
    return row;
  }

  router.get('/', (req, res) => {
    const f = parse(Query, req.query);
    const me = req.user?.id ?? 0;
    const at = f.lat != null && f.lng != null ? { lat: f.lat, lng: f.lng } : null;
    const where = [];
    const params = { me };

    if (f.mine) {
      if (!req.user) throw new HttpError(401, 'Log in first');
      if (f.mine === 'posted') where.push('e.user_id=:me');
      else {
        where.push('EXISTS (SELECT 1 FROM rsvps r WHERE r.event_id=e.id AND r.user_id=:me AND r.status=:status)');
        params.status = f.mine;
      }
    } else {
      where.push(VISIBLE, 'e.ends_at >= :now');
      params.now = new Date().toISOString();
    }
    if (f.category) { where.push('e.category=:category'); params.category = f.category; }
    if (f.q) {
      where.push('instr(lower(e.title || \' \' || e.description || \' \' || e.venue || \' \' || e.tags), :q) > 0');
      params.q = f.q.toLowerCase();
    }

    let events = db.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY e.starts_at, e.id`)
      .all(params).map((r) => shape(r, me, at));
    if (at && f.radius) events = events.filter((e) => e.distance_km != null && e.distance_km <= f.radius);

    const next = f.offset + PAGE;
    res.json({ events: events.slice(f.offset, next), next: next < events.length ? next : null });
  });

  router.get('/:id', (req, res) => {
    const me = req.user?.id ?? 0;
    const event = shape(find(req.params.id, me), me);
    // Names are only shown to verified members; everyone else sees counts.
    event.attendees = req.user?.verified
      ? db.prepare(`SELECT u.name, r.status FROM rsvps r JOIN users u ON u.id=r.user_id
                    WHERE r.event_id=? ORDER BY r.status, u.name LIMIT 100`).all(event.id)
      : null;
    res.json({ event });
  });

  router.post('/', requireVerified, limit(20), upload.single('image'), async (req, res) => {
    const d = parse(NewEvent, req.body);
    const ends = d.ends_at ?? new Date(Date.parse(d.starts_at) + 3 * 3_600_000).toISOString();
    if (ends <= d.starts_at) throw new HttpError(400, 'The event must end after it starts');
    if (ends < new Date().toISOString()) throw new HttpError(400, 'That event is already over');
    if ((d.lat == null) !== (d.lng == null)) throw new HttpError(400, 'Location needs both latitude and longitude');

    let image = null;
    if (req.file) {
      const ext = imageExtension(req.file.buffer);
      if (!ext) throw new HttpError(400, 'Cover must be a JPG, PNG or WebP image');
      image = `${randomUUID()}.${ext}`;
      await writeFile(join(uploadDir, image), req.file.buffer);
    }

    const label = d.category ? { category: d.category, tags: [], by: 'user' } : await classify(d);
    const { lastInsertRowid } = db.prepare(`
      INSERT INTO events (user_id,title,description,venue,lat,lng,starts_at,ends_at,image,category,tags,classified_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(req.user.id, d.title, d.description, d.venue, d.lat ?? null, d.lng ?? null,
        d.starts_at, ends, image, label.category, JSON.stringify(label.tags), label.by);
    res.status(201).json({ event: shape(find(lastInsertRowid, req.user.id), req.user.id) });
  });

  router.put('/:id/rsvp', requireVerified, (req, res) => {
    const { status } = parse(Rsvp, req.body);
    const event = find(req.params.id, req.user.id);
    if (status && event.ends_at < new Date().toISOString()) throw new HttpError(400, 'This event has ended');
    if (status) {
      db.prepare(`INSERT INTO rsvps (event_id,user_id,status) VALUES (?,?,?)
                  ON CONFLICT(event_id,user_id) DO UPDATE SET status=excluded.status`)
        .run(event.id, req.user.id, status);
    } else {
      db.prepare('DELETE FROM rsvps WHERE event_id=? AND user_id=?').run(event.id, req.user.id);
    }
    res.json({ event: shape(find(event.id, req.user.id), req.user.id) });
  });

  router.post('/:id/report', requireVerified, (req, res) => {
    const event = find(req.params.id, req.user.id);
    db.prepare('INSERT OR IGNORE INTO reports (event_id,user_id) VALUES (?,?)').run(event.id, req.user.id);
    res.json({ ok: true });
  });

  router.delete('/:id', requireUser, async (req, res) => {
    const event = find(req.params.id, req.user.id);
    if (event.user_id !== req.user.id) throw new HttpError(403, 'Only the host can delete this');
    db.prepare('DELETE FROM events WHERE id=?').run(event.id);
    if (event.image) await unlink(join(uploadDir, event.image)).catch(() => {});
    res.json({ ok: true });
  });

  return router;
}
