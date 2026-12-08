/**
 * Where a person on X, Bluesky, or Mastodon can be seen on the web. The address is built here, from what the core
 * stored for them, never from a client or a model, and only from parts that pass these patterns.
 */
const X_NAME = /^[A-Za-z0-9_]{1,15}$/;
const HOST = /^(?=.{3,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const BLUESKY_DID = /^did:(?:plc:[a-z2-7]{24}|web:[A-Za-z0-9.-]{3,240})$/;
const MASTODON_NAME = /^[A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,62}[A-Za-z0-9_])?$/;

/**
 * `handle` is the one their newest post of their own gave, without its `@`. On Mastodon it says which server they're on,
 * as `name@server`, or just `name` for someone on the account's own server.
 */
export function profileUrl(network: string, config: Record<string, unknown>, handle: string | null): string | null {
  if (network === 'x') {
    const name = config.username;
    return typeof name === 'string' && X_NAME.test(name) ? `https://x.com/${name}` : null;
  }
  if (network === 'bluesky') {
    const actor = config.actor;
    // The stored DID stays right through a change of handle, and Bluesky's site takes either.
    return typeof actor === 'string' && (BLUESKY_DID.test(actor) || HOST.test(actor)) ? `https://bsky.app/profile/${actor}` : null;
  }
  if (network === 'mastodon' && handle) {
    const [name, server = config.instance] = handle.split('@');
    return name && MASTODON_NAME.test(name) && typeof server === 'string' && HOST.test(server) ? `https://${server.toLowerCase()}/@${name}` : null;
  }
  return null;
}
