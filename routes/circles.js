import { Router } from 'express';
import pool, { toId } from '../config/db.js';
import { authenticate } from '../middleware/auth.js';
import { wrap } from '../middleware/wrap.js';
import { createLimiter } from '../middleware/rateLimit.js';
import { insertCircle, nameError, textError, OWNER_IN_CIRCLE } from '../services/circles.js';
import {
  CIRCLES_MAX, CIRCLES_MADE_MAX, CIRCLES_FULL, CIRCLES_MADE_FULL, MEMBERS_SHOWN,
} from '../src/lib/limits.js';

const router = Router();

// Join codes are 6 base-36 characters, so guessing has to be slow: after 10 wrong codes in 15
// minutes from one address, or from one account, joining answers 429 until the window ends.
// Right codes aren't counted.
const JOIN_MAX_WRONG = 10;
const wrongJoins = createLimiter({ max: JOIN_MAX_WRONG, windowMs: 15 * 60 * 1000 });

router.use(authenticate);

const madeBy = async (db, userId) =>
  (await db.query('SELECT COUNT(*)::int AS n FROM circles WHERE created_by = $1', [userId])).rows[0].n;
const circlesOf = async (db, userId) =>
  (await db.query('SELECT COUNT(*)::int AS n FROM circle_members WHERE central_user_id = $1', [userId])).rows[0].n;

// An account is in at most CIRCLES_MAX circles and makes at most CIRCLES_MADE_MAX (a circle stays
// after its maker leaves, so leaving doesn't free that one); past either is a 409, and the list
// answers both (`limits`) so the page warns first.
router.get('/', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.*, cm.role,
       (SELECT COUNT(*)::int FROM circle_members WHERE circle_id = c.id) AS member_count,
       (SELECT COUNT(*)::int FROM listings l WHERE l.circle_id = c.id AND l.active AND ${OWNER_IN_CIRCLE}) AS listing_count
     FROM circles c
     JOIN circle_members cm ON cm.circle_id = c.id
     WHERE cm.central_user_id = $1
     ORDER BY c.created_at DESC`,
    [req.user.central_user_id]
  );
  res.json({
    circles: rows,
    limits: {
      circles: { used: rows.length, max: CIRCLES_MAX },
      made: { used: await madeBy(pool, req.user.central_user_id), max: CIRCLES_MADE_MAX },
    },
  });
}));

router.post('/', wrap(async (req, res) => {
  const { name, description } = req.body;
  if (!name) return res.status(400).json({ error: 'Name required' });
  const invalid = nameError(name, 'Name') || textError(description, 'Description');
  if (invalid) return res.status(400).json({ error: invalid });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // The account's profile row is held until commit, so two creates at once take turns at the caps.
    await client.query('SELECT 1 FROM profiles WHERE central_user_id = $1 FOR UPDATE', [req.user.central_user_id]);
    const full = (await circlesOf(client, req.user.central_user_id)) >= CIRCLES_MAX ? CIRCLES_FULL
      : (await madeBy(client, req.user.central_user_id)) >= CIRCLES_MADE_MAX ? CIRCLES_MADE_FULL : null;
    if (full) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: full });
    }
    const circle = await insertCircle(client, {
      name,
      description: description || '',
      createdBy: req.user.central_user_id,
    });
    await client.query(
      `INSERT INTO circle_members (circle_id, central_user_id, role)
       VALUES ($1, $2, 'admin')`,
      [circle.id, req.user.central_user_id]
    );
    await client.query('COMMIT');
    res.json({ circle });
  } catch (err) {
    // Whatever failed is the server's problem, not the caller's: the error handler logs it and
    // answers 500 without Postgres's wording.
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}));

router.post('/join', wrap(async (req, res) => {
  const { join_code } = req.body;
  const keys = [`ip:${req.ip}`, `user:${req.user.central_user_id}`];
  if (keys.some((k) => wrongJoins.blocked(k))) {
    return res.status(429).json({ error: 'Too many wrong codes. Wait 15 minutes and try again.' });
  }
  const { rows: circles } = await pool.query(
    'SELECT * FROM circles WHERE join_code = $1',
    [String(join_code ?? '').toUpperCase()]
  );
  if (!circles[0]) {
    keys.forEach((k) => wrongJoins.hit(k));
    return res.status(404).json({ error: 'Circle not found' });
  }

  // Already in it: nothing to add. Otherwise there must be room, counted in the insert itself.
  const { rowCount } = await pool.query(
    `INSERT INTO circle_members (circle_id, central_user_id)
     SELECT $1::int, $2::int
     WHERE EXISTS (SELECT 1 FROM circle_members WHERE circle_id = $1::int AND central_user_id = $2::int)
        OR (SELECT COUNT(*) FROM circle_members WHERE central_user_id = $2::int) < $3::int
     ON CONFLICT DO NOTHING`,
    [circles[0].id, req.user.central_user_id, CIRCLES_MAX]
  );
  if (rowCount === 0) {
    const { rows: member } = await pool.query(
      'SELECT 1 FROM circle_members WHERE circle_id = $1 AND central_user_id = $2',
      [circles[0].id, req.user.central_user_id]
    );
    if (!member[0]) return res.status(409).json({ error: CIRCLES_FULL });
  }
  res.json({ circle: circles[0] });
}));

router.get('/:id', wrap(async (req, res) => {
  const circleId = toId(req.params.id);
  if (circleId === null) return res.status(400).json({ error: 'Invalid circle id' });
  const { rows: me } = await pool.query(
    'SELECT 1 FROM circle_members WHERE circle_id = $1 AND central_user_id = $2',
    [circleId, req.user.central_user_id]
  );
  if (!me[0]) return res.status(403).json({ error: 'Not a member' });

  // The first MEMBERS_SHOWN to join, and how many there are in all.
  const { rows: members } = await pool.query(
    `SELECT cm.*, p.username, p.first_name, p.last_name
     FROM circle_members cm
     JOIN profiles p ON p.central_user_id = cm.central_user_id
     WHERE cm.circle_id = $1
     ORDER BY cm.joined_at, cm.id
     LIMIT $2`,
    [circleId, MEMBERS_SHOWN]
  );
  const { rows: [{ n }] } = await pool.query(
    'SELECT COUNT(*)::int AS n FROM circle_members WHERE circle_id = $1', [circleId]
  );
  const { rows: circles } = await pool.query('SELECT * FROM circles WHERE id = $1', [circleId]);
  res.json({ circle: circles[0], members, member_count: n });
}));

router.delete('/:id/leave', wrap(async (req, res) => {
  const circleId = toId(req.params.id);
  if (circleId === null) return res.status(400).json({ error: 'Invalid circle id' });
  await pool.query(
    'DELETE FROM circle_members WHERE circle_id = $1 AND central_user_id = $2',
    [circleId, req.user.central_user_id]
  );
  res.json({ ok: true });
}));

export default router;
