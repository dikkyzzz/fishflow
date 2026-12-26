import type { Language } from "@/types";

let runtimeLanguage: Language = "id";

export function setRuntimeLanguage(lang: Language): void {
  runtimeLanguage = lang === "en" ? "en" : "id";
  if (typeof document !== "undefined") {
    document.documentElement.lang = runtimeLanguage;
  }
}

export function getRuntimeLanguage(): Language {
  return runtimeLanguage;
}

export function getIntlLocale(lang?: Language): string {
  return (lang ?? runtimeLanguage) === "en" ? "en-US" : "id-ID";
}
