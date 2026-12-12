import type { Hono } from 'hono';
import { MediaTooLargeError, readRequestBodyTextWithCap } from '../agent/media-bounds';
import type { ModeratorAgent } from '../ai/moderator-agent';
import {
  buildExternalAiPromptTemplate,
  buildFablePatchDocument,
  computeEffectivePatchConfig,
  getFablePatchJsonSchema,
  parseFablePatchDocument,
  type FablePatchConfig,
  type FablePatchDocument,
  type FablePatchMode,
} from '../domain/fable-patch';
import { FablePatchSnapshotStore } from '../domain/fable-patch-store';
import { withoutRetiredRuleIntents } from '../domain/assistant-settings';
import type { DualMemoryManager } from '../domain/learning-memory';
import { isRecord } from '../domain/sqlite-values';
import type { SalesPipelineStore } from '../sales/pipeline-store';

const PATCH_BODY_CAP_BYTES = 256 * 1024;
const GENERATE_BODY_CAP_BYTES = 8 * 1024;

export interface FablePatchRouteDeps {
  moderatorAgent: ModeratorAgent;
  dualMemoryManager?: DualMemoryManager;
  salesPipeline?: SalesPipelineStore;
  dataDir?: string;
  fablePatchPlanner?: (brief: string, current?: FablePatchConfig) => Promise<FablePatchDocument>;
}

function captureCurrentConfig(deps: FablePatchRouteDeps): FablePatchConfig {
  const persona = deps.moderatorAgent.getPersona();
  const policy = deps.moderatorAgent.getPolicy();
  const memoryManager = deps.dualMemoryManager ?? deps.moderatorAgent.getDualMemoryManager();
  const wb = memoryManager?.getWorkbook();
  const salesCfg = deps.salesPipeline?.getConfig('default');

  return {
    persona,
    policy,
    ...(wb
      ? {
          learning: {
            enforcedRules: wb.enforcedRules,
            bestPractices: wb.bestPractices,
          },
        }
      : {}),
    ...(salesCfg
      ? {
          sales: {
            enabled: salesCfg.enabled,
            personaStyle: salesCfg.personaStyle,
            dialect: salesCfg.dialect,
            maxDiscountPct: salesCfg.maxDiscountPct,
            requireApprovalAboveCents: salesCfg.requireApprovalAboveCents,
            autoFollowUpHours: salesCfg.autoFollowUpHours,
            // Left out when unset, so a patch still imports on builds without the setting.
            ...(salesCfg.followUpTemplate ? { followUpTemplate: salesCfg.followUpTemplate } : {}),
            valueProposition: salesCfg.valueProposition,
            guaranteeStatement: salesCfg.guaranteeStatement,
          },
        }
      : {}),
  };
}

function unavailableSections(deps: FablePatchRouteDeps, config: FablePatchConfig): string[] {
  const missing: string[] = [];
  if (config.learning && !(deps.dualMemoryManager ?? deps.moderatorAgent.getDualMemoryManager())) {
    missing.push('learning');
  }
  if (config.sales && !deps.salesPipeline) missing.push('sales');
  return missing;
}

function applyEffectiveConfig(
  deps: FablePatchRouteDeps,
  effective: FablePatchConfig,
): Array<'persona' | 'policy' | 'learning' | 'sales'> {
  const appliedSections: Array<'persona' | 'policy' | 'learning' | 'sales'> = [];

  if (effective.persona || effective.policy) {
    deps.moderatorAgent.updateSettings(withoutRetiredRuleIntents({
      ...(effective.persona ? { persona: effective.persona } : {}),
      ...(effective.policy ? { policy: effective.policy } : {}),
    }));
    if (effective.persona) appliedSections.push('persona');
    if (effective.policy) appliedSections.push('policy');
  }

  const memoryManager = deps.dualMemoryManager ?? deps.moderatorAgent.getDualMemoryManager();
  if (effective.learning && memoryManager) {
    memoryManager.replaceWorkbookRules(
      effective.learning.enforcedRules,
      effective.learning.bestPractices,
    );
    appliedSections.push('learning');
  }

  if (effective.sales && deps.salesPipeline) {
    deps.salesPipeline.saveConfig('default', effective.sales);
    appliedSections.push('sales');
  }

  return appliedSections;
}

function extractPatchRequestBody(body: unknown): {
  rawPatch: unknown;
  mode: FablePatchMode;
} {
  if (isRecord(body) && 'patch' in body) {
    return {
      rawPatch: body.patch,
      mode: body.mode === 'replace' ? 'replace' : 'merge',
    };
  }
  return { rawPatch: body, mode: 'merge' };
}

export function registerFablePatchRoutes(app: Hono, deps: FablePatchRouteDeps): void {
  const snapshots = new FablePatchSnapshotStore(deps.dataDir);
  let generatePending = false;

  app.get('/api/fable-patch/export', (c) => {
    const current = captureCurrentConfig(deps);
    const name = c.req.query('name');
    const description = c.req.query('description');
    const author = c.req.query('author');
    const rawTags = c.req.query('tags');
    const tags = rawTags
      ? rawTags.split(',').map((t) => t.trim()).filter(Boolean)
      : [];

    const doc = buildFablePatchDocument(current, {
      name: name || 'Fable-Patch Export',
      description,
      author,
      tags,
      source: 'export',
    });
    return c.json(doc);
  });

  app.get('/api/fable-patch/schema', (c) => {
    return c.json({
      schemaVersion: 1,
      jsonSchema: getFablePatchJsonSchema(),
      aiPromptTemplate: buildExternalAiPromptTemplate(),
    });
  });

  app.post('/api/fable-patch/preview', async (c) => {
    let body: unknown;
    try {
      body = JSON.parse(await readRequestBodyTextWithCap(c.req.raw, PATCH_BODY_CAP_BYTES));
    } catch (err) {
      return c.json(
        { error: 'Invalid JSON payload' },
        err instanceof MediaTooLargeError ? 413 : 400,
      );
    }

    const { rawPatch, mode } = extractPatchRequestBody(body);
    const parsed = parseFablePatchDocument(rawPatch);
    if (!parsed.ok) {
      return c.json({ valid: false, errors: parsed.errors, warnings: [], diff: [] }, 400);
    }

    const current = captureCurrentConfig(deps);
    const computed = computeEffectivePatchConfig(current, parsed.patch.config, mode);
    const allWarnings = [...parsed.warnings, ...computed.warnings];

    if (computed.errors.length > 0) {
      return c.json(
        {
          valid: false,
          errors: computed.errors,
          warnings: allWarnings,
          checksumVerified: parsed.checksumVerified,
          diff: computed.diff,
        },
        400,
      );
    }

    return c.json({
      valid: true,
      mode,
      checksumVerified: parsed.checksumVerified,
      warnings: allWarnings,
      errors: [],
      metadata: parsed.patch.metadata,
      sections: Object.keys(parsed.patch.config),
      diff: computed.diff,
    });
  });

  app.post('/api/fable-patch/apply', async (c) => {
    let body: unknown;
    try {
      body = JSON.parse(await readRequestBodyTextWithCap(c.req.raw, PATCH_BODY_CAP_BYTES));
    } catch (err) {
      return c.json(
        { error: 'Invalid JSON payload' },
        err instanceof MediaTooLargeError ? 413 : 400,
      );
    }

    const { rawPatch, mode } = extractPatchRequestBody(body);
    const parsed = parseFablePatchDocument(rawPatch);
    if (!parsed.ok) {
      return c.json({ error: parsed.errors.join('; '), errors: parsed.errors }, 400);
    }

    const current = captureCurrentConfig(deps);
    const computed = computeEffectivePatchConfig(current, parsed.patch.config, mode);
    if (computed.errors.length > 0) {
      return c.json({ error: computed.errors.join('; '), errors: computed.errors }, 400);
    }

    const missing = unavailableSections(deps, computed.effective);
    if (missing.length) {
      return c.json({ error: 'Required configuration stores unavailable', sections: missing }, 503);
    }

    const snapshot = snapshots.save({
      label: `Before "${parsed.patch.metadata.name}" (${mode})`,
      config: current,
    });

    const appliedSections = applyEffectiveConfig(deps, computed.effective);

    return c.json({
      success: true,
      snapshotId: snapshot.id,
      appliedSections,
      diff: computed.diff,
      warnings: [...parsed.warnings, ...computed.warnings],
      persona: deps.moderatorAgent.getPersona(),
      policy: deps.moderatorAgent.getPolicy(),
    });
  });

  app.get('/api/fable-patch/snapshots', (c) => {
    const list = snapshots.list().map((snap) => ({
      id: snap.id,
      createdAt: snap.createdAt,
      label: snap.label,
      sections: Object.keys(snap.config),
    }));
    return c.json({ snapshots: list });
  });

  app.post('/api/fable-patch/rollback', async (c) => {
    let body: unknown;
    try {
      body = JSON.parse(await readRequestBodyTextWithCap(c.req.raw, GENERATE_BODY_CAP_BYTES));
    } catch (err) {
      return c.json({ error: 'Invalid rollback request' }, err instanceof MediaTooLargeError ? 413 : 400);
    }
    if (!isRecord(body) || Object.keys(body).some((key) => key !== 'snapshotId') ||
        ('snapshotId' in body && (typeof body.snapshotId !== 'string' || !body.snapshotId.trim()))) {
      return c.json({ error: 'Invalid snapshot identifier' }, 400);
    }
    const requestedId = typeof body.snapshotId === 'string' ? body.snapshotId.trim() : undefined;
    const target = requestedId ? snapshots.get(requestedId) : snapshots.latest();
    if (!target) {
      return c.json({ error: 'No snapshot found to restore' }, 404);
    }

    const missing = unavailableSections(deps, target.config);
    if (missing.length) {
      return c.json({ error: 'Required configuration stores unavailable', sections: missing }, 503);
    }

    const current = captureCurrentConfig(deps);
    snapshots.save({
      label: `Before rollback to "${target.label}"`,
      config: current,
    });

    const restoredSections = applyEffectiveConfig(deps, target.config);

    return c.json({
      success: true,
      restoredSnapshotId: target.id,
      restoredSections,
      persona: deps.moderatorAgent.getPersona(),
      policy: deps.moderatorAgent.getPolicy(),
    });
  });

  app.post('/api/fable-patch/generate', async (c) => {
    if (!deps.fablePatchPlanner) {
      return c.json({ error: 'AI Fable-Patch generator unavailable' }, 503);
    }
    let body: unknown;
    try {
      body = JSON.parse(await readRequestBodyTextWithCap(c.req.raw, GENERATE_BODY_CAP_BYTES));
    } catch (err) {
      return c.json(
        { error: 'Invalid generate request' },
        err instanceof MediaTooLargeError ? 413 : 400,
      );
    }

    if (
      !isRecord(body) ||
      typeof body.prompt !== 'string' ||
      !body.prompt.trim() ||
      body.prompt.length > 2000
    ) {
      return c.json({ error: 'prompt must be a non-empty string (max 2000 chars)' }, 400);
    }

    if (generatePending) {
      return c.json({ error: 'An AI Fable-Patch generation is already running' }, 429);
    }

    generatePending = true;
    try {
      const includeCurrent = Boolean(body.includeCurrentContext);
      const current = captureCurrentConfig(deps);
      const patch = await deps.fablePatchPlanner(
        body.prompt.trim(),
        includeCurrent ? current : undefined,
      );
      const computed = computeEffectivePatchConfig(captureCurrentConfig(deps), patch.config, 'merge');
      return c.json({
        patch,
        preview: {
          valid: computed.errors.length === 0,
          mode: 'merge' as const,
          checksumVerified: true,
          warnings: computed.warnings,
          errors: computed.errors,
          diff: computed.diff,
          sections: Object.keys(patch.config),
        },
      });
    } catch (err) {
      return c.json(
        {
          error:
            err instanceof Error && err.message
              ? err.message
              : 'Could not generate Fable-Patch. Check Vertex AI / Gemini access and try again.',
        },
        502,
      );
    } finally {
      generatePending = false;
    }
  });
}
