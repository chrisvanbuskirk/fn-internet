import { rssConnector } from './connectors/rss.js';
import { youtubeConnector } from './connectors/youtube.js';
import { podcastConnector } from './connectors/podcast.js';
import { xConnector } from './connectors/x.js';
import { blueskyConnector } from './connectors/bluesky.js';
import { mastodonConnector } from './connectors/mastodon.js';
import { anyReachable } from './connectors/http.js';
import { Agent } from './core/agent.js';
import { ClaudeCodeRuntime } from './core/agent-claude.js';
import { CodexRuntime } from './core/agent-codex.js';
import { GrokRuntime } from './core/agent-grok.js';
import { LocalModelRuntime } from './core/agent-local.js';
import { AgentCliDetector, validateAgentCliPath, type AgentCliPaths } from './core/agent-clis.js';
import { InternetService } from './core/service.js';
import { join } from 'node:path';

export { InternetService, defaultDataDir } from './core/service.js';
export type * from './core/types.js';

/** Explicit connector registry. Adding a connector never needs CLI or MCP business logic. */
export function createService(dataDir?: string): InternetService {
  const service = new InternetService(dataDir, [rssConnector, youtubeConnector, podcastConnector, xConnector, blueskyConnector, mastodonConnector]);
  service.reach = anyReachable;
  return service;
}

/** The agent and the check for its CLIs, for the server, CLI, and MCP server to share. */
export function createAgent(service: InternetService, options: { paths?: AgentCliPaths; appVersion?: string } = {}): { agent: Agent; detector: AgentCliDetector } {
  // The window sets these through the shell's settings. Other programs on this computer can set them here.
  const fromEnvironment: AgentCliPaths = {
    ...(process.env.FN_INTERNET_CLAUDE_PATH ? { claude: validateAgentCliPath(process.env.FN_INTERNET_CLAUDE_PATH) } : {}),
    ...(process.env.FN_INTERNET_CODEX_PATH ? { codex: validateAgentCliPath(process.env.FN_INTERNET_CODEX_PATH) } : {}),
    ...(process.env.FN_INTERNET_GROK_PATH ? { grok: validateAgentCliPath(process.env.FN_INTERNET_GROK_PATH) } : {}),
  };
  const workDirectory = join(service.dataDirectory, 'agent-cli-empty');
  const detector = new AgentCliDetector({ workDirectory, paths: { ...fromEnvironment, ...options.paths } });
  const shared = { detector, workDirectory, ...(options.appVersion ? { appVersion: options.appVersion } : {}) };
  const localModel = new LocalModelRuntime({
    source: {
      config: () => service.localModelSettings(),
      apiKey: () => service.localModelApiKeyStatus(),
      generation: () => service.localModelGeneration(),
    },
  });
  return { detector, agent: new Agent(service, { runtimes: [new ClaudeCodeRuntime({ ...shared, apiKey: () => service.claudeApiKey(), apiKeyLocked: () => service.claudeApiKeyLocked() }), new CodexRuntime(shared), new GrokRuntime(shared), localModel] }) };
}
