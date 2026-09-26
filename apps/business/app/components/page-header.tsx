import type { ReactNode } from 'react';

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow: string;
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div>
        <p className="page-header__eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        <p className="page-header__description">{description}</p>
      </div>
      {actions ? <div className="screen-actions">{actions}</div> : null}
    </header>
  );
}

export function StatusBadge({
  children,
  tone = 'muted',
}: {
  children: ReactNode;
  tone?: 'success' | 'warning' | 'muted';
}) {
  return <span className={`status-badge status-badge--${tone}`}>{children}</span>;
}
