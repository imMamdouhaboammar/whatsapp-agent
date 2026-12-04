import { useState, type FormEvent } from 'react';
import { ArrowLeft, BadgePercent, Plus, RefreshCw, ShoppingBag, Sparkles, Trash2, TrendingUp } from 'lucide-react';
import {
  ApiError,
  salesAgentApi,
  type BrandScope,
  type SalesCatalogItemDto,
  type SalesDealDto,
  type SalesPipelineMetricsDto,
  type SalesPlaybookConfigDto,
  type SalesSimulationDto
} from '../api/client';
import { useLocale } from '../locale-context';
import brandBrainCss from '../brand-brain.css?url';

type SalesTab = 'playbook' | 'catalog' | 'pipeline' | 'simulator';

interface Snapshot {
  config: SalesPlaybookConfigDto;
  items: SalesCatalogItemDto[];
  deals: SalesDealDto[];
  metrics: SalesPipelineMetricsDto;
}

function formatMoney(cents: number, currency = 'EGP'): string {
  const major = (cents / 100).toFixed(cents % 100 === 0 ? 0 : 2);
  return `${major} ${currency}`;
}

function errorText(err: unknown, tr: (ar: string, en: string) => string): string {
  if (err instanceof ApiError && err.status === 401) {
    return tr('رمز وصول المالك غير صالح.', 'Invalid owner access token.');
  }
  if (err instanceof ApiError && err.status === 503) {
    return tr('خدمة وكيل المبيعات غير مهيأة على الخادم.', 'Sales agent service is not configured.');
  }
  return err instanceof Error ? err.message : tr('تعذر تنفيذ الطلب.', 'Request failed.');
}

function SalesWorkspace({
  scope,
  initial,
  onSwitch
}: {
  scope: BrandScope;
  initial: Snapshot;
  onSwitch: () => void;
}) {
  const { tr } = useLocale();
  const [snapshot, setSnapshot] = useState<Snapshot>(initial);
  const [tab, setTab] = useState<SalesTab>('playbook');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Playbook form state
  const [configDraft, setConfigDraft] = useState<SalesPlaybookConfigDto>(initial.config);

  // New SKU form state
  const [sku, setSku] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('general');
  const [priceMajor, setPriceMajor] = useState('500');
  const [anchorMajor, setAnchorMajor] = useState('');
  const [stockCount, setStockCount] = useState('25');
  const [benefitsText, setBenefitsText] = useState('');

  // Simulator state
  const [simInput, setSimInput] = useState('');
  const [simResult, setSimResult] = useState<SalesSimulationDto | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (err) {
      setError(errorText(err, tr));
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    const next = await salesAgentApi.load(scope);
    setSnapshot(next);
    setConfigDraft(next.config);
  };

  const handleSaveConfig = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const res = await salesAgentApi.saveConfig(scope, {
        enabled: configDraft.enabled,
        personaStyle: configDraft.personaStyle,
        dialect: configDraft.dialect,
        maxDiscountPct: configDraft.maxDiscountPct,
        requireApprovalAboveCents: configDraft.requireApprovalAboveCents,
        autoFollowUpHours: configDraft.autoFollowUpHours,
        valueProposition: configDraft.valueProposition,
        guaranteeStatement: configDraft.guaranteeStatement
      });
      setConfigDraft(res.config);
      setSnapshot((prev) => ({ ...prev, config: res.config }));
      setNotice(tr('تم حفظ إعدادات وكيل المبيعات.', 'Sales playbook saved.'));
    });
  };

  const handleAddItem = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const priceCents = Math.round(Number(priceMajor) * 100);
      const anchorPriceCents = anchorMajor.trim() ? Math.round(Number(anchorMajor) * 100) : undefined;
      const stock = Math.max(0, Math.round(Number(stockCount)));
      const benefits = benefitsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await salesAgentApi.upsertItem(scope, {
        sku: sku.trim(),
        name: name.trim(),
        category: category.trim() || 'general',
        priceCents,
        currency: 'EGP',
        stockCount: stock,
        benefits,
        anchorPriceCents
      });
      setSku('');
      setName('');
      setBenefitsText('');
      setAnchorMajor('');
      await refresh();
      setNotice(tr('تمت إضافة المنتج للكتالوج.', 'Product saved to catalog.'));
    });
  };

  const handleDeleteItem = (targetSku: string) => {
    void run(async () => {
      await salesAgentApi.deleteItem(scope, targetSku);
      await refresh();
    });
  };

  const handleSimulate = (e: FormEvent) => {
    e.preventDefault();
    if (!simInput.trim()) return;
    void run(async () => {
      const res = await salesAgentApi.simulate(scope, simInput.trim());
      setSimResult(res);
    });
  };

  return (
    <div className="bb-shell">
      <div className="bb-topbar">
        <div className="bb-topbar-title">
          <TrendingUp size={20} />
          <div>
            <h2>{tr('وكيل المبيعات الذكي', 'Smart Sales Agent')}</h2>
            <p className="bb-muted">{tr('براند:', 'Brand:')} <strong>{scope.brandId}</strong></p>
          </div>
        </div>
        <div className="bb-actions">
          <button type="button" className="bb-button" onClick={() => void run(refresh)} disabled={busy}>
            <RefreshCw size={15} /> {tr('تحديث', 'Refresh')}
          </button>
          <button type="button" className="bb-button" onClick={onSwitch}>
            {tr('تغيير البراند', 'Switch brand')}
          </button>
        </div>
      </div>

      <nav className="bb-tabs" aria-label={tr('أقسام وكيل المبيعات', 'Sales agent sections')}>
        <button type="button" className={tab === 'playbook' ? 'is-active' : ''} onClick={() => setTab('playbook')}>
          <BadgePercent size={15} /> {tr('استراتيجية البيع', 'Playbook')}
        </button>
        <button type="button" className={tab === 'catalog' ? 'is-active' : ''} onClick={() => setTab('catalog')}>
          <ShoppingBag size={15} /> {tr('الكتالوج والأسعار', 'Catalog')} ({snapshot.items.length})
        </button>
        <button type="button" className={tab === 'pipeline' ? 'is-active' : ''} onClick={() => setTab('pipeline')}>
          <TrendingUp size={15} /> {tr('خط الصفقات', 'Pipeline')} ({snapshot.metrics.totalDeals})
        </button>
        <button type="button" className={tab === 'simulator' ? 'is-active' : ''} onClick={() => setTab('simulator')}>
          <Sparkles size={15} /> {tr('محاكي الإقناع', 'Simulator')}
        </button>
      </nav>

      {error && <p className="bb-error" role="alert">{error}</p>}
      {notice && <output className="bb-notice">{notice}</output>}

      {tab === 'playbook' && (
        <form className="bb-editor" onSubmit={handleSaveConfig}>
          <fieldset disabled={busy}>
            <label className="bb-checkbox">
              <input
                type="checkbox"
                checked={configDraft.enabled}
                onChange={(e) => setConfigDraft({ ...configDraft, enabled: e.target.checked })}
              />
              <span>{tr('تفعيل وكيل المبيعات التلقائي على رسائل الشراء والاستفسار', 'Enable autonomous Sales Agent on buying signals')}</span>
            </label>
            <div className="bb-form-row">
              <label>
                {tr('أسلوب الإقناع', 'Persona style')}
                <select
                  value={configDraft.personaStyle}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === 'consultative_closer' || val === 'warm_advisor' || val === 'direct_deal_maker') {
                      setConfigDraft({ ...configDraft, personaStyle: val });
                    }
                  }}
                >
                  <option value="consultative_closer">{tr('مستشار بيعي محترف (Consultative Closer)', 'Consultative Closer')}</option>
                  <option value="warm_advisor">{tr('ناصح ودود (Warm Advisor)', 'Warm Advisor')}</option>
                  <option value="direct_deal_maker">{tr('صانع صفقات سريع (Direct Deal Maker)', 'Direct Deal Maker')}</option>
                </select>
              </label>
              <label>
                {tr('اللهجة', 'Dialect')}
                <select
                  value={configDraft.dialect}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === 'ar-EG' || val === 'ar-SA' || val === 'en') {
                      setConfigDraft({ ...configDraft, dialect: val });
                    }
                  }}
                >
                  <option value="ar-EG">{tr('مصري (ar-EG)', 'Egyptian Arabic')}</option>
                  <option value="ar-SA">{tr('خليجي (ar-SA)', 'Gulf Arabic')}</option>
                  <option value="en">English</option>
                </select>
              </label>
            </div>
            <div className="bb-form-row">
              <label>
                {tr('الحد الأقصى للخصم التلقائي (%)', 'Max auto-discount (%)')}
                <input
                  type="number"
                  min={0}
                  max={50}
                  value={configDraft.maxDiscountPct}
                  onChange={(e) => setConfigDraft({ ...configDraft, maxDiscountPct: Number(e.target.value) })}
                />
              </label>
              <label>
                {tr('متابعة تلقائية بعد (ساعة)', 'Follow-up delay (hours)')}
                <input
                  type="number"
                  min={1}
                  max={168}
                  value={configDraft.autoFollowUpHours}
                  onChange={(e) => setConfigDraft({ ...configDraft, autoFollowUpHours: Number(e.target.value) })}
                />
              </label>
            </div>
            <label>
              {tr('القيمة الأساسية (Value Proposition)', 'Value proposition')}
              <textarea
                rows={2}
                value={configDraft.valueProposition}
                onChange={(e) => setConfigDraft({ ...configDraft, valueProposition: e.target.value })}
              />
            </label>
            <label>
              {tr('بيان الضمان (Risk Reversal)', 'Guarantee statement')}
              <textarea
                rows={2}
                value={configDraft.guaranteeStatement}
                onChange={(e) => setConfigDraft({ ...configDraft, guaranteeStatement: e.target.value })}
              />
            </label>
            <div className="bb-actions">
              <button type="submit" className="bb-button bb-primary">
                {tr('حفظ الاستراتيجية', 'Save playbook')}
              </button>
            </div>
          </fieldset>
        </form>
      )}

      {tab === 'catalog' && (
        <div className="bb-stack">
          <form className="bb-editor" onSubmit={handleAddItem}>
            <fieldset disabled={busy}>
              <div className="bb-form-row">
                <label>SKU<input required value={sku} onChange={(e) => setSku(e.target.value)} placeholder="SKU-PRO-1" /></label>
                <label>{tr('اسم المنتج', 'Product name')}<input required value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('الباقة المتكاملة', 'Pro Package')} /></label>
                <label>{tr('التصنيف', 'Category')}<input value={category} onChange={(e) => setCategory(e.target.value)} /></label>
              </div>
              <div className="bb-form-row">
                <label>{tr('السعر', 'Price')}<input required type="number" min={0} value={priceMajor} onChange={(e) => setPriceMajor(e.target.value)} /></label>
                <label>{tr('السعر قبل الخصم (اختياري)', 'Anchor price')}<input type="number" min={0} value={anchorMajor} onChange={(e) => setAnchorMajor(e.target.value)} /></label>
                <label>{tr('المخزون', 'Stock')}<input required type="number" min={0} value={stockCount} onChange={(e) => setStockCount(e.target.value)} /></label>
              </div>
              <label>
                {tr('المميزات (مفصولة بفاصلة)', 'Benefits (comma-separated)')}
                <input value={benefitsText} onChange={(e) => setBenefitsText(e.target.value)} placeholder={tr('توصيل مجاني, ضمان سنة', 'Free shipping, 1-year warranty')} />
              </label>
              <div className="bb-actions">
                <button type="submit" className="bb-button bb-primary"><Plus size={15} /> {tr('إضافة / تحديث منتج', 'Upsert product')}</button>
              </div>
            </fieldset>
          </form>

          <ul className="bb-list">
            {snapshot.items.map((item) => (
              <li key={item.sku} className="bb-list-row">
                <div>
                  <strong>[{item.sku}] {item.name}</strong>
                  <p className="bb-muted">
                    {formatMoney(item.priceCents, item.currency)}
                    {item.anchorPriceCents ? ` (Anchor: ${formatMoney(item.anchorPriceCents, item.currency)})` : ''}
                    {' · '}{tr('المتاح:', 'Stock:')} {item.stockCount}
                  </p>
                </div>
                <button type="button" className="bb-button" onClick={() => handleDeleteItem(item.sku)} aria-label={`Delete ${item.sku}`}>
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {tab === 'pipeline' && (
        <div className="bb-stack">
          <div className="bb-metrics-row">
            <div><span className="bb-muted">{tr('إجمالي الصفقات', 'Total deals')}</span><strong>{snapshot.metrics.totalDeals}</strong></div>
            <div><span className="bb-muted">{tr('متوسط نية الشراء', 'Avg intent')}</span><strong>{snapshot.metrics.avgIntentScore}/100</strong></div>
            <div><span className="bb-muted">{tr('قيمة العروض', 'Quoted value')}</span><strong>{formatMoney(snapshot.metrics.totalQuotedCents)}</strong></div>
          </div>
          <ul className="bb-list">
            {snapshot.deals.map((deal) => (
              <li key={deal.chatId} className="bb-list-row">
                <div>
                  <strong>{deal.chatId}</strong> — <span>{deal.stage}</span> ({deal.intentScore}/100)
                  <p className="bb-muted">{deal.nextBestAction}</p>
                </div>
                {deal.quotedTotalCents !== undefined && <strong>{formatMoney(deal.quotedTotalCents)}</strong>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {tab === 'simulator' && (
        <div className="bb-stack">
          <form className="bb-editor" onSubmit={handleSimulate}>
            <label>
              {tr('جرّب رسالة عميل (مثل: "بكام الباقة؟ غالي أوي، في خصم؟")', 'Test customer message')}
              <textarea rows={3} dir="auto" value={simInput} onChange={(e) => setSimInput(e.target.value)} />
            </label>
            <div className="bb-actions">
              <button type="submit" className="bb-button bb-primary" disabled={busy || !simInput.trim()}>
                <Sparkles size={15} /> {tr('تشغيل المحاكاة', 'Run simulation')}
              </button>
            </div>
          </form>
          {simResult && (
            <div className="bb-editor">
              <p><strong>{tr('التكتيك المختار:', 'Tactic:')}</strong> {simResult.analysis.tactic} | <strong>{tr('المرحلة:', 'Stage:')}</strong> {simResult.deal.stage} ({simResult.deal.intentScore}/100)</p>
              <p><strong>{tr('الإشارات:', 'Signals:')}</strong> {simResult.analysis.signals.join(', ') || 'none'}</p>
              <p dir="auto"><strong>{tr('رد البياع:', 'Sales reply:')}</strong> {simResult.decision.replyText}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function SalesAgentPage({ onClose }: { onClose: () => void }) {
  const { tr } = useLocale();
  const [brandId, setBrandId] = useState('default');
  const [ownerToken, setOwnerToken] = useState('');
  const [scope, setScope] = useState<BrandScope | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleConnect = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    const nextScope: BrandScope = { brandId: brandId.trim() || 'default', token: ownerToken.trim() };
    void salesAgentApi
      .load(nextScope)
      .then((data) => {
        setScope(nextScope);
        setSnapshot(data);
        return data;
      })
      .catch((err) => setError(errorText(err, tr)))
      .finally(() => setBusy(false));
  };

  return (
    <section className="bb-page" aria-label={tr('وكيل المبيعات الذكي', 'Smart Sales Agent')}>
      <link rel="stylesheet" href={brandBrainCss} />
      <div className="bb-page-header">
        <button type="button" className="bb-button" onClick={onClose}>
          <ArrowLeft size={16} /> {tr('رجوع للدردشات', 'Back to chats')}
        </button>
      </div>
      {scope && snapshot ? (
        <SalesWorkspace scope={scope} initial={snapshot} onSwitch={() => { setScope(null); setSnapshot(null); }} />
      ) : (
        <form className="bb-editor bb-connect-card" onSubmit={handleConnect}>
          <h2>{tr('وكيل المبيعات الذكي', 'Smart Sales Agent')}</h2>
          <p className="bb-muted">{tr('أدخل معرف البراند ورمز المالك لإدارة الكتالوج والصفقات.', 'Enter brand ID and owner token to manage catalog and pipeline.')}</p>
          {error && <p className="bb-error" role="alert">{error}</p>}
          <label>{tr('معرف البراند', 'Brand ID')}<input required value={brandId} onChange={(e) => setBrandId(e.target.value)} /></label>
          <label>{tr('رمز المالك', 'Owner token')}<input required type="password" value={ownerToken} onChange={(e) => setOwnerToken(e.target.value)} /></label>
          <div className="bb-actions">
            <button type="submit" className="bb-button bb-primary" disabled={busy}>
              {busy ? tr('جارٍ التحميل…', 'Loading…') : tr('فتح استوديو المبيعات', 'Open Sales Studio')}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
