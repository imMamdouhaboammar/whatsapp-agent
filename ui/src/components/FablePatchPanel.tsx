import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  FileJson,
  RotateCcw,
  SlidersHorizontal,
  Upload,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  FablePatchDiffEntryDto,
  FablePatchMode,
  FablePatchPreviewResponse,
  FablePatchSnapshotSummary,
  ModeratorPersona,
} from '../api/types';
import { useLocale } from '../locale-context';

interface FablePatchPanelProps {
  onPatchApplied?: (persona: ModeratorPersona) => void;
}

function formatDiffValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value.length > 90 ? `${value.slice(0, 90)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  const serialized = JSON.stringify(value);
  return serialized.length > 100 ? `${serialized.slice(0, 100)}…` : serialized;
}

export function FablePatchPanel({ onPatchApplied }: FablePatchPanelProps) {
  const { language, tr } = useLocale();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [exportName, setExportName] = useState('My Fable-Patch Preset');
  const [exportDesc, setExportDesc] = useState('');
  const [exportTags, setExportTags] = useState('whatsapp, preset');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedFlag, setCopiedFlag] = useState<'json' | 'prompt' | null>(null);

  const [aiPrompt, setAiPrompt] = useState('');
  const [includeCurrent, setIncludeCurrent] = useState(true);

  const [rawJson, setRawJson] = useState('');
  const [mode, setMode] = useState<FablePatchMode>('merge');
  const [preview, setPreview] = useState<FablePatchPreviewResponse | null>(null);
  const [snapshots, setSnapshots] = useState<FablePatchSnapshotSummary[]>([]);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const refreshSnapshots = useCallback(async () => {
    try {
      const res = await api.listFablePatchSnapshots();
      setSnapshots(res.snapshots);
    } catch {
      // Snapshot list may fail during initial SSR/offline render; ignore silently.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadInitialSnapshots = async () => {
      try {
        const res = await api.listFablePatchSnapshots();
        if (!cancelled) setSnapshots(res.snapshots);
      } catch {
        // Snapshot list may fail during initial SSR/offline render; ignore silently.
      }
    };
    void loadInitialSnapshots();
    return () => {
      cancelled = true;
    };
  }, []);

  const parsedTags = () =>
    exportTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

  const handleDownloadExport = async () => {
    setBusyAction('export');
    setNotice(null);
    try {
      const doc = await api.exportFablePatch({
        name: exportName,
        description: exportDesc,
        tags: parsedTags(),
      });
      const serialized = JSON.stringify(doc, null, 2);
      const blob = new Blob([serialized], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const slug = (exportName || 'fable-patch')
        .toLowerCase()
        .replace(/[^a-z0-9\u0600-\u06ff]+/g, '-')
        .replace(/^-|-$/g, '') || 'fable-patch';
      anchor.href = url;
      anchor.download = `${slug}.fable-patch.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setNotice({
        type: 'success',
        text: tr('تم تصدير ملف Fable-Patch بنجاح (تمت تصفية أي مفاتيح أو أسرار تلقائيًا).', 'Exported Fable-Patch JSON cleanly (secrets automatically scrubbed).'),
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : tr('تعذّر تصدير الحزمة', 'Could not export Fable-Patch'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyExportJson = async () => {
    setBusyAction('copy-json');
    setNotice(null);
    try {
      const doc = await api.exportFablePatch({
        name: exportName,
        description: exportDesc,
        tags: parsedTags(),
      });
      await navigator.clipboard.writeText(JSON.stringify(doc, null, 2));
      setCopiedFlag('json');
      setTimeout(() => setCopiedFlag(null), 2000);
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : tr('تعذّر نسخ الحزمة', 'Could not copy patch JSON'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyAiSchemaPrompt = async () => {
    setBusyAction('copy-schema');
    setNotice(null);
    try {
      const schemaRes = await api.getFablePatchSchema();
      await navigator.clipboard.writeText(schemaRes.aiPromptTemplate);
      setCopiedFlag('prompt');
      setTimeout(() => setCopiedFlag(null), 2000);
      setNotice({
        type: 'success',
        text: tr('تم نسخ برومبت Schema لـ ChatGPT / Claude / Gemini.', 'Copied AI Schema Prompt for ChatGPT / Claude / Gemini.'),
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : tr('تعذّر نسخ Schema', 'Could not copy AI schema prompt'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const runPreview = async (jsonText: string, nextMode: FablePatchMode) => {
    setBusyAction('preview');
    setNotice(null);
    try {
      const parsed: unknown = JSON.parse(jsonText);
      const res = await api.previewFablePatch(parsed, nextMode);
      setPreview(res);
    } catch (err) {
      setPreview(null);
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : tr('صيغة JSON غير صالحة', 'Invalid JSON format'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const text = await file.text();
    setRawJson(text);
    await runPreview(text, mode);
  };

  const handleGenerateAi = async () => {
    if (!aiPrompt.trim()) return;
    setBusyAction('generate');
    setNotice(null);
    try {
      const res = await api.generateFablePatch(aiPrompt.trim(), includeCurrent);
      const pretty = JSON.stringify(res.patch, null, 2);
      setRawJson(pretty);
      setMode('merge');
      setPreview(res.preview);
      setNotice({
        type: 'success',
        text: tr('تم توليد حزمة Fable-Patch بالذكاء الاصطناعي. راجع التغييرات أدناه قبل التطبيق.', 'AI generated a Fable-Patch preset. Review the diff below before applying.'),
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : tr('تعذّر توليد الحزمة بالذكاء الاصطناعي', 'Failed to generate AI Fable-Patch'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleApply = async () => {
    if (!rawJson.trim()) return;
    setBusyAction('apply');
    setNotice(null);
    try {
      const parsed: unknown = JSON.parse(rawJson);
      const res = await api.applyFablePatch(parsed, mode);
      onPatchApplied?.(res.persona);
      setPreview(null);
      await refreshSnapshots();
      setNotice({
        type: 'success',
        text: tr(
          `تم تطبيق ${res.diff.length} تعديلًا وحفظ نسخة احتياطية للاسترجاع السريع.`,
          `Applied ${res.diff.length} configuration changes with a 1-click rollback snapshot.`,
        ),
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : tr('تعذّر تطبيق الحزمة', 'Failed to apply Fable-Patch'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRollback = async (snapshotId?: string) => {
    setBusyAction('rollback');
    setNotice(null);
    try {
      const res = await api.rollbackFablePatch(snapshotId);
      onPatchApplied?.(res.persona);
      await refreshSnapshots();
      setNotice({
        type: 'success',
        text: tr('تمت استعادة الإعدادات السابقة بنجاح.', 'Previous configuration snapshot restored.'),
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : tr('تعذّر استرجاع النسخة', 'Rollback failed'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const diffRows: FablePatchDiffEntryDto[] = preview?.diff ?? [];

  return (
    <div className="wa-fp-stack">
      {notice && (
        <div className={`wa-ps-feedback-banner is-${notice.type}`} role="alert">
          {notice.type === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
          <span>{notice.text}</span>
        </div>
      )}

      <section className="wa-ps-card">
        <div className="wa-ps-card-head">
          <div>
            <h2 className="flex items-center gap-2">
              <FileJson size={18} />
              {tr('تصدير ومشاركة حزمة الإعدادات', 'Export & share Fable-Patch')}
            </h2>
            <p>
              {tr(
                'صدّر شخصية المساعد والأصوات والصلاحيات وقواعد التعلم وإعدادات المبيعات كملف JSON غني بدون أي أسرار أو محادثات.',
                'Export persona, voice profiles, policy rules, learning rules, and sales playbook as a rich JSON preset with zero secrets or chat PII.',
              )}
            </p>
          </div>
        </div>
        <div className="wa-ps-section-body">
          <div className="wa-ps-field-grid">
            <label className="wa-ps-field">
              <span>{tr('اسم الحزمة', 'Preset name')}</span>
              <input dir="auto" maxLength={240} value={exportName} onChange={(e) => setExportName(e.target.value)} />
            </label>
            <label className="wa-ps-field">
              <span>{tr('الوسوم (مفصولة بفاصلة)', 'Tags (comma separated)')}</span>
              <input dir="auto" maxLength={240} value={exportTags} onChange={(e) => setExportTags(e.target.value)} />
            </label>
          </div>
          <label className="wa-ps-field">
            <span>{tr('وصف مختصر', 'Description')}</span>
            <input
              dir="auto"
              maxLength={1000}
              value={exportDesc}
              onChange={(e) => setExportDesc(e.target.value)}
              placeholder={tr('مثال: أسلوب خدمة عملاء ودي باللهجة المصرية لمتجر ملابس', 'e.g. Friendly Egyptian Arabic support preset for retail')}
            />
          </label>
          <div className="wa-fp-actions">
            <button
              type="button"
              className="wa-ps-button wa-ps-button-primary"
              disabled={busyAction !== null}
              onClick={() => void handleDownloadExport()}
            >
              <Download size={16} />
              {tr('تحميل .fable-patch.json', 'Download .fable-patch.json')}
            </button>
            <button
              type="button"
              className="wa-ps-button wa-ps-button-outline"
              disabled={busyAction !== null}
              onClick={() => void handleCopyExportJson()}
            >
              {copiedFlag === 'json' ? <Check size={16} /> : <Copy size={16} />}
              {copiedFlag === 'json' ? tr('تم النسخ', 'Copied') : tr('نسخ JSON', 'Copy JSON')}
            </button>
            <button
              type="button"
              className="wa-ps-button wa-ps-button-quiet"
              disabled={busyAction !== null}
              onClick={() => void handleCopyAiSchemaPrompt()}
            >
              {copiedFlag === 'prompt' ? <Check size={16} /> : <Copy size={16} />}
              {tr('نسخ برومبت Schema لأي AI خارجي', 'Copy AI Schema Prompt')}
            </button>
          </div>
        </div>
      </section>

      <section className="wa-ps-card">
        <div className="wa-ps-card-head">
          <div>
            <h2 className="flex items-center gap-2">
              <Cpu size={18} />
              {tr('توليد إعدادات بالذكاء الاصطناعي', 'Generate Fable-Patch with AI')}
            </h2>
            <p>
              {tr(
                'صف شخصية المساعد وأسلوب الرد وقواعد الموافقات وسيتم بناء ملف Fable-Patch جاهز للمعاينة والتطبيق.',
                'Describe the persona, tone, policy guardrails, and sales behavior to synthesize a validated Fable-Patch preset.',
              )}
            </p>
          </div>
        </div>
        <div className="wa-ps-section-body">
          <label className="wa-ps-field">
            <span>{tr('وصف الإعدادات المطلوبة', 'Describe the target configuration')}</span>
            <textarea
              dir="auto"
              rows={3}
              maxLength={2000}
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
              placeholder={tr(
                'مثال: حول المساعد لخبير مبيعات عقارية يتكلم مصري مهذب، يرد بثقة 80% ويطلب موافقة قبل أي خصم أو موعد معاينة.',
                'e.g. Configure a consultative real-estate closer in Egyptian Arabic with 80% confidence threshold and approval before discounts.',
              )}
            />
          </label>
          <label className="wa-ps-switch-row" htmlFor="wa-fp-include-current" aria-labelledby="wa-fp-include-current-label">
            <span>
              <strong id="wa-fp-include-current-label">{tr('تضمين الإعدادات الحالية كأساس', 'Include current settings as baseline')}</strong>
              <small>{tr('يعدّل على إعداداتك الحالية بدل البدء من الصفر', 'Refines your active settings instead of starting from scratch')}</small>
            </span>
            <input
              id="wa-fp-include-current"
              type="checkbox"
              role="switch"
              aria-checked={includeCurrent}
              checked={includeCurrent}
              onChange={(e) => setIncludeCurrent(e.target.checked)}
            />
          </label>
          <div className="wa-fp-actions">
            <button
              type="button"
              className="wa-ps-button wa-ps-button-primary"
              disabled={!aiPrompt.trim() || busyAction !== null}
              onClick={() => void handleGenerateAi()}
            >
              <Cpu size={16} />
              {busyAction === 'generate' ? tr('جارٍ التوليد...', 'Generating...') : tr('توليد ومعاينة الحزمة', 'Generate & preview patch')}
            </button>
          </div>
        </div>
      </section>

      <section className="wa-ps-card">
        <div className="wa-ps-card-head">
          <div>
            <h2 className="flex items-center gap-2">
              <Upload size={18} />
              {tr('استيراد ومعاينة التغييرات (Dry-Run)', 'Import & Dry-Run Diff Preview')}
            </h2>
            <p>
              {tr(
                'ارفع ملف .json أو الصق المحتوى لمقارنة كل حقل قبل التطبيق الفعلي.',
                'Upload a .json preset or paste raw JSON to inspect every field change before applying.',
              )}
            </p>
          </div>
          <fieldset className="wa-fp-mode-group" aria-label={tr('وضع الدمج', 'Import mode')} style={{ border: 0, margin: 0, padding: 0 }}>
            <button
              type="button"
              className={`wa-ps-button ${mode === 'merge' ? 'wa-ps-button-primary' : 'wa-ps-button-quiet'}`}
              onClick={() => {
                setMode('merge');
                if (rawJson.trim()) void runPreview(rawJson, 'merge');
              }}
            >
              <SlidersHorizontal size={14} />
              {tr('دمج (Merge)', 'Merge')}
            </button>
            <button
              type="button"
              className={`wa-ps-button ${mode === 'replace' ? 'wa-ps-button-primary' : 'wa-ps-button-quiet'}`}
              onClick={() => {
                setMode('replace');
                if (rawJson.trim()) void runPreview(rawJson, 'replace');
              }}
            >
              {tr('استبدال (Replace)', 'Replace')}
            </button>
          </fieldset>
        </div>
        <div className="wa-ps-section-body">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => void handleFileChange(e)}
          />
          <div className="wa-fp-actions">
            <button
              type="button"
              className="wa-ps-button wa-ps-button-outline"
              disabled={busyAction !== null}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={16} />
              {tr('اختيار ملف JSON', 'Choose JSON file')}
            </button>
            <button
              type="button"
              className="wa-ps-button wa-ps-button-quiet"
              disabled={!rawJson.trim() || busyAction !== null}
              onClick={() => void runPreview(rawJson, mode)}
            >
              {tr('معاينة الفروقات', 'Preview diff')}
            </button>
            <button
              type="button"
              className="wa-ps-button wa-ps-button-primary"
              disabled={!rawJson.trim() || !preview?.valid || busyAction !== null}
              onClick={() => void handleApply()}
            >
              <CheckCircle2 size={16} />
              {busyAction === 'apply' ? tr('جارٍ التطبيق...', 'Applying...') : tr('تطبيق الحزمة', 'Apply patch')}
            </button>
          </div>
          <label className="wa-ps-field">
            <span>{tr('محتوى Fable-Patch JSON', 'Fable-Patch JSON payload')}</span>
            <textarea
              dir="ltr"
              rows={8}
              value={rawJson}
              onChange={(e) => {
                setRawJson(e.target.value);
                setPreview(null);
              }}
              placeholder='{"format":"fable-patch","schemaVersion":1,"config":{...}}'
            />
          </label>

          {preview && (
            <div className="wa-fp-preview-box">
              <div className="wa-fp-preview-meta">
                <strong>
                  {preview.metadata?.name || tr('حزمة مستوردة', 'Imported preset')}
                </strong>
                <span className={`wa-fp-badge ${preview.checksumVerified ? 'is-ok' : 'is-warn'}`}>
                  {preview.checksumVerified
                    ? tr('Checksum موثّق', 'Checksum verified')
                    : tr('معدل / بدون Checksum', 'Unverified / edited checksum')}
                </span>
              </div>
              {preview.warnings.length > 0 && (
                <ul className="wa-fp-warnings">
                  {preview.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
              {diffRows.length === 0 ? (
                <p className="wa-fp-empty">
                  {tr('لا توجد فروقات مقارنة بالإعدادات الحالية.', 'No differences compared to current settings.')}
                </p>
              ) : (
                <div className="wa-fp-diff-table-wrap">
                  <table className="wa-fp-diff-table">
                    <thead>
                      <tr>
                        <th>{tr('الحقل', 'Field')}</th>
                        <th>{tr('الحالة', 'Change')}</th>
                        <th>{tr('قبل', 'Before')}</th>
                        <th>{tr('بعد', 'After')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {diffRows.map((entry) => (
                        <tr key={entry.path}>
                          <td dir="ltr"><code>{entry.path}</code></td>
                          <td>{entry.kind}</td>
                          <td dir="auto">{formatDiffValue(entry.before)}</td>
                          <td dir="auto">{formatDiffValue(entry.after)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="wa-ps-card">
        <div className="wa-ps-card-head">
          <div>
            <h2 className="flex items-center gap-2">
              <RotateCcw size={18} />
              {tr('نقاط الاسترجاع (1-Click Rollback)', 'Rollback snapshots')}
            </h2>
            <p>
              {tr(
                'يتم حفظ نسخة تلقائية قبل تطبيق أي حزمة لتتمكن من التراجع فورًا.',
                'An automatic snapshot is saved before every patch so you can revert in one click.',
              )}
            </p>
          </div>
        </div>
        <div className="wa-ps-section-body">
          {snapshots.length === 0 ? (
            <p className="wa-fp-empty">
              {tr('لا توجد نسخ احتياطية بعد — ستظهر تلقائيًا بعد تطبيق أول حزمة.', 'No snapshots yet — one will be created automatically before your first patch apply.')}
            </p>
          ) : (
            <div className="wa-fp-snapshots">
              {snapshots.map((snap) => (
                <div key={snap.id} className="wa-fp-snapshot-row">
                  <div className="wa-fp-snapshot-copy">
                    <strong>{snap.label}</strong>
                    <span>
                      {new Date(snap.createdAt).toLocaleString(language === 'ar' ? 'ar-EG' : 'en-US')}
                      {' · '}
                      {snap.sections.join(', ')}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="wa-ps-button wa-ps-button-outline"
                    disabled={busyAction !== null}
                    onClick={() => void handleRollback(snap.id)}
                  >
                    <RotateCcw size={14} />
                    {tr('استعادة', 'Restore')}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
