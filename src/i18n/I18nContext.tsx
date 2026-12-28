import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  SupportedLocale,
  TranslationKey,
  detectBrowserLocale,
  translateKey,
} from './translations';

interface I18nContextValue {
  locale: SupportedLocale;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
  translateErrorCode: (code: string | undefined, fallbackKey: TranslationKey) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: 'en',
  t: (key, params) => translateKey('en', key, params),
  translateErrorCode: (_code, fallbackKey) => translateKey('en', fallbackKey),
});

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [locale, setLocale] = useState<SupportedLocale>(() => detectBrowserLocale());

  useEffect(() => {
    const handleLanguageChange = () => {
      setLocale(detectBrowserLocale());
    };
    window.addEventListener('languagechange', handleLanguageChange);
    return () => window.removeEventListener('languagechange', handleLanguageChange);
  }, []);

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) =>
      translateKey(locale, key, params),
    [locale]
  );

  const translateErrorCode = useCallback(
    (code: string | undefined, fallbackKey: TranslationKey) => {
      if (code) {
        const candidateKey = `error.${code}` as TranslationKey;
        const resolved = translateKey(locale, candidateKey);
        if (resolved && resolved !== candidateKey) {
          return resolved;
        }
      }
      return translateKey(locale, fallbackKey);
    },
    [locale]
  );

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = t('app.pageTitle');
    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) {
      metaDesc.setAttribute('content', t('app.pageDescription'));
    }
  }, [locale, t]);

  return (
    <I18nContext.Provider value={{ locale, t, translateErrorCode }}>
      {children}
    </I18nContext.Provider>
  );
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
