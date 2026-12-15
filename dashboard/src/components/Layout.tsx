import { useState, useEffect, useRef } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ErrorBoundary } from './ErrorBoundary';
import {
  LayoutDashboard,
  Smartphone,
  MessageSquare,
  Webhook,
  Key,
  Users,
  Megaphone,
  Bot,
  UserRound,
  FileText,
  ClipboardList,
  LogOut,
  Send,
  Server,
  Puzzle,
  Sun,
  Moon,
  Monitor,
  Menu,
  X,
  ChevronDown,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Languages,
  UserCheck,
  type LucideIcon,
} from 'lucide-react';
import { useTheme } from '../hooks/useTheme';
import { useRole, type UserRole } from '../hooks/useRole';
import { languageOptions, resolveSupportedLanguage, rtlLanguages, type SupportedLanguage } from '../i18n';
import { healthApi, infraApi } from '../services/api';
import { BRAND } from '../brand';
import { BrandLogo } from './BrandLogo';
import { isComposingKey } from '../utils/composition';
import { canAccessDashboardPage, DASHBOARD_PAGE_CAPABILITIES, type DashboardPagePath } from '../utils/dashboardAccess';
import { canAccessOpenMsgPage, isOpenMsgPagePath } from '../utils/openmsgPageAccess';
import './Layout.css';

interface LayoutProps {
  onLogout: () => void;
  userRole: UserRole | null;
}

// unscopedOnly: every route behind the page refuses a key restricted to selected sessions, whatever its role.
interface NavItem {
  to: string;
  icon: LucideIcon;
  key: string;
  adminOnly: boolean;
  unscopedOnly?: boolean;
}

type NavSectionKey = 'operation' | 'messages' | 'administration';

const navSections: { key: NavSectionKey; items: NavItem[] }[] = [
  {
    key: 'operation',
    items: [
      { to: '/', icon: LayoutDashboard, key: 'dashboard' as const, adminOnly: false },
      { to: '/sessions', icon: Smartphone, key: 'sessions' as const, adminOnly: false },
      { to: '/chats', icon: MessageSquare, key: 'chats' as const, adminOnly: false },
      { to: '/number-checker', icon: UserCheck, key: 'numberChecker' as const, adminOnly: false },
      { to: '/campaigns', icon: Megaphone, key: 'campaigns' as const, adminOnly: false },
    ],
  },
  {
    key: 'messages',
    items: [
      { to: '/templates', icon: ClipboardList, key: 'templates' as const, adminOnly: false },
      // OpenMsg: autoreply rules, fixed or AI
      { to: '/automations', icon: Bot, key: 'automations' as const, adminOnly: false },
      { to: '/webhooks', icon: Webhook, key: 'webhooks' as const, adminOnly: false },
      { to: '/message-tester', icon: Send, key: 'messageTester' as const, adminOnly: false },
    ],
  },
  {
    key: 'administration',
    items: [
      { to: '/api-keys', icon: Key, key: 'apiKeys' as const, adminOnly: true, unscopedOnly: true },
      { to: '/users', icon: Users, key: 'users' as const, adminOnly: true, unscopedOnly: true },
      // Backend /infra/* is ADMIN-only; hide the nav item from non-admins (UX + defense-in-depth).
      { to: '/infrastructure', icon: Server, key: 'infrastructure' as const, adminOnly: true, unscopedOnly: true },
      { to: '/plugins', icon: Puzzle, key: 'plugins' as const, adminOnly: true, unscopedOnly: true },
      // Backend /audit is ADMIN-only too.
      { to: '/logs', icon: FileText, key: 'logs' as const, adminOnly: true },
    ],
  },
];

// Administration stays folded until it is needed; the everyday sections start open.
const initialOpenSections: Record<NavSectionKey, boolean> = {
  operation: true,
  messages: true,
  administration: false,
};

const isRouteInSection = (pathname: string, items: NavItem[]) =>
  items.some(item => (item.to === '/' ? pathname === '/' : pathname === item.to || pathname.startsWith(`${item.to}/`)));

const accountNavItem = { to: '/account', icon: UserRound, key: 'account' as const };

const themeIcons = { light: Sun, dark: Moon, system: Monitor };

// The phone layout switches on the query the phone styles in Layout.css sit under. A width test in script disagreed
// with them at a fractional width: at 110% zoom the window width rounds 767.3 CSS px to 767, which the query does
// not match, so the desktop sidebar was drawn and made inert.
const MOBILE_QUERY = '(max-width: 767px)';

export function Layout({ onLogout, userRole }: LayoutProps) {
  const { t, i18n } = useTranslation();
  const { pathname } = useLocation();
  const { theme, toggleTheme } = useTheme();
  const ThemeIcon = themeIcons[theme];
  const themeLabel = t(`theme.${theme}`);
  // toggleTheme cycles light, dark, system. The button's name starts with the mode it shows, the words a voice user
  // says to press it, then names the mode a click selects.
  const themeButtonName = t('common.joinedName', {
    first: themeLabel,
    second: t('theme.toggleTo', {
      value: t(`theme.${theme === 'light' ? 'dark' : theme === 'dark' ? 'system' : 'light'}`),
    }),
  });

  const { scoped, deniedPermissions = [] } = useRole();
  const updateCheckDenied = deniedPermissions.includes('infra:read');
  // OpenMsg pages (campaigns, autoreplies, users) are gated by their own map in utils/openmsgPageAccess.
  const canAccessItem = (to: string) =>
    isOpenMsgPagePath(to)
      ? canAccessOpenMsgPage(to, deniedPermissions)
      : !(to in DASHBOARD_PAGE_CAPABILITIES) || canAccessDashboardPage(to as DashboardPagePath, deniedPermissions);
  const visibleNavSections = navSections.map(section => ({
    ...section,
    items: section.items.filter(
      item => (!item.adminOnly || userRole === 'admin') && (!item.unscopedOnly || !scoped) && canAccessItem(item.to),
    ),
  }));

  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(() => window.matchMedia(MOBILE_QUERY).matches);
  // Collapsing is a desktop preference: the phone drawer has no collapse control, so it never renders collapsed,
  // and the flag stays as it was for when the window widens again.
  const collapsed = isCollapsed && !isMobile;
  const [openSections, setOpenSections] = useState(initialOpenSections);
  // Show the build-time version immediately, then replace it with the live running version from the
  // backend so a stale-built bundle can't display the wrong number. Falls back silently on error.
  const [version, setVersion] = useState(__APP_VERSION__);
  // A newer published release, shown to admins as a link to its notes. The route is ADMIN-only, refuses a
  // session-scoped key and a key blocked from infra:read, and answers quietly when GitHub is unreachable or the check
  // is turned off.
  const [update, setUpdate] = useState<{ latest: string; url: string } | null>(null);
  const [isLanguageMenuOpen, setIsLanguageMenuOpen] = useState(false);
  const languageMenuRef = useRef<HTMLDivElement>(null);
  const languageButtonRef = useRef<HTMLButtonElement>(null);
  const mobileMenuButtonRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const phone = window.matchMedia(MOBILE_QUERY);
    const handleChange = () => {
      setIsMobile(phone.matches);
      if (!phone.matches) setIsMobileOpen(false);
    };
    phone.addEventListener('change', handleChange);
    return () => phone.removeEventListener('change', handleChange);
  }, []);

  useEffect(() => {
    let active = true;
    healthApi
      .check()
      .then(info => {
        if (active && info?.version) setVersion(info.version);
      })
      .catch(() => {
        /* keep the build-time fallback */
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (userRole !== 'admin' || scoped || updateCheckDenied) {
      setUpdate(null);
      return;
    }
    let active = true;
    infraApi
      .getUpdateCheck()
      .then(check => {
        if (active && check.updateAvailable && check.latest && check.releaseUrl) {
          setUpdate({ latest: check.latest, url: check.releaseUrl });
        }
      })
      .catch(() => {
        /* no notice */
      });
    return () => {
      active = false;
    };
  }, [userRole, scoped, updateCheckDenied]);

  // A section opens when the current route is inside it, so the active link is never hidden.
  useEffect(() => {
    const active = navSections.find(section => isRouteInSection(pathname, section.items));
    if (active) setOpenSections(open => (open[active.key] ? open : { ...open, [active.key]: true }));
  }, [pathname]);

  const toggleSection = (key: NavSectionKey) => setOpenSections(open => ({ ...open, [key]: !open[key] }));

  const handleNavClick = () => {
    if (isMobile) setIsMobileOpen(false);
  };

  useEffect(() => {
    if (!isMobileOpen || !mainRef.current) return;
    const main = mainRef.current;
    const closeForDialog = () => {
      if (!main.querySelector('[role="dialog"]')) return;
      setIsMobileOpen(false);
      mobileMenuButtonRef.current?.focus();
    };
    const observer = new MutationObserver(closeForDialog);
    observer.observe(main, { childList: true, subtree: true });
    closeForDialog();
    return () => observer.disconnect();
  }, [isMobileOpen]);

  // Escape dismisses the innermost overlay: while the language menu is open it takes the key, then the drawer does.
  // The drawer covers the page, so it takes the key before the page's own Escape handlers (on window, in the capture
  // phase) and keeps it from them: one press closed the drawer and the chat open behind it. A dialog renders above
  // the drawer and keeps its own Escape, and so does a composition being committed by an IME.
  useEffect(() => {
    if (!isMobileOpen || isLanguageMenuOpen) return;

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isComposingKey(event)) return;
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      event.stopPropagation();
      setIsMobileOpen(false);
      // The focused link is about to slide off screen, so hand focus back to the control that opened the drawer.
      mobileMenuButtonRef.current?.focus();
    };

    window.addEventListener('keydown', closeOnEscape, true);
    return () => window.removeEventListener('keydown', closeOnEscape, true);
  }, [isMobileOpen, isLanguageMenuOpen]);

  useEffect(() => {
    if (!isLanguageMenuOpen) return;

    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!languageMenuRef.current?.contains(event.target as Node)) {
        setIsLanguageMenuOpen(false);
      }
    };
    // Taken on window in the capture phase and marked handled, like the session picker's: the page's own Escape
    // handlers (the open chat, the emoji picker) skip a handled key, so one press closes only this list. A dialog
    // above the list keeps its own Escape.
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      setIsLanguageMenuOpen(false);
      // The focused item goes with the menu, so focus returns to the button that opened it.
      if (languageMenuRef.current?.contains(document.activeElement)) languageButtonRef.current?.focus();
    };

    document.addEventListener('mousedown', closeOnOutsideClick);
    window.addEventListener('keydown', closeOnEscape, true);
    return () => {
      document.removeEventListener('mousedown', closeOnOutsideClick);
      window.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [isLanguageMenuOpen]);

  const toggleCollapse = () => setIsCollapsed(!isCollapsed);
  const toggleMobile = () => setIsMobileOpen(!isMobileOpen);

  const currentLang = resolveSupportedLanguage(i18n.resolvedLanguage || i18n.language);
  const languageLabel = languageOptions.find(option => option.value === currentLang)?.compactLabel ?? 'EN';
  const AccountIcon = accountNavItem.icon;
  const languageButtonName = t('common.joinedName', { first: languageLabel, second: t('common.changeLanguage') });
  const changeLanguage = (language: SupportedLanguage) => {
    setIsLanguageMenuOpen(false);
    languageButtonRef.current?.focus();
    void i18n.changeLanguage(language);
  };
  const isRtl = rtlLanguages.includes(currentLang);

  return (
    <div className="layout">
      {isMobile && (
        <header className="mobile-header">
          <button
            ref={mobileMenuButtonRef}
            className="mobile-menu-btn"
            onClick={toggleMobile}
            aria-label={isMobileOpen ? t('common.close') : t('common.expand')}
            aria-expanded={isMobileOpen}
          >
            {isMobileOpen ? <X size={24} /> : <Menu size={24} />}
          </button>
          <div className="mobile-brand">
            <BrandLogo className="sidebar-logo" />
            <span className="brand-name">{BRAND.name}</span>
          </div>
          <div style={{ width: 40 }} />
        </header>
      )}

      {isMobile && isMobileOpen && <div className="sidebar-overlay" onClick={() => setIsMobileOpen(false)} />}

      <aside
        className={`sidebar ${collapsed ? 'collapsed' : ''} ${isMobile ? 'mobile' : ''} ${isMobileOpen ? 'open' : ''}`}
        // Off screen is not out of reach: keep the closed drawer's links out of the tab order and the reading order.
        inert={isMobile && !isMobileOpen}
      >
        <div className="sidebar-header">
          <BrandLogo className="sidebar-logo" />
          {!collapsed && (
            <div className="sidebar-brand">
              <span className="brand-name">{BRAND.name}</span>
              <span className="brand-version">v{version}</span>
              {update && (
                <a
                  className="brand-update"
                  href={update.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={t('common.updateAvailable', { version: update.latest })}
                >
                  {t('common.updateAvailable', { version: update.latest })}
                </a>
              )}
            </div>
          )}
          {/* At the end of the header row, or under the logo on the collapsed rail. The icon is picked for the
              reading direction, so the panel side follows the mirrored layout. */}
          {!isMobile && (
            <button
              className="collapse-toggle"
              onClick={toggleCollapse}
              title={isCollapsed ? t('common.expand') : t('common.collapse')}
              aria-label={isCollapsed ? t('common.expand') : t('common.collapse')}
            >
              {isCollapsed ? (
                isRtl ? (
                  <PanelRightOpen size={20} />
                ) : (
                  <PanelLeftOpen size={20} />
                )
              ) : isRtl ? (
                <PanelRightClose size={20} />
              ) : (
                <PanelLeftClose size={20} />
              )}
            </button>
          )}
        </div>

        <nav className="sidebar-nav" aria-label={t('common.appName')}>
          {visibleNavSections.map(section => {
            if (section.items.length === 0) return null;
            const isOpen = openSections[section.key];
            const title = t(`nav.sections.${section.key}`);
            const itemsId = `${section.key}-navigation`;

            return (
              <section className="sidebar-section" key={section.key}>
                {/* The heading keeps the group names in screen-reader heading navigation (WAI-ARIA accordion). */}
                <h2 className="sidebar-section-heading">
                  <button
                    className="sidebar-section-toggle"
                    onClick={() => toggleSection(section.key)}
                    aria-expanded={isOpen}
                    aria-controls={itemsId}
                    title={collapsed ? title : undefined}
                  >
                    {/* Icons-only mode keeps the name for assistive tech: a heading is not named by its button's title. */}
                    <span className={collapsed ? 'sidebar-section-label-hidden' : undefined}>{title}</span>
                    <ChevronDown className={isOpen ? '' : 'collapsed'} size={16} aria-hidden="true" />
                  </button>
                </h2>
                <div id={itemsId} className={`sidebar-section-items ${isOpen ? '' : 'hidden'}`} hidden={!isOpen}>
                  {section.items.map(({ to, icon: Icon, key }) => {
                    const label = t(`nav.${key}`);
                    return (
                      <NavLink
                        key={to}
                        to={to}
                        className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                        end={to === '/'}
                        onClick={handleNavClick}
                        title={label}
                      >
                        <Icon size={20} />
                        {!collapsed && <span>{label}</span>}
                      </NavLink>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <NavLink
            to={accountNavItem.to}
            className={({ isActive }) => `nav-item account-nav-item ${isActive ? 'active' : ''}`}
            onClick={handleNavClick}
            title={t(`nav.${accountNavItem.key}`)}
          >
            <AccountIcon size={20} />
            {!collapsed && <span>{t(`nav.${accountNavItem.key}`)}</span>}
          </NavLink>
          <div className="language-menu" ref={languageMenuRef}>
            <button
              ref={languageButtonRef}
              className="theme-toggle-btn"
              onClick={() => setIsLanguageMenuOpen(open => !open)}
              title={languageButtonName}
              aria-label={languageButtonName}
              aria-expanded={isLanguageMenuOpen}
            >
              <Languages size={18} />
              {!collapsed && <span>{languageLabel}</span>}
            </button>
            {/* A disclosure of plain buttons, not role="menu": it keeps no roving focus or arrow keys, and the
                role would promise them. */}
            {isLanguageMenuOpen && (
              <div className="language-menu-list" role="group" aria-label={t('common.language')}>
                {languageOptions.map(option => (
                  <button
                    key={option.value}
                    className={`language-menu-item ${option.value === currentLang ? 'active' : ''}`}
                    onClick={() => changeLanguage(option.value)}
                    aria-current={option.value === currentLang ? 'true' : undefined}
                  >
                    <span>{option.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="appearance-menu">
            <button
              className="theme-toggle-btn"
              onClick={toggleTheme}
              title={themeButtonName}
              aria-label={themeButtonName}
            >
              <span className="appearance-button-cue" aria-hidden="true">
                <ThemeIcon size={16} />
              </span>
              {!collapsed && <span>{themeLabel}</span>}
            </button>
          </div>
          <button className="logout-btn" onClick={onLogout} title={t('common.logout')}>
            <LogOut size={20} />
            {!collapsed && <span>{t('common.logout')}</span>}
          </button>
        </div>
      </aside>

      {/* The open drawer covers the page, so the page leaves the tab and reading order until it closes. */}
      <main
        ref={mainRef}
        className={`main-content ${collapsed ? 'expanded' : ''} ${isMobile ? 'mobile' : ''}`}
        inert={isMobile && isMobileOpen}
      >
        <ErrorBoundary resetKey={pathname}>
          <Outlet />
        </ErrorBoundary>
      </main>
    </div>
  );
}
