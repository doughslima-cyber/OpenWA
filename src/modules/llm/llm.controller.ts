import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Req } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Capability, CurrentApiKey, RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKeyCapability } from '../auth/api-key-permissions';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '../audit/entities/audit-log.entity';
import { LlmService } from './llm.service';
import { LlmConnectAttemptDto, LlmModelDto, LlmSettingsDto, LlmStatusDto } from './dto/llm.dto';

const NOT_CONFIGURED_503 =
  'The AI gateway is not configured: CODEX_GATEWAY_URL or CODEX_GATEWAY_TOKEN is blank (`LLM_NOT_CONFIGURED`)';
const GATEWAY_502 = 'The AI gateway is unreachable or refused the request (`LLM_GATEWAY_UNAVAILABLE`)';

/**
 * The AI account behind AI autoreplies (OpenMsg): which ChatGPT account the codex-gateway uses, and
 * with which model. One account serves the whole deployment, so these routes are global and refuse a
 * session-scoped key; connecting or changing it is admin-only.
 */
@ApiTags('llm')
@Controller('llm')
@RequireUnscopedKey()
export class LlmController {
  constructor(
    private readonly llm: LlmService,
    private readonly auditService: AuditService,
  ) {}

  private auditContext(req: Request, actor?: ApiKey) {
    return { apiKey: actor, method: req.method, path: req.path };
  }

  @Capability(ApiKeyCapability.INFRA_READ)
  @Get('status')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Get the AI account status: configured, reachable, connected, model and last error' })
  @ApiResponse({ status: 200, type: LlmStatusDto })
  status(): Promise<LlmStatusDto> {
    return this.llm.status();
  }

  @Capability(ApiKeyCapability.INFRA_WRITE)
  @Post('connect')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({
    summary: 'Start connecting a ChatGPT account: returns the OpenAI link and one-time code (admin only)',
  })
  @ApiResponse({ status: 201, type: LlmConnectAttemptDto })
  @ApiResponse({ status: 502, description: GATEWAY_502 })
  @ApiResponse({ status: 503, description: NOT_CONFIGURED_503 })
  async connect(@Req() req: Request, @CurrentApiKey() actor?: ApiKey): Promise<LlmConnectAttemptDto> {
    const attempt = await this.llm.startConnect();
    await this.auditService.logInfo(AuditAction.AI_ACCOUNT_CONNECT_STARTED, {
      ...this.auditContext(req, actor),
      metadata: { attemptId: attempt.id },
    });
    return attempt;
  }

  @Capability(ApiKeyCapability.INFRA_READ)
  @Get('connect/:attemptId')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Poll a ChatGPT sign-in attempt (admin only)' })
  @ApiParam({ name: 'attemptId', description: 'Id returned by POST /llm/connect' })
  @ApiResponse({ status: 200, type: LlmConnectAttemptDto })
  @ApiResponse({ status: 404, description: 'No such attempt; a newer one replaced it (`LLM_CONNECT_NOT_FOUND`)' })
  @ApiResponse({ status: 502, description: GATEWAY_502 })
  @ApiResponse({ status: 503, description: NOT_CONFIGURED_503 })
  connectStatus(@Param('attemptId') attemptId: string): Promise<LlmConnectAttemptDto> {
    return this.llm.connectStatus(attemptId);
  }

  @Capability(ApiKeyCapability.INFRA_WRITE)
  @Delete('connect')
  @RequireRole(ApiKeyRole.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Disconnect the ChatGPT account; AI rules send their fallback text (admin only)' })
  @ApiResponse({ status: 204, description: 'Disconnected; the chosen model and effort are kept.' })
  @ApiResponse({ status: 502, description: GATEWAY_502 })
  @ApiResponse({ status: 503, description: NOT_CONFIGURED_503 })
  async disconnect(@Req() req: Request, @CurrentApiKey() actor?: ApiKey): Promise<void> {
    await this.llm.disconnect();
    await this.auditService.logInfo(AuditAction.AI_ACCOUNT_DISCONNECTED, this.auditContext(req, actor));
  }

  @Capability(ApiKeyCapability.INFRA_READ)
  @Get('models')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'List the models and reasoning efforts the connected account offers (admin only)' })
  @ApiResponse({ status: 200, type: LlmModelDto, isArray: true })
  @ApiResponse({ status: 502, description: GATEWAY_502 })
  @ApiResponse({ status: 503, description: NOT_CONFIGURED_503 })
  models(): Promise<LlmModelDto[]> {
    return this.llm.models();
  }

  @Capability(ApiKeyCapability.INFRA_WRITE)
  @Put('settings')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Choose the model and reasoning effort for AI replies (admin only)' })
  @ApiResponse({ status: 200, type: LlmSettingsDto })
  @ApiResponse({
    status: 400,
    description: 'Invalid body, or the account does not offer this model or effort (`LLM_INVALID_SETTINGS`)',
  })
  @ApiResponse({ status: 502, description: GATEWAY_502 })
  @ApiResponse({ status: 503, description: NOT_CONFIGURED_503 })
  async settings(
    @Body() dto: LlmSettingsDto,
    @Req() req: Request,
    @CurrentApiKey() actor?: ApiKey,
  ): Promise<LlmSettingsDto> {
    const saved = await this.llm.configure(dto);
    await this.auditService.logInfo(AuditAction.AI_SETTINGS_UPDATED, {
      ...this.auditContext(req, actor),
      metadata: { model: saved.model, effort: saved.effort },
    });
    return saved;
  }
}
