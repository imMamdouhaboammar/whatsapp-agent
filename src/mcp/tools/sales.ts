import {
  isSalesDialect,
  isSalesPersonaStyle,
  type CatalogItem,
  type SalesPlaybookConfig,
} from '../../sales/types';
import {
  type McpToolDefinition,
  optionalBoolean,
  optionalNumber,
  optionalString,
  requireService,
  requiredString,
  resolveBrandId,
} from '../tool-registry';

export const salesTools: McpToolDefinition[] = [
  {
    name: 'whatsapp_get_sales_config',
    description: 'Get Sales Agent playbook configuration (enabled, personaStyle, dialect, maxDiscountPct, autoFollowUpHours, followUpTemplate, valueProposition, guaranteeStatement).',
    readOnly: true,
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: { brandId: { type: 'string', description: 'Brand ID (default: default)' } },
    },
    handler: async (args, ctx) => {
      const caps = requireService(ctx.capabilities, 'Capabilities engine');
      const brandId = resolveBrandId(args.brandId);
      return { config: caps.salesPipeline.getConfig(brandId) };
    },
  },
  {
    name: 'whatsapp_update_sales_config',
    description: 'Update Sales Agent playbook configuration for a brand.',
    readOnly: false,
    annotations: { readOnlyHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        brandId: { type: 'string', description: 'Brand ID (default: default)' },
        enabled: { type: 'boolean' },
        personaStyle: { type: 'string' },
        dialect: { type: 'string' },
        maxDiscountPct: { type: 'number' },
        requireApprovalAboveCents: { type: 'number' },
        autoFollowUpHours: { type: 'number' },
        followUpTemplate: {
          type: 'string',
          description: 'Approved Meta template name used for sales follow-ups (lowercase letters, digits, underscores); empty clears it. Without it no follow-up is scheduled.',
        },
        valueProposition: { type: 'string' },
        guaranteeStatement: { type: 'string' },
      },
    },
    handler: async (args, ctx) => {
      const caps = requireService(ctx.capabilities, 'Capabilities engine');
      const brandId = resolveBrandId(args.brandId);
      const patch: Partial<Omit<SalesPlaybookConfig, 'brandId' | 'updatedAt'>> = {};
      const enabled = optionalBoolean(args.enabled, 'enabled');
      if (enabled !== undefined) patch.enabled = enabled;
      const personaStyle = optionalString(args.personaStyle, 'personaStyle');
      if (personaStyle !== undefined) {
        if (!isSalesPersonaStyle(personaStyle)) throw new Error(`Invalid personaStyle: ${personaStyle}`);
        patch.personaStyle = personaStyle;
      }
      const dialect = optionalString(args.dialect, 'dialect');
      if (dialect !== undefined) {
        if (!isSalesDialect(dialect)) throw new Error(`Invalid dialect: ${dialect}`);
        patch.dialect = dialect;
      }
      const maxDiscountPct = optionalNumber(args.maxDiscountPct, 'maxDiscountPct');
      if (maxDiscountPct !== undefined) patch.maxDiscountPct = maxDiscountPct;
      const requireApprovalAboveCents = optionalNumber(args.requireApprovalAboveCents, 'requireApprovalAboveCents');
      if (requireApprovalAboveCents !== undefined) patch.requireApprovalAboveCents = requireApprovalAboveCents;
      const autoFollowUpHours = optionalNumber(args.autoFollowUpHours, 'autoFollowUpHours');
      if (autoFollowUpHours !== undefined) patch.autoFollowUpHours = autoFollowUpHours;
      const followUpTemplate = optionalString(args.followUpTemplate, 'followUpTemplate');
      if (followUpTemplate !== undefined) patch.followUpTemplate = followUpTemplate;
      const valueProposition = optionalString(args.valueProposition, 'valueProposition')?.trim();
      if (valueProposition !== undefined) patch.valueProposition = valueProposition.slice(0, 500);
      const guaranteeStatement = optionalString(args.guaranteeStatement, 'guaranteeStatement')?.trim();
      if (guaranteeStatement !== undefined) patch.guaranteeStatement = guaranteeStatement.slice(0, 500);
      return { config: caps.salesPipeline.saveConfig(brandId, patch) };
    },
  },
  {
    name: 'whatsapp_list_sales_catalog',
    description: 'List or search products in the brand sales catalog.',
    readOnly: true,
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        brandId: { type: 'string' },
        query: { type: 'string', description: 'Optional search query' },
      },
    },
    handler: async (args, ctx) => {
      const caps = requireService(ctx.capabilities, 'Capabilities engine');
      const brandId = resolveBrandId(args.brandId);
      const q = optionalString(args.query, 'query')?.trim();
      const items = q ? caps.salesCatalog.searchItems(brandId, q, 50) : caps.salesCatalog.listItems(brandId, 100);
      return { items };
    },
  },
  {
    name: 'whatsapp_upsert_sales_product',
    description: 'Create or update a product in the brand sales catalog.',
    readOnly: false,
    annotations: { readOnlyHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        brandId: { type: 'string' },
        sku: { type: 'string', description: 'Unique product SKU (1-64 chars)' },
        name: { type: 'string', description: 'Product name (1-160 chars)' },
        category: { type: 'string', description: 'Category (default: general)' },
        priceCents: { type: 'number', description: 'Price in cents (>= 0 integer)' },
        currency: { type: 'string', description: 'Currency code (default: EGP)' },
        stockCount: { type: 'number', description: 'Available stock (>= 0 integer)' },
        description: { type: 'string', description: 'Optional description' },
      },
      required: ['sku', 'name', 'priceCents', 'stockCount'],
    },
    handler: async (args, ctx) => {
      const caps = requireService(ctx.capabilities, 'Capabilities engine');
      const brandId = resolveBrandId(args.brandId);
      const sku = requiredString(args.sku, 'sku').trim();
      const name = requiredString(args.name, 'name').trim();
      const priceCents = optionalNumber(args.priceCents, 'priceCents');
      const stockCount = optionalNumber(args.stockCount, 'stockCount');
      if (!sku || sku.length > 64 || !name || name.length > 160 ||
        priceCents === undefined || !Number.isSafeInteger(priceCents) || priceCents < 0 ||
        stockCount === undefined || !Number.isSafeInteger(stockCount) || stockCount < 0) {
        throw new Error('Invalid catalog item fields');
      }
      const item: CatalogItem = {
        sku,
        name,
        category: optionalString(args.category, 'category')?.trim().slice(0, 80) || 'general',
        priceCents,
        currency: optionalString(args.currency, 'currency')?.trim().slice(0, 8) || 'EGP',
        stockCount,
        benefits: [],
      };
      return { item: caps.salesCatalog.upsertItem(brandId, item) };
    },
  },
  {
    name: 'whatsapp_delete_sales_product',
    description: 'Delete a product from the brand sales catalog by SKU.',
    readOnly: false,
    annotations: { readOnlyHint: false, destructiveHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        brandId: { type: 'string' },
        sku: { type: 'string', description: 'SKU to delete' },
      },
      required: ['sku'],
    },
    handler: async (args, ctx) => {
      const caps = requireService(ctx.capabilities, 'Capabilities engine');
      const brandId = resolveBrandId(args.brandId);
      const sku = requiredString(args.sku, 'sku').trim();
      const deleted = caps.salesCatalog.deleteItem(brandId, sku);
      return { deleted, sku };
    },
  },
  {
    name: 'whatsapp_get_sales_pipeline',
    description: 'Get active sales deals and pipeline metrics for a brand.',
    readOnly: true,
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: { brandId: { type: 'string' } },
    },
    handler: async (args, ctx) => {
      const caps = requireService(ctx.capabilities, 'Capabilities engine');
      const brandId = resolveBrandId(args.brandId);
      return {
        deals: caps.salesPipeline.listPipeline(brandId, 100),
        metrics: caps.salesPipeline.getMetrics(brandId),
      };
    },
  },
  {
    name: 'whatsapp_simulate_sales',
    description: 'Simulate a dry-run Sales Agent turn for a prospect message.',
    readOnly: true,
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        brandId: { type: 'string' },
        text: { type: 'string', description: 'Prospect message (1-2000 chars)' },
        contactId: { type: 'string', description: 'Optional contact ID (default: sim-prospect)' },
      },
      required: ['text'],
    },
    handler: async (args, ctx) => {
      const caps = requireService(ctx.capabilities, 'Capabilities engine');
      const salesAgent = requireService(caps.salesAgent, 'Sales agent');
      const brandId = resolveBrandId(args.brandId);
      const text = requiredString(args.text, 'text').trim();
      if (!text || text.length > 2000) throw new Error('text must be 1-2000 characters');
      const contactId = optionalString(args.contactId, 'contactId')?.trim().slice(0, 128) || 'sim-prospect';
      return salesAgent.handleTurn({
        brandId,
        agentMode: 'autopilot',
        dryRun: true,
        message: {
          id: `sim-${Date.now()}`,
          chatId: contactId,
          sender: contactId,
          text,
          timestamp: Date.now(),
          isFromMe: false,
          type: 'text',
        },
      });
    },
  },
];
