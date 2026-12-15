import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { VcImportError } from "./import-service.js";

export const ALLOWED_EXTS = new Set([".pdf", ".pptx", ".docx", ".xlsx", ".csv", ".md", ".txt"]);
export const MAX_BYTES = 80 * 1024 * 1024;
export interface WeChatFileEntry {
  name: string;
  folder: string;
  ext: string;
  sizeBytes: number;
  receivedAt: string;
  fullPath: string;
}

function includesPath(root: string, target: string) {
  const rel = relative(root, target);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

function acceptableName(name: string) {
  return !name.startsWith(".") && !name.startsWith("~$") && ALLOWED_EXTS.has(extname(name).toLowerCase());
}

async function folders(dir: string) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter(e => e.isDirectory() && !e.name.startsWith(".")).map(e => join(dir, e.name));
}

// Look only at attachment directories. No account login, chat history or database access.
export async function discoverWeChatRoots(home = homedir()) {
  const roots = new Set<string>();
  async function add(path: string) {
    try {
      if ((await lstat(path)).isDirectory()) roots.add(await realpath(path));
    } catch { /* Optional or inaccessible folder. */ }
  }
  const mac = join(home, "Library", "Containers", "com.tencent.xinWeChat", "Data");
  const locations = [join(home, "Documents"), join(mac, "Documents")];
  if (process.platform === "win32" && home === homedir()) locations.push("D:\\", "E:\\", "F:\\");
  for (const docs of locations) {
    for (const account of await folders(join(docs, "xwechat_files"))) await add(join(account, "msg", "file"));
    for (const account of await folders(join(docs, "WeChat Files"))) await add(join(account, "FileStorage", "File"));
  }
  const legacy = join(mac, "Library", "Application Support", "com.tencent.xinWeChat");
  for (const version of await folders(legacy)) {
    for (const account of await folders(version)) {
      // On older Mac clients, only traverse each conversation's File directory.
      const temp = join(account, "Message", "MessageTemp");
      for (const conversation of await folders(temp)) await add(join(conversation, "File"));
    }
  }
  try {
    const cfg = JSON.parse(await readFile(join(home, ".wx-cli", "config.json"), "utf8"));
    if (typeof cfg.db_dir === "string" && isAbsolute(cfg.db_dir) && !/^[\\/]{2}/.test(cfg.db_dir)) {
      await add(join(dirname(cfg.db_dir), "msg", "file"));
    }
  } catch { /* wx-cli is optional. */ }
  return [...roots];
}

export class LocalInbox {
  private readonly config: string;
  private pending = Promise.resolve();
  constructor(private readonly dataDir: string, private readonly home = homedir()) {
    this.config = join(dataDir, "intake-config.json");
  }

  private async validate(input: string) {
    let path = input.trim().replace(/^"(.+)"$/, "$1");
    if (path.startsWith("~/") || path.startsWith("~\\")) path = join(this.home, path.slice(2));
    if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || path.includes("\0") ||
        (process.platform === "win32" && !/^[A-Za-z]:[\\/]/.test(path))) throw new Error("invalid path");
    const dir = await realpath(path);
    const home = await realpath(this.home).catch(() => resolve(this.home));
    const data = await realpath(this.dataDir).catch(() => resolve(this.dataDir));
    if (dir === parse(dir).root || includesPath(dir, home) || includesPath(dir, data) ||
        includesPath(data, dir) || !(await stat(dir)).isDirectory()) throw new Error("choose a dedicated folder");
    await readdir(dir);
    return relative(path, dir) === '' ? resolve(path) : dir;
  }

  private async settings() {
    const text = await readFile(this.config, "utf8").catch(e => {
      if (e.code === "ENOENT") return "{}";
      throw e;
    });
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid inbox settings");
    const roots = parsed.customWeChatRoots ?? [];
    if (!Array.isArray(roots) || !roots.every(r => typeof r === "string")) throw new Error("Invalid inbox folders");
    return { customWeChatRoots: roots as string[], feishuWebhookUrl: typeof parsed.feishuWebhookUrl === "string" ? parsed.feishuWebhookUrl : null };
  }

  private update(patch: { customWeChatRoots?: string[]; feishuWebhookUrl?: string | null }) {
    const save = this.pending.then(async () => {
      const values = { ...await this.settings(), ...patch };
      await mkdir(this.dataDir, { recursive: true });
      const temp = this.config + "." + randomUUID();
      try {
        await writeFile(temp, JSON.stringify(values), { mode: 0o600, flag: "wx" });
        await rename(temp, this.config);
      } finally { await rm(temp, { force: true }); }
    });
    this.pending = save.catch(() => {});
    return save;
  }

  async webhook() { return (await this.settings()).feishuWebhookUrl; }
  saveWebhook(feishuWebhookUrl: string | null) { return this.update({ feishuWebhookUrl }); }

  async configure(folders: string[]) {
    if (!Array.isArray(folders) || folders.length > 32) throw new VcImportError("vc_inbox_invalid_folder");
    const previous = (await this.settings()).customWeChatRoots;
    const valid = new Set<string>();
    for (const input of folders) {
      if (previous.includes(input)) { valid.add(input); continue; }
      const dir = await this.validate(input).catch(() => { throw new VcImportError("vc_inbox_invalid_folder"); });
      if (![...valid].some(r => relative(r, dir) === "")) valid.add(dir);
    }
    const customRoots = [...valid];
    await this.update({ customWeChatRoots: customRoots });
    return this.sources();
  }

  private async sources() {
    const { customWeChatRoots: customRoots } = await this.settings();
    if (!customRoots.length) return { customRoots, roots: await discoverWeChatRoots(this.home), unavailable: false };
    const roots: string[] = [];
    for (const saved of customRoots) {
      const current = await this.validate(saved).catch(() => null);
      if (current && relative(current, saved) === "") roots.push(saved);
    }
    // A disconnected drive must not make the inbox fall back to private chat folders.
    return { customRoots, roots, unavailable: roots.length !== customRoots.length };
  }

  async list(limit = 40) {
    const source = await this.sources();
    const items: WeChatFileEntry[] = [];
    const seen = new Map<string, number>();
    const listed = new Set<string>();
    let remaining = 12000, truncated = false;
    const visit = async (dir: string, depth: number) => {
      if ((seen.get(dir) ?? Infinity) <= depth) return;
      seen.set(dir, depth);
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      // WeChat names buckets YYYY-MM. Visit recent months before older archives.
      for (const entry of entries.sort((a, b) => b.name.localeCompare(a.name))) {
        if (--remaining < 0) { truncated = true; break; }
        if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth < 4) await visit(fullPath, depth + 1);
          else truncated = true;
        } else if (entry.isFile() && acceptableName(entry.name)) {
          if (listed.has(fullPath)) continue;
          listed.add(fullPath);
          const info = await lstat(fullPath).catch(() => null);
          if (!info?.isFile() || !info.size || info.size > MAX_BYTES) continue;
          items.push({ name: entry.name, folder: basename(dir), ext: extname(entry.name).slice(1).toLowerCase(),
            sizeBytes: info.size, receivedAt: info.mtime.toISOString(), fullPath });
        }
      }
    };
    for (const root of source.roots) {
      if (remaining < 0) break;
      await visit(root, 0);
    }
    items.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
    const count = Number.isFinite(limit) ? Math.max(1, Math.min(100, limit)) : 40;
    return { ...source, truncated: truncated || items.length > count, items: items.slice(0, count) };
  }

  async read(path: string) {
    const deny = () => new VcImportError("vc_wechat_path_not_allowed", 403);
    if (!isAbsolute(path) || !acceptableName(basename(path))) throw deny();
    const { roots } = await this.sources();
    const target = resolve(path);
    const root = roots.filter(r => includesPath(r, target)).sort((a,b) => b.length - a.length)[0];
    if (!root) throw deny();
    const parts = relative(root, target).split(sep);
    if (parts.length > 5 || parts.some(part => part.startsWith("."))) throw deny();
    const actual = await realpath(target).catch(() => { throw deny(); });
    if (relative(target, actual) !== "" || !includesPath(root, actual)) throw deny();
    const info = await lstat(actual);
    if (!info.isFile() || !info.size || info.size > MAX_BYTES) throw deny();
    const file = await open(actual, "r");
    try {
      const current = await file.stat();
      if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino || current.size !== info.size) throw deny();
      return await file.readFile();
    } finally { await file.close(); }
  }
}
