// What one account can make and send: sign-ups per address, text and tag sizes, circles,
// listings and requests per account (with the numbers in the answers, so the pages warn first),
// and the lists that come a page at a time. Tried as the people it must not serve too: a script
// signing up, someone past a cap, another account, a stranger to the circle, tricky offsets.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers.js';
import {
  TEXT_MAX, TAGS_MAX, TAG_MAX, CIRCLES_MAX, CIRCLES_MADE_MAX, LISTINGS_MAX,
  REQUESTS_PER_LISTING_DAY, REQUESTS_PER_DAY, PAGE_SIZE, MEMBERS_SHOWN,
} from '../src/lib/limits.js';

let app;
before(async () => { app = await startApp(); });
after(async () => { await app?.stop(); });

const from = (address, spoof) => ({ 'X-Forwarded-For': spoof ? `${spoof}, ${address}` : address });
let n = 0;
const signUp = (address, spoof, extra = {}) => {
  n += 1;
  return app.request('POST', '/api/auth/register', {
    headers: from(address, spoof),
    body: { username: `caps${n}`, email: `caps${n}@example.test`, password: `pw-${n}`, ...extra },
  });
};

async function circleWith(owner, name = 'Family') {
  const res = await owner.as('POST', '/api/circles', { name });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.circle;
}
async function listingIn(owner, circle, extra = {}) {
  const res = await owner.as('POST', '/api/listings', { circle_id: circle.id, kind: 'have', title: 'Ladder', ...extra });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.listing;
}
// Rows put in straight, to reach a cap without hundreds of requests.
const fillCircles = (userId, count, { member = true } = {}) => app.db.query(
  `WITH made AS (
     INSERT INTO circles (name, join_code, created_by)
     SELECT 'Filler ' || g, 'F' || $1::int || 'X' || g, $1 FROM generate_series(1, ${count}) g RETURNING id
   )
   INSERT INTO circle_members (circle_id, central_user_id) SELECT id, $1 FROM made WHERE $2`,
  [userId, member],
);
const fillListings = (userId, circleId, count) => app.db.query(
  `INSERT INTO listings (circle_id, central_user_id, title, created_at)
   SELECT $2, $1, 'Filler ' || g, NOW() - (g || ' minutes')::interval FROM generate_series(1, ${count}) g`,
  [userId, circleId],
);

describe('sign-ups', () => {
  it('5 an hour from one address, then 429 even with good details; another address signs up as before', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await signUp('203.0.113.80', `10.1.1.${i}`);
      assert.equal(res.status, 200, `sign-up ${i}`);
    }
    const before = app.waypoint.requests?.length;
    const sixth = await signUp('203.0.113.80', '10.1.1.99');
    assert.equal(sixth.status, 429);
    assert.match(sixth.body.error, /Too many sign-ups from this network/);
    if (before != null) assert.equal(app.waypoint.requests.length, before, 'Waypoint is never asked');
    assert.equal((await signUp('203.0.113.81')).status, 200);
  });

  it('a try Waypoint refuses counts too, and signing in from that address is its own count', async () => {
    for (let i = 0; i < 5; i++) {
      assert.equal((await signUp('203.0.113.82', null, { email: '' })).status, 400, `refused try ${i}`);
    }
    assert.equal((await signUp('203.0.113.82')).status, 429);
    const someone = await app.user('203.0.113.83');
    const login = await app.request('POST', '/api/auth/login', {
      headers: from('203.0.113.82'),
      body: { email: someone.user.email, password: `pw-${someone.user.username.replace('user', '')}` },
    });
    assert.notEqual(login.status, 429);
  });
});

describe('text and tags', () => {
  it('descriptions, availability and messages hold 5,000 characters (an emoji counts once) and no more', async () => {
    const owner = await app.user();
    const asker = await app.user();
    const long = 'x'.repeat(TEXT_MAX + 1);
    const full = '🍎'.repeat(TEXT_MAX);
    assert.equal((await owner.as('POST', '/api/circles', { name: 'Big', description: long })).status, 400);
    const circle = await circleWith(owner);
    assert.equal((await owner.as('POST', '/api/circles', { name: 'Edge two', description: full })).status, 200);
    for (const field of ['description', 'availability']) {
      const res = await owner.as('POST', '/api/listings', { circle_id: circle.id, kind: 'have', title: 'T', [field]: long });
      assert.equal(res.status, 400, field);
      assert.match(res.body.error, /5,000 characters or fewer/);
    }
    const listing = await listingIn(owner, circle, { description: full, availability: full });
    assert.equal((await owner.as('PUT', `/api/listings/${listing.id}`, { description: long })).status, 400);
    assert.equal((await owner.as('PUT', `/api/listings/${listing.id}`, { availability: long })).status, 400);
    assert.equal((await owner.as('GET', '/api/listings/mine')).body.listings[0].description, full, 'unchanged');

    await asker.as('POST', '/api/circles/join', { join_code: circle.join_code });
    assert.equal((await asker.as('POST', '/api/requests', { listing_id: listing.id, message: long })).status, 400);
    assert.equal((await asker.as('POST', '/api/requests', { listing_id: listing.id, message: full })).status, 200);
  });

  it(`a listing has up to ${TAGS_MAX} tags of ${TAG_MAX} characters`, async () => {
    const owner = await app.user();
    const circle = await circleWith(owner);
    const tags = (count, len) => Array.from({ length: count }, (_, i) => `${i}`.padEnd(len, 't'));
    for (const bad of [tags(TAGS_MAX + 1, 3), tags(1, TAG_MAX + 1), 'garden', [1], [null], ['a\0b']]) {
      const res = await owner.as('POST', '/api/listings', { circle_id: circle.id, kind: 'have', title: 'T', tags: bad });
      assert.equal(res.status, 400, JSON.stringify(bad).slice(0, 40));
    }
    const listing = await listingIn(owner, circle, { tags: tags(TAGS_MAX, TAG_MAX) });
    assert.equal(listing.tags.length, TAGS_MAX);
    assert.equal((await owner.as('PUT', `/api/listings/${listing.id}`, { tags: tags(TAGS_MAX + 1, 3) })).status, 400);
    assert.equal((await owner.as('PUT', `/api/listings/${listing.id}`, { tags: ['ok'] })).status, 200);
  });
});

describe('circles one account is in and makes', () => {
  it('the list says how full the account is; at the cap creating and joining are 409s, and leaving one makes room', async () => {
    const user = await app.user();
    const friend = await app.user();
    const theirs = await circleWith(friend, 'Friends');
    await fillCircles(user.user.central_user_id, CIRCLES_MAX - 1);
    const mine = await circleWith(user, 'Last one');
    const list = await user.as('GET', '/api/circles');
    assert.deepEqual(list.body.limits, {
      circles: { used: CIRCLES_MAX, max: CIRCLES_MAX },
      made: { used: CIRCLES_MADE_MAX, max: CIRCLES_MADE_MAX },
    });
    const create = await user.as('POST', '/api/circles', { name: 'One too many' });
    assert.equal(create.status, 409);
    assert.match(create.body.error, /You're in 50 circles/);
    const join = await user.as('POST', '/api/circles/join', { join_code: theirs.join_code });
    assert.equal(join.status, 409);
    assert.equal((await friend.as('GET', `/api/circles/${theirs.id}`)).body.member_count, 1, 'not added');
    // joining one you're already in is fine at the cap
    assert.equal((await user.as('POST', '/api/circles/join', { join_code: mine.join_code })).status, 200);
    // leaving one makes room to join
    assert.equal((await user.as('DELETE', `/api/circles/${mine.id}/leave`)).status, 200);
    assert.equal((await user.as('POST', '/api/circles/join', { join_code: theirs.join_code })).status, 200);
    // but not to make another: it has made 50
    await user.as('DELETE', `/api/circles/${theirs.id}/leave`);
    const made = await user.as('POST', '/api/circles', { name: 'Still too many' });
    assert.equal(made.status, 409);
    assert.match(made.body.error, /You've made 50 circles/);
    // another account makes circles as before
    assert.equal((await friend.as('POST', '/api/circles', { name: 'Fine' })).status, 200);
  });

  it(`a circle shows its first ${MEMBERS_SHOWN} members and counts them all; a member past those still gets in`, async () => {
    const owner = await app.user();
    const circle = await circleWith(owner, 'Crowd');
    await app.db.query(
      `WITH p AS (
         INSERT INTO profiles (central_user_id, username) SELECT 900000 + g, 'crowd' || g FROM generate_series(1, ${MEMBERS_SHOWN + 4}) g
         RETURNING central_user_id
       )
       INSERT INTO circle_members (circle_id, central_user_id) SELECT $1, central_user_id FROM p`,
      [circle.id],
    );
    const late = await app.user();
    assert.equal((await late.as('POST', '/api/circles/join', { join_code: circle.join_code })).status, 200);
    const view = await late.as('GET', `/api/circles/${circle.id}`);
    assert.equal(view.status, 200, 'the 206th member is a member');
    assert.equal(view.body.members.length, MEMBERS_SHOWN);
    assert.equal(view.body.member_count, MEMBERS_SHOWN + 6);
    assert.equal(view.body.members[0].central_user_id, owner.user.central_user_id, 'oldest first');
    const stranger = await app.user();
    assert.equal((await stranger.as('GET', `/api/circles/${circle.id}`)).status, 403);
  });
});

describe('listings one account keeps', () => {
  it('My Listings says how full it is; at the cap a new one is a 409 for that account only, and deleting makes room', async () => {
    const owner = await app.user();
    const other = await app.user();
    const circle = await circleWith(owner);
    await other.as('POST', '/api/circles/join', { join_code: circle.join_code });
    await fillListings(owner.user.central_user_id, circle.id, LISTINGS_MAX - 1);
    await listingIn(owner, circle, { title: 'The last one' });
    const mine = await owner.as('GET', '/api/listings/mine');
    assert.deepEqual(mine.body.limits, { listings: { used: LISTINGS_MAX, max: LISTINGS_MAX } });
    const refused = await owner.as('POST', '/api/listings', { circle_id: circle.id, kind: 'need', title: 'One more' });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /200 listings/);
    assert.equal((await owner.as('GET', '/api/listings/mine')).body.listings.length, LISTINGS_MAX);
    await listingIn(other, circle, { title: 'Theirs' });
    assert.equal((await owner.as('DELETE', `/api/listings/${mine.body.listings[0].id}`)).status, 200);
    await listingIn(owner, circle, { title: 'Room again' });
  });

  it(`a circle's listings come ${PAGE_SIZE} at a time, newest first, with no repeats; a bad offset is a 400`, async () => {
    const owner = await app.user();
    const circle = await circleWith(owner);
    await fillListings(owner.user.central_user_id, circle.id, PAGE_SIZE * 2 + 7);
    const pages = [];
    for (const offset of [0, PAGE_SIZE, PAGE_SIZE * 2]) {
      const res = await owner.as('GET', `/api/listings?circle_id=${circle.id}&offset=${offset}`);
      assert.equal(res.status, 200);
      pages.push(res.body);
    }
    assert.deepEqual(pages.map((p) => [p.listings.length, p.more]), [[PAGE_SIZE, true], [PAGE_SIZE, true], [7, false]]);
    const titles = pages.flatMap((p) => p.listings.map((l) => l.title));
    assert.equal(new Set(titles).size, PAGE_SIZE * 2 + 7);
    assert.equal(titles[0], 'Filler 1', 'newest first');
    for (const bad of ['-1', 'abc', '1e3', '1.5', '99999999']) {
      assert.equal((await owner.as('GET', `/api/listings?circle_id=${circle.id}&offset=${bad}`)).status, 400, bad);
    }
    assert.equal((await owner.as('GET', `/api/listings?circle_id=${circle.id}&offset=1&offset=2`)).status, 400);
    const stranger = await app.user();
    assert.equal((await stranger.as('GET', `/api/listings?circle_id=${circle.id}&offset=50`)).status, 403);
  });
});

describe('requests one account sends', () => {
  it(`asking, cancelling and asking again stops after ${REQUESTS_PER_LISTING_DAY} a day for one listing`, async () => {
    const owner = await app.user();
    const asker = await app.user();
    const circle = await circleWith(owner);
    await asker.as('POST', '/api/circles/join', { join_code: circle.join_code });
    const listing = await listingIn(owner, circle);
    const other = await listingIn(owner, circle, { title: 'Drill' });
    for (let i = 0; i < REQUESTS_PER_LISTING_DAY; i++) {
      const sent = await asker.as('POST', '/api/requests', { listing_id: listing.id, message: `try ${i}` });
      assert.equal(sent.status, 200, `request ${i}`);
      assert.equal((await asker.as('PUT', `/api/requests/${sent.body.request.id}`, { status: 'cancelled' })).status, 200);
    }
    const refused = await asker.as('POST', '/api/requests', { listing_id: listing.id });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, new RegExp(`${REQUESTS_PER_LISTING_DAY} times today`));
    assert.equal((await asker.as('POST', '/api/requests', { listing_id: other.id })).status, 200, 'another listing is fine');
    // a day later they count no more
    await app.db.query(
      "UPDATE requests SET created_at = created_at - INTERVAL '25 hours' WHERE listing_id = $1", [listing.id],
    );
    assert.equal((await asker.as('POST', '/api/requests', { listing_id: listing.id })).status, 200);
  });

  it(`and ${REQUESTS_PER_DAY} a day in all; the lists come ${PAGE_SIZE} at a time`, async () => {
    const owner = await app.user();
    const asker = await app.user();
    const circle = await circleWith(owner);
    await asker.as('POST', '/api/circles/join', { join_code: circle.join_code });
    const listing = await listingIn(owner, circle);
    await app.db.query(
      `INSERT INTO requests (listing_id, from_user_id, to_user_id, status, created_at)
       SELECT $1, $2, $3, 'declined', NOW() - (g || ' seconds')::interval FROM generate_series(1, ${REQUESTS_PER_DAY}) g`,
      [listing.id, asker.user.central_user_id, owner.user.central_user_id],
    );
    const fresh = await listingIn(owner, circle, { title: 'Fresh' });
    const refused = await asker.as('POST', '/api/requests', { listing_id: fresh.id });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /50 requests today/);

    const out = await asker.as('GET', '/api/requests?direction=outgoing');
    assert.deepEqual([out.body.requests.length, out.body.more], [PAGE_SIZE, false]);
    await app.db.query(
      `INSERT INTO requests (listing_id, from_user_id, to_user_id, status, created_at)
       SELECT $1, $2, $3, 'declined', NOW() - INTERVAL '3 days' FROM generate_series(1, 5)`,
      [listing.id, asker.user.central_user_id, owner.user.central_user_id],
    );
    const first = await owner.as('GET', '/api/requests?direction=incoming');
    assert.deepEqual([first.body.requests.length, first.body.more], [PAGE_SIZE, true]);
    const next = await owner.as('GET', `/api/requests?direction=incoming&offset=${PAGE_SIZE}`);
    assert.deepEqual([next.body.requests.length, next.body.more], [5, false]);
    const ids = [...first.body.requests, ...next.body.requests].map((r) => r.id);
    assert.equal(new Set(ids).size, PAGE_SIZE + 5);
    assert.equal((await owner.as('GET', '/api/requests?direction=incoming&offset=x')).status, 400);
    // nobody else's requests come back on any page
    const stranger = await app.user();
    assert.deepEqual((await stranger.as('GET', `/api/requests?direction=incoming&offset=0`)).body.requests, []);
  });
});
