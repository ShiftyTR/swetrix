import { ApiProperty } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator'

import { V2ProjectParamsDto } from './v2-base.dto'

export const REALTIME_MAX_VISITORS = 500
export const REALTIME_DEFAULT_VISITORS = 100

export class RealtimeQueryDto {
  @ApiProperty({ required: false, description: 'ISO 3166-1 alpha-2 code' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{2}$/)
  country?: string

  @ApiProperty({ required: false, description: 'Exact page path' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  page?: string

  @ApiProperty({
    required: false,
    description: 'Traffic source (empty string means direct)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  source?: string

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  medium?: string

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  campaign?: string

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  device?: string

  @ApiProperty({
    required: false,
    description: 'Only visitors who triggered this custom event',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  event?: string

  @ApiProperty({
    required: false,
    default: REALTIME_DEFAULT_VISITORS,
    maximum: REALTIME_MAX_VISITORS,
    description: 'Maximum number of visitors to list',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(REALTIME_MAX_VISITORS)
  limit?: number
}

export class RealtimeSessionParamsDto extends V2ProjectParamsDto {
  @ApiProperty({ description: 'Session ID of a visitor' })
  @Matches(/^\d{1,20}$/, { message: 'sessionId must be numeric' })
  sessionId: string
}
