import { DEFAULT_REQUEST_TIMEOUT_MS, MAX_RESPONSE_BYTES } from './constants.ts'
import { extractChatModels } from './sync.ts'
import type { FetchLiveModelsOptions, LiveChatModel } from './types.ts'

async function readResponseTextWithLimit(
  response: Response,
  url: string,
  maxBytes: number,
): Promise<string> {
  if (response.body === null) {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error(`response from ${url} exceeded ${maxBytes} bytes`)
    }
    return text
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  const chunks: string[] = []
  let totalBytes = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error(`response from ${url} exceeded ${maxBytes} bytes`)
      }
      chunks.push(decoder.decode(value, { stream: true }))
    }
    chunks.push(decoder.decode())
    return chunks.join('')
  } finally {
    reader.releaseLock()
  }
}

/** Fetch live OpenCode Go models JSON with timeout and response-size guard. */
export async function fetchLiveModels(
  url: string,
  options: FetchLiveModelsOptions = {},
): Promise<LiveChatModel[]> {
  const {
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    signal,
    fetchImpl = globalThis.fetch,
  } = options

  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal

  const response = await fetchImpl(url, {
    method: 'GET',
    headers: { accept: 'application/json' },
    signal: combinedSignal,
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`HTTP ${response.status} from ${url}`)
  }

  const rawLength = response.headers.get('content-length')
  const declared = rawLength === null ? Number.NaN : Number(rawLength)
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`response from ${url} exceeded ${MAX_RESPONSE_BYTES} bytes`)
  }

  const text = await readResponseTextWithLimit(response, url, MAX_RESPONSE_BYTES)
  const parsed: unknown = JSON.parse(text)
  const chatModels = extractChatModels(parsed)
  if (chatModels.length === 0) {
    throw new Error(`no chat models found in response from ${url}`)
  }
  return chatModels
}
