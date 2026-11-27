import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Post,
  Put,
} from '@nestjs/common'
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger'

import { Auth } from '../auth/decorators'
import { CurrentUserId } from '../auth/decorators/current-user-id.decorator'
import { checkRateLimit, getIPFromHeaders } from '../common/utils'
import { AiService } from './ai.service'
import { AiSettingsService } from './ai-settings.service'
import { UpdateAiSettingsDto } from './dto/ai-settings.dto'

@ApiTags('AI settings')
@Controller(['ai-settings', 'v1/ai-settings'])
@Auth()
export class AiSettingsController {
  constructor(
    private readonly aiSettings: AiSettingsService,
    private readonly aiService: AiService,
  ) {}

  private async assertCanManage(uid: string) {
    if (!(await this.aiSettings.canManage(uid))) {
      throw new ForbiddenException(
        'Only the instance owner can change AI settings.',
      )
    }
  }

  @ApiBearerAuth()
  @Get()
  @ApiOperation({ summary: 'Get the instance AI provider settings' })
  @ApiResponse({ status: 200, description: 'AI settings (API key is masked)' })
  async getSettings(@CurrentUserId() uid: string) {
    if (!(await this.aiSettings.canManage(uid))) {
      return { canManage: false }
    }
    return { canManage: true, ...(await this.aiSettings.getPublicSettings()) }
  }

  @ApiBearerAuth()
  @Put()
  @ApiOperation({ summary: 'Update the instance AI provider settings' })
  @ApiResponse({ status: 200, description: 'Updated AI settings' })
  async updateSettings(
    @Body() body: UpdateAiSettingsDto,
    @CurrentUserId() uid: string,
    @Headers() headers: Record<string, string>,
  ) {
    await this.assertCanManage(uid)
    await checkRateLimit(
      uid || getIPFromHeaders(headers) || 'unknown',
      'ai-settings',
      30,
      3600,
    )
    return {
      canManage: true,
      ...(await this.aiSettings.updateSettings(body)),
    }
  }

  @ApiBearerAuth()
  @Post('test')
  @ApiOperation({
    summary: 'Send a tiny request to the configured AI provider to verify it',
  })
  @ApiResponse({ status: 200, description: 'Connection test result' })
  async testConnection(@CurrentUserId() uid: string) {
    await this.assertCanManage(uid)
    await checkRateLimit(uid, 'ai-settings-test', 20, 3600)
    return this.aiService.testConnection()
  }
}
