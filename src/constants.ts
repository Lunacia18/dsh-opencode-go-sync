import type { OverflowRouteSpec, OverflowWireApi, PiAiReasoningEfforts } from './types.ts'

export const PLUGIN_NAME = 'opencode-go-sync'
export const LLM_PI_AI_NAMESPACE = 'llm-pi-ai'
export const PRIMARY_PROVIDER = 'opencode-go'

export const DEFAULT_DISPLAY_NAME = 'OpenCode Go'
export const DEFAULT_API_KEY_ENV = 'OPENCODE_GO_API_KEY'
export const FALLBACK_OVERFLOW_API_KEY_ENV = 'OPENCODE_API_KEY'
export const DEFAULT_MODELS_URL = 'https://opencode.ai/inference/go/openai/v1/models'

export const DEFAULT_REFRESH_INTERVAL_MINUTES = 60
export const MIN_REFRESH_INTERVAL_MINUTES = 5
export const MAX_REFRESH_INTERVAL_MINUTES = 1440

export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
export const MIN_REQUEST_TIMEOUT_MS = 1_000
export const MAX_REQUEST_TIMEOUT_MS = 60_000

export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024

/**
 * Default reasoning levels matching pi-ai's `getSupportedThinkingLevels` when a
 * reasoning model omits `thinkingLevelMap` (the five base levels, without `xhigh`/`max`).
 */
export const DEFAULT_REASONING_EFFORTS: Readonly<PiAiReasoningEfforts> = Object.freeze({
  off: null,
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
})

export const OVERFLOW_ROUTES: Readonly<Record<OverflowWireApi, OverflowRouteSpec>> = Object.freeze({
  'openai-completions': Object.freeze({
    provider: 'opencode-go-openai',
    displayName: 'OpenCode Go (New · Chat)',
    api: 'openai-completions',
    defaultBaseURL: 'https://opencode.ai/inference/go/openai/v1',
  }),
  'openai-responses': Object.freeze({
    provider: 'opencode-go-responses',
    displayName: 'OpenCode Go (New · Responses)',
    api: 'openai-responses',
    defaultBaseURL: 'https://opencode.ai/inference/go/openai/v1',
  }),
  'anthropic-messages': Object.freeze({
    provider: 'opencode-go-anthropic',
    displayName: 'OpenCode Go (New · Anthropic)',
    api: 'anthropic-messages',
    defaultBaseURL: 'https://opencode.ai/inference/go/anthropic',
  }),
  'google-generative-ai': Object.freeze({
    provider: 'opencode-go-google',
    displayName: 'OpenCode Go (New · Google)',
    api: 'google-generative-ai',
    defaultBaseURL: 'https://opencode.ai/inference/go/google/v1beta',
  }),
})
