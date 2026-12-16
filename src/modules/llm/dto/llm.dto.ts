import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';
import { ToStrictString } from '../../../common/utils/strict-boolean';

export class LlmAccountDto {
  @ApiPropertyOptional({ description: 'E-mail of the connected ChatGPT account', nullable: true, type: String })
  email!: string | null;

  @ApiPropertyOptional({
    description: 'ChatGPT plan of the account (plus, pro, team...)',
    nullable: true,
    type: String,
  })
  plan!: string | null;
}

export class LlmStatusDto {
  @ApiProperty({ description: 'CODEX_GATEWAY_URL and CODEX_GATEWAY_TOKEN are both set' })
  configured!: boolean;

  @ApiProperty({ description: 'The gateway answered the status request' })
  reachable!: boolean;

  @ApiProperty({ description: 'A ChatGPT account is connected to the gateway' })
  connected!: boolean;

  @ApiPropertyOptional({ type: LlmAccountDto, nullable: true })
  account!: LlmAccountDto | null;

  @ApiPropertyOptional({ description: 'Model the generations use', nullable: true, type: String })
  model!: string | null;

  @ApiPropertyOptional({ description: 'Reasoning effort the generations use', nullable: true, type: String })
  effort!: string | null;

  @ApiPropertyOptional({ description: 'When the last generation succeeded (ISO 8601)', nullable: true, type: String })
  lastUse!: string | null;

  @ApiPropertyOptional({
    description:
      'Why the last generation failed (fixed gateway text, never conversation content); null after a success',
    nullable: true,
    type: String,
  })
  lastError!: string | null;

  @ApiPropertyOptional({
    description: 'When the account usage limit resets, as the gateway reported it',
    nullable: true,
    type: String,
  })
  retryAt!: string | null;
}

export class LlmConnectAttemptDto {
  @ApiProperty({ description: 'Sign-in attempt id, polled with GET /llm/connect/{id}' })
  id!: string;

  @ApiProperty({ enum: ['pending', 'connected', 'failed', 'expired', 'cancelled'] })
  status!: 'pending' | 'connected' | 'failed' | 'expired' | 'cancelled';

  @ApiPropertyOptional({
    description: 'OpenAI page where the person signs in and types the code (always on auth.openai.com)',
    nullable: true,
    type: String,
  })
  verificationUrl!: string | null;

  @ApiPropertyOptional({ description: 'One-time code typed at verificationUrl', nullable: true, type: String })
  userCode!: string | null;

  @ApiPropertyOptional({ description: 'When the code stops working (ISO 8601)', nullable: true, type: String })
  expiresAt!: string | null;

  @ApiPropertyOptional({ type: LlmAccountDto, nullable: true, description: 'The account, once connected' })
  account!: LlmAccountDto | null;
}

export class LlmModelDto {
  @ApiProperty({ example: 'gpt-5.6-luna' })
  slug!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  description!: string;

  @ApiProperty({ type: [String], description: 'Reasoning efforts this model accepts' })
  efforts!: string[];

  @ApiPropertyOptional({ nullable: true, type: String })
  defaultEffort!: string | null;
}

export class LlmSettingsDto {
  @ApiProperty({ description: 'Model slug, one of GET /llm/models', example: 'gpt-5.6-luna', maxLength: 80 })
  @ToStrictString()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  @Matches(/^[A-Za-z0-9._:-]+$/)
  model!: string;

  @ApiProperty({ description: "Reasoning effort, one of the model's efforts", example: 'low', maxLength: 40 })
  @ToStrictString()
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  @Matches(/^[a-z_-]+$/)
  effort!: string;
}
