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

export type ShellVariant = 'business' | 'console';

type Navigation = Array<{
  label: string;
  items: Array<{ href: string; label: string; icon: IconName }>;
}>;

/** Console superadmin (FID-83) : réservée à l'équipe Fideleoo, séparée de l'espace commerçant. */
const consoleNavigation: Navigation = [
  {
    label: 'Console Fideleoo',
    items: [
      { href: '/admin', label: "Vue d'ensemble", icon: 'home' },
      { href: '/admin/commerces', label: 'Commerces', icon: 'customers' },
      { href: '/admin/offres', label: 'Offres et prix', icon: 'rewards' },
    ],
  },
  // FID-101 : un opérateur peut aussi avoir son propre commerce.
  {
    label: 'Changer d’espace',
    items: [{ href: '/', label: 'Mon espace commerçant', icon: 'operations' }],
  },
];

const navigation: Navigation = [
  {
    label: 'Au quotidien',
    items: [
      { href: '/', label: 'Accueil', icon: 'home' },
      { href: '/operations', label: 'Poste de caisse', icon: 'operations' },
      { href: '/resultats', label: 'Résultats', icon: 'engagement' },
      { href: '/customers', label: 'Clients', icon: 'customers' },
    ],
  },
  {
    label: 'Fidélité',
    items: [
      { href: '/rewards', label: 'Récompenses', icon: 'rewards' },
      { href: '/ma-carte', label: 'Ma carte', icon: 'rewards' },
      { href: '/invitations', label: 'Inviter mes clients', icon: 'customers' },
      { href: '/relances', label: 'Relances', icon: 'engagement' },
      { href: '/messages', label: 'Message aux clients', icon: 'engagement' },
      { href: '/avis-google', label: 'Avis Google', icon: 'customers' },
      { href: '/engagement', label: 'Niveaux et défis', icon: 'engagement' },
      { href: '/segments', label: 'Segments', icon: 'customers' },
      { href: '/campaigns', label: 'Campagnes', icon: 'customers' },
    ],
  },
  {
    label: 'Mon commerce',
    items: [
      { href: '/magasins', label: 'Magasins', icon: 'settings' },
      { href: '/caisses', label: 'Caisses', icon: 'operations' },
      { href: '/affiches', label: 'Affiches QR', icon: 'operations' },
      { href: '/horaires', label: 'Horaires', icon: 'settings' },
      { href: '/directory-settings', label: 'Annuaire public', icon: 'settings' },
      { href: '/onboarding', label: 'Configuration guidée', icon: 'onboarding' },
      { href: '/integrations/pos', label: 'Logiciel de caisse', icon: 'integrations' },
      { href: '/audit', label: 'Audit et exports', icon: 'customers' },
      { href: '/settings', label: 'Paramètres', icon: 'settings' },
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
  variant = 'business',
}: {
  children: ReactNode;
  user: ShellUser;
  logout: () => void;
  variant?: ShellVariant;
}) {
  const pathname = usePathname();
  return (
    <BusinessAppShellView user={user} logout={logout} pathname={pathname} variant={variant}>
      {children}
    </BusinessAppShellView>
  );
}

export function BusinessAppShellView({
  children,
  user,
  logout,
  pathname,
  variant = 'business',
}: {
  children: ReactNode;
  user: ShellUser;
  logout: () => void;
  pathname: string;
  variant?: ShellVariant;
}) {
  const isConsole = variant === 'console';
  const groups = isConsole ? consoleNavigation : navigation;
  const home = isConsole ? '/admin' : '/';
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const current = groups.flatMap((group) => group.items).find((item) => item.href === pathname);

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
        <Link
          className="app-shell__brand"
          href={home}
          aria-label={isConsole ? 'Console Fideleoo — Accueil' : 'Fideleoo Business — Accueil'}
        >
          <span className="app-shell__brand-name" aria-hidden="true">
            fideleoo<span className="app-shell__brand-dot">•</span>
          </span>
          <span className="app-shell__brand-product" aria-hidden="true">
            {isConsole ? 'Console' : 'Business'}
          </span>
        </Link>
        <nav aria-label="Navigation principale">
          {groups.map((group) => (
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
        <title>{`${current?.label ?? 'Espace Business'} · Fideleoo`}</title>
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
              <p className="app-shell__context-kicker">
                {isConsole ? 'Console Fideleoo' : 'Espace Business'}
              </p>
              <p className="app-shell__context-title">{current?.label ?? 'Fideleoo'}</p>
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
