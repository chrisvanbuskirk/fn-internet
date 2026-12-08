import { serveFeedRead } from './feed-reader.js';

/** The process a feed is read in, outside a packaged server, which starts itself with `--read-feed` instead. */
serveFeedRead();
