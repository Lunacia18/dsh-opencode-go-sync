import { describe, expect, it, vi } from 'vitest'
import { fetchLiveModels, MAX_RESPONSE_BYTES, type FetchLike } from '../src/index.ts'

describe('fetchLiveModels', () => {
  it('fetches and extracts chat models', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () =>
      new Response(
        JSON.stringify({
          data: [
            { id: 'm1', type: 'chat', name: 'Model 1' },
            { id: 'e1', type: 'embedding', name: 'Embed 1' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )

    const models = await fetchLiveModels('https://example.test/models', { fetchImpl })
    expect(models.map(m => m.id)).toEqual(['m1'])
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('throws on non-2xx HTTP status', async () => {
    const fetchImpl: FetchLike = async () => new Response('upstream error', { status: 503 })
    await expect(fetchLiveModels('https://example.test/models', { fetchImpl })).rejects.toThrow(
      'HTTP 503',
    )
  })

  it('rejects responses whose content-length exceeds MAX_RESPONSE_BYTES', async () => {
    const fetchImpl: FetchLike = async () =>
      new Response('tiny', {
        status: 200,
        headers: { 'content-length': String(MAX_RESPONSE_BYTES + 1) },
      })
    await expect(fetchLiveModels('https://example.test/models', { fetchImpl })).rejects.toThrow(
      `exceeded ${MAX_RESPONSE_BYTES} bytes`,
    )
  })

  it('rejects streamed responses without content-length once they exceed MAX_RESPONSE_BYTES', async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(0x61)
    let emitted = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emitted < 5) {
          emitted++
          controller.enqueue(chunk)
        } else {
          controller.close()
        }
      },
    })
    const fetchImpl: FetchLike = async () => new Response(stream, { status: 200 })

    await expect(fetchLiveModels('https://example.test/models', { fetchImpl })).rejects.toThrow(
      `exceeded ${MAX_RESPONSE_BYTES} bytes`,
    )
  })

  it('throws when payload contains no chat models', async () => {
    const fetchImpl: FetchLike = async () =>
      new Response(JSON.stringify({ data: [{ id: 'e1', type: 'embedding' }] }), { status: 200 })
    await expect(fetchLiveModels('https://example.test/models', { fetchImpl })).rejects.toThrow(
      'no chat models found',
    )
  })

  it('propagates caller abort signal', async () => {
    const ac = new AbortController()
    ac.abort(new Error('cancelled'))
    const fetchImpl: FetchLike = async (_url, init) => {
      if (init?.signal?.aborted) {
        throw init.signal.reason
      }
      return new Response('{}', { status: 200 })
    }

    await expect(
      fetchLiveModels('https://example.test/models', { signal: ac.signal, fetchImpl }),
    ).rejects.toThrow('cancelled')
  })
})
