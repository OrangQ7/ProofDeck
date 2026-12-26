declare const __PROOFDECK_PUBLIC__: boolean;
export const publicSite = typeof __PROOFDECK_PUBLIC__ !== "undefined" && __PROOFDECK_PUBLIC__;

export function siteLocale(url: URL, language: string) {
  const locale = url.searchParams.get("lang");
  if (locale === "zh" || locale === "en") return locale;
  if (url.pathname === "/en" || url.pathname === "/cn") return url.pathname === "/en" ? "en" : "zh";
  const dataset = sampleFromSearch(url.search);
  return dataset ? dataset === "uk" ? "en" : "zh" : /^zh/i.test(language) ? "zh" : "en";
}

export function sampleFromSearch(query: string) {
  const value = new URLSearchParams(query).get("sample");
  return value === "uk" || value === "cn" ? value : null;
}

// Keep the selected dataset fixed for the lifetime of the page.
export const sample = publicSite
  ? sampleFromSearch(location.search) ?? (siteLocale(new URL(location.href), navigator.language) === "en" ? "uk" : "cn")
  : sampleFromSearch(typeof window === "undefined" ? "" : window.location.search);

export function samplePath(path: string, dataset = sample) {
  if (!dataset) return path;
  const prefix = dataset === "uk" ? "/v1/demo/uk" : "/v1/demo";
  if (path === "/v1/demo/open") return prefix + "/open";
  if (!path.startsWith("/v1/vc/")) throw new Error("Invalid sample route");
  return prefix + path.slice(3);
}
