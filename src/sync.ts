import {
  DEFAULT_DISPLAY_NAME,
  FALLBACK_OVERFLOW_API_KEY_ENV,
  OVERFLOW_ROUTES,
} from './constants.ts'
import type {
  BuildSyncPlanInput,
  LiveApiInfo,
  LiveChatModel,
  LiveModelRecord,
  ModelThinkingLevel,
  OverflowProviderId,
  OverflowWireApi,
  PiAiCompatProfile,
  PiAiModality,
  PiAiModelProfile,
  PiAiProviderProfile,
  PiAiReasoningEfforts,
  ResolvedOverflowProtocol,
  SyncPlan,
} from './types.ts'
import { isRecord, nonEmptyString, positiveInt, sameStringList } from './utils.ts'

const VALID_THINKING_LEVELS = new Set<string>(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
const GEMINI_THINKING_LEVELS = new Set<string>(['minimal', 'low', 'medium', 'high', 'xhigh'])

function isThinkingLevel(value: string): value is ModelThinkingLevel {
  return VALID_THINKING_LEVELS.has(value)
}

function isGeminiThinkingLevel(value: string): value is ModelThinkingLevel {
  return GEMINI_THINKING_LEVELS.has(value)
}

/**
 * Convert OpenCode Go `modalities.input` (e.g. `["text", "image/jpeg", "image/png"]`)
 * into pi-ai's modality vocabulary (`["text"]` or `["text", "image"]`).
 */
export function deriveInputModalities(rawInput: unknown): PiAiModality[] | undefined {
  if (!Array.isArray(rawInput) || rawInput.length === 0) return undefined
  let hasImage = false
  for (const item of rawInput) {
    if (typeof item !== 'string') continue
    if (item === 'image' || item.startsWith('image/')) {
      hasImage = true
      break
    }
  }
  return hasImage ? ['text', 'image'] : ['text']
}

/** Filter live `/models` payload to chat models only (excluding decision/classifier and embedding models). */
export function extractChatModels(payload: unknown): LiveChatModel[] {
  const list = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.data)
      ? payload.data
      : null
  if (list === null) return []

  const seen = new Set<string>()
  const models: LiveChatModel[] = []
  for (const item of list) {
    if (!isRecord(item)) continue
    const id = nonEmptyString(item.id)
    if (id === undefined || seen.has(id)) continue
    if (item.type !== 'chat') continue
    seen.add(id)
    models.push(
      item.id === id
        ? (item as LiveChatModel)
        : ({ ...item, id, type: 'chat' } as LiveChatModel),
    )
  }
  return models
}

/** Strip trailing slashes and (for Anthropic Messages) one trailing `/v1` segment. */
function normalizeBaseUrl(rawUrl: unknown, api: OverflowWireApi, fallback: string): string {
  const candidate = nonEmptyString(rawUrl)
  if (candidate === undefined) return fallback
  const trimmed = candidate.replace(/\/+$/, '')
  if (api === 'anthropic-messages' && trimmed.endsWith('/v1')) {
    return trimmed.slice(0, -3)
  }
  return trimmed
}

function readApiInfo(apis: Record<string, unknown>, key: string): LiveApiInfo | undefined {
  const entry = apis[key]
  return isRecord(entry) ? (entry as LiveApiInfo) : undefined
}

/** Map a live OpenCode Go chat model's `recommended_api`/`api` object to a DSH pi-ai wire protocol and `baseURL`. */
export function resolveOverflowProtocol(
  liveModel: Partial<LiveModelRecord> | null | undefined,
): ResolvedOverflowProtocol | undefined {
  const rec = nonEmptyString(liveModel?.recommended_api)
  const apis = isRecord(liveModel?.api) ? liveModel.api : {}

  const chatCompletions = readApiInfo(apis, 'chat-completions')
  if (rec === 'chat-completions' || (!rec && chatCompletions !== undefined)) {
    const spec = OVERFLOW_ROUTES['openai-completions']
    return {
      ...spec,
      baseURL: normalizeBaseUrl(chatCompletions?.base_url, spec.api, spec.defaultBaseURL),
      apiInfo: chatCompletions,
    }
  }

  const responses = readApiInfo(apis, 'responses')
  if (rec === 'responses' || (!rec && responses !== undefined)) {
    const spec = OVERFLOW_ROUTES['openai-responses']
    return {
      ...spec,
      baseURL: normalizeBaseUrl(responses?.base_url, spec.api, spec.defaultBaseURL),
      apiInfo: responses,
    }
  }

  const messages = readApiInfo(apis, 'messages')
  if (rec === 'messages' || (!rec && messages !== undefined)) {
    const spec = OVERFLOW_ROUTES['anthropic-messages']
    return {
      ...spec,
      baseURL: normalizeBaseUrl(messages?.base_url, spec.api, spec.defaultBaseURL),
      apiInfo: messages,
    }
  }

  const generateContent = readApiInfo(apis, 'generate-content')
  if (rec === 'generate-content' || rec === 'interactions' || generateContent !== undefined) {
    const spec = OVERFLOW_ROUTES['google-generative-ai']
    const info = generateContent ?? readApiInfo(apis, 'interactions')
    return {
      ...spec,
      baseURL: normalizeBaseUrl(info?.base_url, spec.api, spec.defaultBaseURL),
      apiInfo: info,
    }
  }

  return undefined
}

/**
 * Translate live `capabilities.reasoning.effort` into `dsh-llm-pi-ai`'s `reasoningEfforts` dict.
 * Returns `undefined` when no valid thinking level beyond `"off"` is declared.
 */
export function buildReasoningEfforts(
  liveModel: Partial<LiveModelRecord> | null | undefined,
  api: OverflowWireApi,
): PiAiReasoningEfforts | undefined {
  const reasoning = liveModel?.capabilities?.reasoning
  if (!isRecord(reasoning) || reasoning.supported !== true) return undefined
  const rawEfforts = Array.isArray(reasoning.effort) ? reasoning.effort : []
  const efforts: PiAiReasoningEfforts = {}
  let hasActiveLevel = false

  for (const raw of rawEfforts) {
    if (typeof raw !== 'string') continue
    const normalized = raw.trim().toLowerCase()
    if (api === 'google-generative-ai') {
      if (isGeminiThinkingLevel(normalized)) {
        efforts[normalized] = normalized
        hasActiveLevel = true
      }
      continue
    }
    if (normalized === 'none' || normalized === 'off') {
      efforts.off = normalized === 'none' ? 'none' : null
      continue
    }
    if (isThinkingLevel(normalized)) {
      efforts[normalized] = normalized
      hasActiveLevel = true
    }
  }

  return hasActiveLevel ? efforts : undefined
}

/**
 * Build protocol-legal compat switches for hand-declared overflow models
 * (only fields offered by `dsh-llm-pi-ai`'s compat gate).
 */
export function buildOverflowCompat(
  liveModel: Partial<LiveModelRecord> | null | undefined,
  api: OverflowWireApi,
  apiInfo: LiveApiInfo | undefined,
): PiAiCompatProfile | undefined {
  if (api !== 'openai-completions') return undefined
  const compat: PiAiCompatProfile = {
    supportsStore: false,
    supportsStrictMode: true,
    maxTokensField: 'max_tokens',
  }
  const compatibility = isRecord(apiInfo?.compatibility) ? apiInfo.compatibility : undefined
  if (compatibility?.reasoning_field === 'reasoning_content') {
    compat.requiresReasoningContentOnAssistantMessages = true
  }
  const id = String(liveModel?.id ?? '').toLowerCase()
  const family = String(liveModel?.family ?? '').toLowerCase()
  if (id.startsWith('deepseek') || family.startsWith('deepseek')) {
    compat.thinkingFormat = 'deepseek'
  }
  return compat
}

interface OverflowBucket {
  readonly provider: OverflowProviderId
  readonly displayName: string
  readonly api: OverflowWireApi
  readonly baseURL: string
  readonly models: PiAiModelProfile[]
}

/**
 * Build the desired provider profiles for `opencode-go` (primary) and any overflow
 * protocol routes for newly launched live models not yet in `pi-ai`'s builtin catalog.
 *
 * Returns `null` if the live payload is empty or matches zero builtin models, so callers
 * never replace a working route with a broken/empty catalog during an upstream outage.
 */
export function buildSyncPlan({ builtinModels, liveModels, config }: BuildSyncPlanInput): SyncPlan | null {
  const chatModels = extractChatModels(liveModels)
  if (chatModels.length === 0 || !Array.isArray(builtinModels) || builtinModels.length === 0) {
    return null
  }

  const liveById = new Map<string, LiveChatModel>(chatModels.map(model => [model.id, model]))
  const builtinIds = new Set<string>(builtinModels.map(model => model.id))

  const primaryModels: PiAiModelProfile[] = []
  const prunedIds: string[] = []
  const updatedIds: string[] = []

  for (const builtin of builtinModels) {
    const live = liveById.get(builtin.id)
    if (live === undefined) {
      if (config.pruneRemovedModels) {
        prunedIds.push(builtin.id)
        continue
      }
      primaryModels.push({ id: builtin.id })
      continue
    }

    const entry: PiAiModelProfile = { id: builtin.id }
    let changed = false

    const liveName = nonEmptyString(live.name)
    if (liveName !== undefined && liveName !== builtin.name) {
      entry.name = liveName
      changed = true
    }

    const liveContext = positiveInt(live.limit?.context)
    if (liveContext !== undefined && liveContext !== builtin.contextWindow) {
      entry.contextWindow = liveContext
      changed = true
    }

    // Only set maxTokens when it actually differs from the builtin catalog:
    // dsh-llm-pi-ai treats an explicit entry.maxTokens as a per-request cap default.
    const liveOutput = positiveInt(live.limit?.output)
    if (liveOutput !== undefined && liveOutput !== builtin.maxTokens) {
      entry.maxTokens = liveOutput
      changed = true
    }

    const liveInput = deriveInputModalities(live.modalities?.input)
    if (liveInput !== undefined && !sameStringList(liveInput, builtin.inputModalities)) {
      entry.input = liveInput
      changed = true
    }

    if (changed) updatedIds.push(builtin.id)
    primaryModels.push(entry)
  }

  // Safety guard: never wipe out the primary route if live data matches nothing.
  if (primaryModels.length === 0) {
    return null
  }

  const apiKeyEnv = nonEmptyString(config.apiKeyEnv)
  const displayName = nonEmptyString(config.displayName) ?? DEFAULT_DISPLAY_NAME
  const primaryProfile: PiAiProviderProfile = {
    ...(apiKeyEnv === undefined ? {} : { apiKeyEnv }),
    displayName,
    models: primaryModels,
  }

  const overflowProfiles = new Map<OverflowProviderId, PiAiProviderProfile>()
  const newByRoute: Record<string, string[]> = {}

  if (config.syncNewModels) {
    const grouped = new Map<OverflowProviderId, OverflowBucket>()
    for (const live of chatModels) {
      if (builtinIds.has(live.id)) continue
      const resolved = resolveOverflowProtocol(live)
      if (resolved === undefined) continue

      let bucket = grouped.get(resolved.provider)
      if (bucket === undefined) {
        bucket = {
          provider: resolved.provider,
          displayName: resolved.displayName,
          api: resolved.api,
          baseURL: resolved.baseURL,
          models: [],
        }
        grouped.set(resolved.provider, bucket)
      }

      const modelEntry: PiAiModelProfile = { id: live.id }
      const liveName = nonEmptyString(live.name)
      if (liveName !== undefined) modelEntry.name = liveName

      const liveContext = positiveInt(live.limit?.context)
      if (liveContext !== undefined) modelEntry.contextWindow = liveContext

      const liveOutput = positiveInt(live.limit?.output)
      if (liveOutput !== undefined) modelEntry.maxTokens = liveOutput

      const liveInput = deriveInputModalities(live.modalities?.input)
      if (liveInput !== undefined) modelEntry.input = liveInput

      const reasoningEfforts = buildReasoningEfforts(live, resolved.api)
      if (reasoningEfforts !== undefined) modelEntry.reasoningEfforts = reasoningEfforts

      const compat = buildOverflowCompat(live, resolved.api, resolved.apiInfo)
      if (compat !== undefined) modelEntry.compat = compat

      bucket.models.push(modelEntry)
    }

    for (const [provider, bucket] of grouped) {
      if (bucket.models.length === 0) continue
      overflowProfiles.set(provider, {
        // Hand-declared overflow routes have no native pi-ai env discovery, so fall back to OPENCODE_API_KEY when blank.
        apiKeyEnv: apiKeyEnv ?? FALLBACK_OVERFLOW_API_KEY_ENV,
        displayName: bucket.displayName,
        api: bucket.api,
        baseURL: bucket.baseURL,
        models: bucket.models,
      })
      newByRoute[provider] = bucket.models.map(model => model.id)
    }
  }

  return {
    primaryProfile,
    overflowProfiles,
    stats: {
      builtinCount: builtinModels.length,
      liveChatCount: chatModels.length,
      keptCount: primaryModels.length,
      prunedIds,
      updatedIds,
      newByRoute,
    },
  }
}
