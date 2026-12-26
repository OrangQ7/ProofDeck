export function sampleFromSearch(query: string) {
  const value = new URLSearchParams(query).get("sample");
  return value === "uk" || value === "cn" ? value : null;
}

// Keep the selected dataset fixed for the lifetime of the page.
export const sample = sampleFromSearch(typeof window === "undefined" ? "" : window.location.search);

export function samplePath(path: string, dataset = sample) {
  if (!dataset) return path;
  const prefix = dataset === "uk" ? "/v1/demo/uk" : "/v1/demo";
  if (path === "/v1/demo/open") return prefix + "/open";
  if (!path.startsWith("/v1/vc/")) throw new Error("Invalid sample route");
  return prefix + path.slice(3);
}
