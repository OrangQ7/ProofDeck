import { createHash } from "node:crypto";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import { basename, delimiter, extname, isAbsolute, join } from "node:path";
import { accessSync, constants, statSync } from "node:fs";
import { promisify } from "node:util";
import { ALLOWED_EXTS, LocalInbox, MAX_BYTES } from "./local-inbox.js";
export type { WeChatFileEntry } from "./local-inbox.js";

import { VcImportError, type VcImportService } from "./import-service.js";
import type { VcClaimService } from "./claim-service.js";
import type { VcScreeningAgentService } from "./screening-agent-service.js";
import type { VcCompanyWorkspaceService } from "./workspace-service.js";

const execFileAsync = promisify(execFile);

// Use a native executable. Never pass document content or message IDs through a shell.
export function findLarkCli(path = process.env.PATH ?? "", win = process.platform === "win32") {
  for (const raw of path.split(delimiter)) {
    const dir = raw.replace(/^"|"$/g, "");
    if (!isAbsolute(dir)) continue;
    const candidates = win
      ? [join(dir, "lark-cli.exe"), join(dir, "node_modules", "@larksuite", "cli", "bin", "lark-cli.exe")]
      : [join(dir, "lark-cli")];
    for (const file of candidates) {
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile()) return file;
      } catch { /* Continue searching PATH. */ }
    }
  }
  return null;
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
  coverage: number | null;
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

const FEISHU_WEBHOOK_RE = /^https:\/\/open\.(?:feishu\.cn|larksuite\.com)\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]{8,}$/;

export function isValidFeishuWebhookUrl(url: string): boolean {
  return FEISHU_WEBHOOK_RE.test(url.trim());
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

  private readonly inbox: LocalInbox;
  requireReview=()=>false;

  constructor(
    private readonly dataDir: string,
    private readonly imports: VcImportService,
    private readonly claims: VcClaimService,
    private readonly agent: VcScreeningAgentService,
    private readonly workspace: VcCompanyWorkspaceService,
    private readonly webBaseUrl = "http://127.0.0.1:" + (process.env.VC_WEB_PORT || 5178)
  ) {
    this.inbox = new LocalInbox(dataDir);
  }

  listWeChatFiles(limit = 30) { return this.inbox.list(limit); }
  setCustomWeChatRoots(roots: string[]) { return this.inbox.configure(roots); }

  buildScreeningDigest(dealId: string): ScreeningDigest {
    const ws = this.workspace.company(dealId);
    const deal = ws.deal;
    const storedRun = ws.runs.find(r => r.id === deal.latestRunId && r.status === "completed");
    const usable = new Set(ws.evidence.filter(row => !row.disabledAt && row.aiProcessingAllowed !== false && row.storageAllowed !== false).map(row => row.id));
    const stale = storedRun?.criteria.some(criterion => criterion.unavailableEvidenceCount > 0
      || criterion.evidenceIds.some(id => !usable.has(id))) ?? false;
    const latestRun = stale ? undefined : storedRun;
    const coverage = latestRun ? Math.round(deal.evidenceCoverage ?? 0) : null;
    const checkOnly = !latestRun || !latestRun.model || latestRun.model.startsWith("local-evidence-constrained") || deal.screeningScore == null;
    const tier = checkOnly ? "" : tierOf(deal.screeningScore);
    const vZh = stale ? "引用已变化，请更新初筛" : !latestRun ? "仅核对原文" : checkOnly ? "仅核对材料" : verdictZh(deal.suggestedResult);
    const vEn = stale ? "Sources changed; refresh screening" : !latestRun ? "Source review only" : checkOnly ? "Evidence review only" : verdictEn(deal.suggestedResult);
    const spikes = checkOnly ? [] : (deal.spikes?.map((s) => s.label) ?? []).slice(0, 2);
    const fatalPool: string[] = [
      ...ws.conflicts.map((c) => `核实 ${c.metricKey.toUpperCase()}（${c.periodLabel}）的不同口径`),
      ...(stale ? [] : deal.redFlags.slice(0, 3).map((flag) => `红旗核查：${flag}`)),
      ...(latestRun?.criteria ?? [])
        .filter((c) => c.rawScore !== null && c.rawScore <= 1)
        .sort((a, b) => (a.rawScore ?? 0) - (b.rawScore ?? 0))
        .map((c) => `低分项「${c.label}」(${c.rawScore}/4)：${c.rationale.slice(0, 60)}`),
      ...[...new Set((latestRun?.criteria ?? []).filter((c) => c.rawScore === null).flatMap((c) => c.missingInformation))].map(formatMissingQuestion),
    ];
    const topQuestions = [...new Set(fatalPool.filter(Boolean))].slice(0, 3);

    const markdown = [
      stale ? `**${deal.companyName}** 材料引用有变 · 本次不转发旧评分或建议，请复跑初筛` :
      !latestRun ? `**${deal.companyName}** 材料核对 · 未运行早期项目评分` : checkOnly
        ? `**${deal.companyName}** 初筛速报：${vZh}（资料覆盖率 ${coverage}%）`
        : `**${deal.companyName}** 初筛速报：${vZh}（评级 **${tier}** · 覆盖率 ${coverage}%）`,
      latestRun && checkOnly ? "- 仅反映材料覆盖情况，未作投资评级。" : null,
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

  async reviewFile(path:string){
    const buffer=await this.inbox.read(path)
    return {name:basename(path),data:buffer.toString("base64")}
  }
  async importFromWeChatFile(input: { fullPath: string; autoScreen?: boolean; actor?: string }): Promise<{ dealId: string; companyName: string; screeningRunId: string | null; digest?: ScreeningDigest }> {
    const buffer = await this.inbox.read(input.fullPath);
    const filename = basename(input.fullPath);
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

  async setFeishuWebhook(webhookUrl: string | null): Promise<Awaited<ReturnType<VcIntakeService["feishuStatus"]>>> {
    const trimmed = (webhookUrl ?? "").trim();
    if (trimmed && !isValidFeishuWebhookUrl(trimmed)) {
      throw new VcImportError("请输入有效的飞书群机器人 Webhook 地址（https://open.feishu.cn/open-apis/bot/v2/hook/...）", 400);
    }
    await this.inbox.saveWebhook(trimmed || null);
    return this.feishuStatus();
  }

  async pushDigestToFeishuWebhook(dealId: string): Promise<{ ok: boolean; companyName: string }> {
    const url = (await this.inbox.webhook())?.trim();
    if (!url || !isValidFeishuWebhookUrl(url)) {
      throw new VcImportError("尚未配置有效的飞书群机器人 Webhook 地址", 400);
    }
    const digest = this.buildScreeningDigest(dealId);
    const res = await fetch(url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(12000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        msg_type: "text",
        content: { text: digest.markdown.split("\n").filter(line => !line.includes(this.webBaseUrl)).join("\n").replace(/\*\*/g, "") },
      }),
    });
    if (!res.ok) {
      throw new VcImportError(`飞书 Webhook 推送失败（HTTP ${res.status}）`, 502);
    }
    const body = (await res.json().catch(() => ({}))) as { code?: number; StatusCode?: number; msg?: string };
    if (!body || (body.code == null && body.StatusCode == null) || (body.code != null && body.code !== 0) || (body.StatusCode != null && body.StatusCode !== 0)) {
      throw new VcImportError("vc_feishu_webhook_rejected", 502);
    }
    return { ok: true, companyName: digest.companyName };
  }

  async feishuStatus() {
    const url = await this.inbox.webhook();
    const webhookConfigured = Boolean(url && isValidFeishuWebhookUrl(url));
    return {
      webhookConfigured,
      webhookMasked: webhookConfigured && url ? new URL(url).origin + "/…/" + url.slice(-4) : null,
      cliAvailable: Boolean(this.feishuProc || findLarkCli()),
      running: Boolean(this.feishuProc && !this.feishuProc.killed),
      ready: this.feishuReady,
      startedAt: this.feishuStartedAt,
      lastError: this.feishuLastError,
      recentImports: this.feishuLogs.slice(0, 20),
    };
  }

  async startFeishuListener() {
    if(this.requireReview())throw new VcImportError("manual_review_required",409,{message:"AI 模式仅支持手动选择材料。Select files manually in AI mode."})
    if (this.feishuProc && !this.feishuProc.killed) return this.feishuStatus();
    const cli = findLarkCli();
    if (!cli) return this.feishuStatus();
    this.feishuLastError = null;
    this.feishuReady = false;
    this.feishuStartedAt = new Date().toISOString();

    const child = spawn(cli, ["event", "consume", "im.message.receive_v1", "--as", "bot"], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      cwd: this.dataDir,
    });
    this.feishuProc = child;

    child.on("error", () => {
      if (this.feishuProc !== child) return;
      this.feishuProc = null;
      this.feishuReady = false;
      this.feishuLastError = "Unable to start lark-cli. Check the installation and bot permissions.";
    });
    child.stdout?.setEncoding("utf8");
    let stdoutBuf = "";
    child.stdout?.on("data", (chunk: string) => {
      if (this.feishuProc !== child) return;
      stdoutBuf += chunk;
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        void this.handleFeishuEventLine(line, cli).catch((err) => {
          this.feishuLastError = err instanceof Error ? err.message : String(err);
        });
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (this.feishuProc !== child) return;
      const text = chunk.toString("utf8");
      if (text.includes("[event] ready")) {
        this.feishuReady = true;
      } else if (text.includes('"ok":false') || text.toLowerCase().includes("error")) {
        this.feishuLastError = text.trim().slice(0, 300);
      }
    });

    child.on("exit", () => {
      if (this.feishuProc !== child) return;
      this.feishuLastError ||= "lark-cli stopped. Check bot authorization and event subscriptions.";
      this.feishuProc = null;
      this.feishuReady = false;
    });

    return this.feishuStatus();
  }

  async stopFeishuListener() {
    if (this.feishuProc && !this.feishuProc.killed) {
      // Graceful shutdown per lark-event contract: close stdin, then SIGTERM (never kill -9).
      try { this.feishuProc.stdin?.end(); } catch { /* ignore */ }
      try { this.feishuProc.kill("SIGTERM"); } catch { /* ignore */ }
    }
    this.feishuProc = null;
    this.feishuReady = false;
    return this.feishuStatus();
  }

  private async handleFeishuEventLine(line: string, cli: string): Promise<void> {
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
        cli,
        ["im", "+messages-resources-download", "--as", "bot", "--message-id", messageId, "--file-key", fileKey, "--type", "file", "--output", relOutput],
        { cwd: this.dataDir, windowsHide: true, timeout: 60_000 }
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
        cli,
        ["im", "+messages-reply", "--as", "bot", "--message-id", messageId, "--markdown", digest.markdown],
        { cwd: this.dataDir, windowsHide: true, timeout: 30_000 }
      ).catch(() => undefined);

      this.feishuLogs.unshift({
        at: new Date().toISOString(),
        filename,
        companyName: digest.companyName,
        dealId: digest.dealId,
        status: result.screeningRunId ? "screened" : "imported",
        detail: [digest.verdictLabelZh, digest.tier && "评级 " + digest.tier, digest.coverage !== null && "覆盖率 " + digest.coverage + "%"].filter(Boolean).join(" · "),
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
    if(this.requireReview())throw new VcImportError("manual_review_required",409,{message:"AI 模式请在项目库确认发送。Open Deals to review before sending."})
    if (!ALLOWED_EXTS.has(extname(input.filename).toLowerCase())) throw new VcImportError("vc_profile_unsupported_file");
    if (!input.buffer.length || input.buffer.length > MAX_BYTES) throw new VcImportError("vc_intake_size", 413);
    const key = createHash("sha256").update(input.buffer).digest("hex");
    const active = this.pending.get(key);
    if (active) return active;
    const task = this.importOnce(input);
    this.pending.set(key, task);
    try { return await task; } finally { this.pending.delete(key); }
  }

  private async screenIfSupported(dealId: string, actor: string, wait: boolean) {
    try {
      const run = wait ? this.agent.create({ dealId, actor }) : this.agent.start({ dealId, actor });
      if (wait) await this.agent.execute(run.id, actor);
      return run.id;
    } catch (e) {
      // Filings and unconfirmed stages have evidence but no early-stage rubric.
      if (e instanceof VcImportError && e.code === "vc_stage_outside_templates") return null;
      throw e;
    }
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
        screeningRunId = await this.screenIfSupported(existing, input.actor, input.waitForScreen);
      }
      return { dealId: existing, companyName: ws.deal.companyName, screeningRunId };
    }
    const preview = await this.imports.previewProfile(input.filename, input.buffer);
    const companyName = preview?.name?.trim() || basename(input.filename, extname(input.filename));
    const existingCompanyId = preview?.duplicate?.id;

    const created = this.imports.createCompanyDeal({
      ...(existingCompanyId ? { existingCompanyId } : { name: companyName }),
      stage: preview?.stage || "Unknown",
      roundName: preview?.roundName || preview?.stage || "Unknown",
      ...(preview?.sector ? { sector: preview.sector } : {}),
      ...(preview?.geography ? { geography: preview.geography } : {}),
      // A fund default is a suggestion for the manual form, not an analyst decision
      // or a company disclosure. Fast triage must leave the project cheque unset.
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

    const screeningRunId = input.autoScreen
      ? await this.screenIfSupported(created.dealId, input.actor, input.waitForScreen)
      : null;
    return { dealId: created.dealId, companyName, screeningRunId };
  }
}
