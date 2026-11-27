import { Module, forwardRef } from '@nestjs/common'
import { ProjectModule } from '../project/project.module'
import { AppLoggerModule } from '../logger/logger.module'
import { UserModule } from '../user/user.module'
import { AiController } from './ai.controller'
import { AiService } from './ai.service'
import { AiChatService } from './ai-chat.service'
import { AiSettingsService } from './ai-settings.service'
import { AiSettingsController } from './ai-settings.controller'

@Module({
  imports: [ProjectModule, AppLoggerModule, forwardRef(() => UserModule)],
  controllers: [AiController, AiSettingsController],
  providers: [AiService, AiChatService, AiSettingsService],
})
export class AiModule {}
