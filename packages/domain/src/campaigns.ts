export class CampaignError extends Error {
  constructor(
    readonly code:
      | 'CAMPAIGN_INVALID'
      | 'CAMPAIGN_NOT_FOUND'
      | 'CAMPAIGN_ACCESS_DENIED'
      | 'CAMPAIGN_VERSION_CONFLICT'
      | 'CAMPAIGN_SOURCE_CHANGED'
      | 'CAMPAIGN_STATE_CONFLICT'
      | 'CAMPAIGN_AUDIENCE_LIMIT'
      | 'CAMPAIGN_UNAVAILABLE',
  ) {
    super(code);
    this.name = 'CampaignError';
  }
}

/** Internal preparation only. This port must never perform a communication delivery. */
export interface CampaignPreparationProcessor {
  processDue(now?: Date, limit?: number): Promise<{ claimed: number; prepared: number }>;
}
