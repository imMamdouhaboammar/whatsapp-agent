export * from './types';
export { analyzeSalesSignals, extractRequestedDiscountPct } from './signal-detector';
export { SalesCatalogStore } from './catalog-store';
export { SalesPipelineStore, defaultPlaybookConfig } from './pipeline-store';
export { registerSalesTools } from './sales-tools';
export { SalesAgent, type SalesTurnResult } from './sales-agent';
export { registerSalesRoutes } from './sales-routes';
