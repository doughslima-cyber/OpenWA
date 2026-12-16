import { HttpException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Message, MessageDirection } from '../message/entities/message.entity';
import { AiReplyService } from './ai-reply.service';
import { AiAssistService, aiFailure } from './ai-assist.service';
import { LlmGatewayError, LlmMessage } from './llm-gateway.client';
import type { LlmService } from './llm.service';
import type { LlmStatusDto } from './dto/llm.dto';

const codeOf = (error: unknown) => ((error as HttpException).getResponse() as { code?: string }).code;
const statusOf = (error: unknown) => (error as HttpException).getStatus();

describe('AiAssistService', () => {
  let ds: DataSource;
  let generate: jest.Mock<Promise<string>, [LlmMessage[]]>;
  let configured: boolean;
  let aiReplies: AiReplyService;
  let service: AiAssistService;

  const llm = {
    isConfigured: () => configured,
    generate: (messages: LlmMessage[]) => generate(messages),
    status: (): Promise<LlmStatusDto> =>
      Promise.resolve({
        configured: true,
        reachable: true,
        connected: true,
        account: { email: 'conta@example.com', plan: 'plus' },
        model: 'gpt-5',
        effort: 'medium',
        lastUse: null,
        lastError: null,
        retryAt: null,
      }),
  } as unknown as LlmService;

  let seq = 0;
  const store = async (direction: MessageDirection, body: string, over: Partial<Message> = {}) => {
    seq += 1;
    const repo = ds.getRepository(Message);
    await repo.save(
      repo.create({
        sessionId: 's1',
        chatId: '5511999@c.us',
        from: 'a',
        to: 'b',
        body,
        type: 'text',
        direction,
        timestamp: 1_700_000_000 + seq,
        waMessageId: `wamid.${seq}`,
        ...over,
      }),
    );
  };

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [Message], synchronize: true });
    await ds.initialize();
    configured = true;
    generate = jest.fn<Promise<string>, [LlmMessage[]]>().mockResolvedValue('Resumo da conversa');
    aiReplies = new AiReplyService(llm, ds.getRepository(Message));
    service = new AiAssistService(llm, aiReplies, ds.getRepository(Message));
  });

  afterEach(async () => {
    await ds.destroy();
  });

  describe('status', () => {
    it('leaves the ChatGPT account out', async () => {
      const status = await service.status();
      expect(status).not.toHaveProperty('account');
      expect(status).toMatchObject({ configured: true, connected: true, model: 'gpt-5' });
    });
  });

  describe('summarizeChat', () => {
    it('sends the chat oldest first as Customer/Business lines and returns the summary', async () => {
      await store(MessageDirection.INCOMING, 'Quero pagar a parcela');
      await store(MessageDirection.OUTGOING, 'Claro, segue o boleto');
      await store(MessageDirection.INCOMING, '', { type: 'image' });
      await store(MessageDirection.INCOMING, 'outro chat', { chatId: '5511000@c.us' });

      const result = await service.summarizeChat({ sessionId: 's1', chatId: '5511999@c.us', focus: 'promessas' });

      expect(result).toMatchObject({ chatId: '5511999@c.us', messages: 3, summary: 'Resumo da conversa' });
      const [system, user] = generate.mock.calls[0][0];
      expect(system.role).toBe('system');
      expect(system.content).toContain('Operator focus:\npromessas');
      expect(user.role).toBe('user');
      const lines = user.content.split('\n').filter(line => line.startsWith('['));
      expect(lines.map(line => line.replace(/^\[[^\]]*\] /, ''))).toEqual([
        'Customer: Quero pagar a parcela',
        'Business: Claro, segue o boleto',
        'Customer: [image]',
      ]);
      expect(user.content).not.toContain('outro chat');
    });

    it('dates lines by the WhatsApp send time, not when a late message was stored', async () => {
      // 2023-11-14 22:00 and 22:05 UTC, both stored now (createdAt) as after a reconnect.
      await store(MessageDirection.INCOMING, 'Pago amanhã', { timestamp: 1_700_000_000 - 800 });
      await store(MessageDirection.OUTGOING, 'Combinado', { timestamp: 1_700_000_000 - 500 });

      const result = await service.summarizeChat({ sessionId: 's1', chatId: '5511999@c.us' });

      expect(result.firstMessageAt.toISOString()).toBe('2023-11-14T22:00:00.000Z');
      expect(result.lastMessageAt.toISOString()).toBe('2023-11-14T22:05:00.000Z');
      const user = generate.mock.calls[0][0][1].content;
      expect(user).toContain('[2023-11-14 22:00 UTC] Customer: Pago amanhã');
      expect(user).toContain('[2023-11-14 22:05 UTC] Business: Combinado');
    });

    it('reads only the latest `messages` messages', async () => {
      for (let i = 1; i <= 5; i += 1) await store(MessageDirection.INCOMING, `msg ${i}`);
      const result = await service.summarizeChat({ sessionId: 's1', chatId: '5511999@c.us', messages: 2 });
      expect(result.messages).toBe(2);
      const content = generate.mock.calls[0][0][1].content;
      expect(content).toContain('msg 4');
      expect(content).toContain('msg 5');
      expect(content).not.toContain('msg 3');
    });

    it('answers 404 AI_CHAT_EMPTY without calling the AI when the chat has nothing stored', async () => {
      const error = await service.summarizeChat({ sessionId: 's1', chatId: 'nada@c.us' }).catch((e: unknown) => e);
      expect(statusOf(error)).toBe(404);
      expect(codeOf(error)).toBe('AI_CHAT_EMPTY');
      expect(generate).not.toHaveBeenCalled();
    });

    it('answers 503 LLM_NOT_CONFIGURED when the gateway is not configured', async () => {
      configured = false;
      await store(MessageDirection.INCOMING, 'oi');
      const error = await service.summarizeChat({ sessionId: 's1', chatId: '5511999@c.us' }).catch((e: unknown) => e);
      expect(statusOf(error)).toBe(503);
      expect(codeOf(error)).toBe('LLM_NOT_CONFIGURED');
      expect(generate).not.toHaveBeenCalled();
    });
  });

  describe('draftReply', () => {
    it('uses the rule instructions plus the extra ones and returns the cleaned text without sending', async () => {
      await store(MessageDirection.INCOMING, 'Vocês abrem sábado?');
      generate.mockResolvedValue('"Abrimos sim, das 8h às 12h!"');

      const draft = await service.draftReply({
        sessionId: 's1',
        chatId: '5511999@c.us',
        ruleId: 'r1',
        ruleInstructions: 'Você atende a padaria.',
        instructions: 'Seja breve.',
      });

      expect(draft).toEqual({ chatId: '5511999@c.us', text: 'Abrimos sim, das 8h às 12h!', ruleId: 'r1' });
      const [system, ...turns] = generate.mock.calls[0][0];
      expect(system.content).toContain(
        'Você atende a padaria.\n\nAdditional instructions for this reply:\nSeja breve.',
      );
      expect(turns).toEqual([{ role: 'user', content: 'Vocês abrem sábado?' }]);
    });

    it('falls back to default instructions when none are given', async () => {
      await store(MessageDirection.INCOMING, 'Oi');
      const draft = await service.draftReply({ sessionId: 's1', chatId: '5511999@c.us' });
      expect(draft.ruleId).toBeNull();
      expect(generate.mock.calls[0][0][0].content).toContain("Answer the customer's latest message");
    });

    it('answers 404 AI_CHAT_EMPTY for a chat with no stored message', async () => {
      const error = await service.draftReply({ sessionId: 's1', chatId: 'nada@c.us' }).catch((e: unknown) => e);
      expect(codeOf(error)).toBe('AI_CHAT_EMPTY');
      expect(generate).not.toHaveBeenCalled();
    });

    it('maps a gateway failure to an error with a code instead of a fallback text', async () => {
      await store(MessageDirection.INCOMING, 'Oi');
      generate.mockRejectedValue(new LlmGatewayError(503, 'not_connected', 'The ChatGPT account is not connected'));
      const error = await service.draftReply({ sessionId: 's1', chatId: '5511999@c.us' }).catch((e: unknown) => e);
      expect(statusOf(error)).toBe(503);
      expect(codeOf(error)).toBe('LLM_NOT_CONNECTED');
    });

    it('runs inside the autoreply concurrency slots', async () => {
      await store(MessageDirection.INCOMING, 'Oi');
      const slot = jest.spyOn(aiReplies, 'withSlot');
      await service.draftReply({ sessionId: 's1', chatId: '5511999@c.us' });
      expect(slot).toHaveBeenCalledTimes(1);
    });
  });

  describe('aiFailure', () => {
    it.each([
      [new LlmGatewayError(503, 'not_configured', 'x'), 503, 'LLM_NOT_CONFIGURED'],
      [new LlmGatewayError(503, 'usage_limit', 'x'), 503, 'LLM_NOT_CONNECTED'],
      [new LlmGatewayError(504, 'task_timeout', 'x'), 504, 'LLM_TIMEOUT'],
      [new LlmGatewayError(502, 'task_failed', 'x'), 502, 'LLM_GATEWAY_UNAVAILABLE'],
      [new Error('boom'), 502, 'LLM_GATEWAY_UNAVAILABLE'],
    ])('maps %p to %i %s', (error, status, code) => {
      const mapped = aiFailure(error);
      expect(mapped.getStatus()).toBe(status);
      expect(codeOf(mapped)).toBe(code);
    });
  });
});
