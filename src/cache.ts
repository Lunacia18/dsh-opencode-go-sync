import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { extractChatModels } from './sync.ts'
import type { LiveChatModel } from './types.ts'
import { nonEmptyString } from './utils.ts'

/** Resolve default local cache path inside `DSH_HOME` (cross-platform: Linux/macOS/Windows). */
export function defaultCachePath(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
): string {
  const rawHome = nonEmptyString(env.DSH_HOME)
  let dshHome: string
  if (rawHome === undefined) {
    dshHome = path.join(homeDir, '.dsh')
  } else if (rawHome === '~') {
    dshHome = homeDir
  } else if (rawHome.startsWith('~/') || rawHome.startsWith('~\\')) {
    dshHome = path.join(homeDir, rawHome.slice(2))
  } else {
    dshHome = path.resolve(rawHome)
  }
  return path.join(dshHome, 'cache', 'opencode-go-models.json')
}

/** Read cached live chat models from disk; returns `null` if absent or invalid. */
export function readCachedModels(cachePath: string): LiveChatModel[] | null {
  try {
    const raw = fs.readFileSync(cachePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    const models = extractChatModels(parsed)
    return models.length > 0 ? models : null
  } catch {
    return null
  }
}

/** Atomically persist fetched live chat models to disk cache (best-effort). */
export function writeCachedModels(cachePath: string, chatModels: readonly LiveChatModel[]): void {
  const tmpPath = `${cachePath}.${process.pid}.tmp`
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true })
    const payload = JSON.stringify(
      {
        fetchedAt: new Date().toISOString(),
        data: chatModels,
      },
      null,
      2,
    )
    fs.writeFileSync(tmpPath, payload, { mode: 0o600 })
    fs.renameSync(tmpPath, cachePath)
  } catch {
    try {
      fs.rmSync(tmpPath, { force: true })
    } catch {
      // Ignore cleanup failures for best-effort cache.
    }
  }
}
