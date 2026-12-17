/**
 * Domain types, OpenCode Go wire shapes, and minimal structural DSH host contracts.
 *
 * Kept free of runtime imports from `@deepseek-ai/*` host packages so the plugin
 * ships with zero runtime dependencies and stays cleanly testable offline.
 * @module dsh-opencode-go-sync/types
 */

export type PiAiModality = 'text' | 'image'

export type ModelThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export type PiAiReasoningEfforts = Partial<Record<ModelThinkingLevel, string | null>>

export type OverflowWireApi =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-generative-ai'

export type OverflowProviderId =
  | 'opencode-go-openai'
  | 'opencode-go-responses'
  | 'opencode-go-anthropic'
  | 'opencode-go-google'

export interface OverflowRouteSpec {
  readonly provider: OverflowProviderId
  readonly displayName: string
  readonly api: OverflowWireApi
  readonly defaultBaseURL: string
}

export interface PiAiCompatProfile {
  supportsStore?: boolean
  supportsStrictMode?: boolean
  maxTokensField?: 'max_tokens' | 'max_completion_tokens'
  requiresReasoningContentOnAssistantMessages?: boolean
  thinkingFormat?: 'deepseek'
}

export interface PiAiModelProfile {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  input?: PiAiModality[]
  reasoningEfforts?: false | PiAiReasoningEfforts
  compat?: PiAiCompatProfile
}

export interface PiAiProviderProfile {
  apiKeyEnv?: string
  displayName?: string
  api?: string
  baseURL?: string
  defaultMaxTokens?: number
  models?: PiAiModelProfile[]
}

/** Structural subset of `LlmDiscoveredModel` returned by `ctx.llm.discoverModels`. */
export interface BuiltinModel {
  readonly id: string
  readonly name?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly inputModalities?: readonly string[]
}

export interface LiveApiCompatibility {
  readonly reasoning_field?: unknown
}

export interface LiveApiInfo {
  readonly base_url?: unknown
  readonly compatibility?: LiveApiCompatibility | null
}

export interface LiveReasoningCapabilities {
  readonly supported?: unknown
  readonly effort?: unknown
  readonly toggle?: unknown
}

export interface LiveModelCapabilities {
  readonly reasoning?: LiveReasoningCapabilities | null
}

export interface LiveModelLimits {
  readonly context?: unknown
  readonly output?: unknown
}

export interface LiveModelModalities {
  readonly input?: unknown
  readonly output?: unknown
}

export interface LiveModelRecord {
  readonly id: string
  readonly type?: unknown
  readonly name?: unknown
  readonly family?: unknown
  readonly limit?: LiveModelLimits | null
  readonly modalities?: LiveModelModalities | null
  readonly capabilities?: LiveModelCapabilities | null
  readonly recommended_api?: unknown
  readonly api?: Readonly<Record<string, LiveApiInfo | undefined>> | null
  readonly [key: string]: unknown
}

export interface LiveChatModel extends LiveModelRecord {
  readonly type: 'chat'
}

export interface ResolvedOverflowProtocol extends OverflowRouteSpec {
  readonly baseURL: string
  readonly apiInfo: LiveApiInfo | undefined
}

export interface SyncPlanConfig {
  readonly apiKeyEnv: string
  readonly displayName: string
  readonly syncNewModels: boolean
  readonly pruneRemovedModels: boolean
}

export interface PluginConfig extends SyncPlanConfig {
  readonly enabled: boolean
  readonly modelsUrl: string
  readonly refreshIntervalMinutes: number
  readonly requestTimeoutMs: number
}

export interface BuildSyncPlanInput {
  readonly builtinModels: readonly BuiltinModel[]
  readonly liveModels: unknown
  readonly config: SyncPlanConfig
}

export interface SyncPlanStats {
  readonly builtinCount: number
  readonly liveChatCount: number
  readonly keptCount: number
  readonly prunedIds: readonly string[]
  readonly updatedIds: readonly string[]
  readonly skippedNewIds: readonly string[]
  readonly newByRoute: Readonly<Record<string, readonly string[]>>
}

export interface SyncPlan {
  readonly primaryProfile: PiAiProviderProfile
  readonly overflowProfiles: ReadonlyMap<string, PiAiProviderProfile>
  readonly stats: SyncPlanStats
}

export type SyncSource = 'cache' | 'startup' | 'periodic'

export type SyncReason = 'startup' | 'periodic'

export interface PiAiProviderRegistration {
  (): void
  replace(profile: PiAiProviderProfile): void
}

export interface PiAiProvidersService {
  register(provider: string, profile: PiAiProviderProfile): PiAiProviderRegistration
}

export interface LlmModelDiscoveryRequest {
  readonly provider?: string
}

export interface LlmService {
  discoverModels(
    settingsNs: string,
    request: LlmModelDiscoveryRequest,
    signal?: AbortSignal,
  ): Promise<readonly BuiltinModel[]>
}

export interface PluginLogger {
  info(message: string, ...args: unknown[]): void
  warn(message: string, ...args: unknown[]): void
  debug?(message: string, ...args: unknown[]): void
}

export type EffectDisposer = () => void | Promise<void>

export interface PluginContext {
  readonly llm: LlmService
  readonly piAiProviders: PiAiProvidersService
  readonly logger: PluginLogger
  effect(execute: () => EffectDisposer | Iterable<EffectDisposer> | void, label?: string): unknown
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface FetchLiveModelsOptions {
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
  readonly fetchImpl?: FetchLike
}

export interface SyncRuntimeOptions {
  readonly cachePath?: string
  readonly fetchImpl?: FetchLike
}
