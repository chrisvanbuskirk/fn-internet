/** What a failed connection says about where it failed, for a refresh to act on and a person to read. */

// Node names the call that failed. These two come before anything is sent.
const BEFORE_SENDING: ReadonlySet<unknown> = new Set(['getaddrinfo', 'connect']);

/**
 * Whether a request failed looking up the address or opening the connection, so nothing was sent and nothing could have
 * been charged. A timeout or a dropped connection isn't one, because the request may have arrived.
 */
export function neverConnected(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ('neverConnected' in error) return error.neverConnected === true;
  if ('syscall' in error && BEFORE_SENDING.has(error.syscall)) return true;
  return error.cause !== undefined && neverConnected(error.cause);
}

const WORDS: Readonly<Record<string, string>> = {
  ENOTFOUND: 'The address couldn\'t be found. The site may have moved or closed.',
  EAI_AGAIN: 'The address couldn\'t be looked up just now.',
  ECONNREFUSED: 'The site refused the connection.',
  ECONNRESET: 'The site dropped the connection.',
  EPIPE: 'The site dropped the connection.',
  ETIMEDOUT: 'The site took too long to answer.',
  ENETUNREACH: 'The site couldn\'t be reached from this computer.',
  EHOSTUNREACH: 'The site couldn\'t be reached from this computer.',
  EHOSTDOWN: 'The site couldn\'t be reached from this computer.',
  ENETDOWN: 'The site couldn\'t be reached from this computer.',
  EADDRNOTAVAIL: 'The site couldn\'t be reached from this computer.',
  EPROTO: 'A secure connection to the site couldn\'t be made.',
  CERT_HAS_EXPIRED: 'The site\'s security certificate has expired.',
  ERR_TLS_CERT_ALTNAME_INVALID: 'The site\'s security certificate is for a different address.',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'The site\'s security certificate couldn\'t be trusted.',
  SELF_SIGNED_CERT_IN_CHAIN: 'The site\'s security certificate couldn\'t be trusted.',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'The site\'s security certificate couldn\'t be trusted.',
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'The site\'s security certificate couldn\'t be trusted.',
};

/** A sentence for a connection that failed, in place of Node's own code and address, or null for any other error. */
export function networkWords(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  if (error.name === 'TimeoutError') return WORDS.ETIMEDOUT!;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
  if (Object.hasOwn(WORDS, code)) return WORDS[code]!;
  if (code.startsWith('ERR_SSL_')) return WORDS.EPROTO!;
  return error.cause === undefined ? null : networkWords(error.cause);
}
