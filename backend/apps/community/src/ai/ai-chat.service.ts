import { Injectable } from '@nestjs/common'
import { randomUUID } from 'crypto'

import { clickhouse } from '../common/integrations/clickhouse'
import { AiChat, ChatMessage } from './ai-chat.types'
import { MAX_TAGS_PER_CHAT, MAX_TAG_LENGTH } from './dto/chat.dto'

interface ListChatsOptions {
  search?: string
  tag?: string
  pinned?: boolean
  skip?: number
  take?: number
  orderByPinned?: boolean
}

interface AiChatRow {
  id: string
  projectId: string
  userId: string | null
  name: string | null
  messages?: string
  pinned: number
  tags: string[] | null
  parentChatId: string | null
  created: string
  updated: string
}

const SUMMARY_COLUMNS =
  'id, projectId, userId, name, pinned, tags, parentChatId, created, updated'
const FULL_COLUMNS = `${SUMMARY_COLUMNS}, messages`

const MUTATION_SETTINGS = { mutations_sync: '2' } as const

const toClickhouseDate = (date: Date) =>
  date.toISOString().slice(0, 19).replace('T', ' ')

const parseMessages = (raw?: string): ChatMessage[] => {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

const decode = (row: AiChatRow): AiChat => ({
  id: row.id,
  projectId: row.projectId,
  userId: row.userId ?? null,
  name: row.name ?? null,
  messages: parseMessages(row.messages),
  pinned: Boolean(row.pinned),
  tags: row.tags ?? [],
  parentChatId: row.parentChatId ?? null,
  created: row.created,
  updated: row.updated,
})

@Injectable()
export class AiChatService {
  private async select<T>(
    query: string,
    query_params: Record<string, unknown>,
  ): Promise<T[]> {
    const result = await clickhouse.query({ query, query_params })
    const { data } = await result.json<T>()
    return data
  }

  async listByProject(
    projectId: string,
    userId: string | null,
    options: ListChatsOptions = {},
  ): Promise<{ chats: AiChat[]; total: number }> {
    if (!userId) {
      return { chats: [], total: 0 }
    }

    const {
      search,
      tag,
      pinned,
      skip = 0,
      take = 20,
      orderByPinned = true,
    } = options

    const conditions = [
      'projectId = {projectId:FixedString(12)}',
      'userId = {userId:String}',
    ]
    const params: Record<string, unknown> = { projectId, userId }

    if (typeof pinned === 'boolean') {
      conditions.push('pinned = {pinned:UInt8}')
      params.pinned = Number(pinned)
    }
    if (tag) {
      conditions.push('arrayExists(t -> lower(t) = lower({tag:String}), tags)')
      params.tag = tag
    }

    const orderBy = orderByPinned ? 'pinned DESC, updated DESC' : 'updated DESC'

    const run = async (extraCondition?: string, extraParams = {}) => {
      const where = [...conditions, ...(extraCondition ? [extraCondition] : [])]
        .map((c) => `(${c})`)
        .join(' AND ')
      const queryParams = { ...params, ...extraParams }

      const [rows, totals] = await Promise.all([
        this.select<AiChatRow>(
          `SELECT ${SUMMARY_COLUMNS} FROM ai_chat WHERE ${where} ORDER BY ${orderBy} LIMIT {take:UInt32} OFFSET {skip:UInt32}`,
          { ...queryParams, take, skip },
        ),
        this.select<{ total: number | string }>(
          `SELECT count() AS total FROM ai_chat WHERE ${where}`,
          queryParams,
        ),
      ])

      return {
        chats: rows.map(decode),
        total: Number(totals[0]?.total ?? 0),
      }
    }

    if (search && search.trim().length > 0) {
      // Escape backslash first, then LIKE metacharacters, so a user typing
      // '%' / '_' matches the literal characters instead of acting as wildcards.
      const escaped = search
        .trim()
        .replace(/\\/g, '\\\\')
        .replace(/%/g, '\\%')
        .replace(/_/g, '\\_')
      const term = `%${escaped}%`

      const byName = await run('name ILIKE {term:String}', { term })
      if (byName.total > 0) {
        return byName
      }

      // Fall back to a content search across the serialised messages
      return run('messages ILIKE {term:String}', { term })
    }

    return run()
  }

  async listTagsByProject(
    projectId: string,
    userId: string | null,
  ): Promise<string[]> {
    if (!userId) return []

    const rows = await this.select<{ tags: string[] }>(
      'SELECT tags FROM ai_chat WHERE projectId = {projectId:FixedString(12)} AND userId = {userId:String} AND notEmpty(tags)',
      { projectId, userId },
    )

    // Dedupe case-insensitively while preserving the first-seen casing
    const map = new Map<string, string>()
    for (const row of rows) {
      for (const part of row.tags || []) {
        const trimmed = part.trim()
        if (!trimmed) continue
        const key = trimmed.toLowerCase()
        if (!map.has(key)) map.set(key, trimmed)
      }
    }

    return Array.from(map.values()).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' }),
    )
  }

  async findById(id: string): Promise<AiChat | null> {
    const [row] = await this.select<AiChatRow>(
      `SELECT ${FULL_COLUMNS} FROM ai_chat WHERE id = {id:String} LIMIT 1`,
      { id },
    )
    return row ? decode(row) : null
  }

  async create(data: {
    projectId: string
    userId: string | null
    messages: ChatMessage[]
    name?: string
    parentChatId?: string | null
  }): Promise<AiChat> {
    const now = new Date()
    const chat: AiChat = {
      id: randomUUID(),
      projectId: data.projectId,
      userId: data.userId,
      name: data.name || this.generateChatName(data.messages),
      messages: data.messages,
      pinned: false,
      tags: [],
      parentChatId: data.parentChatId ?? null,
      created: now.toISOString(),
      updated: now.toISOString(),
    }

    await clickhouse.insert({
      table: 'ai_chat',
      format: 'JSONEachRow',
      values: [
        {
          id: chat.id,
          projectId: chat.projectId,
          userId: chat.userId,
          name: chat.name,
          messages: JSON.stringify(chat.messages),
          pinned: 0,
          tags: [],
          parentChatId: chat.parentChatId,
          created: toClickhouseDate(now),
          updated: toClickhouseDate(now),
        },
      ],
      clickhouse_settings: { async_insert: 0, wait_for_async_insert: 1 },
    })

    return chat
  }

  async findParentSummary(
    parentChatId: string,
    projectId: string,
  ): Promise<{ id: string; name: string | null } | null> {
    const [row] = await this.select<{ id: string; name: string | null }>(
      'SELECT id, name FROM ai_chat WHERE id = {parentChatId:String} AND projectId = {projectId:FixedString(12)} LIMIT 1',
      { parentChatId, projectId },
    )
    return row ? { id: row.id, name: row.name ?? null } : null
  }

  private async mutate(
    id: string,
    assignments: string[],
    params: Record<string, unknown>,
  ) {
    await clickhouse.command({
      query: `ALTER TABLE ai_chat UPDATE ${assignments.join(', ')}, updated = now() WHERE id = {id:String}`,
      query_params: { ...params, id },
      clickhouse_settings: MUTATION_SETTINGS,
    })
  }

  async update(
    id: string,
    data: { messages?: ChatMessage[]; name?: string },
  ): Promise<AiChat | null> {
    const chat = await this.findById(id)
    if (!chat) return null

    const assignments: string[] = []
    const params: Record<string, unknown> = {}

    let name: string | undefined
    if (data.messages) {
      assignments.push('messages = {messages:String}')
      params.messages = JSON.stringify(data.messages)
      if (!chat.name || chat.name === this.generateChatName(chat.messages)) {
        name = this.generateChatName(data.messages)
      }
    }
    if (data.name !== undefined) {
      name = data.name
    }
    if (name !== undefined) {
      assignments.push('name = {name:Nullable(String)}')
      params.name = name
    }

    if (assignments.length > 0) {
      await this.mutate(id, assignments, params)
    }
    return this.findById(id)
  }

  /**
   * Sanitises a list of user-supplied tag labels:
   *  - trims, drops empty entries
   *  - enforces per-tag length cap
   *  - dedupes case-insensitively (keeping first occurrence)
   *  - caps total tags at MAX_TAGS_PER_CHAT
   */
  sanitiseTags(input: unknown): string[] {
    if (!Array.isArray(input)) return []
    const seen = new Set<string>()
    const out: string[] = []
    for (const raw of input) {
      if (typeof raw !== 'string') continue
      const trimmed = raw.replace(/,/g, '').trim().slice(0, MAX_TAG_LENGTH)
      if (!trimmed) continue
      const key = trimmed.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(trimmed)
      if (out.length >= MAX_TAGS_PER_CHAT) break
    }
    return out
  }

  async updateMeta(
    id: string,
    data: { pinned?: boolean; tags?: string[]; name?: string },
  ): Promise<AiChat | null> {
    const chat = await this.findById(id)
    if (!chat) return null

    const assignments: string[] = []
    const params: Record<string, unknown> = {}

    if (typeof data.pinned === 'boolean') {
      assignments.push('pinned = {pinned:UInt8}')
      params.pinned = Number(data.pinned)
    }
    if (data.tags !== undefined) {
      assignments.push('tags = {tags:Array(String)}')
      params.tags = this.sanitiseTags(data.tags)
    }
    if (data.name !== undefined) {
      const trimmed = data.name.trim()
      assignments.push('name = {name:Nullable(String)}')
      params.name = trimmed.length > 0 ? trimmed : null
    }

    if (assignments.length > 0) {
      await this.mutate(id, assignments, params)
    }
    return this.findById(id)
  }

  async delete(id: string): Promise<void> {
    await clickhouse.command({
      query: 'ALTER TABLE ai_chat DELETE WHERE id = {id:String}',
      query_params: { id },
      clickhouse_settings: MUTATION_SETTINGS,
    })
  }

  async deleteByProject(projectId: string): Promise<void> {
    await clickhouse.command({
      query:
        'ALTER TABLE ai_chat DELETE WHERE projectId = {projectId:FixedString(12)}',
      query_params: { projectId },
    })
  }

  async deleteByUser(userId: string): Promise<void> {
    await clickhouse.command({
      query: 'ALTER TABLE ai_chat DELETE WHERE userId = {userId:String}',
      query_params: { userId },
    })
  }

  private generateChatName(messages: ChatMessage[]): string {
    const firstUserMessage = messages.find((m) => m.role === 'user')
    if (firstUserMessage) {
      const content = firstUserMessage.content.trim()
      return content.length > 100 ? content.slice(0, 97) + '...' : content
    }
    return 'New conversation'
  }

  /**
   * Finds a chat inside a project (without checking user ownership).
   * Anyone who can view the project can open a chat via a direct link.
   */
  async verifyProjectAccess(
    chatId: string,
    projectId: string,
  ): Promise<AiChat | null> {
    const chat = await this.findById(chatId)
    if (!chat || chat.projectId !== projectId) return null

    chat.parentChat = chat.parentChatId
      ? await this.findParentSummary(chat.parentChatId, projectId)
      : null
    return chat
  }

  /**
   * Verifies ownership of a chat (authenticated users only).
   * Used for rename/pin/delete so shared chats can't be modified by others.
   */
  async verifyOwnerAccess(
    chatId: string,
    projectId: string,
    userId: string | null,
  ): Promise<AiChat | null> {
    if (!userId) return null
    const chat = await this.verifyProjectAccess(chatId, projectId)
    return chat && chat.userId === userId ? chat : null
  }

  isOwner(chat: AiChat, userId: string | null): boolean {
    return !!userId && chat.userId === userId
  }
}
