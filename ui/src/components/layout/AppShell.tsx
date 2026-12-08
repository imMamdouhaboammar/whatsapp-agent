import { useEffect, useState, type ReactNode } from 'react';
import { Menu, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useLocale } from '../../locale-context';
import { AppSidebar, type SidebarGroup, type SidebarItem } from './AppSidebar';

interface AppShellProps {
  direction: 'rtl' | 'ltr';
  pageTitle: string;
  sidebarGroups: SidebarGroup[];
  sidebarFooterItems: SidebarItem[];
  topbarActions: ReactNode;
  children: ReactNode;
}

export function AppShell({
  direction,
  pageTitle,
  sidebarGroups,
  sidebarFooterItems,
  topbarActions,
  children,
}: AppShellProps) {
  const { tr } = useLocale();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        setCollapsed((prev) => !prev);
      } else if (event.key === 'Escape' && mobileOpen) {
        setMobileOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  return (
    <div className="wa-app" dir={direction}>
      <div className="saas-shell">
        <AppSidebar
          groups={sidebarGroups}
          footerItems={sidebarFooterItems}
          collapsed={collapsed}
          mobileOpen={mobileOpen}
          onCloseMobile={() => setMobileOpen(false)}
        />

        <div className="saas-main">
          <header className="saas-topbar">
            <div className="saas-topbar-start">
              <button
                type="button"
                className="saas-topbar-toggle saas-topbar-mobile-menu"
                onClick={() => setMobileOpen(true)}
                aria-label={tr('فتح القائمة', 'Open menu')}
              >
                <Menu size={18} />
              </button>
              <button
                type="button"
                className="saas-topbar-toggle saas-topbar-desktop-collapse"
                onClick={() => setCollapsed((prev) => !prev)}
                aria-label={collapsed ? tr('توسيع الشريط الجانبي', 'Expand sidebar') : tr('طي الشريط الجانبي', 'Collapse sidebar')}
                title={collapsed ? tr('توسيع الشريط الجانبي (⌘B)', 'Expand sidebar (⌘B)') : tr('طي الشريط الجانبي (⌘B)', 'Collapse sidebar (⌘B)')}
              >
                {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
              </button>
              <div className="saas-breadcrumb">
                <span className="saas-breadcrumb-root">WhatsApp Agent</span>
                <span className="saas-breadcrumb-sep" aria-hidden="true">/</span>
                <span className="saas-breadcrumb-current">{pageTitle}</span>
              </div>
            </div>

            <div className="saas-topbar-end">
              {topbarActions}
            </div>
          </header>

          <div className="saas-content">
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
