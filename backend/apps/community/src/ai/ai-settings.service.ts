import { BadRequestException, Injectable } from '@nestjs/common'

import { clickhouse } from '../common/integrations/clickhouse'
import { IS_REGISTRATION_DISABLED } from '../common/constants'
import { AppLoggerService } from '../logger/logger.service'
import { UserService } from '../user/user.service'
import { decryptSetting, encryptSetting } from './ai-settings.crypto'
import { UpdateAiSettingsDto } from './dto/ai-settings.dto'

export const DEFAULT_BASE_URL = 'https://api.openai.com/v1'
export const DEFAULT_MODEL = 'gpt-4o-mini'

const KEYS = {
  baseUrl: 'ai.baseUrl',
  apiKey: 'ai.apiKey',
  model: 'ai.model',
  titleModel: 'ai.titleModel',
} as const

type Field = keyof typeof KEYS
type Source = 'panel' | 'env' | 'default'

const ENV_NAMES: Record<Field, string> = {
  baseUrl: 'OPENAI_COMPATIBLE_BASE_URL',
  apiKey: 'OPENAI_COMPATIBLE_API_KEY',
  model: 'OPENAI_COMPATIBLE_MODEL',
  titleModel: 'OPENAI_COMPATIBLE_TITLE_MODEL',
}

const DEFAULTS: Record<Field, string> = {
  baseUrl: DEFAULT_BASE_URL,
  apiKey: '',
  model: DEFAULT_MODEL,
  titleModel: '',
}

const CACHE_TTL_MS = 10_000

export interface AiConfig {
  baseUrl: string
  apiKey: string
  model: string
  titleModel: string
}

@Injectable()
export class AiSettingsService {
  private cache: { at: number; values: Map<string, string> } | null = null

  constructor(
    private readonly userService: UserService,
    private readonly logger: AppLoggerService,
  ) {}

  /**
   * Community Edition has no roles. Instance-wide settings can be changed by any
   * signed in user while registration is closed (the default), or when the
   * instance only has a single user. Otherwise they stay read-only.
   */
  async canManage(userId: string | null): Promise<boolean> {
    if (!userId) return false
    if (IS_REGISTRATION_DISABLED) return true
    return (await this.userService.count()) <= 1
  }

  private async loadStored(force = false): Promise<Map<string, string>> {
    if (!force && this.cache && Date.now() - this.cache.at < CACHE_TTL_MS) {
      return this.cache.values
    }

    const result = await clickhouse.query({
      query:
        'SELECT key, argMax(value, version) AS value FROM instance_setting WHERE key IN ({keys:Array(String)}) GROUP BY key',
      query_params: { keys: Object.values(KEYS) },
    })
    const { data } = await result.json<{ key: string; value: string }>()

    const values = new Map<string, string>()
    for (const row of data) {
      if (row.value) values.set(row.key, row.value)
    }
    this.cache = { at: Date.now(), values }
    return values
  }

  private readStoredApiKey(values: Map<string, string>): string {
    const encrypted = values.get(KEYS.apiKey)
    if (!encrypted) return ''
    try {
      return decryptSetting(encrypted, KEYS.apiKey)
    } catch (error) {
      this.logger.warn(
        { error },
        'Could not decrypt the stored AI API key (was SECRET_KEY_BASE changed?)',
      )
      return ''
    }
  }

  private resolve(
    field: Field,
    values: Map<string, string>,
  ): { value: string; source: Source } {
    const stored =
      field === 'apiKey'
        ? this.readStoredApiKey(values)
        : values.get(KEYS[field]) || ''
    if (stored) return { value: stored, source: 'panel' }

    const fromEnv = (process.env[ENV_NAMES[field]] || '').trim()
    if (fromEnv) return { value: fromEnv, source: 'env' }

    return { value: DEFAULTS[field], source: 'default' }
  }

  /** Effective configuration: panel values win over env, env over defaults. */
  async getConfig(): Promise<AiConfig> {
    const values = await this.loadStored()
    return {
      baseUrl: this.resolve('baseUrl', values).value,
      apiKey: this.resolve('apiKey', values).value,
      model: this.resolve('model', values).value,
      titleModel: this.resolve('titleModel', values).value,
    }
  }

  async getPublicSettings() {
    const values = await this.loadStored(true)
    const baseUrl = this.resolve('baseUrl', values)
    const apiKey = this.resolve('apiKey', values)
    const model = this.resolve('model', values)
    const titleModel = this.resolve('titleModel', values)

    return {
      baseUrl: baseUrl.value,
      model: model.value,
      titleModel: titleModel.value,
      hasApiKey: !!apiKey.value,
      apiKeyPreview: apiKey.value ? `••••${apiKey.value.slice(-4)}` : null,
      sources: {
        baseUrl: baseUrl.source,
        apiKey: apiKey.source,
        model: model.source,
        titleModel: titleModel.source,
      },
    }
  }

  private async upsert(key: string, value: string) {
    await clickhouse.insert({
      table: 'instance_setting',
      format: 'JSONEachRow',
      values: [{ key, value, version: Date.now() }],
      clickhouse_settings: { async_insert: 0, wait_for_async_insert: 1 },
    })
  }

  private normaliseBaseUrl(raw: string): string {
    const trimmed = raw.trim()
    if (!trimmed) return ''
    let url: URL
    try {
      url = new URL(trimmed)
    } catch {
      throw new BadRequestException('Base URL must be a valid URL')
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new BadRequestException(
        'Base URL must start with http:// or https://',
      )
    }
    return trimmed.replace(/\/+$/, '')
  }

  async updateSettings(dto: UpdateAiSettingsDto) {
    // An empty string clears the panel value, falling back to .env / defaults.
    if (dto.baseUrl !== undefined) {
      await this.upsert(KEYS.baseUrl, this.normaliseBaseUrl(dto.baseUrl))
    }
    if (dto.model !== undefined) {
      await this.upsert(KEYS.model, dto.model.trim())
    }
    if (dto.titleModel !== undefined) {
      await this.upsert(KEYS.titleModel, dto.titleModel.trim())
    }
    if (dto.clearApiKey) {
      await this.upsert(KEYS.apiKey, '')
    } else if (dto.apiKey !== undefined && dto.apiKey.trim()) {
      try {
        await this.upsert(
          KEYS.apiKey,
          encryptSetting(dto.apiKey.trim(), KEYS.apiKey),
        )
      } catch (error) {
        this.logger.error({ error }, 'Failed to store the AI API key')
        throw new BadRequestException(
          'Could not store the API key. Make sure SECRET_KEY_BASE is set.',
        )
      }
    }

    this.cache = null
    return this.getPublicSettings()
  }
}
