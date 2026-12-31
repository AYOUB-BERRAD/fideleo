import { joinLanguageNames, joinLanguages, type JoinLanguage } from './_lib/i18n';
import styles from './join.module.css';

/** Liens vers les autres langues des pages client (FID-90, darija : FID-106). */
export function LanguageSwitch({
  current,
  href,
}: {
  current: JoinLanguage;
  href: (language: JoinLanguage) => string;
}) {
  return (
    <nav className={styles.languages} aria-label="Langue / اللغة">
      {joinLanguages
        .filter((language) => language !== current)
        .map((language) => (
          <a
            key={language}
            className={styles.language}
            href={href(language)}
            lang={language}
            hrefLang={language}
          >
            {joinLanguageNames[language]}
          </a>
        ))}
    </nav>
  );
}
