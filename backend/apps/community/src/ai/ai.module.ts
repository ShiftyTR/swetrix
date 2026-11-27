import { Module } from '@nestjs/common'
import { ProjectModule } from '../project/project.module'
import { AppLoggerModule } from '../logger/logger.module'
import { AiController } from './ai.controller'
import { AiService } from './ai.service'

@Module({
  imports: [ProjectModule, AppLoggerModule],
  controllers: [AiController],
  providers: [AiService],
})
export class AiModule {}
