// Generate the public site without opening a listener or reading a local workspace.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { copyFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";

const root = resolve(import.meta.dirname, "..");
const outDir = join(root, "site-dist");
for (const name of Object.keys(process.env)) {
  if (/^(VITE_|NXCORE_|OPENAI_|ANTHROPIC_|VC_WEB_|PROOFDECK_)/i.test(name)) delete process.env[name];
}
process.env.NXCORE_VC_PDF_VISION = "off";
const { writeSamples } = await import("./public-samples.mjs");
await build({
  root: join(root, "apps/vc-web-blue"), configFile: false, envFile: false, publicDir: false,
  plugins: [react()], define: { __PROOFDECK_PUBLIC__: "true" },
  build: { outDir, target: "es2022", emptyOutDir: true, chunkSizeWarningLimit: 1200 },
  worker: { format: "es" }
});
const dir = join(outDir, "cases");
await writeSamples(dir);
for (const base of ["Brackenfield", "Chengchuan"]) {
  for (const kind of ["Seed", "Finance"]) {
    const file = base + "-" + kind + ".pdf";
    await copyFile(join(root, "examples", file), join(dir, file));
  }
}
const commit = process.env.VERCEL_GIT_COMMIT_SHA || "";
await writeFile(join(outDir, "version.json"), JSON.stringify({
  app: "ProofDeck Blue", commit: /^[a-f0-9]{40}$/.test(commit) ? commit : null
}));
console.log("Ready: ProofDeck Blue public site with two isolated cases.");
