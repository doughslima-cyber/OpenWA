import { ApiKeyRole } from '../auth/entities/api-key.entity';
import type { ApiKey } from '../auth/entities/api-key.entity';
import type { AnyToolDescriptor } from '../../core/agent-tools/tool-descriptor';
import type { CampaignsService } from './campaigns.service';
import { campaignTools } from './campaign.tools';
import { CAMPAIGN_RECIPIENTS_MAX, CAMPAIGN_RECIPIENTS_PAGE_MAX } from './dto/campaign.dto';

const key = { id: 'k1' } as ApiKey;
const run = (tool: AnyToolDescriptor, input: unknown) => tool.handler(tool.inputSchema.parse(input) as never, key);

describe('campaignTools', () => {
  const campaigns = {
    list: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue({ id: 'c1' }),
    listRecipients: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    create: jest.fn().mockResolvedValue({ id: 'c1', name: 'n', status: 'running', total: 1 }),
    cancel: jest.fn().mockResolvedValue({ id: 'c1', status: 'cancelled' }),
  };
  const tools = campaignTools(campaigns as unknown as CampaignsService);
  const tool = (name: string): AnyToolDescriptor => {
    const found = tools.find(t => t.name === name);
    if (!found) throw new Error(`tool not registered: ${name}`);
    return found;
  };

  beforeEach(() => jest.clearAllMocks());

  it('mirrors the REST roles: reads for any role, create and cancel at OPERATOR as destructive writes', () => {
    for (const name of ['CampaignFindAll', 'CampaignFindOne', 'CampaignListRecipients']) {
      expect(tool(name).tier).toBe('read');
      expect(tool(name).requiredRole).toBeUndefined();
    }
    for (const name of ['CampaignCreate', 'CampaignCancel']) {
      expect(tool(name)).toMatchObject({ tier: 'write', destructive: true, requiredRole: ApiKeyRole.OPERATOR });
    }
    expect(tool('CampaignCreate').idempotent).toBe(false);
  });

  it('keeps chat-restricted keys out (no chatScope mark) and scopes every tool to its session', () => {
    for (const t of tools) {
      expect(t.chatScope).toBeUndefined();
      expect(t.sessionScoped).toBe(true);
    }
  });

  it('frames the reads that carry the campaign name and text', () => {
    expect(tool('CampaignFindAll').returnsUntrustedContent).toBe(true);
    expect(tool('CampaignFindOne').returnsUntrustedContent).toBe(true);
  });

  it('bounds the recipient list and the page size', () => {
    const create = tool('CampaignCreate').inputSchema;
    const base = { sessionId: 's1', name: 'Outubro', text: 'Olá!' };
    expect(create.safeParse({ ...base, recipients: [] }).success).toBe(false);
    expect(create.safeParse({ ...base, recipients: ['5511988887777'] }).success).toBe(true);
    expect(
      create.safeParse({ ...base, recipients: Array.from({ length: CAMPAIGN_RECIPIENTS_MAX + 1 }, () => '5511') })
        .success,
    ).toBe(false);
    expect(create.safeParse({ ...base, name: '   ', recipients: ['5511988887777'] }).success).toBe(false);

    const list = tool('CampaignListRecipients').inputSchema;
    expect(list.safeParse({ sessionId: 's1', campaignId: 'c1', limit: CAMPAIGN_RECIPIENTS_PAGE_MAX + 1 }).success).toBe(
      false,
    );
    expect(list.safeParse({ sessionId: 's1', campaignId: 'c1', status: 'bogus' }).success).toBe(false);
  });

  it('calls the campaign service with the session and arguments', async () => {
    await run(tool('CampaignCreate'), {
      sessionId: 's1',
      name: 'Outubro',
      text: 'Olá!',
      recipients: ['5511988887777'],
    });
    expect(campaigns.create).toHaveBeenCalledWith('s1', {
      name: 'Outubro',
      text: 'Olá!',
      recipients: ['5511988887777'],
    });

    await run(tool('CampaignListRecipients'), { sessionId: 's1', campaignId: 'c1', status: 'failed', limit: 10 });
    expect(campaigns.listRecipients).toHaveBeenCalledWith('s1', 'c1', {
      status: 'failed',
      limit: 10,
      offset: undefined,
    });

    await run(tool('CampaignCancel'), { sessionId: 's1', campaignId: 'c1' });
    expect(campaigns.cancel).toHaveBeenCalledWith('s1', 'c1');
  });
});
