import { Injectable } from '@nestjs/common'
import { createOpenAI } from '@ai-sdk/openai'
import { stepCountIs, streamText, tool } from 'ai'
import { z } from 'zod'

import { ProjectService } from '../project/project.service'
import { Project } from '../project/entity/project.entity'
import { AppLoggerService } from '../logger/logger.service'
import { clickhouse } from '../common/integrations/clickhouse'

const DEFAULT_BASE_URL = 'https://api.openai.com/v1'
const DEFAULT_MODEL = 'gpt-4o-mini'

@Injectable()
export class AiService {
  private readonly provider = createOpenAI({
    baseURL: process.env.OPENAI_COMPATIBLE_BASE_URL || DEFAULT_BASE_URL,
    apiKey: process.env.OPENAI_COMPATIBLE_API_KEY || 'not-configured',
  })

  constructor(
    private readonly projectService: ProjectService,
    private readonly logger: AppLoggerService,
  ) {}

  chat(project: Project, messages: Array<{ role: 'user' | 'assistant'; content: string }>, abortSignal?: AbortSignal) {
    const model = process.env.OPENAI_COMPATIBLE_MODEL || DEFAULT_MODEL
    const periodSchema = z.enum(['1d', '7d', '4w', '3M', '12M'])

    return streamText({
      model: this.provider.chat(model),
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
    }).then((result) => result.json())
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
