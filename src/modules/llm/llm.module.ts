import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Message } from '../message/entities/message.entity';
import { LlmService } from './llm.service';
import { AiReplyService } from './ai-reply.service';
import { LlmController } from './llm.controller';

/**
 * AI autoreplies (OpenMsg): the codex-gateway client, the AI account routes and the reply generator
 * the automation rules call. Imports no feature module (only the Message entity, for the chat
 * history), so AutomationModule can import it without closing the session -> automation cycle.
 * AuditService comes from the @Global AuditModule.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Message], 'data')],
  controllers: [LlmController],
  providers: [LlmService, AiReplyService],
  exports: [LlmService, AiReplyService],
})
export class LlmModule {}
