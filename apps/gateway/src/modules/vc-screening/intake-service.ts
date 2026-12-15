import { createHash } from "node:crypto";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { homedir } from "node:os";
import { promisify } from "node:util";

import { VcImportError, type VcImportService } from "./import-service.js";
import type { VcClaimService } from "./claim-service.js";
import type { VcScreeningAgentService } from "./screening-agent-service.js";
import type { VcCompanyWorkspaceService } from "./workspace-service.js";

const execFileAsync = promisify(execFile);
const ALLOWED_EXTS = new Set([".pdf", ".pptx", ".docx", ".xlsx", ".csv", ".md", ".txt"]);

export interface WeChatFileEntry {
  name: string;
  folder: string;
  ext: string;
  sizeBytes: number;
  receivedAt: string;
  fullPath: string;
}

export interface FeishuIntakeLog {
  at: string;
  filename: string;
  companyName: string;
  dealId: string;
  status: "imported" | "screened" | "failed";
  detail?: string;
}

export interface ScreeningDigest {
  dealId: string;
  companyName: string;
  tier: string;
  score: number | null;
  coverage: number;
  verdict: string | null;
  verdictLabelZh: string;
  verdictLabelEn: string;
  conflictsCount: number;
  spikes: string[];
  topQuestions: string[];
  markdown: string;
}

function verdictZh(verdict: string | null | undefined): string {
  const map: Record<string, string> = {
    proceed: "建议推进",
    watch_requires_review: "需人工复核",
    watch: "观察 / 补材料",
    reject: "建议放弃",
  };
  return (verdict ? map[verdict] : undefined) ?? "待评估";
}

function verdictEn(verdict: string | null | undefined): string {
  const map: Record<string, string> = {
    proceed: "Proceed",
    watch_requires_review: "Needs Review",
    watch: "Watch / Request Info",
    reject: "Pass / Reject",
  };
  return (verdict ? map[verdict] : undefined) ?? "Pending";
}

const MISSING_QUESTION_ZH: Record<string, string> = {
  pricing: "定价策略与客单价（ACV）缺乏原文依据，需核实收费模式与涨价空间",
  gross_margin: "未披露毛利率与交付成本结构，需核实软件毛利与人工服务占比",
  sales_pipeline: "缺少销售漏斗与商机转化数据，需核实获客效率与增长可复制性",
  competitor_map: "竞品格局与替代方案描述不足，需核实核心差异化壁垒",
  win_loss: "缺少赢单/丢单原因分析，需向客户背调核实真实竞争力",
  moat_evidence: "护城河缺少可验证证据（专利、转换成本或网络效应）",
  founder_background: "核心创始人履历与过往战绩信息不足，需补充背调",
  team_completeness: "核心岗位（技术/商业化）人员配置不完整，需核实招聘计划",
  retention: "缺少客户留存/复购（NRR/GRR）原始数据，需索取分月 Cohort",
  churn: "未披露客户流失率，需核实续约真实情况",
  unit_economics: "缺少 CAC/LTV 与回收周期数据，需核实单位经济模型",
  cap_table: "未提供股权结构与历史融资条款，需核实稀释与优先权",
  runway: "缺少账面现金与月均烧钱数据，需核实本轮融资能否撑过现金谷底",
  valuation_basis: "缺少本轮估值定价依据与可比公司对标",
};

function formatMissingQuestion(raw: string): string {
  const key = raw.trim().toLowerCase();
  if (key === "channel_mix") return "请按获客渠道拆分新增客户和获客成本";
  if (key === "win_loss") return "请提供近期赢单与丢单的原因";
  if (key === "competitor_map") return "请列出主要竞品与客户替代方案";
  if (MISSING_QUESTION_ZH[key]) return MISSING_QUESTION_ZH[key]!;
  if (/^[a-z0-9_]+$/.test(raw.trim())) {
    const label = raw.trim().replace(/_/g, " ");
    return `缺少「${label}」的关键原文依据，需在尽调中补充核实`;
  }
  return raw.trim();
}

interface IntakePersistedConfig {
  customWeChatRoots?: string[];
  feishuWebhookUrl?: string | null;
}

const FEISHU_WEBHOOK_RE = /^https:\/\/open\.(?:feishu\.cn|larksuite\.com)\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]{8,}$/;

export function isValidFeishuWebhookUrl(url: string): boolean {
  return FEISHU_WEBHOOK_RE.test(url.trim());
}

function maskWebhookUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (trimmed.length <= 44) return trimmed;
  return `${trimmed.slice(0, 38)}…${trimmed.slice(-6)}`;
}

async function addAccountSubdirs(baseDir: string, tailSegments: string[], roots: string[]): Promise<void> {
  try {
    const dirs = await readdir(baseDir, { withFileTypes: true });
    for (const d of dirs) {
      if (d.isDirectory()) roots.push(join(baseDir, d.name, ...tailSegments));
    }
  } catch {
    // ignore missing folder
  }
}

async function resolveWeChatFileRoots(customRoots: string[] = []): Promise<string[]> {
  const roots: string[] = [];
  const home = homedir();

  // 1. User-configured custom local watch directories (D:\WeChat Files, Mac custom path, or any BP inbox folder)
  for (const raw of customRoots) {
    const trimmed = raw.trim();
    if (trimmed) roots.push(trimmed);
  }

  // 2. Optional ~/.wx-cli/config.json (never required; used only if present)
  const wxConfigPath = join(home, ".wx-cli", "config.json");
  try {
    const raw = JSON.parse(await readFile(wxConfigPath, "utf8")) as { db_dir?: string };
    if (raw.db_dir) {
      const accountRoot = dirname(raw.db_dir);
      roots.push(join(accountRoot, "msg", "file"));
    }
  } catch {
    // ignore missing config
  }

  // 3. Zero-CLI auto-detection: Windows WeChat 4.x (xwechat_files) & 3.x (WeChat Files) across Documents & common drives
  const win4Bases = [join(home, "Documents", "xwechat_files")];
  const win3Bases = [join(home, "Documents", "WeChat Files")];
  if (process.platform === "win32") {
    for (const drive of ["D:", "E:", "F:"]) {
      win4Bases.push(join(`${drive}\\`, "xwechat_files"));
      win3Bases.push(join(`${drive}\\`, "WeChat Files"));
    }
  }
  for (const base of win4Bases) await addAccountSubdirs(base, ["msg", "file"], roots);
  for (const base of win3Bases) await addAccountSubdirs(base, ["FileStorage", "File"], roots);

  // 4. Zero-CLI auto-detection: macOS WeChat 4.x & 3.x container paths
  if (process.platform === "darwin") {
    const macContainer = join(home, "Library", "Containers", "com.tencent.xinWeChat", "Data");
    await addAccountSubdirs(join(macContainer, "Documents", "xwechat_files"), ["msg", "file"], roots);
    const macAppSupport = join(macContainer, "Library", "Application Support", "com.tencent.xinWeChat");
    try {
      const versions = await readdir(macAppSupport, { withFileTypes: true });
      for (const ver of versions) {
        if (!ver.isDirectory()) continue;
        const accounts = await readdir(join(macAppSupport, ver.name), { withFileTypes: true }).catch(() => []);
        for (const acc of accounts) {
          if (!acc.isDirectory()) continue;
          const msgTemp = join(macAppSupport, ver.name, acc.name, "Message", "MessageTemp");
          const hashes = await readdir(msgTemp, { withFileTypes: true }).catch(() => []);
          for (const h of hashes) {
            if (h.isDirectory()) roots.push(join(msgTemp, h.name, "File"));
          }
        }
      }
    } catch {
      // ignore
    }
  }

  const unique = [...new Set(roots.map((r) => resolve(r)))];
  const existing: string[] = [];
  for (const dir of unique) {
    try {
      const s = await stat(dir);
      if (s.isDirectory()) existing.push(dir);
    } catch {
      // skip
    }
  }
  return existing;
}

async function walkFiles(dir: string, acc: WeChatFileEntry[], depth = 0): Promise<void> {
  if (depth > 4 || acc.length > 500) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(fullPath, acc, depth + 1);
    } else if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase();
      if (!ALLOWED_EXTS.has(ext) || entry.name.startsWith("~$")) continue;
      try {
        const info = await stat(fullPath);
        if (info.size === 0 || info.size > 80 * 1024 * 1024) continue;
        acc.push({
          name: entry.name,
          folder: basename(dirname(fullPath)),
          ext: ext.slice(1),
          sizeBytes: info.size,
          receivedAt: info.mtime.toISOString(),
          fullPath,
        });
      } catch {
        // skip unreadable
      }
    }
  }
}

function tierOf(score: number | null): string {
  if (score === null) return "N/A";
  if (score >= 78) return "A";
  if (score >= 68) return "B+";
  if (score >= 55) return "B";
  if (score >= 35) return "C";
  return "D";
}

export class VcIntakeService {
  private feishuProc: ChildProcess | null = null;
  private feishuReady = false;
  private feishuStartedAt: string | null = null;
  private feishuLastError: string | null = null;
  private feishuLogs: FeishuIntakeLog[] = [];
  private readonly pending = new Map<string, Promise<{ dealId: string; companyName: string; screeningRunId: string | null }>>();
  private readonly seenMessages = new Set<string>();
  private cliCheckCache: { checkedAt: number; available: boolean } | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly imports: VcImportService,
    private readonly claims: VcClaimService,
    private readonly agent: VcScreeningAgentService,
    private readonly workspace: VcCompanyWorkspaceService,
    private readonly webBaseUrl = "http://127.0.0.1:5178"
  ) {}

  private configPath(): string {
    return join(this.dataDir, "intake-config.json");
  }

  private async readConfig(): Promise<IntakePersistedConfig> {
    try {
      const parsed = JSON.parse(await readFile(this.configPath(), "utf8")) as IntakePersistedConfig;
      return {
        customWeChatRoots: Array.isArray(parsed.customWeChatRoots) ? parsed.customWeChatRoots.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : [],
        feishuWebhookUrl: typeof parsed.feishuWebhookUrl === "string" && parsed.feishuWebhookUrl.trim() ? parsed.feishuWebhookUrl.trim() : null,
      };
    } catch {
      return { customWeChatRoots: [], feishuWebhookUrl: null };
    }
  }

  private async writeConfig(next: IntakePersistedConfig): Promise<void> {
    await mkdir(this.dataDir, { recursive: true });
    await writeFile(this.configPath(), JSON.stringify(next, null, 2), "utf8");
  }

  private async isLarkCliAvailable(): Promise<boolean> {
    const now = Date.now();
    if (this.cliCheckCache && now - this.cliCheckCache.checkedAt < 30_000) {
      return this.cliCheckCache.available;
    }
    const probe = process.platform === "win32" ? "where" : "which";
    try {
      await execFileAsync(probe, ["lark-cli"], { timeout: 3_000 });
      this.cliCheckCache = { checkedAt: now, available: true };
      return true;
    } catch {
      this.cliCheckCache = { checkedAt: now, available: false };
      return false;
    }
  }

  async setCustomWeChatRoots(customRoots: string[]): Promise<{ roots: string[]; customRoots: string[] }> {
    const cleaned: string[] = [];
    for (const raw of customRoots) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const abs = resolve(trimmed);
      let info;
      try {
        info = await stat(abs);
      } catch {
        throw new VcImportError(`目录不存在或无法访问：${abs}`, 400);
      }
      if (!info.isDirectory()) throw new VcImportError(`路径不是文件夹：${abs}`, 400);
      if (!cleaned.includes(abs)) cleaned.push(abs);
    }
    const cfg = await this.readConfig();
    await this.writeConfig({ ...cfg, customWeChatRoots: cleaned });
    const roots = await resolveWeChatFileRoots(cleaned);
    return { roots, customRoots: cleaned };
  }

  async setFeishuWebhook(webhookUrl: string | null): Promise<Awaited<ReturnType<VcIntakeService["feishuStatus"]>>> {
    const trimmed = (webhookUrl ?? "").trim();
    if (trimmed && !isValidFeishuWebhookUrl(trimmed)) {
      throw new VcImportError("请输入有效的飞书群机器人 Webhook 地址（https://open.feishu.cn/open-apis/bot/v2/hook/...）", 400);
    }
    const cfg = await this.readConfig();
    await this.writeConfig({ ...cfg, feishuWebhookUrl: trimmed || null });
    return this.feishuStatus();
  }

  async pushDigestToFeishuWebhook(dealId: string): Promise<{ ok: boolean; companyName: string }> {
    const cfg = await this.readConfig();
    const url = cfg.feishuWebhookUrl?.trim();
    if (!url || !isValidFeishuWebhookUrl(url)) {
      throw new VcImportError("尚未配置有效的飞书群机器人 Webhook 地址", 400);
    }
    const digest = this.buildScreeningDigest(dealId);
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        msg_type: "text",
        content: { text: digest.markdown.replace(/\*\*/g, "") },
      }),
    });
    if (!res.ok) {
      throw new VcImportError(`飞书 Webhook 推送失败（HTTP ${res.status}）`, 502);
    }
    const body = (await res.json().catch(() => ({}))) as { code?: number; StatusCode?: number; msg?: string };
    if ((body.code != null && body.code !== 0) || (body.StatusCode != null && body.StatusCode !== 0)) {
      throw new VcImportError(`飞书 Webhook 返回异常：${body.msg ?? JSON.stringify(body)}`, 502);
    }
    return { ok: true, companyName: digest.companyName };
  }

  async listWeChatFiles(limit = 30): Promise<{ roots: string[]; customRoots: string[]; items: WeChatFileEntry[] }> {
    const cfg = await this.readConfig();
    const customRoots = cfg.customWeChatRoots ?? [];
    const roots = await resolveWeChatFileRoots(customRoots);
    const collected: WeChatFileEntry[] = [];
    for (const root of roots) {
      await walkFiles(root, collected);
    }
    collected.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
    return { roots, customRoots, items: collected.slice(0, Math.max(1, Math.min(100, limit))) };
  }

  buildScreeningDigest(dealId: string): ScreeningDigest {
    const ws = this.workspace.company(dealId);
    const deal = ws.deal;
    const latestRun = ws.runs.find(r => r.id === deal.latestRunId && r.status === "completed");
    const coverage = Math.round(deal.evidenceCoverage ?? 0);
    const checkOnly = !latestRun || !latestRun.model || latestRun.model.startsWith("local-evidence-constrained") || deal.screeningScore == null;
    const tier = checkOnly ? "" : tierOf(deal.screeningScore);
    const vZh = !latestRun ? "待核对" : checkOnly ? "仅核对材料" : verdictZh(deal.suggestedResult);
    const vEn = !latestRun ? "Pending" : checkOnly ? "Evidence review only" : verdictEn(deal.suggestedResult);
    const spikes = checkOnly ? [] : (deal.spikes?.map((s) => s.label) ?? []).slice(0, 2);
    const fatalPool: string[] = [
      ...ws.conflicts.map((c) => `核实 ${c.metricKey.toUpperCase()}（${c.periodLabel}）的不同口径`),
      ...deal.redFlags.slice(0, 3).map((flag) => `红旗核查：${flag}`),
      ...(latestRun?.criteria ?? [])
        .filter((c) => c.rawScore !== null && c.rawScore <= 1)
        .sort((a, b) => (a.rawScore ?? 0) - (b.rawScore ?? 0))
        .map((c) => `低分项「${c.label}」(${c.rawScore}/4)：${c.rationale.slice(0, 60)}`),
      ...[...new Set((latestRun?.criteria ?? []).filter((c) => c.rawScore === null).flatMap((c) => c.missingInformation))].map(formatMissingQuestion),
    ];
    const topQuestions = [...new Set(fatalPool.filter(Boolean))].slice(0, 3);

    const markdown = [
      checkOnly
        ? `**${deal.companyName}** 初筛速报：${vZh}（资料覆盖率 ${coverage}%）`
        : `**${deal.companyName}** 初筛速报：${vZh}（评级 **${tier}** · 覆盖率 ${coverage}%）`,
      checkOnly ? "- 仅反映材料覆盖情况，未作投资评级。" : null,
      spikes.length ? `- 亮点长板：${spikes.join("、")}` : null,
      ws.conflicts.length ? `- 数据冲突：发现 **${ws.conflicts.length}** 处口径不一致` : null,
      topQuestions.length
        ? `- **待核实问题**：\n${topQuestions.map((q, i) => `  ${i + 1}. ${q}`).join("\n")}`
        : "- 暂未提取到待核实问题，请复核原件。",
      `- 完整一页纸与原文溯源：${this.webBaseUrl}/?deal=${deal.id}`,
    ]
      .filter(Boolean)
      .join("\n");

    return {
      dealId: deal.id,
      companyName: deal.companyName,
      tier,
      score: checkOnly ? null : deal.screeningScore,
      coverage,
      verdict: checkOnly ? null : deal.suggestedResult,
      verdictLabelZh: vZh,
      verdictLabelEn: vEn,
      conflictsCount: ws.conflicts.length,
      spikes,
      topQuestions,
      markdown,
    };
  }

  async ingestUploadWithDigest(input: {
    filename: string;
    buffer: Buffer;
    actor?: string;
  }): Promise<{ dealId: string; companyName: string; screeningRunId: string | null; digest: ScreeningDigest }> {
    const res = await this.ingestBufferAsDeal({
      filename: input.filename,
      buffer: input.buffer,
      actor: input.actor || "inbox-triage",
      autoScreen: true,
      waitForScreen: true,
    });
    return { ...res, digest: this.buildScreeningDigest(res.dealId) };
  }

  async importFromWeChatFile(input: { fullPath: string; autoScreen?: boolean; actor?: string }): Promise<{ dealId: string; companyName: string; screeningRunId: string | null; digest?: ScreeningDigest }> {
    const cfg = await this.readConfig();
    const roots = await resolveWeChatFileRoots(cfg.customWeChatRoots ?? []);
    const target = resolve(input.fullPath);
    const allowed = roots.some((root) => {
      const rel = relative(root, target);
      return rel !== "" && !rel.startsWith("..") && !rel.includes("..\\");
    });
    if (!allowed) throw new VcImportError("vc_wechat_path_not_allowed", 403);
    const buffer = await readFile(target);
    const filename = basename(target);
    const autoScreen = input.autoScreen ?? true;
    const res = await this.ingestBufferAsDeal({
      filename,
      buffer,
      actor: input.actor || "wechat-intake",
      autoScreen,
      waitForScreen: autoScreen,
    });
    return autoScreen ? { ...res, digest: this.buildScreeningDigest(res.dealId) } : res;
  }

  async feishuStatus() {
    const [cliAvailable, cfg] = await Promise.all([this.isLarkCliAvailable(), this.readConfig()]);
    return {
      running: Boolean(this.feishuProc && !this.feishuProc.killed),
      ready: this.feishuReady,
      cliAvailable,
      webhookConfigured: Boolean(cfg.feishuWebhookUrl && isValidFeishuWebhookUrl(cfg.feishuWebhookUrl)),
      webhookMasked: maskWebhookUrl(cfg.feishuWebhookUrl),
      startedAt: this.feishuStartedAt,
      lastError: this.feishuLastError,
      recentImports: this.feishuLogs.slice(0, 20),
    };
  }

  async startFeishuListener(): Promise<Awaited<ReturnType<VcIntakeService["feishuStatus"]>>> {
    if (this.feishuProc && !this.feishuProc.killed) return this.feishuStatus();
    const cliAvailable = await this.isLarkCliAvailable();
    if (!cliAvailable) {
      this.feishuLastError = "未在本机检测到 lark-cli：实时监听飞书消息需先安装并登录 lark-cli；如无需自动收件，可直接使用上方免 CLI 的「飞书群机器人 Webhook」推送速报。";
      return this.feishuStatus();
    }
    this.feishuLastError = null;
    this.feishuReady = false;
    this.feishuStartedAt = new Date().toISOString();

    const child = spawn("lark-cli", ["event", "consume", "im.message.receive_v1", "--as", "bot"], {
      shell: true,
      stdio: ["pipe", "pipe", "pipe"],
      cwd: this.dataDir,
    });
    this.feishuProc = child;

    let stdoutBuf = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        void this.handleFeishuEventLine(line).catch((err) => {
          this.feishuLastError = err instanceof Error ? err.message : String(err);
        });
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (text.includes("[event] ready")) {
        this.feishuReady = true;
      } else if (text.includes('"ok":false') || text.toLowerCase().includes("error")) {
        this.feishuLastError = text.trim().slice(0, 300);
      }
    });

    child.on("exit", () => {
      this.feishuProc = null;
      this.feishuReady = false;
    });

    return this.feishuStatus();
  }

  async stopFeishuListener(): Promise<Awaited<ReturnType<VcIntakeService["feishuStatus"]>>> {
    if (this.feishuProc && !this.feishuProc.killed) {
      // Graceful shutdown per lark-event contract: close stdin, then SIGTERM (never kill -9).
      try { this.feishuProc.stdin?.end(); } catch { /* ignore */ }
      try { this.feishuProc.kill("SIGTERM"); } catch { /* ignore */ }
    }
    this.feishuProc = null;
    this.feishuReady = false;
    return this.feishuStatus();
  }

  private async handleFeishuEventLine(line: string): Promise<void> {
    let payload: any;
    try {
      payload = JSON.parse(line);
    } catch {
      return;
    }
    const msg = payload?.event?.message ?? payload?.message ?? payload?.data?.message;
    if (!msg || msg.message_type !== "file" && msg.msg_type !== "file") return;
    const messageId: string | undefined = msg.message_id;
    if (!messageId || this.seenMessages.has(messageId)) return;
    this.seenMessages.add(messageId);

    let content: { file_key?: string; file_name?: string } = {};
    try {
      content = typeof msg.content === "string" ? JSON.parse(msg.content) : (msg.content ?? {});
    } catch {
      return;
    }
    const fileKey = content.file_key;
    const filename = content.file_name || `${fileKey || "deck"}.pdf`;
    if (!fileKey || !ALLOWED_EXTS.has(extname(filename).toLowerCase())) return;

    const dlDir = join(this.dataDir, "feishu-downloads");
    await mkdir(dlDir, { recursive: true });
    const safeName = `${Date.now()}-${filename.replace(/[^a-zA-Z0-9._\u4e00-\u9fff-]/g, "_")}`;
    const relOutput = join("feishu-downloads", safeName);
    const absOutput = join(this.dataDir, relOutput);

    try {
      await execFileAsync(
        "lark-cli",
        ["im", "+messages-resources-download", "--as", "bot", "--message-id", messageId, "--file-key", fileKey, "--type", "file", "--output", relOutput],
        { cwd: this.dataDir, shell: true, timeout: 60_000 }
      );
      const buffer = await readFile(absOutput);
      const result = await this.ingestBufferAsDeal({
        filename,
        buffer,
        actor: "feishu-bot",
        autoScreen: true,
        waitForScreen: true,
      });

      const digest = this.buildScreeningDigest(result.dealId);

      await execFileAsync(
        "lark-cli",
        ["im", "+messages-reply", "--as", "bot", "--message-id", messageId, "--markdown", digest.markdown],
        { cwd: this.dataDir, shell: true, timeout: 30_000 }
      ).catch(() => undefined);

      this.feishuLogs.unshift({
        at: new Date().toISOString(),
        filename,
        companyName: digest.companyName,
        dealId: digest.dealId,
        status: "screened",
        detail: [digest.verdictLabelZh, digest.tier && "评级 " + digest.tier, "覆盖率 " + digest.coverage + "%"].filter(Boolean).join(" · "),
      });
    } catch (err) {
      this.feishuLogs.unshift({
        at: new Date().toISOString(),
        filename,
        companyName: filename,
        dealId: "",
        status: "failed",
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      await rm(absOutput, { force: true }).catch(() => undefined);
    }
  }

  private async ingestBufferAsDeal(input: { filename: string; buffer: Buffer; actor: string; autoScreen: boolean; waitForScreen: boolean }) {
    const key = createHash("sha256").update(input.buffer).digest("hex");
    const active = this.pending.get(key);
    if (active) return active;
    const task = this.importOnce(input);
    this.pending.set(key, task);
    try { return await task; } finally { this.pending.delete(key); }
  }

  private async importOnce(input: {
    filename: string;
    buffer: Buffer;
    actor: string;
    autoScreen: boolean;
    waitForScreen: boolean;
  }): Promise<{ dealId: string; companyName: string; screeningRunId: string | null }> {
    const existing = this.imports.existingIntake(input.buffer);
    if (existing) {
      const ws = this.workspace.company(existing);
      let screeningRunId = ws.deal.latestRunId;
      if (input.autoScreen && !screeningRunId) {
        this.claims.analyzeDeal(existing, input.actor);
        const run = this.agent.create({ dealId: existing, actor: input.actor });
        await this.agent.execute(run.id, input.actor);
        screeningRunId = run.id;
      }
      return { dealId: existing, companyName: ws.deal.companyName, screeningRunId };
    }
    const preview = await this.imports.previewProfile(input.filename, input.buffer);
    const companyName = preview?.name?.trim() || basename(input.filename, extname(input.filename));
    const existingCompanyId = preview?.duplicate?.id;

    const created = this.imports.createCompanyDeal({
      ...(existingCompanyId ? { existingCompanyId } : { name: companyName }),
      stage: preview?.stage || "Seed",
      roundName: preview?.roundName || preview?.stage || "Seed",
      ...(preview?.sector ? { sector: preview.sector } : {}),
      ...(preview?.geography ? { geography: preview.geography } : {}),
      ...(preview?.defaultCheckSize != null ? { requestedCheckSize: preview.defaultCheckSize } : {}),
      actor: input.actor,
    });

    const material = await this.imports.uploadMaterial({
      dealId: created.dealId,
      filename: input.filename,
      buffer: input.buffer,
      uploadedBy: input.actor,
    });
    if (material.processingStatus === "failed") throw new VcImportError("vc_profile_unreadable", 422);
    this.claims.analyzeDeal(created.dealId, input.actor);

    let screeningRunId: string | null = null;
    if (input.autoScreen) {
      if (input.waitForScreen) {
        const run = this.agent.create({ dealId: created.dealId, actor: input.actor });
        await this.agent.execute(run.id, input.actor);
        screeningRunId = run.id;
      } else {
        const run = this.agent.start({ dealId: created.dealId, actor: input.actor });
        screeningRunId = run.id;
      }
    }
    return { dealId: created.dealId, companyName, screeningRunId };
  }
}
