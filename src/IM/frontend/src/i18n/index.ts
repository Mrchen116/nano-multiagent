import i18next from "i18next";
import { initReactI18next, useTranslation } from "react-i18next";

import enResources from "./en.json";
import zhResources from "./zh.json";

export const I18N_STORAGE_KEY = "im_lang";

export type Locale = "en" | "zh";
export type LanguagePreference = "system" | Locale;
const SUPPORTED: Locale[] = ["en", "zh"];

function isSupported(value: string): value is Locale {
  return (SUPPORTED as string[]).includes(value);
}

/** Detect the preferred UI locale from the OS / browser language list across both Web and Desktop. */
export function detectSystemLocale(): Locale {
  if (typeof window === "undefined" || !window.navigator) return "en";
  const candidates =
    Array.isArray(window.navigator.languages) && window.navigator.languages.length > 0
      ? window.navigator.languages
      : typeof window.navigator.language === "string" && window.navigator.language
        ? [window.navigator.language]
        : [];
  const primary = candidates[0]?.trim().toLowerCase() ?? "";
  return primary.startsWith("zh") ? "zh" : "en";
}

/** Read whether the user explicitly chose a locale or follows the OS / browser language. */
export function getLanguagePreference(): LanguagePreference {
  if (typeof window === "undefined" || typeof window.localStorage?.getItem !== "function") return "system";
  const raw = window.localStorage.getItem(I18N_STORAGE_KEY);
  return raw && isSupported(raw) ? raw : "system";
}

function readPersistedLocale(): Locale {
  const pref = getLanguagePreference();
  return pref === "system" ? detectSystemLocale() : pref;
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

/** Subscribe to UI language switches triggered through `setLanguage` or `setLanguagePreference`. */
export function subscribeLanguageChange(listener: (locale: Locale) => void): () => void {
  languageListeners.add(listener);
  return () => {
    languageListeners.delete(listener);
  };
}

function applyLocale(next: Locale) {
  i18n.changeLanguage(next);
  syncDocumentLanguage(next);
  for (const listener of languageListeners) {
    listener(next);
  }
}

export function setLanguage(next: Locale) {
  if (!isSupported(next)) return;
  if (typeof window !== "undefined" && typeof window.localStorage?.setItem === "function") {
    window.localStorage.setItem(I18N_STORAGE_KEY, next);
  }
  applyLocale(next);
}

/** Persist an explicit locale or clear the override so the UI follows the OS / browser language. */
export function setLanguagePreference(next: LanguagePreference) {
  if (next === "system") {
    if (typeof window !== "undefined" && typeof window.localStorage?.removeItem === "function") {
      window.localStorage.removeItem(I18N_STORAGE_KEY);
    }
    applyLocale(detectSystemLocale());
    return;
  }
  setLanguage(next);
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("languagechange", () => {
    if (getLanguagePreference() === "system") {
      const detected = detectSystemLocale();
      if (detected !== getCurrentLanguage()) {
        applyLocale(detected);
      }
    }
  });
}

export { useTranslation };
