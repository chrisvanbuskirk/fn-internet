import type { CredentialId } from './types.js';

export interface KeyProvider {
  id: 'anthropic' | 'brave' | 'firecrawl' | 'perplexity' | 'elevenlabs' | 'openai' | 'xai';
  name: string;
  /** Who receives the words, for saying so wherever they go out. */
  company: string;
  description: string;
  /** When fn internet uses the key, said in the provider's settings. */
  use: string;
  credentialId: CredentialId;
  setupUrl: string;
  /** What a use costs, from the company's own pricing page on the date beside it. Each charges the person's own account. */
  price: string;
  /** Nothing uses the key yet, so it's only worth showing to someone who has saved one. */
  planned?: true;
}

const searchUse = (company: string) => `Runs at once when you name ${company} in a message with your own search words, or after you approve a confirmation card showing the exact query and price by default (unless you turn off web search confirmation in Settings).`;
// Saved for speech that's planned in the to-do. Only a person's test sends one, to its company's free account read, and nothing else may until a feature that does is reviewed.
const SPEECH_USE = 'Nothing uses this key yet but Test key. Reading articles aloud and podcasts in other languages are planned.';

/** Services connected with the person's own API key. Search providers require a confirmation card by default unless named with the person's own words or the host skips web search confirmation. */
export const KEY_PROVIDERS: readonly KeyProvider[] = [
  // Anthropic API key passed only to the user's local Claude Code CLI (ANTHROPIC_API_KEY) and the free models check.
  { id: 'anthropic', name: 'Anthropic', company: 'Anthropic', description: 'Claude API key for Claude Code', use: 'Passed to your installed Claude Code as ANTHROPIC_API_KEY instead of your Claude account login, with a $0.50 limit per turn ($0.25 per search). Required for scheduled Claude automations.', credentialId: 'anthropic.apiKey', setupUrl: 'https://console.anthropic.com/settings/keys', price: 'Billed to your Anthropic Console account at API rates, capped at $0.50 per turn and $0.25 per web search.' },
  // Prices from each company's pricing page on November 5, 2026.
  { id: 'brave', name: 'Brave Search', company: 'Brave', description: 'Web search', use: searchUse('Brave'), credentialId: 'brave.apiKey', setupUrl: 'https://api-dashboard.search.brave.com/app/keys', price: 'Brave charges $0.005 a search, after $5 of free searches each month.' },
  { id: 'firecrawl', name: 'Firecrawl', company: 'Firecrawl', description: 'Web search and page reading', use: searchUse('Firecrawl'), credentialId: 'firecrawl.apiKey', setupUrl: 'https://www.firecrawl.dev/app/api-keys', price: 'Firecrawl takes 2 credits a search and 1 a page, at most $0.01 and $0.005. Its free plan has 1,000 credits a month.' },
  { id: 'perplexity', name: 'Perplexity', company: 'Perplexity', description: 'Web search', use: searchUse('Perplexity'), credentialId: 'perplexity.apiKey', setupUrl: 'https://console.perplexity.ai/project/keys', price: 'Perplexity charges $0.005 a search.' },
  // Prices from elevenlabs.io/pricing/api, OpenAI's pricing and deprecations pages, and docs.x.ai/docs/pricing on November 24, 2026.
  { id: 'elevenlabs', name: 'ElevenLabs', company: 'ElevenLabs', description: 'Podcast transcription and speech', use: 'Used only when you click Transcribe with ElevenLabs on a podcast episode (sends audio and title), read an article or answer aloud after confirming the cost, load your ElevenLabs voices or models, generate an audio briefing for a note on this computer (sends plain text, up to 10,000 characters), or run Test key.', credentialId: 'elevenlabs.apiKey', setupUrl: 'https://elevenlabs.io/app/api/api-keys', price: 'ElevenLabs Scribe v3 takes 330 credits a minute (~$0.22 an hour on standard plans; keyterms and speaker name inference add a small surcharge). Reading aloud and audio briefings default to Flash v2.5 at 0.5× credits (~$0.04 per 1,000 characters on API rates, up to ~$0.15 on smaller tiers) and also support Multilingual v2 or v3 at 1× credits (up to ~$0.30 per 1,000 characters). Loading your voices and models is free.' },
  { id: 'openai', name: 'OpenAI', company: 'OpenAI', description: 'Speech and translation', use: 'Used only when you read an article or answer aloud after confirming the cost, generate an audio briefing for a note on this computer (sends plain text, up to 4,000 characters), or run Test key. Uses your OpenAI API key, separate from a ChatGPT or Codex subscription.', credentialId: 'openai.apiKey', setupUrl: 'https://platform.openai.com/api-keys', price: 'OpenAI Realtime (gpt-realtime-2.1-mini) charges $0.60 per 1M text input tokens and $20 per 1M audio output tokens (at most ~$0.09 per 4,000-character clip), billed to your OpenAI API account.' },
  { id: 'xai', name: 'xAI', company: 'xAI', description: 'Speech and translation', use: SPEECH_USE, credentialId: 'xai.apiKey', setupUrl: 'https://console.x.ai/team/default/api-keys', price: 'xAI charges $15 for each million characters of speech, in 20 languages. Translating with grok-4.3 costs $1.25 for each million tokens in and $2.50 out.', planned: true },
];

export function isProviderKey(id: string): boolean {
  return KEY_PROVIDERS.some(provider => provider.credentialId === id);
}
