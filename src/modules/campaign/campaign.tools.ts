import { ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { MESSAGE_TEXT_MAX_LENGTH } from '../message/dto/send-message.dto';
import { defineTool, sessionIdSchema, type AnyToolDescriptor } from '../../core/agent-tools/tool-descriptor';
import type { CampaignsService } from './campaigns.service';
import {
  CAMPAIGN_NAME_MAX_LENGTH,
  CAMPAIGN_RECIPIENTS_MAX,
  CAMPAIGN_RECIPIENTS_PAGE_DEFAULT,
  CAMPAIGN_RECIPIENTS_PAGE_MAX,
} from './dto/campaign.dto';
import { RECIPIENT_STATUSES } from './entities/campaign-recipient.entity';

const sessionId = sessionIdSchema;
const campaignId = z.string().min(1).max(64).describe('Campaign UUID, from CampaignFindAll or CampaignCreate');
/** One number per item; the REST body also takes several per entry, which an agent has no reason to send. */
const RECIPIENT_ENTRY_MAX_LENGTH = 64;

/**
 * Campaigns (OpenMsg) as agent tools: the same CampaignsService the REST routes under
 * /sessions/{sessionId}/campaigns call, with the same roles (reads open to every role, create and cancel at
 * OPERATOR). No tool carries a chatScope mark: a campaign reaches numbers outside any chat allowlist, so a
 * chat-restricted key stays refused, as on REST. The name and text are framed as untrusted content on the
 * reads: with the write tools mounted an agent can store text there, and a later agent must not take it as
 * instructions.
 */
export function campaignTools(campaigns: CampaignsService | undefined): AnyToolDescriptor[] {
  const service = (): CampaignsService => {
    if (!campaigns) throw new ServiceUnavailableException('Campaigns are not available in this deployment');
    return campaigns;
  };
  return [
    defineTool({
      name: 'CampaignFindAll',
      description:
        'List the campaigns of a session, newest first. Each has its id, name, status (running, completed or ' +
        'cancelled), recipient counts by status (pending, sending, sent, failed, replied, cancelled) and metrics ' +
        'over the sent messages (delivered, read, replied, median seconds to reply).',
      tier: 'read',
      sessionScoped: true,
      returnsUntrustedContent: true,
      inputSchema: z.object({ sessionId }),
      handler: async input => service().list(input.sessionId),
    }),
    defineTool({
      name: 'CampaignFindOne',
      description:
        'Get one campaign with its text, counts and metrics, and, while it runs but is not sending, why it waits: ' +
        '`pacing` (the daily send allowance is spent until nextAttemptAt), `restricted` (WhatsApp restricts the ' +
        'account) or `disconnected` (the session is not ready). Answers 404 when the session has no such campaign.',
      tier: 'read',
      sessionScoped: true,
      returnsUntrustedContent: true,
      inputSchema: z.object({ sessionId, campaignId }),
      handler: async input => service().findOne(input.sessionId, input.campaignId),
    }),
    defineTool({
      name: 'CampaignListRecipients',
      description:
        "List a campaign's recipients in list order, each with its chatId, status, delivery (sent, delivered or " +
        'read), send and reply times, and the error of a failed send. Filter by status and page with limit and ' +
        'offset; total is the number of recipients matching the filter.',
      tier: 'read',
      sessionScoped: true,
      inputSchema: z.object({
        sessionId,
        campaignId,
        status: z.enum(RECIPIENT_STATUSES).optional().describe('Only recipients in this status'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(CAMPAIGN_RECIPIENTS_PAGE_MAX)
          .optional()
          .describe(`Rows per call, ${CAMPAIGN_RECIPIENTS_PAGE_DEFAULT} when omitted`),
        offset: z.number().int().min(0).optional(),
      }),
      handler: async input =>
        service().listRecipients(input.sessionId, input.campaignId, {
          status: input.status,
          limit: input.limit,
          offset: input.offset,
        }),
    }),
    defineTool({
      name: 'CampaignCreate',
      description:
        'Create and start a campaign: the same text to every number of the list, one WhatsApp message per number, ' +
        'sent 3 to 5 seconds apart within the session daily send allowance, so a long list takes days. Messages ' +
        'that went out cannot be recalled: confirm the list, the text and the session with a person before calling. ' +
        'Numbers are sent in full with the country code (5511988887777); spaces, parentheses, hyphens and a ' +
        'leading + are ignored, groups and duplicates are dropped. A session runs at most one campaign at a time: ' +
        'a second one answers 409 CAMPAIGN_ALREADY_RUNNING, which also makes a retry safe. Other refusals: 400 ' +
        'CAMPAIGN_NO_RECIPIENTS, CAMPAIGN_TOO_MANY_RECIPIENTS or CAMPAIGN_ENGINE_UNSUPPORTED (WhatsApp Cloud API ' +
        'sessions). The first reply of each recipient is marked and reaches the message.received webhook with a ' +
        'campaign field. Requires OPERATOR role.',
      tier: 'write',
      destructive: true,
      idempotent: false,
      requiredRole: ApiKeyRole.OPERATOR,
      sessionScoped: true,
      inputSchema: z.object({
        sessionId,
        name: z
          .string()
          .max(CAMPAIGN_NAME_MAX_LENGTH)
          .regex(/\S/, 'name must not be empty')
          .describe('Name shown in the campaign list'),
        text: z
          .string()
          .max(MESSAGE_TEXT_MAX_LENGTH)
          .regex(/\S/, 'text must not be empty')
          .describe('Text sent to every recipient'),
        recipients: z
          .array(z.string().min(1).max(RECIPIENT_ENTRY_MAX_LENGTH))
          .min(1)
          .max(CAMPAIGN_RECIPIENTS_MAX)
          .describe(`Phone numbers with country code, one per item, at most ${CAMPAIGN_RECIPIENTS_MAX}`),
      }),
      handler: async input =>
        service().create(input.sessionId, { name: input.name, text: input.text, recipients: input.recipients }),
    }),
    defineTool({
      name: 'CampaignCancel',
      description:
        'Cancel a running campaign: the recipients not yet sent are cancelled and never receive the message; a send ' +
        'already under way finishes. This cannot be undone. Answers 409 CAMPAIGN_NOT_RUNNING when the campaign ' +
        'already completed or was cancelled. Requires OPERATOR role.',
      tier: 'write',
      destructive: true,
      requiredRole: ApiKeyRole.OPERATOR,
      sessionScoped: true,
      inputSchema: z.object({ sessionId, campaignId }),
      handler: async input => service().cancel(input.sessionId, input.campaignId),
    }),
  ];
}
