import {
  Controller,
  Post,
  Get,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  Headers,
  Res,
  HttpException,
  HttpStatus,
  NotFoundException,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common'
import { Response } from 'express'
import _isEmpty from 'lodash/isEmpty'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { Auth } from '../auth/decorators'
import { CurrentUserId } from '../auth/decorators/current-user-id.decorator'
import { ProjectService } from '../project/project.service'
import { AppLoggerService } from '../logger/logger.service'
import { checkRateLimit, getIPFromHeaders } from '../common/utils'
import { AiService } from './ai.service'
import { AiChatService } from './ai-chat.service'
import { AiSettingsService } from './ai-settings.service'
import {
  CreateChatDto,
  UpdateChatDto,
  UpdateChatMetaDto,
  GetRecentChatsQueryDto,
  GetAllChatsQueryDto,
  FeedbackDto,
} from './dto/chat.dto'
import { AiChat } from './ai-chat.types'

const AI_STORAGE_WRITE_LIMIT = 200
const AI_STORAGE_READ_LIMIT = 300
const AI_STORAGE_LIMIT_TIMEOUT = 3600

const summariseChat = (chat: AiChat) => ({
  id: chat.id,
  name: chat.name,
  pinned: chat.pinned,
  tags: chat.tags ?? [],
  created: chat.created,
  updated: chat.updated,
})

class AskAiMessageDto {
  role: 'user' | 'assistant'
  content: string
}

class AskAiDto {
  messages: AskAiMessageDto[]
  timezone?: string
}

@ApiTags('AI')
@Controller(['ai', 'v1/ai'])
export class AiController {
  constructor(
    private readonly aiService: AiService,
    private readonly aiChatService: AiChatService,
    private readonly aiSettings: AiSettingsService,
    private readonly projectService: ProjectService,
    private readonly logger: AppLoggerService,
  ) {}

  private async applyStorageRateLimit(
    uid: string | null,
    headers: Record<string, string>,
    operation: 'read' | 'write',
  ) {
    const ip = getIPFromHeaders(headers) || 'unknown'
    await checkRateLimit(
      uid || ip,
      operation === 'write' ? 'ai-chat-write' : 'ai-chat-read',
      operation === 'write' ? AI_STORAGE_WRITE_LIMIT : AI_STORAGE_READ_LIMIT,
      AI_STORAGE_LIMIT_TIMEOUT,
    )
  }

  private async getViewableProject(pid: string, uid: string | null) {
    const project = await this.projectService.getFullProject(pid)
    if (_isEmpty(project)) throw new NotFoundException('Project not found')
    this.projectService.allowedToView(project, uid)
    return project
  }

  @ApiBearerAuth()
  @Post(':pid/chat')
  @Auth(false, true)
  @ApiOperation({ summary: 'Ask questions about project analytics' })
  @ApiResponse({ status: 200, description: 'Server-sent event stream' })
  async chat(
    @Param('pid') pid: string,
    @Body() body: AskAiDto,
    @CurrentUserId() uid: string | null,
    @Headers() headers: Record<string, string>,
    @Res() res: Response,
  ) {
    const { apiKey } = await this.aiSettings.getConfig()
    if (!apiKey) {
      throw new HttpException(
        'AI is not configured. Add an API key in Settings > AI.',
        HttpStatus.SERVICE_UNAVAILABLE,
      )
    }
    if (!Array.isArray(body?.messages) || body.messages.length === 0 || body.messages.length > 50) {
      throw new BadRequestException('messages must contain between 1 and 50 entries')
    }
    const messages = body.messages.filter((message) =>
      message && ['user', 'assistant'].includes(message.role) && typeof message.content === 'string' && message.content.trim().length > 0 && message.content.length <= 5000,
    )
    if (messages.length === 0) throw new BadRequestException('At least one valid message is required')

    const ip = getIPFromHeaders(headers) || 'unknown'
    await checkRateLimit(uid || ip, 'ai-chat', uid ? 50 : 20, 3600)

    const project = await this.projectService.getFullProject(pid)
    if (!project) throw new NotFoundException('Project not found')
    this.projectService.allowedToView(project, uid)

    const abortController = new AbortController()
    let clientClosed = false
    res.on('close', () => {
      clientClosed = true
      abortController.abort()
    })
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders()

    try {
      const result = await this.aiService.chat(project, messages, abortController.signal)
      for await (const part of result.fullStream) {
        if (clientClosed) return
        if (part.type === 'text-delta') {
          res.write(`data: ${JSON.stringify({ type: 'text', content: part.text })}\n\n`)
        } else if (part.type === 'reasoning-delta') {
          res.write(`data: ${JSON.stringify({ type: 'reasoning', content: part.text })}\n\n`)
        } else if (part.type === 'tool-call') {
          res.write(`data: ${JSON.stringify({ type: 'tool-call', toolName: part.toolName, args: part.input })}\n\n`)
        } else if (part.type === 'tool-result') {
          res.write(`data: ${JSON.stringify({ type: 'tool-result', toolName: part.toolName, result: JSON.stringify(part.output).slice(0, 1000) })}\n\n`)
        } else if (part.type === 'error') {
          this.logger.error({ error: part.error, pid }, 'Ask AI stream error')
          res.write(`data: ${JSON.stringify({ type: 'error', content: 'AI provider request failed. Check your provider URL, key, and model.' })}\n\n`)
          res.end()
          return
        }
      }
      if (!clientClosed) {
        res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`)
        res.end()
      }
    } catch (error) {
      this.logger.error({ error, pid }, 'Ask AI request failed')
      if (!clientClosed) {
        res.write(`data: ${JSON.stringify({ type: 'error', content: 'AI request failed. Check the provider configuration and try again.' })}\n\n`)
        res.end()
      }
    }
  }

  @ApiBearerAuth()
  @Get(':pid/chats')
  @Auth(false, true)
  @ApiOperation({
    summary:
      'List AI chats for a project (supports search, tag, pinned filters and pagination)',
  })
  @ApiResponse({ status: 200, description: 'List of chats' })
  async getChats(
    @Param('pid') pid: string,
    @Query(new ValidationPipe({ transform: true, whitelist: true }))
    query: GetRecentChatsQueryDto,
    @CurrentUserId() uid: string | null,
    @Headers() headers: Record<string, string>,
  ) {
    await this.applyStorageRateLimit(uid, headers, 'read')
    await this.getViewableProject(pid, uid)

    // Stored chat history is never exposed to unauthenticated users.
    if (!uid) return { chats: [], total: 0 }

    const isLimitMode =
      query.limit !== undefined &&
      query.skip === undefined &&
      query.take === undefined &&
      !query.search &&
      !query.tag &&
      query.pinned === undefined

    const result = await this.aiChatService.listByProject(pid, uid, {
      search: query.search,
      tag: query.tag,
      pinned: query.pinned,
      skip: query.skip ?? 0,
      take: isLimitMode ? (query.limit ?? 5) : (query.take ?? 20),
      orderByPinned: query.orderByPinned,
    })

    return { chats: result.chats.map(summariseChat), total: result.total }
  }

  @ApiBearerAuth()
  @Get(':pid/chats/tags')
  @Auth(false, true)
  @ApiOperation({ summary: 'List distinct tags across the user chats' })
  @ApiResponse({ status: 200, description: 'Sorted list of tag labels' })
  async getChatTags(
    @Param('pid') pid: string,
    @CurrentUserId() uid: string | null,
    @Headers() headers: Record<string, string>,
  ) {
    await this.applyStorageRateLimit(uid, headers, 'read')
    await this.getViewableProject(pid, uid)

    if (!uid) return { tags: [] }

    return { tags: await this.aiChatService.listTagsByProject(pid, uid) }
  }

  @ApiBearerAuth()
  @Get(':pid/chats/all')
  @Auth(false, true)
  @ApiOperation({
    summary:
      'Get all AI chats for a project (paginated). Deprecated: use GET /:pid/chats with skip/take.',
  })
  @ApiResponse({ status: 200, description: 'Paginated list of chats' })
  async getAllChats(
    @Param('pid') pid: string,
    @Query(new ValidationPipe({ transform: true, whitelist: true }))
    query: GetAllChatsQueryDto,
    @CurrentUserId() uid: string | null,
    @Headers() headers: Record<string, string>,
  ) {
    await this.applyStorageRateLimit(uid, headers, 'read')
    await this.getViewableProject(pid, uid)

    if (!uid) return { chats: [], total: 0 }

    const result = await this.aiChatService.listByProject(pid, uid, {
      skip: query.skip ?? 0,
      take: query.take ?? 20,
    })

    return { chats: result.chats.map(summariseChat), total: result.total }
  }

  @ApiBearerAuth()
  @Get(':pid/chats/:chatId')
  @Auth(false, true)
  @ApiOperation({ summary: 'Get a specific AI chat' })
  @ApiResponse({ status: 200, description: 'Chat details with messages' })
  async getChat(
    @Param('pid') pid: string,
    @Param('chatId') chatId: string,
    @CurrentUserId() uid: string | null,
    @Headers() headers: Record<string, string>,
  ) {
    await this.applyStorageRateLimit(uid, headers, 'read')
    await this.getViewableProject(pid, uid)

    // Anyone who can view the project can open a chat via a direct link.
    const chat = await this.aiChatService.verifyProjectAccess(chatId, pid)
    if (!chat) throw new NotFoundException('Chat not found')

    return {
      id: chat.id,
      name: chat.name,
      messages: chat.messages,
      pinned: chat.pinned,
      tags: chat.tags ?? [],
      parentChatId: chat.parentChatId,
      parentChat: chat.parentChat
        ? { id: chat.parentChat.id, name: chat.parentChat.name }
        : null,
      created: chat.created,
      updated: chat.updated,
      isOwner: this.aiChatService.isOwner(chat, uid),
    }
  }

  @ApiBearerAuth()
  @Post(':pid/chats')
  @Auth(false, true)
  @ApiOperation({ summary: 'Create a new AI chat' })
  @ApiResponse({ status: 201, description: 'Chat created' })
  async createChat(
    @Param('pid') pid: string,
    @Body() createChatDto: CreateChatDto,
    @CurrentUserId() uid: string | null,
    @Headers() headers: Record<string, string>,
  ) {
    await this.applyStorageRateLimit(uid, headers, 'write')
    await this.getViewableProject(pid, uid)

    let parentChatId: string | null = null
    if (createChatDto.parentChatId) {
      const parent = await this.aiChatService.findParentSummary(
        createChatDto.parentChatId,
        pid,
      )
      if (!parent) {
        throw new BadRequestException(
          'Invalid parentChatId: parent chat does not exist in this project',
        )
      }
      parentChatId = parent.id
    }

    const chat = await this.aiChatService.create({
      projectId: pid,
      userId: uid,
      messages: createChatDto.messages,
      name: createChatDto.name,
      parentChatId,
    })

    return {
      id: chat.id,
      name: chat.name,
      messages: chat.messages,
      parentChatId: chat.parentChatId,
      created: chat.created,
      updated: chat.updated,
    }
  }

  @ApiBearerAuth()
  @Post(':pid/chats/:chatId/title')
  @Auth(false, true)
  @ApiOperation({
    summary:
      'Generate (or regenerate) a concise title for a chat from its first user message',
  })
  @ApiResponse({ status: 200, description: 'Generated chat title' })
  async generateChatTitle(
    @Param('pid') pid: string,
    @Param('chatId') chatId: string,
    @CurrentUserId() uid: string | null,
    @Headers() headers: Record<string, string>,
  ) {
    await this.applyStorageRateLimit(uid, headers, 'write')
    await this.getViewableProject(pid, uid)

    const chat = await this.aiChatService.verifyOwnerAccess(chatId, pid, uid)
    if (!chat) throw new NotFoundException('Chat not found')

    const firstUserMsg = chat.messages.find((m) => m.role === 'user')?.content
    if (!firstUserMsg) return { id: chat.id, name: chat.name }

    const title = await this.aiService.generateChatTitle(firstUserMsg)
    const updated = await this.aiChatService.update(chatId, { name: title })

    return { id: chatId, name: updated?.name || title }
  }

  @ApiBearerAuth()
  @Post(':pid/chats/:chatId/feedback')
  @Auth(false, true)
  @ApiOperation({ summary: 'Submit feedback on an AI response' })
  @ApiResponse({ status: 200, description: 'Feedback recorded' })
  async submitChatFeedback(
    @Param('pid') pid: string,
    @Param('chatId') chatId: string,
    @Body() feedbackDto: FeedbackDto,
    @CurrentUserId() uid: string | null,
    @Headers() headers: Record<string, string>,
  ) {
    await this.applyStorageRateLimit(uid, headers, 'write')
    await this.getViewableProject(pid, uid)

    const chat = await this.aiChatService.verifyProjectAccess(chatId, pid)
    if (!chat) throw new NotFoundException('Chat not found')

    // Community Edition does not send telemetry, so feedback is only acknowledged.
    return { success: true }
  }

  @ApiBearerAuth()
  @Post(':pid/chats/:chatId')
  @Auth(false, true)
  @ApiOperation({ summary: 'Update an AI chat' })
  @ApiResponse({ status: 200, description: 'Chat updated or branched' })
  async updateChat(
    @Param('pid') pid: string,
    @Param('chatId') chatId: string,
    @Body() updateChatDto: UpdateChatDto,
    @CurrentUserId() uid: string | null,
    @Headers() headers: Record<string, string>,
  ) {
    await this.applyStorageRateLimit(uid, headers, 'write')
    await this.getViewableProject(pid, uid)

    const existingChat = await this.aiChatService.verifyProjectAccess(
      chatId,
      pid,
    )
    if (!existingChat) throw new NotFoundException('Chat not found')

    if (this.aiChatService.isOwner(existingChat, uid)) {
      const chat = await this.aiChatService.update(chatId, {
        messages: updateChatDto.messages,
        name: updateChatDto.name,
      })
      if (!chat) throw new NotFoundException('Chat not found')

      return {
        id: chat.id,
        name: chat.name,
        messages: chat.messages,
        created: chat.created,
        updated: chat.updated,
        branched: false,
      }
    }

    // The user doesn't own this chat: branch it into a new chat instead.
    const branchedChat = await this.aiChatService.create({
      projectId: pid,
      userId: uid,
      messages: updateChatDto.messages || existingChat.messages,
      name: updateChatDto.name,
      parentChatId: existingChat.id,
    })

    return {
      id: branchedChat.id,
      name: branchedChat.name,
      messages: branchedChat.messages,
      created: branchedChat.created,
      updated: branchedChat.updated,
      branched: true,
      parentChatId: branchedChat.parentChatId ?? existingChat.id,
    }
  }

  @ApiBearerAuth()
  @Patch(':pid/chats/:chatId')
  @Auth(false, true)
  @ApiOperation({
    summary: 'Update chat metadata (pinned, tags, name) - owner only',
  })
  @ApiResponse({ status: 200, description: 'Chat metadata updated' })
  async updateChatMeta(
    @Param('pid') pid: string,
    @Param('chatId') chatId: string,
    @Body() body: UpdateChatMetaDto,
    @CurrentUserId() uid: string | null,
    @Headers() headers: Record<string, string>,
  ) {
    await this.applyStorageRateLimit(uid, headers, 'write')
    await this.getViewableProject(pid, uid)

    const chat = await this.aiChatService.verifyOwnerAccess(chatId, pid, uid)
    if (!chat) throw new NotFoundException('Chat not found')

    const updated = await this.aiChatService.updateMeta(chatId, {
      pinned: body.pinned,
      tags: body.tags,
      name: body.name,
    })
    if (!updated) throw new NotFoundException('Chat not found')

    return summariseChat(updated)
  }

  @ApiBearerAuth()
  @Delete(':pid/chats/:chatId')
  @Auth(false, true)
  @ApiOperation({ summary: 'Delete an AI chat' })
  @ApiResponse({ status: 200, description: 'Chat deleted' })
  async deleteChat(
    @Param('pid') pid: string,
    @Param('chatId') chatId: string,
    @CurrentUserId() uid: string | null,
    @Headers() headers: Record<string, string>,
  ) {
    await this.applyStorageRateLimit(uid, headers, 'write')
    await this.getViewableProject(pid, uid)

    const chat = await this.aiChatService.verifyOwnerAccess(chatId, pid, uid)
    if (!chat) throw new NotFoundException('Chat not found')

    await this.aiChatService.delete(chatId)
    return { success: true }
  }
}
