// OpenMsg: the hook from automation rules into AI replies. A rule with aiPrompt hands the reply to
// AiReplyService with replyText as the fallback; a rule without it keeps sending replyText as before.
import { DataSource } from 'typeorm';
import type { ModuleRef } from '@nestjs/core';
import { AutomationRulesService } from '../automation/automation-rules.service';
import { AutomationRule } from '../automation/entities/automation-rule.entity';
import { Session, SessionStatus } from '../session/entities/session.entity';
import type { AiReplyRequest, AiReplyService } from './ai-reply.service';

describe('automation rules with AI instructions', () => {
  let ds: DataSource;
  let service: AutomationRulesService;
  let sends: string[];
  let aiRequests: AiReplyRequest[];

  const moduleRef = {
    get: () => ({
      sendText: (_sessionId: string, dto: { text: string }) => {
        sends.push(dto.text);
        return Promise.resolve({});
      },
    }),
  } as unknown as ModuleRef;

  const aiReplies = {
    reply: async (request: AiReplyRequest, send: (text: string) => Promise<void>) => {
      aiRequests.push(request);
      await send('resposta gerada');
    },
  } as unknown as AiReplyService;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Session, AutomationRule],
      synchronize: true,
    });
    await ds.initialize();
    const sessions = ds.getRepository(Session);
    await sessions.save(sessions.create({ id: 'sessA', name: 'sessA', status: SessionStatus.READY, config: {} }));
    sends = [];
    aiRequests = [];
    service = new AutomationRulesService(
      ds.getRepository(AutomationRule),
      ds.getRepository(Session),
      moduleRef,
      undefined,
      undefined,
      undefined,
      aiReplies,
    );
  });

  afterEach(async () => {
    await ds.destroy();
  });

  const inbound = { id: 'wamid.9', chatId: '5511999@c.us', body: 'Que horas abre?', type: 'text', fromMe: false };

  it('generates the reply from the instructions, with replyText as the fallback', async () => {
    const rule = await service.create('sessA', {
      name: 'atendimento',
      replyText: 'Já te respondemos!',
      aiPrompt: 'Você atende a padaria.',
    });
    expect(rule.aiPrompt).toBe('Você atende a padaria.');

    await service.evaluateInbound('sessA', inbound);

    expect(sends).toEqual(['resposta gerada']);
    expect(aiRequests).toEqual([
      {
        sessionId: 'sessA',
        chatId: '5511999@c.us',
        ruleId: rule.id,
        instructions: 'Você atende a padaria.',
        fallbackText: 'Já te respondemos!',
        incoming: { id: 'wamid.9', body: 'Que horas abre?', type: 'text' },
      },
    ]);
  });

  it('a rule without instructions, or with blank ones, keeps its fixed reply', async () => {
    const rule = await service.create('sessA', { name: 'fixa', replyText: 'Olá!', aiPrompt: '   ' });
    expect(rule.aiPrompt).toBeNull();

    await service.evaluateInbound('sessA', inbound);

    expect(sends).toEqual(['Olá!']);
    expect(aiRequests).toEqual([]);
  });

  it('update turns the AI on and off', async () => {
    const rule = await service.create('sessA', { name: 'r', replyText: 'Olá!' });
    expect((await service.update('sessA', rule.id, { aiPrompt: 'Seja breve.' })).aiPrompt).toBe('Seja breve.');
    expect((await service.update('sessA', rule.id, { name: 'renomeada' })).aiPrompt).toBe('Seja breve.');
    expect((await service.update('sessA', rule.id, { aiPrompt: null })).aiPrompt).toBeNull();
  });

  it('the cooldown still holds the second message back', async () => {
    await service.create('sessA', { name: 'r', replyText: 'x', aiPrompt: 'Seja breve.', cooldownSeconds: 60 });
    await service.evaluateInbound('sessA', inbound);
    await service.evaluateInbound('sessA', { ...inbound, id: 'wamid.10' });
    expect(aiRequests).toHaveLength(1);
  });
});
