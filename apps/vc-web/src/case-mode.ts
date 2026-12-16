import type { Locale } from "./i18n";

export function preferredLanguage(search: string, browserLanguage: string): Locale {
  const lang = new URLSearchParams(search).get("lang");
  if (lang === "zh" || lang === "en") return lang;
  return /^zh(?:-|$)/i.test(browserLanguage) ? "zh" : "en";
}
const loc = typeof window === "undefined" ? undefined : window.location;
export const initialLocale = preferredLanguage(loc?.search ?? "", typeof navigator === "undefined" ? "zh" : navigator.language);
export const inDemo = loc?.pathname === "/demo";
const selected = new URLSearchParams(loc?.search ?? "").get("case");
// Locale changes alter the interface only. Keep the case and currency fixed for this tab.
export const ukDemo = inDemo && (selected === "uk" || (selected !== "cn" && initialLocale === "en"));
export const demoApi = ukDemo ? "/v1/demo/uk" : "/v1/demo";
export const financeDocument = ukDemo ? "Brackenfield-Finance.pdf" : "Chengchuan-Finance.pdf";

export const webTrial = Boolean(import.meta.env?.PD_WEB);
