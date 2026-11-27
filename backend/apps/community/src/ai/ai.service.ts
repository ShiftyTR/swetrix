import { Injectable } from '@nestjs/common'
import { createOpenAI } from '@ai-sdk/openai'
import { generateText, stepCountIs, streamText, tool } from 'ai'
import { z } from 'zod'

import { ProjectService } from '../project/project.service'
import { Project } from '../project/entity/project.entity'
import { AppLoggerService } from '../logger/logger.service'
import { clickhouse } from '../common/integrations/clickhouse'
import { AiSettingsService } from './ai-settings.service'

@Injectable()
export class AiService {
  constructor(
    private readonly projectService: ProjectService,
    private readonly logger: AppLoggerService,
    private readonly aiSettings: AiSettingsService,
  ) {}

  private async getModel(kind: 'chat' | 'title' = 'chat') {
    const config = await this.aiSettings.getConfig()
    const provider = createOpenAI({
      baseURL: config.baseUrl,
      apiKey: config.apiKey || 'not-configured',
    })
    const modelId =
      kind === 'title' ? config.titleModel || config.model : config.model
    return provider.chat(modelId)
  }

  /** Sends a tiny prompt with the current settings to verify they work. */
  async testConnection(): Promise<{ ok: boolean; error?: string }> {
    const config = await this.aiSettings.getConfig()
    if (!config.apiKey) {
      return { ok: false, error: 'No API key is configured.' }
    }

    try {
      await generateText({
        model: await this.getModel(),
        prompt: 'Reply with the single word: OK',
        maxOutputTokens: 16,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(20_000),
      })
      return { ok: true }
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error))
        .split(config.apiKey)
        .join('***')
        .slice(0, 300)
      return { ok: false, error: message }
    }
  }

  async chat(project: Project, messages: Array<{ role: 'user' | 'assistant'; content: string }>, abortSignal?: AbortSignal) {
    const model = await this.getModel()
    const periodSchema = z.enum(['1d', '7d', '4w', '3M', '12M'])

    return streamText({
      model,
      system: `You are Swetrix Ask AI, a privacy-conscious analytics assistant. The current project is "${project.name}" (ID ${project.id}). Answer analytics questions only using the read-only tools below. Never invent numbers. Default to the last 7 days. Be concise and explain the period used.`,
      messages,
      abortSignal,
      stopWhen: stepCountIs(5),
      tools: {
        getTrafficSummary: tool({
          description: 'Get pageviews and unique sessions for the current project over a supported period.',
          inputSchema: z.object({ period: periodSchema.optional().default('7d') }),
          execute: async ({ period }) => this.getTrafficSummary(project.id, period),
        }),
        getTopPages: tool({
          description: 'Get the most viewed pages for the current project over a supported period.',
          inputSchema: z.object({ period: periodSchema.optional().default('7d'), limit: z.number().int().min(1).max(10).optional().default(5) }),
          execute: async ({ period, limit }) => this.getTopPages(project.id, period, limit),
        }),
      },
    })
  }

  async generateChatTitle(firstUserMessage: string): Promise<string> {
    const trimmed = firstUserMessage.trim()
    if (!trimmed) return 'New conversation'

    const fallback =
      trimmed.length > 60 ? `${trimmed.slice(0, 57)}...` : trimmed

    if (!(await this.aiSettings.getConfig()).apiKey) {
      return fallback
    }

    try {
      const { text } = await generateText({
        model: await this.getModel('title'),
        system:
          'You are a title generator. Produce a concise, descriptive chat title (max 6 words, no quotes, no trailing punctuation, Title Case) that captures the essence of the user message. Reply with the title only.',
        prompt: trimmed.slice(0, 800),
        temperature: 0.3,
      })

      const cleaned = (text || '')
        .replace(/^["'`]+|["'`]+$/g, '')
        .replace(/[\r\n]+/g, ' ')
        .trim()

      if (!cleaned) return fallback
      return cleaned.length > 80 ? `${cleaned.slice(0, 77)}...` : cleaned
    } catch (error) {
      this.logger.warn(
        { error, preview: trimmed.slice(0, 80) },
        'Failed to generate chat title, falling back',
      )
      return fallback
    }
  }

  private getRange(period: string) {
    const to = new Date()
    const days: Record<string, number> = { '1d': 1, '7d': 7, '4w': 28, '3M': 90, '12M': 365 }
    const from = new Date(to.getTime() - (days[period] || 7) * 24 * 60 * 60 * 1000)
    return {
      from: from.toISOString().slice(0, 19).replace('T', ' '),
      to: to.toISOString().slice(0, 19).replace('T', ' '),
    }
  }

  private async getTrafficSummary(pid: string, period: string) {
    const range = this.getRange(period)
    const { data } = await clickhouse.query({
      query: `SELECT countIf(type = 'pageview') AS pageviews, uniqExactIf(psid, type = 'pageview') AS sessions, uniqExactIf(profileId, type = 'pageview') AS visitors FROM events WHERE pid = {pid:FixedString(12)} AND type = 'pageview' AND created BETWEEN {from:DateTime} AND {to:DateTime}`,
      query_params: { pid, ...range },
    }).then((result) => result.json<Record<string, number>>())
    return { period, ...(data[0] || { pageviews: 0, sessions: 0, visitors: 0 }) }
  }

  private async getTopPages(pid: string, period: string, limit: number) {
    const range = this.getRange(period)
    const { data } = await clickhouse.query({
      query: `SELECT pg AS page, count() AS pageviews, uniqExact(psid) AS sessions FROM events WHERE pid = {pid:FixedString(12)} AND type = 'pageview' AND created BETWEEN {from:DateTime} AND {to:DateTime} GROUP BY pg ORDER BY pageviews DESC LIMIT {limit:UInt8}`,
      query_params: { pid, ...range, limit },
    }).then((result) => result.json())
    return { period, pages: data }
  }
}
