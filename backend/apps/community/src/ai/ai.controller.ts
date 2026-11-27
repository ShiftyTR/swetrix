import {
  Controller,
  Post,
  Param,
  Body,
  Headers,
  Res,
  HttpException,
  HttpStatus,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common'
import { Response } from 'express'
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger'
import { Auth } from '../auth/decorators'
import { CurrentUserId } from '../auth/decorators/current-user-id.decorator'
import { ProjectService } from '../project/project.service'
import { AppLoggerService } from '../logger/logger.service'
import { checkRateLimit, getIPFromHeaders } from '../common/utils'
import { AiService } from './ai.service'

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
    private readonly projectService: ProjectService,
    private readonly logger: AppLoggerService,
  ) {}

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
    const apiKey = process.env.OPENAI_COMPATIBLE_API_KEY
    if (!apiKey) {
      throw new HttpException('AI is not configured. Set OPENAI_COMPATIBLE_API_KEY.', HttpStatus.SERVICE_UNAVAILABLE)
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
}
