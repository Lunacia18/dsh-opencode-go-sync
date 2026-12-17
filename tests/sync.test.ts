import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildOverflowCompat,
  buildReasoningEfforts,
  buildSyncPlan,
  DEFAULT_REASONING_EFFORTS,
  defaultCachePath,
  deriveInputModalities,
  extractChatModels,
  readCachedModels,
  resolveOverflowProtocol,
  writeCachedModels,
  type BuiltinModel,
  type SyncPlanConfig,
} from '../src/index.ts'

const BASE_CONFIG: SyncPlanConfig = {
  apiKeyEnv: 'OPENCODE_GO_API_KEY',
  displayName: 'OpenCode Go',
  syncNewModels: true,
  pruneRemovedModels: true,
}

const SAMPLE_BUILTIN: readonly BuiltinModel[] = [
  {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash 1017',
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    inputModalities: ['text', 'image'],
  },
  {
    id: 'mimo-v2.6-flash',
    name: 'MiMo-V2.6-Flash',
    contextWindow: 1_048_576,
    maxTokens: 131_072,
    inputModalities: ['text', 'image'],
  },
  {
    id: 'muse-ember-1.1-free',
    name: 'Muse Ember 1.1 Free',
    contextWindow: 1_048_576,
    maxTokens: 270_000,
    inputModalities: ['text', 'image'],
  },
]

const SAMPLE_LIVE = {
  data: [
    {
      id: 'deepseek-v4.1-flash',
      type: 'chat',
      name: 'DeepSeek V4.1 Flash 1214',
      limit: { context: 1_000_000, output: 384_000 },
      modalities: { input: ['text', 'image/jpeg', 'image/png'], output: ['text'] },
      recommended_api: 'chat-completions',
    },
    {
      id: 'mimo-v2.6-flash',
      type: 'chat',
      name: 'MiMo-V2.6-Flash',
      limit: { context: 1_048_576, output: 131_072 },
      modalities: { input: ['text', 'image/png', 'audio/mp3'], output: ['text'] },
      recommended_api: 'chat-completions',
    },
    {
      id: 'deepseek-v4.1-flash-fast',
      type: 'chat',
      name: 'DeepSeek V4.1 Flash 1214 Fast',
      family: 'deepseek-flash',
      limit: { context: 1_000_000, output: 384_000 },
      modalities: { input: ['text', 'image/png'], output: ['text'] },
      capabilities: { reasoning: { supported: true, effort: ['low', 'high', 'max'] } },
      recommended_api: 'chat-completions',
      api: {
        'chat-completions': {
          base_url: 'https://opencode.ai/inference/go/openai/v1',
          compatibility: { reasoning_field: 'reasoning_content' },
        },
      },
    },
    {
      id: 'muse-ember-1.1',
      type: 'chat',
      name: 'Muse Ember 1.1',
      limit: { context: 1_048_576, output: 270_000 },
      modalities: { input: ['text', 'image/png'], output: ['text'] },
      capabilities: {
        reasoning: { supported: true, effort: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] },
      },
      recommended_api: 'responses',
      api: {
        responses: {
          base_url: 'https://opencode.ai/inference/go/openai/v1',
        },
      },
    },
    {
      id: 'text-embedding-3-small',
      type: 'embedding',
      name: 'text-embedding-3-small',
      recommended_api: 'embeddings',
    },
    {
      id: 'gemini-decision-2',
      type: 'decision',
      name: 'Gemini Decision 2',
      recommended_api: 'systemone',
    },
  ],
}

describe('sync planning', () => {
  it('keeps only chat models, trims whitespace, and deduplicates ids', () => {
    const models = extractChatModels({
      data: [
        ...SAMPLE_LIVE.data,
        { id: ' deepseek-v4.1-flash ', type: 'chat', name: 'Duplicate' },
        { id: '   ', type: 'chat', name: 'Blank' },
        null,
      ],
    })
    expect(models.map(m => m.id)).toEqual([
      'deepseek-v4.1-flash',
      'mimo-v2.6-flash',
      'deepseek-v4.1-flash-fast',
      'muse-ember-1.1',
    ])
  })

  it('normalizes MIME types to pi-ai input modalities', () => {
    expect(deriveInputModalities(['text'])).toEqual(['text'])
    expect(deriveInputModalities(['text', 'image/jpeg', 'video/mp4'])).toEqual(['text', 'image'])
    expect(deriveInputModalities([])).toBeUndefined()
    expect(deriveInputModalities(null)).toBeUndefined()
  })

  it('updates stale names without adding redundant maxTokens, prunes removed models, and builds overflow routes', () => {
    const plan = buildSyncPlan({
      builtinModels: SAMPLE_BUILTIN,
      liveModels: SAMPLE_LIVE,
      config: BASE_CONFIG,
    })
    expect(plan).not.toBeNull()
    if (!plan) return

    expect(plan.primaryProfile.apiKeyEnv).toBe('OPENCODE_GO_API_KEY')
    expect(plan.primaryProfile.models).toEqual([
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' },
      { id: 'mimo-v2.6-flash' },
    ])
    expect(plan.stats.updatedIds).toEqual(['deepseek-v4.1-flash'])
    expect(plan.stats.prunedIds).toEqual(['muse-ember-1.1-free'])
    expect([...plan.overflowProfiles.keys()].sort()).toEqual([
      'opencode-go-openai',
      'opencode-go-responses',
    ])

    const openaiExtra = plan.overflowProfiles.get('opencode-go-openai')
    expect(openaiExtra?.api).toBe('openai-completions')
    expect(openaiExtra?.baseURL).toBe('https://opencode.ai/inference/go/openai/v1')
    expect(openaiExtra?.defaultMaxTokens).toBe(384_000)
    expect(openaiExtra?.models).toEqual([
      {
        id: 'deepseek-v4.1-flash-fast',
        name: 'DeepSeek V4.1 Flash 1214 Fast',
        contextWindow: 1_000_000,
        input: ['text', 'image'],
        reasoningEfforts: { low: 'low', high: 'high', max: 'max' },
        compat: {
          supportsStore: false,
          supportsStrictMode: true,
          maxTokensField: 'max_tokens',
          requiresReasoningContentOnAssistantMessages: true,
          thinkingFormat: 'deepseek',
        },
      },
    ])

    const responsesExtra = plan.overflowProfiles.get('opencode-go-responses')
    expect(responsesExtra?.api).toBe('openai-responses')
    expect(responsesExtra?.defaultMaxTokens).toBe(270_000)
    expect(responsesExtra?.models?.[0]?.id).toBe('muse-ember-1.1')
    expect(responsesExtra?.models?.[0]?.maxTokens).toBeUndefined()
    expect(responsesExtra?.models?.[0]?.reasoningEfforts).toEqual({
      minimal: 'minimal',
      low: 'low',
      medium: 'medium',
      high: 'high',
      xhigh: 'xhigh',
      max: 'max',
    })
    expect(responsesExtra?.models?.[0]?.compat).toBeUndefined()
  })

  it('respects pruneRemovedModels=false and syncNewModels=false', () => {
    const plan = buildSyncPlan({
      builtinModels: SAMPLE_BUILTIN,
      liveModels: SAMPLE_LIVE,
      config: { ...BASE_CONFIG, pruneRemovedModels: false, syncNewModels: false },
    })
    expect(plan?.primaryProfile.models?.map(m => m.id)).toEqual([
      'deepseek-v4.1-flash',
      'mimo-v2.6-flash',
      'muse-ember-1.1-free',
    ])
    expect(plan?.overflowProfiles.size).toBe(0)
  })

  it('omits apiKeyEnv on primary route and falls back to OPENCODE_API_KEY on overflow routes when blank', () => {
    const plan = buildSyncPlan({
      builtinModels: SAMPLE_BUILTIN,
      liveModels: SAMPLE_LIVE,
      config: { ...BASE_CONFIG, apiKeyEnv: '   ' },
    })
    expect(plan).not.toBeNull()
    if (!plan) return
    expect('apiKeyEnv' in plan.primaryProfile).toBe(false)
    expect(plan.overflowProfiles.get('opencode-go-openai')?.apiKeyEnv).toBe('OPENCODE_API_KEY')
    expect(plan.overflowProfiles.get('opencode-go-responses')?.apiKeyEnv).toBe('OPENCODE_API_KEY')
  })

  it('returns null when live payload has zero overlap with builtin models', () => {
    const plan = buildSyncPlan({
      builtinModels: SAMPLE_BUILTIN,
      liveModels: { data: [{ id: 'unrelated-model', type: 'chat', name: 'Unrelated' }] },
      config: BASE_CONFIG,
    })
    expect(plan).toBeNull()
  })

  it('strips trailing /v1 for Anthropic and preserves Gemini off/none while filtering max', () => {
    const anthropic = resolveOverflowProtocol({
      id: 'claude-next',
      recommended_api: 'messages',
      api: { messages: { base_url: 'https://opencode.ai/inference/go/anthropic/v1/' } },
    })
    expect(anthropic?.api).toBe('anthropic-messages')
    expect(anthropic?.baseURL).toBe('https://opencode.ai/inference/go/anthropic')

    const geminiEfforts = buildReasoningEfforts(
      { capabilities: { reasoning: { supported: true, effort: ['none', 'low', 'high', 'max'] } } },
      'google-generative-ai',
    )
    expect(geminiEfforts).toEqual({ off: null, low: 'low', high: 'high' })

    const geminiOff = buildReasoningEfforts(
      { capabilities: { reasoning: { supported: true, effort: ['off', 'medium'] } } },
      'google-generative-ai',
    )
    expect(geminiOff).toEqual({ off: null, medium: 'medium' })

    const geminiOnlyNone = buildReasoningEfforts(
      { capabilities: { reasoning: { supported: true, effort: ['none'] } } },
      'google-generative-ai',
    )
    expect(geminiOnlyNone).toBeUndefined()

    const openaiEfforts = buildReasoningEfforts(
      { capabilities: { reasoning: { supported: true, effort: ['none', 'low'] } } },
      'openai-completions',
    )
    expect(openaiEfforts).toEqual({ off: 'none', low: 'low' })

    const onlyOff = buildReasoningEfforts(
      { capabilities: { reasoning: { supported: true, effort: ['off'] } } },
      'openai-completions',
    )
    expect(onlyOff).toBeUndefined()
  })

  it('falls back to DEFAULT_REASONING_EFFORTS when reasoning.supported is true without effort list', () => {
    expect(
      buildReasoningEfforts({ capabilities: { reasoning: { supported: true } } }, 'openai-completions'),
    ).toEqual(DEFAULT_REASONING_EFFORTS)
    expect(
      buildReasoningEfforts(
        { capabilities: { reasoning: { supported: true, effort: [] } } },
        'google-generative-ai',
      ),
    ).toEqual(DEFAULT_REASONING_EFFORTS)
    expect(
      buildReasoningEfforts(
        { capabilities: { reasoning: { supported: true, toggle: true } } },
        'anthropic-messages',
      ),
    ).toEqual(DEFAULT_REASONING_EFFORTS)
    expect(
      buildReasoningEfforts({ capabilities: { reasoning: { supported: false } } }, 'openai-completions'),
    ).toBeUndefined()
  })

  it('adds off: null when toggle=true without overwriting explicit none, omits off on fallback when toggle=false, and falls back when effort has only unrecognized values (#1)', () => {
    // Matches live deepseek-v4.1-flash-fast shape.
    expect(
      buildReasoningEfforts(
        { capabilities: { reasoning: { supported: true, toggle: true, effort: ['low', 'high', 'max'] } } },
        'openai-completions',
      ),
    ).toEqual({ low: 'low', high: 'high', max: 'max', off: null })

    // Gemini with toggle=true also receives off: null.
    expect(
      buildReasoningEfforts(
        { capabilities: { reasoning: { supported: true, toggle: true, effort: ['low', 'high'] } } },
        'google-generative-ai',
      ),
    ).toEqual({ low: 'low', high: 'high', off: null })

    // Preserve explicit "none" wire spelling when both toggle=true and effort includes "none".
    expect(
      buildReasoningEfforts(
        { capabilities: { reasoning: { supported: true, toggle: true, effort: ['none', 'low'] } } },
        'openai-completions',
      ),
    ).toEqual({ off: 'none', low: 'low' })

    // Unrecognized effort entries (e.g. "default") fall back instead of downgrading to non-reasoning.
    expect(
      buildReasoningEfforts(
        { capabilities: { reasoning: { supported: true, effort: ['default'] } } },
        'openai-completions',
      ),
    ).toEqual(DEFAULT_REASONING_EFFORTS)

    // Explicit toggle=false omits off on fallback (both missing effort and unrecognized-only effort).
    const activeOnly = { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high' }
    expect(
      buildReasoningEfforts(
        { capabilities: { reasoning: { supported: true, toggle: false } } },
        'openai-completions',
      ),
    ).toEqual(activeOnly)
    expect(
      buildReasoningEfforts(
        { capabilities: { reasoning: { supported: true, toggle: false, effort: ['default'] } } },
        'openai-completions',
      ),
    ).toEqual(activeOnly)

    // Explicit off-only still returns undefined even if toggle=true (no active level to offer).
    expect(
      buildReasoningEfforts(
        { capabilities: { reasoning: { supported: true, toggle: true, effort: ['off'] } } },
        'openai-completions',
      ),
    ).toBeUndefined()
  })

  it('splits overflow models with the same protocol but different base_url into separate routes, keeping defaultBaseURL canonical', () => {
    const plan = buildSyncPlan({
      builtinModels: SAMPLE_BUILTIN,
      liveModels: {
        data: [
          { id: 'deepseek-v4.1-flash', type: 'chat', name: 'DeepSeek V4.1 Flash 1214' },
          // Deliberately put the non-default endpoint first to ensure canonical naming is order-independent.
          {
            id: 'new-alt-base',
            type: 'chat',
            name: 'New Alt Base',
            recommended_api: 'chat-completions',
            api: { 'chat-completions': { base_url: 'https://other.example/openai/v1' } },
          },
          {
            id: 'new-default-base',
            type: 'chat',
            name: 'New Default Base',
            recommended_api: 'chat-completions',
            api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/go/openai/v1' } },
          },
        ],
      },
      config: BASE_CONFIG,
    })
    expect(plan).not.toBeNull()
    if (!plan) return

    const keys = [...plan.overflowProfiles.keys()]
    expect(keys).toHaveLength(2)
    expect(keys).toContain('opencode-go-openai')

    const canonical = plan.overflowProfiles.get('opencode-go-openai')
    expect(canonical?.baseURL).toBe('https://opencode.ai/inference/go/openai/v1')
    expect(canonical?.models?.map(m => m.id)).toEqual(['new-default-base'])

    const altKey = keys.find(key => key !== 'opencode-go-openai')!
    expect(altKey).toMatch(/^opencode-go-openai-[0-9a-f]{8}$/)
    const alt = plan.overflowProfiles.get(altKey)
    expect(alt?.baseURL).toBe('https://other.example/openai/v1')
    expect(alt?.displayName).toContain('other.example')
    expect(alt?.models?.map(m => m.id)).toEqual(['new-alt-base'])
  })

  it('assigns deterministic hashed route keys to non-default baseURLs regardless of input order or absence of defaultBaseURL (#3)', () => {
    const modelX = {
      id: 'new-x',
      type: 'chat',
      recommended_api: 'chat-completions',
      api: { 'chat-completions': { base_url: 'https://x.example/v1' } },
    }
    const modelY = {
      id: 'new-y',
      type: 'chat',
      recommended_api: 'chat-completions',
      api: { 'chat-completions': { base_url: 'https://y.example/v1' } },
    }
    const base = { id: 'deepseek-v4.1-flash', type: 'chat', name: 'DeepSeek V4.1 Flash 1214' }

    const planXY = buildSyncPlan({
      builtinModels: SAMPLE_BUILTIN,
      liveModels: { data: [base, modelX, modelY] },
      config: BASE_CONFIG,
    })
    const planYX = buildSyncPlan({
      builtinModels: SAMPLE_BUILTIN,
      liveModels: { data: [base, modelY, modelX] },
      config: BASE_CONFIG,
    })
    const planXOnly = buildSyncPlan({
      builtinModels: SAMPLE_BUILTIN,
      liveModels: { data: [base, modelX] },
      config: BASE_CONFIG,
    })
    expect(planXY && planYX && planXOnly).toBeTruthy()

    const entriesXY = [...planXY!.overflowProfiles.entries()].map(([k, v]) => [k, v.baseURL])
    const entriesYX = [...planYX!.overflowProfiles.entries()].map(([k, v]) => [k, v.baseURL])
    expect(entriesXY).toEqual(entriesYX)
    expect(planXY!.overflowProfiles.has('opencode-go-openai')).toBe(false)
    for (const [key] of entriesXY) {
      expect(key).toMatch(/^opencode-go-openai-[0-9a-f]{8}$/)
    }

    // Adding/removing modelY never changes modelX's route key.
    const xKeySolo = [...planXOnly!.overflowProfiles.keys()][0]
    const xKeyPaired = entriesXY.find(([, url]) => url === 'https://x.example/v1')?.[0]
    expect(xKeySolo).toBe(xKeyPaired)
  })

  it('keeps per-model maxTokens when models in an overflow bucket have different output limits', () => {
    const plan = buildSyncPlan({
      builtinModels: SAMPLE_BUILTIN,
      liveModels: {
        data: [
          { id: 'deepseek-v4.1-flash', type: 'chat', name: 'DeepSeek V4.1 Flash 1214' },
          {
            id: 'new-small',
            type: 'chat',
            limit: { context: 128_000, output: 16_384 },
            recommended_api: 'chat-completions',
          },
          {
            id: 'new-large',
            type: 'chat',
            limit: { context: 1_000_000, output: 384_000 },
            recommended_api: 'chat-completions',
          },
        ],
      },
      config: BASE_CONFIG,
    })
    const openai = plan?.overflowProfiles.get('opencode-go-openai')
    expect(openai?.defaultMaxTokens).toBeUndefined()
    expect(openai?.models?.map(m => [m.id, m.maxTokens])).toEqual([
      ['new-small', 16_384],
      ['new-large', 384_000],
    ])
  })

  it('only sets requiresReasoningContentOnAssistantMessages for DeepSeek models', () => {
    const apiInfo = { compatibility: { reasoning_field: 'reasoning_content' } }
    expect(buildOverflowCompat({ id: 'glm-6', family: 'glm' }, 'openai-completions', apiInfo)).toEqual({
      supportsStore: false,
      supportsStrictMode: true,
      maxTokensField: 'max_tokens',
    })
    expect(buildOverflowCompat({ id: 'deepseek-v5' }, 'openai-completions', apiInfo)).toEqual({
      supportsStore: false,
      supportsStrictMode: true,
      maxTokensField: 'max_tokens',
      requiresReasoningContentOnAssistantMessages: true,
      thinkingFormat: 'deepseek',
    })
  })

  it('respects recommended_api strictly and prefers generate-content URL when interactions maps to google-generative-ai', () => {
    // Unknown recommended_api must NOT be misclassified even if generate-content is present in `api`.
    expect(
      resolveOverflowProtocol({
        id: 'weird-model',
        recommended_api: 'systemone-not-chat',
        api: { 'generate-content': { base_url: 'https://opencode.ai/inference/go/google/v1beta' } },
      }),
    ).toBeUndefined()

    const plan = buildSyncPlan({
      builtinModels: SAMPLE_BUILTIN,
      liveModels: {
        data: [
          { id: 'deepseek-v4.1-flash', type: 'chat', name: 'DeepSeek V4.1 Flash 1214' },
          {
            id: 'weird-model',
            type: 'chat',
            recommended_api: 'systemone-not-chat',
            api: { 'generate-content': { base_url: 'https://opencode.ai/inference/go/google/v1beta' } },
          },
        ],
      },
      config: BASE_CONFIG,
    })
    expect(plan?.overflowProfiles.size).toBe(0)
    expect(plan?.stats.skippedNewIds).toEqual(['weird-model'])

    // Because DSH only supports `google-generative-ai`, prefer generate-content URL over a distinct interactions URL.
    const both = resolveOverflowProtocol({
      id: 'gemini-next',
      recommended_api: 'interactions',
      api: {
        'generate-content': { base_url: 'https://opencode.ai/inference/go/google/v1beta' },
        interactions: { base_url: 'https://opencode.ai/inference/go/interactions/v1beta' },
      },
    })
    expect(both?.api).toBe('google-generative-ai')
    expect(both?.baseURL).toBe('https://opencode.ai/inference/go/google/v1beta')

    // Fall back to interactions URL when generate-content is absent or has a blank/missing base_url (#2).
    const interactionsOnly = resolveOverflowProtocol({
      id: 'gemini-interactions-only',
      recommended_api: 'interactions',
      api: {
        interactions: { base_url: 'https://opencode.ai/inference/go/interactions/v1beta' },
      },
    })
    expect(interactionsOnly?.api).toBe('google-generative-ai')
    expect(interactionsOnly?.baseURL).toBe('https://opencode.ai/inference/go/interactions/v1beta')

    const emptyGenerateContent = resolveOverflowProtocol({
      id: 'gemini-empty-gc',
      recommended_api: 'interactions',
      api: {
        'generate-content': { base_url: '   ' },
        interactions: { base_url: 'https://alt-interactions.example/go/google/v1beta' },
      },
    })
    expect(emptyGenerateContent?.api).toBe('google-generative-ai')
    expect(emptyGenerateContent?.baseURL).toBe('https://alt-interactions.example/go/google/v1beta')

    // Missing recommended_api also falls back to interactions (#2).
    const noRecInteractions = resolveOverflowProtocol({
      id: 'gemini-no-rec',
      api: {
        interactions: { base_url: 'https://alt-interactions.example/go/google/v1beta' },
      },
    })
    expect(noRecInteractions?.api).toBe('google-generative-ai')
    expect(noRecInteractions?.baseURL).toBe('https://alt-interactions.example/go/google/v1beta')
  })
})

describe('cache helpers', () => {
  it('resolves DSH_HOME across unset, tilde, and explicit paths', () => {
    expect(defaultCachePath({}, '/home/alice')).toBe(
      path.join('/home/alice', '.dsh', 'cache', 'opencode-go-models.json'),
    )
    expect(defaultCachePath({ DSH_HOME: '~' }, '/home/alice')).toBe(
      path.join('/home/alice', 'cache', 'opencode-go-models.json'),
    )
    expect(defaultCachePath({ DSH_HOME: '~/custom-dsh' }, '/home/alice')).toBe(
      path.join('/home/alice', 'custom-dsh', 'cache', 'opencode-go-models.json'),
    )
    expect(defaultCachePath({ DSH_HOME: '~\\win-dsh' }, '/home/alice')).toBe(
      path.join('/home/alice', 'win-dsh', 'cache', 'opencode-go-models.json'),
    )
    expect(defaultCachePath({ DSH_HOME: '/var/lib/dsh' }, '/home/alice')).toBe(
      path.join(path.resolve('/var/lib/dsh'), 'cache', 'opencode-go-models.json'),
    )
  })

  it('round-trips cached models and returns null on missing or invalid cache files', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-opencode-go-sync-'))
    try {
      const cacheFile = path.join(tmpDir, 'nested', 'opencode-go-models.json')
      expect(readCachedModels(cacheFile)).toBeNull()

      const chat = extractChatModels(SAMPLE_LIVE)
      writeCachedModels(cacheFile, chat)
      const loaded = readCachedModels(cacheFile)
      expect(loaded?.map(m => m.id)).toEqual(chat.map(m => m.id))

      fs.writeFileSync(cacheFile, '{not valid json', 'utf8')
      expect(readCachedModels(cacheFile)).toBeNull()
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
