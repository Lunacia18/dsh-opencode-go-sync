import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildReasoningEfforts,
  buildSyncPlan,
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
    expect(openaiExtra?.models).toEqual([
      {
        id: 'deepseek-v4.1-flash-fast',
        name: 'DeepSeek V4.1 Flash 1214 Fast',
        contextWindow: 1_000_000,
        maxTokens: 384_000,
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
    expect(responsesExtra?.models?.[0]?.id).toBe('muse-ember-1.1')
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

  it('strips trailing /v1 for Anthropic and filters Gemini reasoning levels', () => {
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
    expect(geminiEfforts).toEqual({ low: 'low', high: 'high' })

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
