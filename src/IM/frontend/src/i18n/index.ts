import i18next from "i18next";
import { initReactI18next, useTranslation } from "react-i18next";

import enResources from "./en.json";
import zhResources from "./zh.json";

export const I18N_STORAGE_KEY = "im_lang";

export type Locale = "en" | "zh";
const SUPPORTED: Locale[] = ["en", "zh"];

function isSupported(value: string): value is Locale {
  return (SUPPORTED as string[]).includes(value);
}

function readPersistedLocale(): Locale {
  if (typeof window === "undefined" || typeof window.localStorage?.getItem !== "function") return "en";
  const raw = window.localStorage.getItem(I18N_STORAGE_KEY);
  if (raw && isSupported(raw)) return raw;
  const win = window as Window & { __CREWDEN_DESKTOP__?: unknown };
  if (
    win.__CREWDEN_DESKTOP__ &&
    typeof window.navigator?.language === "string" &&
    window.navigator.language.toLowerCase().startsWith("zh")
  ) {
    return "zh";
  }
  return "en";
}

function syncDocumentLanguage(locale: Locale) {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  }
}

export const i18n = i18next.createInstance();

const initialLocale = readPersistedLocale();

i18n.use(initReactI18next).init({
  resources: {
    en: { translation: enResources },
    zh: { translation: zhResources }
  },
  lng: initialLocale,
  fallbackLng: "en",
  interpolation: { escapeValue: false },
  returnNull: false
});

syncDocumentLanguage(initialLocale);

export function getCurrentLanguage(): Locale {
  const current = i18n.language;
  return isSupported(current) ? current : "en";
}

const languageListeners = new Set<(locale: Locale) => void>();

/** Subscribe to explicit UI language switches triggered through `setLanguage`. */
export function subscribeLanguageChange(listener: (locale: Locale) => void): () => void {
  languageListeners.add(listener);
  return () => {
    languageListeners.delete(listener);
  };
}

export function setLanguage(next: Locale) {
  if (!isSupported(next)) return;
  i18n.changeLanguage(next);
  syncDocumentLanguage(next);
  if (typeof window !== "undefined" && typeof window.localStorage?.setItem === "function") {
    window.localStorage.setItem(I18N_STORAGE_KEY, next);
  }
  for (const listener of languageListeners) {
    listener(next);
  }
}

export { useTranslation };
