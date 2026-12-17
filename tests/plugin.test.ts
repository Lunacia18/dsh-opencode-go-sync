import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  apply,
  Config,
  createSyncRuntime,
  DEFAULT_PLUGIN_CONFIG,
  inject,
  name,
  readCachedModels,
  writeCachedModels,
  type BuiltinModel,
  type FetchLike,
  type PiAiProviderProfile,
  type PiAiProviderRegistration,
  type PluginContext,
} from '../src/index.ts'

const BUILTIN: readonly BuiltinModel[] = [
  {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash 1017',
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    inputModalities: ['text', 'image'],
  },
]

function createMockContext(builtin: readonly BuiltinModel[] = BUILTIN) {
  const registered = new Map<string, PiAiProviderProfile>()
  const replaceCounts = new Map<string, number>()
  const disposeCounts = new Map<string, number>()
  const info = vi.fn()
  const warn = vi.fn()
  const disposers: Array<() => void | Promise<void>> = []

  const register = vi.fn((provider: string, profile: PiAiProviderProfile): PiAiProviderRegistration => {
    registered.set(provider, profile)
    const handle = (() => {
      registered.delete(provider)
      disposeCounts.set(provider, (disposeCounts.get(provider) ?? 0) + 1)
    }) as PiAiProviderRegistration
    handle.replace = (next: PiAiProviderProfile) => {
      registered.set(provider, next)
      replaceCounts.set(provider, (replaceCounts.get(provider) ?? 0) + 1)
    }
    return handle
  })

  const ctx: PluginContext = {
    llm: {
      discoverModels: vi.fn(async () => builtin),
    },
    piAiProviders: { register },
    logger: { info, warn },
    effect(execute) {
      const result = execute()
      if (typeof result === 'function') {
        disposers.push(result)
      }
    },
  }

  return { ctx, registered, register, replaceCounts, disposeCounts, info, warn, disposers }
}

const tempDirs: string[] = []
function makeTempCachePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-opencode-go-sync-rt-'))
  tempDirs.push(dir)
  return path.join(dir, 'opencode-go-models.json')
}

afterEach(() => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('plugin manifest and schema', () => {
  it('exports expected Cordis metadata and resolves schemastery defaults', () => {
    expect(name).toBe('opencode-go-sync')
    expect(inject).toEqual(['llm', 'piAiProviders'])
    expect(Config({})).toEqual(DEFAULT_PLUGIN_CONFIG)
  })

  it('declares dist entrypoints and optional @deepseek-ai/schemastery peerDependency for DSH link: installs', () => {
    const manifestPath = new URL('../package.json', import.meta.url)
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      main?: string
      types?: string
      peerDependencies?: Record<string, string>
      peerDependenciesMeta?: Record<string, { optional?: boolean }>
      dependencies?: Record<string, string>
      dsh?: { bundle?: { patch?: string } }
    }
    expect(manifest.main).toBe('./dist/index.js')
    expect(manifest.types).toBe('./dist/index.d.ts')
    expect(manifest.dsh?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(manifest.dependencies).toBeUndefined()
    expect(manifest.peerDependencies?.['@deepseek-ai/schemastery']).toBeTruthy()
    expect(manifest.peerDependenciesMeta?.['@deepseek-ai/schemastery']?.optional).toBe(true)
  })
})

describe('apply and sync runtime lifecycle', () => {
  it('does not register an effect when disabled', () => {
    const { ctx, info, register, disposers } = createMockContext()
    apply(ctx, { enabled: false })
    expect(info).toHaveBeenCalledWith('opencode-go-sync: disabled by configuration')
    expect(register).not.toHaveBeenCalled()
    expect(disposers).toHaveLength(0)
  })

  it('applies cache immediately, updates from remote, withdraws retired overflow routes, and cleans up on dispose', async () => {
    const cachePath = makeTempCachePath()
    writeCachedModels(cachePath, [
      { id: 'deepseek-v4.1-flash', type: 'chat', name: 'DeepSeek V4.1 Flash 1101' },
      {
        id: 'temp-new-model',
        type: 'chat',
        name: 'Temp New',
        recommended_api: 'responses',
      },
    ])

    let seenCacheState = false
    const { ctx, registered, replaceCounts, disposeCounts } = createMockContext()
    const fetchImpl: FetchLike = async () => {
      // Cache should already have been applied before the remote fetch completes.
      seenCacheState = registered.has('opencode-go') && registered.has('opencode-go-responses')
      return new Response(
        JSON.stringify({
          data: [
            { id: 'deepseek-v4.1-flash', type: 'chat', name: 'DeepSeek V4.1 Flash 1214' },
          ],
        }),
        { status: 200 },
      )
    }

    const runtime = createSyncRuntime(ctx, DEFAULT_PLUGIN_CONFIG, { cachePath, fetchImpl })
    await runtime.ready

    expect(seenCacheState).toBe(true)
    expect(registered.get('opencode-go')?.models).toEqual([
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' },
    ])
    expect(replaceCounts.get('opencode-go')).toBe(1)
    expect(registered.has('opencode-go-responses')).toBe(false)
    expect(disposeCounts.get('opencode-go-responses')).toBe(1)
    expect(readCachedModels(cachePath)?.map(m => m.id)).toEqual(['deepseek-v4.1-flash'])

    runtime.dispose()
    expect(registered.size).toBe(0)
    expect(disposeCounts.get('opencode-go')).toBe(1)
  })

  it('skips redundant replace calls when remote matches cached snapshot', async () => {
    const cachePath = makeTempCachePath()
    const snapshot = [{ id: 'deepseek-v4.1-flash', type: 'chat' as const, name: 'DeepSeek V4.1 Flash 1214' }]
    writeCachedModels(cachePath, snapshot)

    const { ctx, register, replaceCounts } = createMockContext()
    const fetchImpl: FetchLike = async () => new Response(JSON.stringify({ data: snapshot }), { status: 200 })

    const runtime = createSyncRuntime(ctx, DEFAULT_PLUGIN_CONFIG, { cachePath, fetchImpl })
    await runtime.ready

    expect(register).toHaveBeenCalledTimes(1)
    expect(replaceCounts.get('opencode-go')).toBeUndefined()
    runtime.dispose()
  })

  it('keeps cached routes and warns when remote fetch fails', async () => {
    const cachePath = makeTempCachePath()
    writeCachedModels(cachePath, [
      { id: 'deepseek-v4.1-flash', type: 'chat', name: 'DeepSeek V4.1 Flash 1214' },
    ])

    const { ctx, registered, warn } = createMockContext()
    const fetchImpl: FetchLike = async () => new Response('down', { status: 500 })

    const runtime = createSyncRuntime(ctx, DEFAULT_PLUGIN_CONFIG, { cachePath, fetchImpl })
    await runtime.ready

    expect(registered.get('opencode-go')?.models).toEqual([
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' },
    ])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('live sync failed (HTTP 500'))
    runtime.dispose()
  })

  it('isolates per-route registration failures so sibling routes still mount', async () => {
    const cachePath = makeTempCachePath()
    const { ctx, registered, register, warn } = createMockContext()
    const origRegister = register.getMockImplementation()!
    register.mockImplementation((provider, profile) => {
      if (provider === 'opencode-go-responses') {
        throw new Error('simulated failure')
      }
      return origRegister(provider, profile)
    })

    const fetchImpl: FetchLike = async () =>
      new Response(
        JSON.stringify({
          data: [
            { id: 'deepseek-v4.1-flash', type: 'chat', name: 'DeepSeek V4.1 Flash 1214' },
            { id: 'new-resp', type: 'chat', name: 'New Resp', recommended_api: 'responses' },
          ],
        }),
        { status: 200 },
      )

    const runtime = createSyncRuntime(ctx, DEFAULT_PLUGIN_CONFIG, { cachePath, fetchImpl })
    await runtime.ready

    expect(registered.has('opencode-go')).toBe(true)
    expect(registered.has('opencode-go-responses')).toBe(false)
    expect(warn).toHaveBeenCalledWith(
      'opencode-go-sync: failed to apply route "opencode-go-responses" (simulated failure)',
    )
    runtime.dispose()
  })

  it('does not overwrite disk cache on zero-overlap response and preserves offline restart recovery', async () => {
    const cachePath = makeTempCachePath()
    writeCachedModels(cachePath, [
      { id: 'deepseek-v4.1-flash', type: 'chat', name: 'DeepSeek V4.1 Flash 1214' },
      { id: 'new-b', type: 'chat', name: 'New B', recommended_api: 'responses' },
    ])

    const first = createMockContext()
    const unrelatedFetch: FetchLike = async () =>
      new Response(
        JSON.stringify({ data: [{ id: 'totally-unrelated', type: 'chat', name: 'Unrelated' }] }),
        { status: 200 },
      )
    const rt1 = createSyncRuntime(first.ctx, DEFAULT_PLUGIN_CONFIG, {
      cachePath,
      fetchImpl: unrelatedFetch,
    })
    await rt1.ready

    // In-memory routes stay intact and disk cache is not poisoned.
    expect(first.registered.has('opencode-go')).toBe(true)
    expect(first.registered.has('opencode-go-responses')).toBe(true)
    expect(readCachedModels(cachePath)?.map(m => m.id)).toEqual(['deepseek-v4.1-flash', 'new-b'])
    expect(first.warn).toHaveBeenCalledWith(
      expect.stringContaining('keeping current catalog and cache'),
    )
    rt1.dispose()

    // Simulated offline restart still restores the previous valid cache.
    const second = createMockContext()
    const offlineFetch: FetchLike = async () => {
      throw new Error('ECONNREFUSED')
    }
    const rt2 = createSyncRuntime(second.ctx, DEFAULT_PLUGIN_CONFIG, {
      cachePath,
      fetchImpl: offlineFetch,
    })
    await rt2.ready
    expect(second.registered.get('opencode-go')?.models).toEqual([
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' },
    ])
    expect(second.registered.has('opencode-go-responses')).toBe(true)
    rt2.dispose()
  })

  it('does not overwrite disk cache when applying the primary route throws', async () => {
    const cachePath = makeTempCachePath()
    writeCachedModels(cachePath, [
      { id: 'deepseek-v4.1-flash', type: 'chat', name: 'DeepSeek V4.1 Flash 1214' },
    ])

    const { ctx, register } = createMockContext()
    const origRegister = register.getMockImplementation()!
    let calls = 0
    register.mockImplementation((provider, profile) => {
      const handle = origRegister(provider, profile)
      handle.replace = () => {
        calls++
        throw new Error('invalid primary profile')
      }
      return handle
    })

    const fetchImpl: FetchLike = async () =>
      new Response(
        JSON.stringify({
          data: [{ id: 'deepseek-v4.1-flash', type: 'chat', name: 'DeepSeek V4.1 Flash 9999' }],
        }),
        { status: 200 },
      )
    const runtime = createSyncRuntime(ctx, DEFAULT_PLUGIN_CONFIG, { cachePath, fetchImpl })
    await runtime.ready

    expect(calls).toBe(1)
    expect(readCachedModels(cachePath)?.[0]?.name).toBe('DeepSeek V4.1 Flash 1214')
    runtime.dispose()
  })

  it('recovers on periodic tick when initial discoverModels throws', async () => {
    vi.useFakeTimers()
    const cachePath = makeTempCachePath()
    const mock = createMockContext()
    const discover = vi.mocked(mock.ctx.llm.discoverModels)
    discover.mockRejectedValueOnce(new Error('llm-pi-ai not ready'))

    const fetchImpl: FetchLike = async () =>
      new Response(
        JSON.stringify({
          data: [{ id: 'deepseek-v4.1-flash', type: 'chat', name: 'DeepSeek V4.1 Flash 1214' }],
        }),
        { status: 200 },
      )

    const runtime = createSyncRuntime(
      mock.ctx,
      { ...DEFAULT_PLUGIN_CONFIG, refreshIntervalMinutes: 5 },
      { cachePath, fetchImpl },
    )
    await runtime.ready
    expect(mock.registered.size).toBe(0)
    expect(mock.warn).toHaveBeenCalledWith(expect.stringContaining('will retry on next sync'))

    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(mock.registered.get('opencode-go')?.models).toEqual([
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' },
    ])
    runtime.dispose()
  })

  it('warns once and recovers on periodic tick when initial discoverModels returns empty', async () => {
    vi.useFakeTimers()
    const cachePath = makeTempCachePath()
    const mock = createMockContext()
    const discover = vi.mocked(mock.ctx.llm.discoverModels)
    discover.mockResolvedValueOnce([]).mockResolvedValueOnce([])

    const fetchImpl: FetchLike = async () =>
      new Response(
        JSON.stringify({
          data: [{ id: 'deepseek-v4.1-flash', type: 'chat', name: 'DeepSeek V4.1 Flash 1214' }],
        }),
        { status: 200 },
      )

    const runtime = createSyncRuntime(
      mock.ctx,
      { ...DEFAULT_PLUGIN_CONFIG, refreshIntervalMinutes: 5 },
      { cachePath, fetchImpl },
    )
    await runtime.ready
    expect(mock.registered.size).toBe(0)
    expect(mock.warn).toHaveBeenCalledTimes(1)

    // Still empty on first periodic tick: warn is deduplicated, cache stays unwritten.
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(mock.registered.size).toBe(0)
    expect(mock.warn).toHaveBeenCalledTimes(1)
    expect(readCachedModels(cachePath)).toBeNull()

    // Populated on second periodic tick: recovers and writes cache.
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(mock.registered.get('opencode-go')?.models).toEqual([
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' },
    ])
    expect(readCachedModels(cachePath)?.map(m => m.id)).toEqual(['deepseek-v4.1-flash'])
    runtime.dispose()
  })
})
