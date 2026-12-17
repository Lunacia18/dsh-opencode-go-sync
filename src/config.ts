import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_API_KEY_ENV,
  DEFAULT_DISPLAY_NAME,
  DEFAULT_MODELS_URL,
  DEFAULT_REFRESH_INTERVAL_MINUTES,
  DEFAULT_REQUEST_TIMEOUT_MS,
  MAX_REFRESH_INTERVAL_MINUTES,
  MAX_REQUEST_TIMEOUT_MS,
  MIN_REFRESH_INTERVAL_MINUTES,
  MIN_REQUEST_TIMEOUT_MS,
} from './constants.ts'
import type { PluginConfig } from './types.ts'

export const DEFAULT_PLUGIN_CONFIG: Readonly<PluginConfig> = Object.freeze({
  enabled: true,
  apiKeyEnv: DEFAULT_API_KEY_ENV,
  displayName: DEFAULT_DISPLAY_NAME,
  modelsUrl: DEFAULT_MODELS_URL,
  refreshIntervalMinutes: DEFAULT_REFRESH_INTERVAL_MINUTES,
  syncNewModels: true,
  pruneRemovedModels: true,
  requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
})

export const Config: z<Partial<PluginConfig>, PluginConfig> = z.object({
  enabled: z.boolean().default(DEFAULT_PLUGIN_CONFIG.enabled).description('启用 OpenCode Go 线上模型列表自动同步'),
  apiKeyEnv: z.string().role('credential-ref').default(DEFAULT_PLUGIN_CONFIG.apiKeyEnv).description('OpenCode Go API 密钥凭据引用名'),
  displayName: z.string().default(DEFAULT_PLUGIN_CONFIG.displayName).description('opencode-go 主路由显示名称'),
  modelsUrl: z.string().default(DEFAULT_PLUGIN_CONFIG.modelsUrl).description('OpenCode Go 模型列表接口地址'),
  refreshIntervalMinutes: z
    .number()
    .step(1)
    .min(MIN_REFRESH_INTERVAL_MINUTES)
    .max(MAX_REFRESH_INTERVAL_MINUTES)
    .default(DEFAULT_PLUGIN_CONFIG.refreshIntervalMinutes)
    .description('后台定时刷新间隔（分钟）'),
  syncNewModels: z.boolean().default(DEFAULT_PLUGIN_CONFIG.syncNewModels).description('将 pi-ai 内置目录尚未收录的线上新模型自动挂载到按协议分组的辅助路由'),
  pruneRemovedModels: z.boolean().default(DEFAULT_PLUGIN_CONFIG.pruneRemovedModels).description('自动隐藏线上已下线的内置模型'),
  requestTimeoutMs: z
    .number()
    .step(1)
    .min(MIN_REQUEST_TIMEOUT_MS)
    .max(MAX_REQUEST_TIMEOUT_MS)
    .default(DEFAULT_PLUGIN_CONFIG.requestTimeoutMs)
    .description('请求线上模型列表的超时时间（毫秒）'),
})

export type Config = PluginConfig

export function resolvePluginConfig(config?: Partial<PluginConfig>): PluginConfig {
  return {
    enabled: config?.enabled ?? DEFAULT_PLUGIN_CONFIG.enabled,
    apiKeyEnv: config?.apiKeyEnv ?? DEFAULT_PLUGIN_CONFIG.apiKeyEnv,
    displayName: config?.displayName ?? DEFAULT_PLUGIN_CONFIG.displayName,
    modelsUrl: config?.modelsUrl ?? DEFAULT_PLUGIN_CONFIG.modelsUrl,
    refreshIntervalMinutes: config?.refreshIntervalMinutes ?? DEFAULT_PLUGIN_CONFIG.refreshIntervalMinutes,
    syncNewModels: config?.syncNewModels ?? DEFAULT_PLUGIN_CONFIG.syncNewModels,
    pruneRemovedModels: config?.pruneRemovedModels ?? DEFAULT_PLUGIN_CONFIG.pruneRemovedModels,
    requestTimeoutMs: config?.requestTimeoutMs ?? DEFAULT_PLUGIN_CONFIG.requestTimeoutMs,
  }
}
