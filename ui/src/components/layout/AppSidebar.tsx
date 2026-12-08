import { useState, type ReactNode } from 'react';
import { MessageCircle, Search, X } from 'lucide-react';
import { useLocale } from '../../locale-context';

export interface SidebarItem {
  id: string;
  label: string;
  ariaLabel?: string;
  icon: ReactNode;
  active?: boolean;
  badge?: number;
  trailing?: ReactNode;
  onClick: () => void;
}

export interface SidebarGroup {
  id: string;
  heading: string;
  items: SidebarItem[];
}

interface AppSidebarProps {
  groups: SidebarGroup[];
  footerItems: SidebarItem[];
  collapsed: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function AppSidebar({
  groups,
  footerItems,
  collapsed,
  mobileOpen,
  onCloseMobile,
}: AppSidebarProps) {
  const { tr } = useLocale();
  const compactNav = collapsed && !mobileOpen;
  const [search, setSearch] = useState('');
  const query = compactNav ? '' : search.trim().toLocaleLowerCase();
  const matches = (item: SidebarItem) => !query || [item.label, item.ariaLabel ?? '', item.id].some(value => value.toLocaleLowerCase().includes(query));
  const visibleGroups = groups.map(group => ({ ...group, items: group.items.filter(matches) })).filter(group => group.items.length);
  const visibleFooterItems = footerItems.filter(matches);

  const renderItem = (item: SidebarItem) => (
    <button
      key={item.id}
      type="button"
      className={'saas-nav-item ' + (item.active ? 'is-active' : '')}
      onClick={() => {
        item.onClick();
        setSearch('');
        onCloseMobile();
      }}
      aria-label={item.ariaLabel ?? item.label}
      aria-current={item.active ? 'page' : undefined}
      title={compactNav ? item.label : undefined}
    >
      <span className="saas-nav-item-lead">
        {item.icon}
        <span className="saas-nav-item-label">{item.label}</span>
      </span>
      <span className="saas-nav-item-trail">
        {item.badge !== undefined && item.badge > 0 && (
          <span className="saas-nav-badge">{item.badge}</span>
        )}
        {item.trailing}
      </span>
    </button>
  );

  return (
    <>
      {mobileOpen && (
        <button
          type="button"
          className="saas-mobile-scrim"
          onClick={onCloseMobile}
          aria-label={tr('إغلاق القائمة الجانبية', 'Close navigation menu')}
        />
      )}
      <aside
        className={
          'saas-sidebar ' +
          (compactNav ? 'is-collapsed ' : '') +
          (mobileOpen ? 'is-mobile-open' : '')
        }
        aria-label={tr('التنقل الرئيسي', 'Primary navigation')}
      >
        <div className="saas-sidebar-header">
          <div className="saas-brand" aria-label="WhatsApp Agent">
            <span className="saas-brand-mark">
              <MessageCircle size={19} strokeWidth={2.2} aria-hidden="true" />
            </span>
            {!compactNav && (
              <div className="saas-brand-text">
                <strong className="saas-brand-title" dir="ltr">
                  WhatsApp Agent
                </strong>
                <span className="saas-brand-sub">{tr('لوحة التحكم', 'Workspace')}</span>
              </div>
            )}
          </div>
          {mobileOpen && (
            <button
              type="button"
              className="saas-topbar-toggle"
              onClick={onCloseMobile}
              aria-label={tr('إغلاق القائمة', 'Close menu')}
            >
              <X size={16} />
            </button>
          )}
          {!compactNav && (
            <label className="saas-sidebar-search">
              <Search size={16} aria-hidden="true" />
              <input type="search" value={search} onChange={event => setSearch(event.target.value)}
                aria-label={tr('البحث في القائمة', 'Search navigation')}
                placeholder={tr('بحث...', 'Search...')}
                onKeyDown={event => { if (event.key === 'Escape' && search) { event.stopPropagation(); setSearch(''); } }} />
              {search && <button type="button" aria-label={tr('مسح البحث', 'Clear search')} onClick={() => setSearch('')}><X size={14} /></button>}
            </label>
          )}
        </div>

        <nav className="saas-sidebar-scroll" aria-label={tr('القائمة الرئيسية', 'Main navigation')}>
          {visibleGroups.map((group) => (
            <div key={group.id} className="saas-nav-group">
              <div className="saas-nav-heading">{group.heading}</div>
              {group.items.map(renderItem)}
            </div>
          ))}
          {query && visibleGroups.length === 0 && visibleFooterItems.length === 0 && (
            <output className="saas-nav-empty">{tr('لا توجد نتائج', 'No matching pages')}</output>
          )}
        </nav>

        {visibleFooterItems.length > 0 && <div className="saas-sidebar-footer">
          {!compactNav && <div className="saas-nav-heading">{tr('الأدوات والإعدادات', 'Tools & settings')}</div>}
          {visibleFooterItems.map(renderItem)}
        </div>}
      </aside>
    </>
  );
}
