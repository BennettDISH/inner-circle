// The fleet's security checks (fleet-kit/test/security) on this app's own routes, against the real
// server.js in this process, a real (in-memory) Postgres, the stand-in Waypoint and the fake R2. The
// other test files run server.js as a child, but these read its route table. A new route has to be
// public, the admin's, or reach a circle through an id named below, or this fails. Then what the kit
// can't know about this app: the wall around a circle, and a listing whose owner has left.
import { securityChecks, appListening, listRoutes, fillPath, send } from 'fleet-kit/test/security';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { startPostgres, startWaypoint, CLIENT_ID, CLIENT_SECRET, JWT_SECRET } from './helpers.js';

const ADMIN_ID = 1000; // the stand-in Waypoint's first account
const SHELL = '<!doctype html><html><head><title>x</title></head><body><div id="root"></div></body></html>';

const db = await startPostgres();
const waypoint = await startWaypoint();
const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'inner-circle-dist-'));
fs.writeFileSync(path.join(dist, 'index.html'), SHELL);
const r2Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inner-circle-r2-'));
// Every variable the server reads, so a local .env can't leak in (dotenv never overrides one).
Object.assign(process.env, {
  PORT: '0',
  NODE_ENV: 'test',
  DATABASE_URL: db.url,
  JWT_SECRET,
  AUTH_SERVICE_URL: waypoint.url,
  SSO_CLIENT_ID: CLIENT_ID,
  SSO_CLIENT_SECRET: CLIENT_SECRET,
  APP_BASE_URL: 'http://app.test',
  ADMIN_CENTRAL_USER_IDS: String(ADMIN_ID),
  DIST_DIR: dist,
  GUEST_CLEANUP_ENABLED: 'false',
  R2_ACCOUNT_ID: 'test-account',
  R2_ACCESS_KEY_ID: 'test-key',
  R2_SECRET_ACCESS_KEY: 'test-secret-key',
  R2_BUCKET: 'inner-circle-test',
  FAKE_R2_DIR: r2Dir,
});
await import('./onePgConnection.js');
await import('./fakeR2.js');
await import('../server.js');
const { default: pool } = await import('../config/db.js');
const { app, server, base } = await appListening();
console.log = () => {}; // a walk is thousands of requests

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
  await waypoint.stop();
  await db.stop();
  for (const dir of [dist, r2Dir]) fs.rmSync(dir, { recursive: true, force: true });
});

const parsed = (r) => {
  try { return { ...r, json: JSON.parse(r.body) }; } catch { return r; }
};

// Signed up through the real route. `as` answers the parsed body in `json`.
let nextPerson = 1;
async function signUp() {
  const n = nextPerson++;
  const login = { email: `person${n}@example.test`, password: `pw-${n}` };
  const res = parsed(await send(base, '/api/auth/register', {
    method: 'POST',
    body: { ...login, username: `person${n}`, first_name: `Person${n}`, last_name: 'Test' },
  }));
  assert.equal(res.status, 200, res.body);
  const headers = { authorization: `Bearer ${res.json.token}` };
  return {
    login,
    token: res.json.token,
    user: res.json.user,
    headers,
    as: async (method, url, body) => parsed(await send(base, url, { method, headers, body })),
  };
}

const newCircle = async (who, name) => (await who.as('POST', '/api/circles', { name })).json.circle;
const newListing = async (who, circle, title, description = '') => (await who.as('POST', '/api/listings', { circle_id: circle.id, kind: 'have', title, description })).json.listing;
const join = async (who, circle) => assert.equal((await who.as('POST', '/api/circles/join', { join_code: circle.join_code })).status, 200);
const leave = (who, circle) => who.as('DELETE', `/api/circles/${circle.id}/leave`);

// A real WebP header is enough for the app's check by magic bytes. The kit's send() takes text, and
// this is the image itself.
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(32)]);
async function addPhoto(who, listing) {
  const res = await fetch(`${base}/api/listings/${listing.id}/photos`, {
    method: 'POST',
    headers: { ...who.headers, 'content-type': 'image/webp' },
    body: WEBP,
  });
  assert.equal(res.status, 201);
  return (await res.json()).photo;
}
const readPhoto = (who, listing, photo) => send(base, `/api/listings/${listing.id}/photos/${photo.id}`, { headers: who.headers });

const boss = await signUp();
assert.equal(boss.user.is_admin, true);
const ann = await signUp();
const cal = await signUp();
const bob = await signUp();

// Two circles that share nobody. Ann's has Cal in it, who has asked for Ann's listing. One :id means
// a circle, a listing or a request depending on the route; these are the first of each, so one number
// names all three for the walk.
const annsCircle = await newCircle(ann, "Ann's circle");
await join(cal, annsCircle);
const annsListing = await newListing(ann, annsCircle, 'The title of a listing', 'The words of a listing');
const annsPhoto = await addPhoto(ann, annsListing);
const { json: { request: calsRequest } } = await cal.as('POST', '/api/requests', { listing_id: annsListing.id, message: 'May I?' });
assert.equal(annsListing.id, annsCircle.id);
assert.equal(calsRequest.id, annsCircle.id);
const bobsCircle = await newCircle(bob, "Bob's circle");
const bobsListing = await newListing(bob, bobsCircle, "Bob's own listing");
await addPhoto(bob, bobsListing);

// A Waypoint guest is refused before a profile or a token is made, so no guest can hold a session.
// The guest here holds what one would have if that ever gave way: a good token for its id. It's only
// refused while the refused sign-in below really left no profile behind.
const { code: guestCode, account: guestAccount } = waypoint.issueGuestCode();
const guestSignIn = parsed(await send(base, '/api/auth/sso-callback', { method: 'POST', body: { code: guestCode } }));
const guest = {
  authorization: `Bearer ${jwt.sign({ central_user_id: guestAccount.central_user_id, username: guestAccount.username }, JWT_SECRET, { expiresIn: '1h' })}`,
};

// Express 4 writes the catch-all as '*', the table reads it as '/*', and in a kit pattern * means
// anything: 'GET /*' on `public` would make every GET public and skip it in every check. So the checks
// get the table without that one route. The first test below pins what it answers.
const isPage = (layer) => layer.route?.path === '*' && layer.route.methods.get;
const stack = app._router.stack;
const table = { stack: stack.filter((layer) => !isPage(layer)) };

const PUBLIC = [
  'GET /health', // up or down, no detail
  'GET /api/auth/config', // whether sign-in and photos are on, which the sign-in page reads
  'GET /api/auth/sso/login', // a redirect to Waypoint
  'POST /api/auth/register', 'POST /api/auth/login', 'POST /api/auth/sso-callback', // the ways in
];
const nameOf = (route) => `${route.method} ${route.path}`;
const GET_ROUTES = listRoutes(table).filter((route) => route.method === 'GET');

const checks = securityChecks({
  app: table,
  base,
  as: { user: () => ann.headers, other: () => bob.headers, guest: () => guest, admin: () => boss.headers },
  public: PUBLIC,
  admin: ['/api/admin/*'],
  // The same app shell for everyone, with no data in it: /api/admin/* decides, on its own.
  adminPages: ['/admin'],
  closed: ['POST /api/auth/guest'],
  // No crossSite. The session is a Bearer token the page reads from localStorage, and no route sets or
  // reads a cookie, so a browser adds nothing to another site's request. A cookie session would change
  // that: the test below fails then, and this check has to come on with a guard.
  // A photo's cache is on purpose: its key is random and never reused, and it's `private`, kept only
  // in the member's own browser (tested below).
  noStore: { except: ['GET /api/listings/:id/photos/:photoId'] },
  owned: {
    params: { id: () => annsCircle.id, photoId: () => annsPhoto.id },
    // Takes only the asker out: a stranger's call answers 200 and changes nothing (tested below).
    except: ['DELETE /api/circles/:id/leave'],
  },
  // Every route that isn't public.
  guests: { refused: listRoutes(table).map(nameOf).filter((name) => !PUBLIC.includes(name)) },
  headers: { path: '/' },
});
for (const check of checks) test(check.name, check.run);

test('the one route the checks leave out only answers the page', async () => {
  assert.equal(stack.filter(isPage).length, 1);
  for (const url of ['/', '/admin', '/circles/1', '/some/page']) {
    const r = await send(base, url, { headers: ann.headers });
    assert.equal(r.status, 200, url);
    assert.match(String(r.headers['content-type']), /text\/html/, url);
    assert.equal(r.body, SHELL, url);
  }
});

test('the session is the Authorization header and nothing else, so another site has nothing to ride on', async () => {
  for (const name of ['token', 'session', 'jwt', 'auth', 'authorization']) {
    const r = await send(base, '/api/circles', { headers: { cookie: `${name}=${ann.token}` } });
    assert.equal(r.status, 401, `a good token in a ${name} cookie`);
  }
  const signedIn = await send(base, '/api/auth/login', { method: 'POST', body: ann.login });
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.headers['set-cookie'], undefined);
  // Open CORS is fine only while nothing goes with the request by itself.
  assert.equal(signedIn.headers['access-control-allow-credentials'], undefined);
});

test("what the no-store walk can't reach is no-store too, and a photo keeps its own cache", async () => {
  // Needs a query, so the walk's plain address only gets a 400.
  const list = await ann.as('GET', `/api/listings?circle_id=${annsCircle.id}`);
  assert.equal(list.status, 200);
  assert.equal(list.headers['cache-control'], 'no-store');
  // Holds the token.
  const signedIn = await send(base, '/api/auth/login', { method: 'POST', body: ann.login });
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.headers['cache-control'], 'no-store');
  // The mount takes any case, so the middleware has to as well.
  const shouted = await send(base, '/API/CIRCLES', { headers: ann.headers });
  assert.equal(shouted.status, 200);
  assert.equal(shouted.headers['cache-control'], 'no-store');

  const photo = await readPhoto(ann, annsListing, annsPhoto);
  assert.equal(photo.status, 200);
  assert.equal(photo.headers['cache-control'], 'private, max-age=31536000, immutable');
});

test('a guest gets no token and leaves no profile', async () => {
  assert.equal(guestSignIn.status, 403);
  assert.equal(guestSignIn.json.token, undefined);
  const { rows } = await db.query('SELECT 1 FROM profiles WHERE central_user_id = $1', [guestAccount.central_user_id]);
  assert.equal(rows.length, 0);
});

// Every GET the app has, as this person, with each of these ids for every :id and the circle in the
// query: the words `hidden` are in none of them. A new route that hands a listing out fails here
// without anyone naming it.
async function sees(who, circle, listing, photo, hidden, label) {
  for (const route of GET_ROUTES) {
    for (const id of new Set([circle.id, listing.id])) {
      const url = fillPath(route.path, { id, photoId: photo.id });
      for (const query of ['', `?circle_id=${circle.id}&direction=outgoing`]) {
        const r = await send(base, `${url}${query}`, { headers: who.headers });
        for (const text of hidden) assert.ok(!r.body.includes(text), `${label} read "${text}" at ${url}${query}`);
      }
    }
  }
}

test("someone from another circle can't reach this one by an id in a body or a query, and changed nothing", async () => {
  // What the walk can't name, since the id isn't in the path.
  assert.equal((await bob.as('GET', `/api/listings?circle_id=${annsCircle.id}`)).status, 403);
  assert.equal((await bob.as('POST', '/api/listings', { circle_id: annsCircle.id, kind: 'have', title: 'Planted by Bob' })).status, 403);
  assert.equal((await bob.as('POST', '/api/requests', { listing_id: annsListing.id, message: 'Planted by Bob' })).status, 403);
  // The walk's empty body stops at the route's own check of the status, so with a real one too.
  for (const status of ['accepted', 'declined', 'completed', 'cancelled']) {
    assert.equal((await bob.as('PUT', `/api/requests/${calsRequest.id}`, { status })).status, 403, status);
  }

  await sees(bob, annsCircle, annsListing, annsPhoto, [annsCircle.name, annsCircle.join_code, annsListing.title, annsListing.description, 'May I?'], 'a stranger');

  // Leaving takes out only the asker's own row, and Bob has none here.
  assert.equal((await leave(bob, annsCircle)).status, 200);
  const circle = await ann.as('GET', `/api/circles/${annsCircle.id}`);
  assert.deepEqual(circle.json.members.map((m) => m.central_user_id).sort(), [ann.user.central_user_id, cal.user.central_user_id].sort());

  // Everything the walk tried as Bob, by the ids of Ann's things, did nothing.
  const { json: { listings } } = await ann.as('GET', `/api/listings?circle_id=${annsCircle.id}`);
  assert.deepEqual(listings.map((l) => [l.id, l.title, l.description, l.photos]), [[annsListing.id, annsListing.title, annsListing.description, [{ id: annsPhoto.id }]]]);
  assert.equal((await readPhoto(ann, annsListing, annsPhoto)).status, 200);
  const { json: { requests } } = await ann.as('GET', '/api/requests');
  assert.deepEqual(requests.map((r) => [r.id, r.status, r.message]), [[calsRequest.id, 'pending', 'May I?']]);
});

test("a member can't change another member's listing", async () => {
  const url = `/api/listings/${annsListing.id}`;
  assert.equal((await cal.as('PUT', url, { title: 'Changed by Cal' })).status, 403);
  assert.equal((await cal.as('DELETE', url)).status, 403);
  assert.equal((await cal.as('DELETE', `${url}/photos/${annsPhoto.id}`)).status, 403);
  const res = await fetch(`${base}${url}/photos`, { method: 'POST', headers: { ...cal.headers, 'content-type': 'image/webp' }, body: WEBP });
  assert.equal(res.status, 403);
});

test('a listing reaches nobody once its owner has left the circle', async () => {
  const owner = await signUp();
  const stays = await signUp();
  const gone = await signUp();
  const circle = await newCircle(owner, 'A circle people leave');
  await join(stays, circle);
  await join(gone, circle);
  const listing = await newListing(owner, circle, 'A title nobody should see later', 'Words nobody should see later');
  const photo = await addPhoto(owner, listing);
  const hidden = [listing.title, listing.description];

  // While the owner is in the circle it does reach the others, so what follows proves something.
  const shown = (await stays.as('GET', `/api/listings?circle_id=${circle.id}`)).json.listings;
  assert.deepEqual(shown.map((l) => l.id), [listing.id]);
  assert.equal((await readPhoto(stays, listing, photo)).status, 200);

  assert.equal((await leave(gone, circle)).status, 200);
  assert.equal((await readPhoto(gone, listing, photo)).status, 403);
  assert.equal((await leave(owner, circle)).status, 200);

  assert.deepEqual((await stays.as('GET', `/api/listings?circle_id=${circle.id}`)).json.listings, []);
  assert.equal((await stays.as('GET', '/api/circles')).json.circles[0].listing_count, 0);
  assert.equal((await readPhoto(stays, listing, photo)).status, 404);
  assert.equal((await readPhoto(gone, listing, photo)).status, 404);
  assert.equal((await readPhoto(bob, listing, photo)).status, 404);
  assert.equal((await stays.as('POST', '/api/requests', { listing_id: listing.id, message: 'May I?' })).status, 409);

  await sees(stays, circle, listing, photo, hidden, 'someone still in the circle');
  await sees(gone, circle, listing, photo, hidden, 'someone who left it too');
  await sees(bob, circle, listing, photo, hidden, 'a stranger');

  // It stays the owner's own.
  assert.equal((await readPhoto(owner, listing, photo)).status, 200);
  const mine = (await owner.as('GET', '/api/listings/mine')).json.listings;
  assert.deepEqual(mine.map((l) => [l.id, l.owner_in_circle]), [[listing.id, false]]);
});
