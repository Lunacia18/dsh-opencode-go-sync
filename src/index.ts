import dns from 'node:dns'
import { resolvePluginConfig } from './config.ts'
import { PLUGIN_NAME } from './constants.ts'
import { createSyncRuntime } from './runtime.ts'
import type { PluginConfig, PluginContext } from './types.ts'

try {
  dns.setDefaultResultOrder('ipv4first')
} catch {
  // Ignore on runtimes that disallow changing DNS result ordering.
}

export const name = PLUGIN_NAME
export const inject = ['llm', 'piAiProviders'] as const

export { Config, DEFAULT_PLUGIN_CONFIG, resolvePluginConfig } from './config.ts'
export {
  DEFAULT_API_KEY_ENV,
  DEFAULT_DISPLAY_NAME,
  DEFAULT_MODELS_URL,
  DEFAULT_REASONING_EFFORTS,
  DEFAULT_REFRESH_INTERVAL_MINUTES,
  DEFAULT_REQUEST_TIMEOUT_MS,
  FALLBACK_OVERFLOW_API_KEY_ENV,
  LLM_PI_AI_NAMESPACE,
  MAX_REFRESH_INTERVAL_MINUTES,
  MAX_REQUEST_TIMEOUT_MS,
  MAX_RESPONSE_BYTES,
  MIN_REFRESH_INTERVAL_MINUTES,
  MIN_REQUEST_TIMEOUT_MS,
  OVERFLOW_ROUTES,
  PLUGIN_NAME,
  PRIMARY_PROVIDER,
} from './constants.ts'
export { defaultCachePath, readCachedModels, writeCachedModels } from './cache.ts'
export { fetchLiveModels } from './fetch.ts'
export { createSyncRuntime, type SyncRuntimeController } from './runtime.ts'
export {
  buildOverflowCompat,
  buildReasoningEfforts,
  buildSyncPlan,
  deriveInputModalities,
  extractChatModels,
  resolveOverflowProtocol,
} from './sync.ts'
export type * from './types.ts'

export function apply(ctx: PluginContext, config?: Partial<PluginConfig>): void {
  const resolved = resolvePluginConfig(config)
  if (!resolved.enabled) {
    ctx.logger.info(`${PLUGIN_NAME}: disabled by configuration`)
    return
  }

  ctx.effect(() => {
    const runtime = createSyncRuntime(ctx, resolved)
    return () => {
      runtime.dispose()
    }
  }, PLUGIN_NAME)
}
