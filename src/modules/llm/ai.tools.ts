import { BadRequestException, HttpStatus, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import type { AutomationRulesService } from '../automation/automation-rules.service';
import { AUTOMATION_AI_PROMPT_MAX_LENGTH } from '../automation/dto/automation-rule.dto';
import { chatIdSchema } from '../../core/agent-tools/chat-id-schema';
import { defineTool, sessionIdSchema, type AnyToolDescriptor } from '../../core/agent-tools/tool-descriptor';
import { AI_SUMMARY_DEFAULT_MESSAGES, AI_SUMMARY_MAX_MESSAGES, type AiAssistService } from './ai-assist.service';

const sessionId = sessionIdSchema;
const chatId = chatIdSchema.describe('Chat JID, e.g. 5511988887777@c.us, as MessageList and SessionGetChats give it');

const AI_FAILURES =
  'Failures carry a code: 503 LLM_NOT_CONFIGURED (no gateway) or LLM_NOT_CONNECTED (no ChatGPT account), ' +
  '504 LLM_TIMEOUT, 502 LLM_GATEWAY_UNAVAILABLE, and 404 AI_CHAT_EMPTY when the chat has no stored message.';

/**
 * AI tools (OpenMsg) on the configured AI engine: the codex-gateway and its ChatGPT account, the same one the
 * AI autoreplies use, sharing their concurrency slots. They read the stored chat and return text; nothing is
 * sent. They sit in the read tier, so a read-only mount has them, and ask for OPERATOR because each call
 * spends the account's usage. Their answers are built from what customers wrote, so they are framed as
 * untrusted content, and the chat argument is fenced for a chat-restricted key.
 */
export function aiTools(ai: AiAssistService | undefined, automation: AutomationRulesService): AnyToolDescriptor[] {
  const service = (): AiAssistService => {
    if (!ai) throw new ServiceUnavailableException('The AI tools are not available in this deployment');
    return ai;
  };
  return [
    defineTool({
      name: 'AiStatus',
      description:
        'Report the AI engine the Ai* tools and the AI autoreplies use (the codex-gateway signed in to a ChatGPT ' +
        'account): whether it is configured, reachable and connected, the model and reasoning effort, when it was ' +
        'last used, the last error and when a usage limit resets. Call it when an Ai* tool fails. Requires OPERATOR role.',
      tier: 'read',
      requiredRole: ApiKeyRole.OPERATOR,
      inputSchema: z.object({}),
      handler: async () => service().status(),
    }),
    defineTool({
      name: 'AiSummarizeChat',
      description:
        'Summarize a chat with the AI engine: who the customer is and what they want, what was answered or ' +
        'agreed, what is still open, the next step and the customer mood. Reads the latest stored messages of ' +
        `the chat (${AI_SUMMARY_DEFAULT_MESSAGES} by default, at most ${AI_SUMMARY_MAX_MESSAGES}). A call can take ` +
        'up to two minutes. Sends nothing. ' +
        AI_FAILURES +
        ' Requires OPERATOR role.',
      tier: 'read',
      idempotent: false,
      requiredRole: ApiKeyRole.OPERATOR,
      sessionScoped: true,
      chatScope: ['chatId'],
      returnsUntrustedContent: true,
      inputSchema: z.object({
        sessionId,
        chatId,
        messages: z
          .number()
          .int()
          .min(1)
          .max(AI_SUMMARY_MAX_MESSAGES)
          .optional()
          .describe(`Latest messages to read, ${AI_SUMMARY_DEFAULT_MESSAGES} when omitted`),
        focus: z
          .string()
          .max(1000)
          .optional()
          .describe('What the summary should pay attention to, e.g. "payment promises and dates"'),
      }),
      handler: async input => service().summarizeChat(input),
    }),
    defineTool({
      name: 'AiDraftReply',
      description:
        "Write a suggested next message from the business in a chat, with the AI engine, from the chat's latest " +
        'messages and instructions. Pass ruleId to use the AI instructions (aiPrompt) of an automation rule of the ' +
        'session, as AutomationRuleFindAll lists them; instructions adds to them or stands alone. Nothing is sent: ' +
        'show the text to a person, then send it with MessageSendText if they approve. A call can take up to two ' +
        'minutes. ' +
        AI_FAILURES +
        ' A rule without AI instructions answers 400 AI_RULE_WITHOUT_PROMPT. Requires OPERATOR role.',
      tier: 'read',
      idempotent: false,
      requiredRole: ApiKeyRole.OPERATOR,
      sessionScoped: true,
      chatScope: ['chatId'],
      returnsUntrustedContent: true,
      inputSchema: z.object({
        sessionId,
        chatId,
        ruleId: z.string().min(1).max(64).optional().describe('Automation rule UUID whose aiPrompt to follow'),
        instructions: z
          .string()
          .max(AUTOMATION_AI_PROMPT_MAX_LENGTH)
          .optional()
          .describe('Instructions for this reply: what to say, tone, facts the answer may use'),
      }),
      handler: async input => {
        let ruleInstructions: string | undefined;
        if (input.ruleId) {
          const rule = await automation.findOne(input.sessionId, input.ruleId);
          if (!rule.aiPrompt) {
            throw new BadRequestException({
              statusCode: HttpStatus.BAD_REQUEST,
              error: 'Bad Request',
              message: 'This automation rule has no AI instructions (aiPrompt); pass instructions instead',
              code: 'AI_RULE_WITHOUT_PROMPT',
            });
          }
          ruleInstructions = rule.aiPrompt;
        }
        return service().draftReply({
          sessionId: input.sessionId,
          chatId: input.chatId,
          ruleId: input.ruleId,
          ruleInstructions,
          instructions: input.instructions,
        });
      },
    }),
  ];
}
