import { defaultCachePath, readCachedModels, writeCachedModels } from './cache.ts'
import {
  LLM_PI_AI_NAMESPACE,
  MIN_REFRESH_INTERVAL_MINUTES,
  PLUGIN_NAME,
  PRIMARY_PROVIDER,
} from './constants.ts'
import { fetchLiveModels } from './fetch.ts'
import { buildSyncPlan } from './sync.ts'
import type {
  BuiltinModel,
  LiveChatModel,
  PiAiProviderProfile,
  PiAiProviderRegistration,
  PluginConfig,
  PluginContext,
  SyncReason,
  SyncRuntimeOptions,
  SyncSource,
} from './types.ts'
import { formatErrorMessage } from './utils.ts'

export interface SyncRuntimeController {
  /** Resolves once the initial cache load + startup remote sync finishes (or aborts). */
  readonly ready: Promise<void>
  /** Stop background refresh, abort in-flight requests, and withdraw all registered routes. */
  dispose(): void
}

/**
 * Start the OpenCode Go sync loop and return a controller whose `dispose()` withdraws
 * every registered `piAiProviders` route and stops background timers.
 */
export function createSyncRuntime(
  ctx: PluginContext,
  config: PluginConfig,
  options: SyncRuntimeOptions = {},
): SyncRuntimeController {
  const cachePath = options.cachePath ?? defaultCachePath()
  const fetchImpl = options.fetchImpl
  const handles = new Map<string, PiAiProviderRegistration>()
  const serialized = new Map<string, string>()
  const ac = new AbortController()

  let builtinModels: readonly BuiltinModel[] | null = null
  let lastSummary = ''
  let active = true
  let inFlight = false
  let timer: ReturnType<typeof setInterval> | null = null

  const disposeAllHandles = (): void => {
    for (const handle of handles.values()) {
      try {
        handle()
      } catch {
        // Ignore individual withdrawal errors during teardown.
      }
    }
    handles.clear()
    serialized.clear()
  }

  const applyRoutes = (desiredRoutes: ReadonlyMap<string, PiAiProviderProfile>): void => {
    // Withdraw any overflow routes no longer needed (e.g. after a dsh-update adds models to pi-ai).
    for (const [provider, handle] of [...handles.entries()]) {
      if (!desiredRoutes.has(provider)) {
        try {
          handle()
        } catch {
          // Ignore withdrawal errors when retiring an overflow route.
        }
        handles.delete(provider)
        serialized.delete(provider)
      }
    }

    for (const [provider, profile] of desiredRoutes) {
      const nextJson = JSON.stringify(profile)
      if (serialized.get(provider) === nextJson) continue

      try {
        const existing = handles.get(provider)
        if (existing !== undefined) {
          existing.replace(profile)
        } else {
          const handle = ctx.piAiProviders.register(provider, profile)
          handles.set(provider, handle)
        }
        serialized.set(provider, nextJson)
      } catch (error) {
        ctx.logger.warn(`${PLUGIN_NAME}: failed to apply route "${provider}" (${formatErrorMessage(error)})`)
      }
    }
  }

  const applyLiveModels = (liveModels: readonly LiveChatModel[], source: SyncSource): boolean => {
    if (builtinModels === null || builtinModels.length === 0) return false
    const plan = buildSyncPlan({ builtinModels, liveModels, config })
    if (plan === null) return false

    const desired = new Map<string, PiAiProviderProfile>()
    desired.set(PRIMARY_PROVIDER, plan.primaryProfile)
    for (const [provider, profile] of plan.overflowProfiles) {
      desired.set(provider, profile)
    }
    applyRoutes(desired)

    const { stats } = plan
    const summary = JSON.stringify({
      kept: stats.keptCount,
      updated: stats.updatedIds,
      pruned: stats.prunedIds,
      newByRoute: stats.newByRoute,
    })
    if (summary !== lastSummary) {
      lastSummary = summary
      const extras = Object.entries(stats.newByRoute)
        .map(([route, ids]) => `${route}=[${ids.join(', ')}]`)
        .join('; ')
      ctx.logger.info(
        `${PLUGIN_NAME} (${source}): synced ${stats.keptCount}/${stats.builtinCount} builtin models`
        + (stats.updatedIds.length > 0 ? `, updated=[${stats.updatedIds.join(', ')}]` : '')
        + (stats.prunedIds.length > 0 ? `, pruned=[${stats.prunedIds.join(', ')}]` : '')
        + (extras.length > 0 ? `, extra routes: ${extras}` : ''),
      )
    }
    return true
  }

  const syncFromRemote = async (reason: SyncReason): Promise<void> => {
    if (!active || inFlight) return
    inFlight = true
    try {
      if (builtinModels === null) {
        builtinModels = await ctx.llm.discoverModels(
          LLM_PI_AI_NAMESPACE,
          { provider: PRIMARY_PROVIDER },
          ac.signal,
        )
      }
      const liveModels = await fetchLiveModels(config.modelsUrl, {
        timeoutMs: config.requestTimeoutMs,
        signal: ac.signal,
        fetchImpl,
      })
      if (!active) return
      writeCachedModels(cachePath, liveModels)
      applyLiveModels(liveModels, reason)
    } catch (error) {
      if (!active || ac.signal.aborted) return
      ctx.logger.warn(
        `${PLUGIN_NAME} (${reason}): live sync failed (${formatErrorMessage(error)}); keeping current catalog`,
      )
    } finally {
      inFlight = false
    }
  }

  const init = async (): Promise<void> => {
    try {
      builtinModels = await ctx.llm.discoverModels(
        LLM_PI_AI_NAMESPACE,
        { provider: PRIMARY_PROVIDER },
        ac.signal,
      )
      if (!active) return
      const cached = readCachedModels(cachePath)
      if (cached !== null) {
        try {
          applyLiveModels(cached, 'cache')
        } catch (error) {
          ctx.logger.warn(`${PLUGIN_NAME} (cache): failed to apply cached snapshot (${formatErrorMessage(error)})`)
        }
      }
    } catch (error) {
      if (!active || ac.signal.aborted) return
      ctx.logger.warn(`${PLUGIN_NAME}: failed to read builtin opencode-go catalog (${formatErrorMessage(error)})`)
      return
    }

    await syncFromRemote('startup')
    if (!active) return
    const intervalMs = Math.max(MIN_REFRESH_INTERVAL_MINUTES, config.refreshIntervalMinutes) * 60_000
    timer = setInterval(() => {
      void syncFromRemote('periodic')
    }, intervalMs)
    timer.unref?.()
  }

  const ready = init()

  const dispose = (): void => {
    if (!active) return
    active = false
    ac.abort(`${PLUGIN_NAME} disposed`)
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
    disposeAllHandles()
  }

  return { ready, dispose }
}
