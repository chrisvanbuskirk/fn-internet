/** How a chat keeps an answer that was stopped part way, and one stopped before it said anything. */
export const STOPPED_BEFORE_FINISHING = 'Stopped before finishing.';
export const STOPPED_BEFORE_ANSWERING = 'Stopped before answering.';

/** Whether an answer ended because it was stopped. Nothing went wrong, so it isn't shown as a failure. */
export const wasStopped = (error: string | null | undefined): boolean => error === STOPPED_BEFORE_FINISHING || error === STOPPED_BEFORE_ANSWERING;
