export { captureFunnelParams, captureMetaReferral, captureOrganic } from './capture';
export type { CaptureContext } from './capture';
export { bindFunnelRef, captureFunnelClick, extractFunnelRefToken, funnelRefLine, parseFunnelParams } from './funnel-capture';
export type { FunnelCaptureResult, FunnelParams } from './funnel-capture';
export { AttributionStore, PENDING_CLICK_TTL_MS } from './store';
export type {
  AttributionOrigin, AttributionPlatform, AttributionTouch, AttributionTouchInput,
  FunnelEntrySurface, PendingClickCounts, PendingClickInput,
} from './types';
export { campaignRevenue } from './rollup';
export { CONVERSION_EVENTS, DEFAULT_STAGE_EVENTS, planConversion } from './conversions';
export type { ConversionInput, ConversionPlan, ConversionSkipReason, PlannedConversion } from './conversions';
export { syncConversions } from './conversion-sync';
export type { ConversionSyncResult, SyncableDeal } from './conversion-sync';
export { META_SENDER_ENV, metaSenderFromEnv } from './sender-config';
export type { MetaSenderEnv } from './sender-config';
export { buildMetaEventPayload, classifyMetaResponse, createMetaConversionsSender } from './meta-capi';
export type { MetaConversionsConfig, MetaEventPayload } from './meta-capi';
export { CONVERSION_RETRY_LADDER_MS, MAX_CONVERSION_ATTEMPTS, flushConversions, nextConversionRetryAt } from './outbox';
export type { ConversionSender, FlushResult } from './outbox';
export type { AttributedDeal, CampaignRevenueReport, CampaignRevenueRow } from './rollup';
