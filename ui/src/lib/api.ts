let base = '';

export function setApiBase(url: string): void {
  base = url.replace(/\/$/, '');
}

export function apiBase(): string {
  return base;
}

export function itemImage(id: string): string {
  return `${base}/api/v1/items/${encodeURIComponent(id)}/image`;
}

/** One of a post's images, by name. The server decides what address that is. */
export function postImage(id: string, slot: string): string {
  return `${base}/api/v1/items/${encodeURIComponent(id)}/images/${slot}`;
}

/** One of a conversation post's pictures, by the ref the server gave it and a slot name. */
export function threadImage(ref: string, slot: string): string {
  return `${base}/api/v1/thread-posts/${encodeURIComponent(ref)}/images/${slot}`;
}

/** One of a mention's pictures, by name. Only this computer gets these. */
export function inboxImage(id: string, slot: string): string {
  return `${base}/api/v1/inbox/${encodeURIComponent(id)}/images/${slot}`;
}

export function sourceAvatar(id: string): string {
  return `${base}/api/v1/sources/${encodeURIComponent(id)}/avatar`;
}

export function noteAudioUrl(id: string): string {
  return `${base}/api/v1/notes/${encodeURIComponent(id)}/audio`;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

export const isNotFound = (error: unknown): boolean => error instanceof ApiError && error.status === 404;

interface Options { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown; signal?: AbortSignal; keepalive?: boolean; idempotencyKey?: string }

export async function api<T>(path: string, { method = 'GET', body, signal, keepalive, idempotencyKey }: Options = {}): Promise<T> {
  const response = await fetch(`${base}/api/v1${path}`, {
    method, signal, keepalive, credentials: 'omit', cache: 'no-store',
    headers: method === 'GET' ? { Accept: 'application/json' } : {
      Accept: 'application/json', 'Content-Type': 'application/json', 'X-Fn-Internet': '1', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let data: unknown;
  try { data = await response.json(); }
  catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError('The local server returned an unexpected response. Please try again.', response.status);
  }
  if (!response.ok) {
    const payload = data as { error?: string; field?: string; code?: string };
    const message = payload.error || `The request could not be completed (${response.status}).`;
    const field = payload.field?.trim();
    throw new ApiError(field && !message.toLowerCase().includes(field.toLowerCase()) ? `${message} (${field})` : message, response.status, payload.code);
  }
  return data as T;
}

/** Sends a JSON POST expecting binary audio back, parsing JSON error responses into ApiError. */
export async function apiAudioBlob(path: string, { body, signal }: { body: unknown; signal?: AbortSignal }): Promise<Blob> {
  const response = await fetch(`${base}/api/v1${path}`, {
    method: 'POST',
    signal,
    credentials: 'omit',
    cache: 'no-store',
    headers: {
      Accept: 'audio/wav, audio/mpeg, application/json',
      'Content-Type': 'application/json',
      'X-Fn-Internet': '1',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    let payload: { error?: string; field?: string; code?: string } = {};
    try { payload = (await response.json()) as typeof payload; } catch { /* Non-JSON error body. */ }
    const message = payload.error || `The request could not be completed (${response.status}).`;
    const field = payload.field?.trim();
    throw new ApiError(field && !message.toLowerCase().includes(field.toLowerCase()) ? `${message} (${field})` : message, response.status, payload.code);
  }
  return response.blob();
}
