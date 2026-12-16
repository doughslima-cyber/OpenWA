import { HttpException } from '@nestjs/common';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import type { ApiKey } from '../auth/entities/api-key.entity';
import type { AutomationRulesService } from '../automation/automation-rules.service';
import type { AnyToolDescriptor } from '../../core/agent-tools/tool-descriptor';
import type { AiAssistService } from './ai-assist.service';
import { aiTools } from './ai.tools';

const key = { id: 'k1' } as ApiKey;
const run = (tool: AnyToolDescriptor, input: unknown) => tool.handler(tool.inputSchema.parse(input) as never, key);

describe('aiTools', () => {
  const ai = {
    status: jest.fn().mockResolvedValue({ configured: true }),
    summarizeChat: jest.fn().mockResolvedValue({ summary: 'ok' }),
    draftReply: jest.fn().mockResolvedValue({ text: 'oi' }),
  };
  const automation = { findOne: jest.fn() };
  const tools = aiTools(ai as unknown as AiAssistService, automation as unknown as AutomationRulesService);
  const tool = (name: string): AnyToolDescriptor => {
    const found = tools.find(t => t.name === name);
    if (!found) throw new Error(`tool not registered: ${name}`);
    return found;
  };

  beforeEach(() => jest.clearAllMocks());

  it('declares every AI tool as a non-idempotent OPERATOR read', () => {
    expect(tools.map(t => t.name)).toEqual(['AiStatus', 'AiSummarizeChat', 'AiDraftReply']);
    for (const t of tools) {
      expect(t.tier).toBe('read');
      expect(t.requiredRole).toBe(ApiKeyRole.OPERATOR);
    }
    for (const name of ['AiSummarizeChat', 'AiDraftReply']) {
      expect(tool(name)).toMatchObject({
        sessionScoped: true,
        chatScope: ['chatId'],
        returnsUntrustedContent: true,
        idempotent: false,
      });
    }
    expect(tool('AiStatus').sessionScoped).toBeFalsy();
    expect(tool('AiStatus').chatScope).toBeUndefined();
  });

  it('caps the number of messages a summary reads', () => {
    const schema = tool('AiSummarizeChat').inputSchema;
    expect(schema.safeParse({ sessionId: 's1', chatId: 'c@c.us', messages: 200 }).success).toBe(true);
    expect(schema.safeParse({ sessionId: 's1', chatId: 'c@c.us', messages: 201 }).success).toBe(false);
  });

  it('passes the rule aiPrompt to the draft', async () => {
    automation.findOne.mockResolvedValue({ aiPrompt: 'Você atende a padaria.' });
    await run(tool('AiDraftReply'), { sessionId: 's1', chatId: 'c@c.us', ruleId: 'r1', instructions: 'Breve.' });
    expect(automation.findOne).toHaveBeenCalledWith('s1', 'r1');
    expect(ai.draftReply).toHaveBeenCalledWith({
      sessionId: 's1',
      chatId: 'c@c.us',
      ruleId: 'r1',
      ruleInstructions: 'Você atende a padaria.',
      instructions: 'Breve.',
    });
  });

  it('refuses a rule without AI instructions with AI_RULE_WITHOUT_PROMPT', async () => {
    automation.findOne.mockResolvedValue({ aiPrompt: null });
    const error = await run(tool('AiDraftReply'), { sessionId: 's1', chatId: 'c@c.us', ruleId: 'r1' }).catch(
      (e: unknown) => e,
    );
    expect((error as HttpException).getStatus()).toBe(400);
    expect(((error as HttpException).getResponse() as { code: string }).code).toBe('AI_RULE_WITHOUT_PROMPT');
    expect(ai.draftReply).not.toHaveBeenCalled();
  });

  it('answers 503 when the deployment has no AI service', async () => {
    const [status] = aiTools(undefined, automation as unknown as AutomationRulesService);
    const error = await run(status, {}).catch((e: unknown) => e);
    expect((error as HttpException).getStatus()).toBe(503);
  });
});
