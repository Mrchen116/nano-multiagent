import { ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Menu, X } from 'lucide-react';
import { NanoBrand } from '../../app/shell/nano-brand';
import { useTranslation } from '../../i18n';
import { LanguageSelect } from '../../app/shell/language-select';
import { isDesktopClient } from '../../desktop/desktop-context';
import { accountEnabled, useAuthStore } from '../auth/auth-store';
import './product-entry.css';

type SiteNavItem = {
  key: 'product' | 'download' | 'blog';
  to: string;
  hashId?: string;
  active?: boolean;
};

/** Separate site-level product navigation from focused account and setup journeys. */
export function ProductHeader({ page = 'home', accountName, headerAction }: {
  page?: 'home' | 'blog' | 'login' | 'register' | 'setup' | 'membership';
  accountName?: string;
  headerAction?: ReactNode;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const user = useAuthStore(s => s.user);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const isSitePage = page === 'home' || page === 'blog';

  useEffect(() => {
    if (!isSitePage || typeof window === 'undefined') return;
    const scroller = headerRef.current?.closest('.public-home') as HTMLElement | null;
    const syncScrolled = () => {
      const top = scroller ? scroller.scrollTop : window.scrollY;
      setScrolled(top > 10);
    };
    syncScrolled();
    const target: EventTarget = scroller ?? window;
    target.addEventListener('scroll', syncScrolled, { passive: true });
    return () => target.removeEventListener('scroll', syncScrolled);
  }, [isSitePage]);
  const navItems: SiteNavItem[] = [
    { key: 'product', to: '/about', active: page === 'home' },
    { key: 'download', to: '/about#download', hashId: 'download' },
    { key: 'blog', to: '/blog', active: page === 'blog' },
  ];
  const workspacePath = user && accountEnabled(user) ? '/chat' : '/membership';
  const brandPath = isDesktopClient() ? (user ? workspacePath : '/login') : '/about';

  function handleNavClick(item: SiteNavItem) {
    setMenuOpen(false);
    const onHomeRoute = location.pathname === '/' || location.pathname === '/about';
    if (!onHomeRoute) return;
    if (item.hashId) {
      const target = document.getElementById(item.hashId);
      if (target && typeof target.scrollIntoView === 'function') {
        const reduced = typeof window.matchMedia === 'function'
          && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        target.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'start' });
      }
      return;
    }
    if (item.key === 'product') {
      const scroller = document.querySelector('.public-home');
      const reduced = typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (scroller && typeof scroller.scrollTo === 'function') {
        scroller.scrollTo({ top: 0, behavior: reduced ? 'instant' : 'smooth' });
      }
    }
  }

  return (
    <header
      ref={headerRef}
      className={`product-header product-header--${isSitePage ? 'home' : page}${page === 'blog' ? ' product-header--blog' : ''}${isSitePage && (scrolled || menuOpen) ? ' is-scrolled' : ''}`}
      onKeyDown={event => {
        if (event.key === 'Escape' && menuOpen) {
          setMenuOpen(false);
          menuButton.current?.focus();
        }
      }}
    >
      <div className="product-header-inner">
        <Link to={brandPath} className="product-brand" aria-label={t('publicHome.home')}>
          <NanoBrand variant={isSitePage ? 'desktop' : 'default'} />
        </Link>
        {isSitePage && (
          <nav className="product-nav" aria-label={t('publicHome.navigation')}>
            {navItems.map(item => (
              <Link
                key={item.key}
                to={item.to}
                aria-current={item.active ? 'page' : undefined}
                onClick={() => handleNavClick(item)}
              >
                {t(`crewdenStory.nav.${item.key}`)}
              </Link>
            ))}
          </nav>
        )}
        <div className="product-header-actions">
          {headerAction}
          <LanguageSelect />
          {page === 'setup' ? (
            accountName ? <Link className="product-account" to="/settings/account">{accountName}</Link> : null
          ) : isSitePage ? (
            <>
              {user ? (
                <Link className="product-header-button" to={workspacePath}>
                  {t('crewdenDownload.openWorkspace')}
                </Link>
              ) : (
                <>
                  <Link className="product-signin" to="/login">{t('auth.login.submit')}</Link>
                  <Link className="product-header-button" to="/register">{t('auth.register.submit')}</Link>
                </>
              )}
              <button
                ref={menuButton}
                className="product-menu-trigger"
                type="button"
                aria-label={t(menuOpen ? 'crewdenStory.nav.menuClose' : 'crewdenStory.nav.menu')}
                aria-expanded={menuOpen}
                aria-controls={menuOpen ? 'product-mobile-nav' : undefined}
                onClick={() => setMenuOpen(!menuOpen)}
              >
                {menuOpen ? <X /> : <Menu />}
              </button>
            </>
          ) : null}
        </div>
      </div>

      {isSitePage && menuOpen && (
        <nav
          id="product-mobile-nav"
          className="product-mobile-nav"
          aria-label={t('publicHome.navigation')}
        >
          {navItems.map(item => (
            <Link
              key={item.key}
              to={item.to}
              aria-current={item.active ? 'page' : undefined}
              onClick={() => handleNavClick(item)}
            >
              {t(`crewdenStory.nav.${item.key}`)}
            </Link>
          ))}
          {user ? (
            <Link className="product-mobile-register" to={workspacePath} onClick={() => setMenuOpen(false)}>
              {t('crewdenDownload.openWorkspace')}
            </Link>
          ) : (
            <>
              <Link to="/login" onClick={() => setMenuOpen(false)}>{t('auth.login.submit')}</Link>
              <Link className="product-mobile-register" to="/register" onClick={() => setMenuOpen(false)}>
                {t('auth.register.submit')}
              </Link>
            </>
          )}
        </nav>
      )}
    </header>
  );
}
