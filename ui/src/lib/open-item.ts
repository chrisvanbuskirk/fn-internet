import { useCallback } from 'react';
import type { Item } from '../../../src/core/types.ts';
import { api, isNotFound } from './api.ts';
import { openPage } from './browser.ts';
import { useApp } from './context.ts';
import { safeLink, youtubeUrlAt } from './links.ts';
import { usePodcastPlayback } from './podcast-playback.tsx';

export type OpenableItem = Pick<Item, 'id' | 'sourceId' | 'connectorId'> & Partial<Pick<Item, 'url'>> & Partial<Item>;

/**
 * Shared navigation helper for opening a library item or citation from Agent chats, Notes,
 * Transcript Search, and agent UI actions with uniform podcast-passage and YouTube-timestamp handling.
 */
export function useOpenItem() {
  const { fail, navigate } = useApp();
  const player = usePodcastPlayback();

  const openItem = useCallback((item: OpenableItem, seconds?: number) => {
    if (item.connectorId === 'podcast' && seconds !== undefined) {
      void player.openPassage(item as Item, seconds).catch(fail);
      return;
    }
    if (item.connectorId === 'youtube' && seconds !== undefined && item.url) {
      const ytUrl = youtubeUrlAt(item.url, seconds);
      if (ytUrl) { void openPage(ytUrl).catch(fail); return; }
    }
    navigate(item.connectorId === 'saved-page' ? 'saved' : `source/${encodeURIComponent(item.sourceId)}`, { item: item.id });
  }, [fail, navigate, player]);

  const openItemById = useCallback(async (id: string, seconds?: number) => {
    const item = await api<Item>(`/items/${encodeURIComponent(id)}`);
    openItem(item, seconds);
  }, [openItem]);

  const openCitation = useCallback((cited: { id: string; url: string; seconds?: number }) => {
    void api<Item>(`/items/${encodeURIComponent(cited.id)}`).then(item => openItem(item, cited.seconds), error => {
      if (!isNotFound(error)) { fail(error); return; }
      const link = cited.seconds !== undefined ? youtubeUrlAt(cited.url, cited.seconds) ?? safeLink(cited.url) : safeLink(cited.url);
      if (link) void openPage(link).catch(fail);
      else fail(new Error('That item is no longer in your library.'));
    });
  }, [fail, openItem]);

  return { openItem, openItemById, openCitation };
}
