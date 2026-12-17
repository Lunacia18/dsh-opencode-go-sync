import crypto from 'node:crypto'
import {
  DEFAULT_DISPLAY_NAME,
  DEFAULT_REASONING_EFFORTS,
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

function pickGoogleApiInfo(
  generateContent: LiveApiInfo | undefined,
  interactions: LiveApiInfo | undefined,
): LiveApiInfo | undefined {
  if (nonEmptyString(generateContent?.base_url) !== undefined) return generateContent
  if (nonEmptyString(interactions?.base_url) !== undefined) return interactions
  return generateContent ?? interactions
}

/** Map a live OpenCode Go chat model's `recommended_api`/`api` object to a DSH pi-ai wire protocol and `baseURL`. */
export function resolveOverflowProtocol(
  liveModel: Partial<LiveModelRecord> | null | undefined,
): ResolvedOverflowProtocol | undefined {
  const rec = nonEmptyString(liveModel?.recommended_api)
  const apis = isRecord(liveModel?.api) ? liveModel.api : {}

  const chatCompletions = readApiInfo(apis, 'chat-completions')
  const responses = readApiInfo(apis, 'responses')
  const messages = readApiInfo(apis, 'messages')
  const generateContent = readApiInfo(apis, 'generate-content')
  const interactions = readApiInfo(apis, 'interactions')

  if (rec !== undefined) {
    if (rec === 'chat-completions') {
      const spec = OVERFLOW_ROUTES['openai-completions']
      return {
        ...spec,
        baseURL: normalizeBaseUrl(chatCompletions?.base_url, spec.api, spec.defaultBaseURL),
        apiInfo: chatCompletions,
      }
    }
    if (rec === 'responses') {
      const spec = OVERFLOW_ROUTES['openai-responses']
      return {
        ...spec,
        baseURL: normalizeBaseUrl(responses?.base_url, spec.api, spec.defaultBaseURL),
        apiInfo: responses,
      }
    }
    if (rec === 'messages') {
      const spec = OVERFLOW_ROUTES['anthropic-messages']
      return {
        ...spec,
        baseURL: normalizeBaseUrl(messages?.base_url, spec.api, spec.defaultBaseURL),
        apiInfo: messages,
      }
    }
    if (rec === 'generate-content') {
      const spec = OVERFLOW_ROUTES['google-generative-ai']
      return {
        ...spec,
        baseURL: normalizeBaseUrl(generateContent?.base_url, spec.api, spec.defaultBaseURL),
        apiInfo: generateContent,
      }
    }
    if (rec === 'interactions') {
      // dsh-llm-pi-ai does not expose `google-interactions` (only `google-generative-ai`).
      // Prefer `generate-content` when it carries a usable base_url because it actually serves
      // the `google-generative-ai` wire protocol; otherwise fall back to `interactions`.
      const spec = OVERFLOW_ROUTES['google-generative-ai']
      const info = pickGoogleApiInfo(generateContent, interactions)
      return {
        ...spec,
        baseURL: normalizeBaseUrl(info?.base_url, spec.api, spec.defaultBaseURL),
        apiInfo: info,
      }
    }
    // Never silently reclassify an unknown recommended_api (e.g. a non-chat protocol)
    // just because an auxiliary entry happens to appear under `api`.
    return undefined
  }

  if (chatCompletions !== undefined) {
    const spec = OVERFLOW_ROUTES['openai-completions']
    return {
      ...spec,
      baseURL: normalizeBaseUrl(chatCompletions.base_url, spec.api, spec.defaultBaseURL),
      apiInfo: chatCompletions,
    }
  }
  if (responses !== undefined) {
    const spec = OVERFLOW_ROUTES['openai-responses']
    return {
      ...spec,
      baseURL: normalizeBaseUrl(responses.base_url, spec.api, spec.defaultBaseURL),
      apiInfo: responses,
    }
  }
  if (messages !== undefined) {
    const spec = OVERFLOW_ROUTES['anthropic-messages']
    return {
      ...spec,
      baseURL: normalizeBaseUrl(messages.base_url, spec.api, spec.defaultBaseURL),
      apiInfo: messages,
    }
  }
  if (generateContent !== undefined || interactions !== undefined) {
    const spec = OVERFLOW_ROUTES['google-generative-ai']
    const info = pickGoogleApiInfo(generateContent, interactions)
    return {
      ...spec,
      baseURL: normalizeBaseUrl(info?.base_url, spec.api, spec.defaultBaseURL),
      apiInfo: info,
    }
  }

  return undefined
}

function defaultReasoningEfforts(toggle: unknown): PiAiReasoningEfforts {
  if (toggle === false) {
    const { off: _omitted, ...activeOnly } = DEFAULT_REASONING_EFFORTS
    return activeOnly
  }
  return { ...DEFAULT_REASONING_EFFORTS }
}

/**
 * Translate live `capabilities.reasoning` (`effort` and `toggle`) into `dsh-llm-pi-ai`'s
 * `reasoningEfforts` dict.
 *
 * - When `supported === true` and `effort` is missing, empty, or contains only unrecognized
 *   values (e.g. `"default"`), falls back to the five base levels matching `pi-ai`'s default
 *   (omitting `off` when `toggle === false`).
 * - When `effort` explicitly names `off`/`none` with no active thinking level beyond `"off"`,
 *   returns `undefined` so the model is not downgraded by inventing unsupported levels.
 * - When `toggle === true` and at least one active level is present, declares `off: null`
 *   (unless `effort` already mapped `off`, e.g. `"none"`) so users can disable thinking.
 */
export function buildReasoningEfforts(
  liveModel: Partial<LiveModelRecord> | null | undefined,
  api: OverflowWireApi,
): PiAiReasoningEfforts | undefined {
  const reasoning = liveModel?.capabilities?.reasoning
  if (!isRecord(reasoning) || reasoning.supported !== true) return undefined

  const rawEfforts = Array.isArray(reasoning.effort) ? reasoning.effort : []
  if (rawEfforts.length === 0) {
    return defaultReasoningEfforts(reasoning.toggle)
  }

  const efforts: PiAiReasoningEfforts = {}
  let hasActiveLevel = false
  let hasExplicitOff = false

  for (const raw of rawEfforts) {
    if (typeof raw !== 'string') continue
    const normalized = raw.trim().toLowerCase()
    if (api === 'google-generative-ai') {
      if (normalized === 'none' || normalized === 'off') {
        efforts.off = null
        hasExplicitOff = true
        continue
      }
      if (isGeminiThinkingLevel(normalized)) {
        efforts[normalized] = normalized
        hasActiveLevel = true
      }
      continue
    }
    if (normalized === 'none' || normalized === 'off') {
      efforts.off = normalized === 'none' ? 'none' : null
      hasExplicitOff = true
      continue
    }
    if (isThinkingLevel(normalized)) {
      efforts[normalized] = normalized
      hasActiveLevel = true
    }
  }

  if (!hasActiveLevel) {
    return hasExplicitOff ? undefined : defaultReasoningEfforts(reasoning.toggle)
  }

  if (reasoning.toggle === true && efforts.off === undefined) {
    efforts.off = null
  }

  return efforts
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
  const id = String(liveModel?.id ?? '').toLowerCase()
  const family = String(liveModel?.family ?? '').toLowerCase()
  const isDeepSeek = id.startsWith('deepseek') || family.startsWith('deepseek')
  const compatibility = isRecord(apiInfo?.compatibility) ? apiInfo.compatibility : undefined
  // Align with pi-ai's builtin opencode-go catalog: only DeepSeek models enable
  // `requiresReasoningContentOnAssistantMessages` even when other families report
  // `reasoning_field: "reasoning_content"`.
  if (isDeepSeek && compatibility?.reasoning_field === 'reasoning_content') {
    compat.requiresReasoningContentOnAssistantMessages = true
  }
  if (isDeepSeek) {
    compat.thinkingFormat = 'deepseek'
  }
  return compat
}

function shortUrlHash(url: string): string {
  return crypto.createHash('sha256').update(url).digest('hex').slice(0, 8)
}

function formatEndpointLabel(url: string, canonicalUrl: string): string {
  try {
    const parsed = new URL(url)
    const canonical = new URL(canonicalUrl)
    const pathname = parsed.pathname.replace(/\/+$/, '')
    if (parsed.host !== canonical.host) {
      return parsed.host
    }
    return pathname.length > 0 ? `${parsed.host}${pathname}` : parsed.host
  } catch {
    return shortUrlHash(url)
  }
}

function resolveUniformOutput(outputs: readonly (number | undefined)[]): number | undefined {
  if (outputs.length === 0) return undefined
  const first = outputs[0]
  if (first === undefined) return undefined
  for (let i = 1; i < outputs.length; i++) {
    if (outputs[i] !== first) return undefined
  }
  return first
}

interface OverflowBucket {
  readonly baseProvider: OverflowProviderId
  readonly displayName: string
  readonly api: OverflowWireApi
  readonly baseURL: string
  readonly defaultBaseURL: string
  readonly models: PiAiModelProfile[]
  readonly outputs: Array<number | undefined>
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

  const overflowProfiles = new Map<string, PiAiProviderProfile>()
  const newByRoute: Record<string, string[]> = {}
  const skippedNewIds: string[] = []

  if (config.syncNewModels) {
    const byProtocol = new Map<OverflowProviderId, Map<string, OverflowBucket>>()
    for (const live of chatModels) {
      if (builtinIds.has(live.id)) continue
      const resolved = resolveOverflowProtocol(live)
      if (resolved === undefined) {
        skippedNewIds.push(live.id)
        continue
      }

      let byUrl = byProtocol.get(resolved.provider)
      if (byUrl === undefined) {
        byUrl = new Map<string, OverflowBucket>()
        byProtocol.set(resolved.provider, byUrl)
      }

      let bucket = byUrl.get(resolved.baseURL)
      if (bucket === undefined) {
        bucket = {
          baseProvider: resolved.provider,
          displayName: resolved.displayName,
          api: resolved.api,
          baseURL: resolved.baseURL,
          defaultBaseURL: resolved.defaultBaseURL,
          models: [],
          outputs: [],
        }
        byUrl.set(resolved.baseURL, bucket)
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
      bucket.outputs.push(liveOutput)
    }

    for (const byUrl of byProtocol.values()) {
      const buckets = [...byUrl.values()].filter(bucket => bucket.models.length > 0)
      if (buckets.length === 0) continue

      // Reserve the bare protocol route id strictly for `defaultBaseURL`; every non-default
      // endpoint gets a deterministic hash suffix so route keys never shift when upstream
      // reorders models or adds/removes another endpoint.
      const orderedBuckets = buckets.sort((left, right) => {
        const leftIsDefault = left.baseURL === left.defaultBaseURL
        const rightIsDefault = right.baseURL === right.defaultBaseURL
        if (leftIsDefault !== rightIsDefault) return leftIsDefault ? -1 : 1
        return left.baseURL.localeCompare(right.baseURL)
      })

      for (const bucket of orderedBuckets) {
        const isDefault = bucket.baseURL === bucket.defaultBaseURL
        const provider = isDefault
          ? bucket.baseProvider
          : `${bucket.baseProvider}-${shortUrlHash(bucket.baseURL)}`
        const routeDisplayName = isDefault
          ? bucket.displayName
          : `${bucket.displayName} · ${formatEndpointLabel(bucket.baseURL, bucket.defaultBaseURL)}`

        // When every model in the bucket shares the same output limit, declare it via
        // route-level `defaultMaxTokens` so dsh-llm-pi-ai sizes the models without turning
        // each entry's `maxTokens` into a per-request `configuredMaxTokens` cap.
        const uniformOutput = resolveUniformOutput(bucket.outputs)
        const models =
          uniformOutput === undefined
            ? bucket.models
            : bucket.models.map(({ maxTokens: _omitted, ...rest }) => rest)

        overflowProfiles.set(provider, {
          // Hand-declared overflow routes have no native pi-ai env discovery, so fall back to OPENCODE_API_KEY when blank.
          apiKeyEnv: apiKeyEnv ?? FALLBACK_OVERFLOW_API_KEY_ENV,
          displayName: routeDisplayName,
          api: bucket.api,
          baseURL: bucket.baseURL,
          ...(uniformOutput === undefined ? {} : { defaultMaxTokens: uniformOutput }),
          models,
        })
        newByRoute[provider] = models.map(model => model.id)
      }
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
      skippedNewIds,
      newByRoute,
    },
  }
}
