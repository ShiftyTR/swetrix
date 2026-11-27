import { ApiProperty } from '@nestjs/swagger'
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator'

export class UpdateAiSettingsDto {
  @ApiProperty({ required: false, description: 'OpenAI-compatible base URL' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  baseUrl?: string

  @ApiProperty({
    required: false,
    description: 'API key. Omit to keep the stored key unchanged.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  apiKey?: string

  @ApiProperty({ required: false, description: 'Remove the stored API key' })
  @IsOptional()
  @IsBoolean()
  clearApiKey?: boolean

  @ApiProperty({ required: false, description: 'Model used for Ask AI' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  model?: string

  @ApiProperty({
    required: false,
    description: 'Optional cheaper model used for chat titles',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  titleModel?: string
}
