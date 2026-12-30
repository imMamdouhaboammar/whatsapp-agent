import { cleanStr, clampLimit, normalizeOriginUrl, type ConnectorRuntime } from './runtime';

export function buildShopifyRuntime(cfg: Record<string, string>): ConnectorRuntime {
  const domainRaw = cleanStr(cfg.storeDomain);
  const accessToken = cleanStr(cfg.accessToken);
  if (!domainRaw || !accessToken) {
    throw new Error('Shopify connector requires storeDomain and accessToken');
  }
  const origin = normalizeOriginUrl(domainRaw, 'Shopify storeDomain');
  return {
    presetId: 'shopify',
    baseUrl: `${origin}/admin/api/2025-01`,
    headers: { 'X-Shopify-Access-Token': accessToken, Accept: 'application/json' },
    pingPath: '/shop.json',
    tools: [
      {
        name: 'search_products',
        description: 'Search products in the Shopify store by title.',
        inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } } },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'get_product',
        description: 'Get details for a Shopify product by ID.',
        inputSchema: { type: 'object', properties: { productId: { type: 'string' } }, required: ['productId'] },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'check_inventory',
        description: 'Check Shopify inventory levels for an inventory item ID.',
        inputSchema: { type: 'object', properties: { inventoryItemId: { type: 'string' } }, required: ['inventoryItemId'] },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'list_orders',
        description: 'List recent orders from the Shopify store.',
        inputSchema: { type: 'object', properties: { status: { type: 'string' }, limit: { type: 'number' } } },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'get_order',
        description: 'Get a single Shopify order by order ID.',
        inputSchema: { type: 'object', properties: { orderId: { type: 'string' } }, required: ['orderId'] },
        annotations: { readOnlyHint: true },
      },
    ],
    execute: (tool, args, httpGet) => {
      switch (tool) {
        case 'search_products':
          return httpGet('/products.json', { title: cleanStr(args.query) || undefined, limit: clampLimit(args.limit) });
        case 'get_product':
          return httpGet(`/products/${encodeURIComponent(cleanStr(args.productId))}.json`);
        case 'check_inventory':
          return httpGet('/inventory_levels.json', { inventory_item_ids: cleanStr(args.inventoryItemId) });
        case 'list_orders':
          return httpGet('/orders.json', { status: cleanStr(args.status) || 'any', limit: clampLimit(args.limit) });
        case 'get_order':
          return httpGet(`/orders/${encodeURIComponent(cleanStr(args.orderId))}.json`);
        default:
          throw new Error(`Unknown Shopify tool '${tool}'`);
      }
    },
  };
}
