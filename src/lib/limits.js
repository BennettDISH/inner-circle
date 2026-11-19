// What one account can keep and send, shared by the server (409 past a cap, 400 past a length) and
// the pages (which warn from capNear on, so nobody hits a cap without a heads-up first). Each is
// well past what a friends-and-family circle uses; they are there so one account or script can't
// fill the database or the lists everyone loads.
export const TEXT_MAX = 5000; // a description, availability, or a request's message, in characters
export const TAGS_MAX = 10; // tags on one listing
export const TAG_MAX = 50; // characters in one tag
export const CIRCLES_MAX = 50; // circles one account is in
export const CIRCLES_MADE_MAX = 50; // circles one account has made (they stay after their maker leaves)
export const LISTINGS_MAX = 200; // listings one account has, in any circle, active or not
export const REQUESTS_PER_LISTING_DAY = 5; // requests one account sends for one listing in 24 hours
export const REQUESTS_PER_DAY = 50; // requests one account sends in 24 hours
export const PAGE_SIZE = 50; // a circle's listings and the request lists come this many at a time
export const MEMBERS_SHOWN = 200; // a circle's member list shows this many (the count is all of them)

/** True from 80% of a cap on: when the pages start to warn. */
export const capNear = ({ used, max }) => used >= Math.floor(max * 0.8);

export const num = (n) => Number(n).toLocaleString('en-US');

export const CIRCLES_FULL = `You're in ${CIRCLES_MAX} circles, the most one account can be in. Leave one to join or make another.`;
export const CIRCLES_MADE_FULL = `You've made ${CIRCLES_MADE_MAX} circles, the most one account can make.`;
export const LISTINGS_FULL = `You have ${LISTINGS_MAX} listings, the most one account can keep. Delete ones you no longer need (My Listings) to post more.`;
