'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './icons';

export interface ShellUser {
  firstName?: string | null;
  lastName?: string | null;
  email: string;
}

const navigation: Array<{
  label: string;
  items: Array<{ href: string; label: string; icon: IconName }>;
}> = [
  {
    label: 'Principal',
    items: [
      { href: '/', label: 'Accueil', icon: 'home' },
      { href: '/onboarding', label: 'Onboarding', icon: 'onboarding' },
    ],
  },
  {
    label: 'Fidélité',
    items: [
      { href: '/operations', label: 'Opérations', icon: 'operations' },
      { href: '/caisses', label: 'Caisses', icon: 'operations' },
      { href: '/rewards', label: 'Rewards', icon: 'rewards' },
      { href: '/customers', label: 'Clients', icon: 'customers' },
      { href: '/segments', label: 'Segments', icon: 'customers' },
      { href: '/campaigns', label: 'Campagnes', icon: 'customers' },
      { href: '/audit', label: 'Audit et exports', icon: 'customers' },
      { href: '/engagement', label: 'Engagement', icon: 'engagement' },
    ],
  },
  {
    label: 'Plateforme',
    items: [
      { href: '/integrations/pos', label: 'Intégrations POS', icon: 'integrations' },
      { href: '/settings', label: 'Paramètres', icon: 'settings' },
      { href: '/directory-settings', label: 'Annuaire public', icon: 'settings' },
    ],
  },
];

function initials(user: ShellUser): string {
  const parts = [user.firstName, user.lastName].filter(Boolean) as string[];
  if (parts.length > 0)
    return parts
      .map((part) => part[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();
  return user.email.slice(0, 2).toUpperCase();
}

function UserSummary({ user, logout }: { user: ShellUser; logout: () => void }) {
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email;
  return (
    <div className="app-shell__user-row">
      <span className="app-shell__avatar" aria-hidden="true">
        {initials(user)}
      </span>
      <span className="app-shell__user-copy">
        <span className="app-shell__user-name">{name}</span>
        <span className="app-shell__user-email">{user.email}</span>
      </span>
      <form action={logout}>
        <button className="app-shell__logout" type="submit">
          Déconnexion
        </button>
      </form>
    </div>
  );
}

export function BusinessAppShellClient({
  children,
  user,
  logout,
}: {
  children: ReactNode;
  user: ShellUser;
  logout: () => void;
}) {
  const pathname = usePathname();
  return (
    <BusinessAppShellView user={user} logout={logout} pathname={pathname}>
      {children}
    </BusinessAppShellView>
  );
}

export function BusinessAppShellView({
  children,
  user,
  logout,
  pathname,
}: {
  children: ReactNode;
  user: ShellUser;
  logout: () => void;
  pathname: string;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const current = navigation.flatMap((group) => group.items).find((item) => item.href === pathname);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (event.key === 'Tab' && sidebarRef.current) {
        const focusable = Array.from(
          sidebarRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        const first = focusable[0];
        const last = focusable.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#business-main">
        Aller au contenu principal
      </a>
      <button
        className="app-shell__overlay"
        data-open={open}
        aria-label="Fermer le menu depuis l’arrière-plan"
        tabIndex={open ? 0 : -1}
        onClick={() => setOpen(false)}
      />
      <aside
        ref={sidebarRef}
        id="business-navigation"
        className="app-shell__sidebar"
        data-open={open}
        aria-label="Navigation Business"
      >
        <button
          ref={closeRef}
          className="app-shell__drawer-close"
          type="button"
          aria-label="Fermer le menu"
          onClick={() => {
            setOpen(false);
            triggerRef.current?.focus();
          }}
        >
          <Icon name="close" width="22" height="22" />
        </button>
        <Link className="app-shell__brand" href="/" aria-label="Fideleo Business — Accueil">
          <span className="app-shell__brand-mark" aria-hidden="true">
            F
          </span>
          <span>
            <span className="app-shell__brand-name">FIDELEO</span>
            <span className="app-shell__brand-product">Business</span>
          </span>
        </Link>
        <nav aria-label="Navigation principale">
          {navigation.map((group) => (
            <div className="app-shell__nav-group" key={group.label}>
              <p className="app-shell__nav-label">{group.label}</p>
              <ul className="app-shell__nav-list">
                {group.items.map((item) => (
                  <li key={item.href}>
                    <Link
                      className="app-shell__nav-link"
                      href={item.href}
                      aria-current={pathname === item.href ? 'page' : undefined}
                    >
                      <Icon className="app-shell__nav-icon" name={item.icon} />
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <div className="app-shell__desktop-user">
          <UserSummary user={user} logout={logout} />
        </div>
      </aside>
      <div className="app-shell__body">
        <header className="app-shell__topbar">
          <div className="app-shell__user-row">
            <button
              ref={triggerRef}
              className="app-shell__mobile-trigger"
              type="button"
              aria-label="Ouvrir le menu"
              aria-expanded={open}
              aria-controls="business-navigation"
              onClick={() => setOpen(true)}
            >
              <Icon name="menu" width="22" height="22" />
            </button>
            <div>
              <p className="app-shell__context-kicker">Espace Business</p>
              <p className="app-shell__context-title">{current?.label ?? 'Fideleo'}</p>
            </div>
          </div>
          <div className="app-shell__topbar-user">
            <UserSummary user={user} logout={logout} />
          </div>
        </header>
        <main className="app-shell__content" id="business-main" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}
