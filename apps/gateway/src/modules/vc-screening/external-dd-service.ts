import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

import { VcImportError } from "./import-service.js";
import type { VcClaimService } from "./claim-service.js";
import { PUBLIC_LEAD_SOURCE_KIND, isPublicLead } from "./evidence-service.js";

export type DdWorkstream = "commercial" | "financial" | "technology" | "team" | "legal";

export interface ExternalFinding {
  workstream: DdWorkstream;
  title: string;
  url: string;
  snippet: string;
  source: "website" | "duckduckgo" | "github" | "wikipedia";
}

export interface DdChecklistItem {
  id: string;
  workstream: DdWorkstream;
  priority: "P0" | "P1";
  item: string;
  status: "covered" | "missing" | "red_flag";
  note: string;
}

export interface ExternalDdFetcher {
  fetchSignals(input: { companyName: string; website: string | null; sector: string | null; geography: string | null }): Promise<ExternalFinding[]>;
}

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 8_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) EverRoom-VC-DD/1.0",
        accept: "text/html,application/json;q=0.9,*/*;q=0.8",
        ...(init.headers ?? {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function searchDuckDuckGo(query: string, workstream: DdWorkstream, limit = 3): Promise<ExternalFinding[]> {
  try {
    const res = await fetchWithTimeout(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`);
    if (!res.ok) return [];
    const html = await res.text();
    const findings: ExternalFinding[] = [];
    const linkPattern = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    const snippetPattern = /<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>|<div[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/div>/gi;
    const links = [...html.matchAll(linkPattern)];
    const snippets = [...html.matchAll(snippetPattern)];
    for (let i = 0; i < Math.min(limit, links.length); i += 1) {
      let url = links[i]![1] ?? "";
      const uddg = /[?&]uddg=([^&]+)/.exec(url);
      if (uddg) url = decodeURIComponent(uddg[1]!);
      const title = stripHtml(links[i]![2] ?? "");
      const snippet = stripHtml((snippets[i]?.[1] ?? snippets[i]?.[2] ?? "")).slice(0, 360);
      if (url.startsWith("http") && title) {
        findings.push({ workstream, title, url, snippet: snippet || title, source: "duckduckgo" });
      }
    }
    return findings;
  } catch {
    return [];
  }
}

async function searchWikipedia(query: string, workstream: DdWorkstream): Promise<ExternalFinding[]> {
  try {
    const res = await fetchWithTimeout(
      `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(query)}&limit=2&namespace=0&format=json`
    );
    if (!res.ok) return [];
    const data = (await res.json()) as [string, string[], string[], string[]];
    const titles = data[1] ?? [];
    const descs = data[2] ?? [];
    const urls = data[3] ?? [];
    return titles
      .map((title, i) => ({
        workstream,
        title,
        url: urls[i] ?? "",
        snippet: descs[i] || title,
        source: "wikipedia" as const,
      }))
      .filter((item) => item.url.startsWith("http") && item.snippet.length > 10);
  } catch {
    return [];
  }
}

async function searchGitHub(companyName: string): Promise<ExternalFinding[]> {
  try {
    const cleanName = companyName.replace(/[^\w\s-]/g, " ").trim();
    if (!cleanName || cleanName.length < 2) return [];
    const res = await fetchWithTimeout(
      `https://api.github.com/search/repositories?q=${encodeURIComponent(cleanName)}&sort=stars&per_page=2`,
      { headers: { accept: "application/vnd.github+json" } }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: Array<{ full_name: string; html_url: string; description: string | null; stargazers_count: number; language: string | null }> };
    return (data.items ?? []).slice(0, 2).map((repo) => ({
      workstream: "technology" as const,
      title: `GitHub: ${repo.full_name} (${repo.stargazers_count} stars)`,
      url: repo.html_url,
      snippet: `${repo.description || "Public repository"} · Primary language: ${repo.language ?? "unknown"} · Stars: ${repo.stargazers_count}`,
      source: "github" as const,
    }));
  } catch {
    return [];
  }
}

async function fetchWebsiteSignal(website: string): Promise<ExternalFinding | null> {
  try {
    const normalized = /^https?:\/\//i.test(website) ? website : `https://${website}`;
    const res = await fetchWithTimeout(normalized);
    if (!res.ok) return null;
    const html = await res.text();
    const title = stripHtml(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? normalized);
    const metaDesc = /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1] ?? "";
    const bodyExcerpt = stripHtml(html).slice(0, 320);
    return {
      workstream: "commercial",
      title: `Official Website: ${title}`,
      url: normalized,
      snippet: (metaDesc || bodyExcerpt).slice(0, 360),
      source: "website",
    };
  } catch {
    return null;
  }
}

export class PublicWebExternalDdFetcher implements ExternalDdFetcher {
  async fetchSignals(input: { companyName: string; website: string | null; sector: string | null; geography: string | null }): Promise<ExternalFinding[]> {
    const sector = input.sector?.trim() || "AI software";
    const geo = input.geography?.trim() || "";
    const tasks: Array<Promise<ExternalFinding[]>> = [
      searchDuckDuckGo(`"${input.companyName}" funding OR product OR customers`, "commercial", 3),
      searchDuckDuckGo(`${sector} competitors market leaders ${geo}`.trim(), "commercial", 3),
      searchGitHub(input.companyName),
      searchWikipedia(sector, "commercial"),
    ];
    if (input.website) {
      tasks.unshift(fetchWebsiteSignal(input.website).then((item) => (item ? [item] : [])));
    }
    const settled = await Promise.all(tasks);
    const seen = new Set<string>();
    return settled
      .flat()
      .filter((item) => {
        if (!item.url || seen.has(item.url)) return false;
        seen.add(item.url);
        return true;
      })
      .slice(0, 10);
  }
}

export class VcExternalDdService {
  constructor(
    private readonly sqlite: Database.Database,
    private readonly claims: VcClaimService,
    private readonly fetcher: ExternalDdFetcher = new PublicWebExternalDdFetcher()
  ) {}

  async runExternalDd(dealId: string, actor = "web-user"): Promise<{ created: number; findings: ExternalFinding[]; checklist: DdChecklistItem[] }> {
    const deal = this.sqlite
      .prepare("SELECT d.id,d.fund_id,d.stage,c.name company_name,c.website,c.sector,c.geography FROM deals d JOIN companies c ON c.id=d.company_id WHERE d.id=? AND d.deleted_at IS NULL")
      .get(dealId) as { id: string; fund_id: string; stage: string; company_name: string; website: string | null; sector: string | null; geography: string | null } | undefined;
    if (!deal) throw new VcImportError("vc_deal_not_found", 404);

    const findings = await this.fetcher.fetchSignals({
      companyName: deal.company_name,
      website: deal.website,
      sector: deal.sector,
      geography: deal.geography,
    });

    const now = Date.now();
    let created = 0;

    if (findings.length > 0) {
      const materialTitle = `External Public DD (${new Date(now).toISOString().slice(0, 10)})`;
      const existingMat = this.sqlite
        .prepare("SELECT id,current_version FROM deal_materials WHERE deal_id=? AND source_kind='web' AND title=? AND deleted_at IS NULL")
        .get(dealId, materialTitle) as { id: string; current_version: number } | undefined;

      const parsedText = findings.map((f) => `[${f.workstream.toUpperCase()}] ${f.title}\nURL: ${f.url}\n${f.snippet}`).join("\n\n");
      const contentHash = hash(parsedText);

      this.sqlite.transaction(() => {
        let materialId = existingMat?.id ?? randomUUID();
        const version = existingMat ? existingMat.current_version + 1 : 1;
        if (existingMat) {
          this.sqlite
            .prepare("UPDATE deal_materials SET current_version=?,processing_status='ready',updated_at=? WHERE id=?")
            .run(version, now, materialId);
        } else {
          this.sqlite
            .prepare("INSERT INTO deal_materials(id,deal_id,source_kind,source_ref,title,material_type,current_version,rights_class,ai_processing_allowed,storage_allowed,uploaded_by,processing_status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
            .run(materialId, dealId, "web", `web://external-dd/${dealId}`, materialTitle, "note", version, "public", 1, 1, actor, "ready", now, now);
        }

        const sourceVersionId = randomUUID();
        this.sqlite
          .prepare("INSERT INTO source_versions(id,deal_material_id,version,content_hash,mime_type,byte_size,ingested_at,metadata,parsed_content_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
          .run(sourceVersionId, materialId, version, contentHash, "text/markdown", Buffer.byteLength(parsedText, "utf8"), now, JSON.stringify({ parser: "vc-external-dd-v1", parsedText, findingCount: findings.length }), contentHash, now, now);

        const insertEv = this.sqlite.prepare(
          "INSERT OR IGNORE INTO evidence_items(id,source_version_id,location_type,location_value,quoted_text,evidence_type,ingested_at,content_hash,block_index,locator_metadata,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)"
        );
        findings.forEach((f, idx) => {
          const quote = `[${f.workstream.toUpperCase()}] ${f.title} — ${f.snippet}`;
          const evHash = hash(`${sourceVersionId}\nurl-fragment\n${f.url}\nexternal_evidence\n${quote}`);
          created += insertEv.run(
            randomUUID(),
            sourceVersionId,
            "url-fragment",
            f.url,
            quote,
            "external_evidence",
            now,
            evHash,
            idx,
            JSON.stringify({ workstream: f.workstream, url: f.url, title: f.title, source: f.source }),
            actor,
            now,
            now
          ).changes;
        });

        this.sqlite
          .prepare("INSERT INTO audit_events(id,fund_id,deal_id,actor,action,entity_type,entity_id,after_value,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
          .run(randomUUID(), deal.fund_id, dealId, actor, "deal.external_dd_completed", "deal", dealId, JSON.stringify({ findings: findings.length, created }), now, now, now);
      })();

      this.claims.analyzeDeal(dealId, actor);
    }

    return { created, findings, checklist: this.checklist(dealId) };
  }

  /** Institutional DD checklist aligned with Anthropic dd-checklist workstreams, cross-referenced against the deal's live data room. */
  checklist(dealId: string): DdChecklistItem[] {
    const deal = this.sqlite
      .prepare("SELECT d.id,d.stage,c.sector FROM deals d JOIN companies c ON c.id=d.company_id WHERE d.id=? AND d.deleted_at IS NULL")
      .get(dealId) as { id: string; stage: string; sector: string | null } | undefined;
    if (!deal) throw new VcImportError("vc_deal_not_found", 404);

    const evTexts = (
      this.sqlite
        .prepare("SELECT ei.quoted_text,ei.evidence_type,dm.source_kind FROM evidence_items ei JOIN source_versions sv ON sv.id=ei.source_version_id JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE dm.deal_id=? AND dm.deleted_at IS NULL AND ei.disabled_at IS NULL")
        .all(dealId) as Array<{ quoted_text: string; evidence_type: string; source_kind: string }>
    );
    // Search hits only show a topic was looked up; data-room coverage is judged on the deal's own materials.
    const fullText = evTexts.filter((e) => !isPublicLead(e.source_kind, e.evidence_type)).map((e) => e.quoted_text).join("\n");
    const hasExternal = evTexts.some((e) => e.source_kind === PUBLIC_LEAD_SOURCE_KIND);
    const openConflicts = (
      this.sqlite.prepare("SELECT metric_key FROM claim_conflicts WHERE deal_id=? AND status='open'").all(dealId) as Array<{ metric_key: string }>
    ).map((r) => r.metric_key);

    const sectorLower = (deal.sector ?? "").toLowerCase();
    const isHardware = /hardware|robot|chip|硬件|机器人/.test(sectorLower);

    const rules: Array<{ id: string; workstream: DdWorkstream; priority: "P0" | "P1"; item: string; pattern: RegExp; conflictMetrics?: string[] }> = [
      { id: "fin-qoe", workstream: "financial", priority: "P0", item: "Revenue / ARR quality & recurring vs. one-off split", pattern: /\b(?:arr|mrr|revenue)\b|收入|营收|订阅/i, conflictMetrics: ["arr", "revenue"] },
      { id: "fin-burn", workstream: "financial", priority: "P0", item: "Monthly net burn, cash runway & capital efficiency", pattern: /burn|runway|烧钱|跑道|现金/i },
      { id: "com-retention", workstream: "commercial", priority: "P0", item: "Customer cohort retention (NRR / logo churn) & concentration", pattern: /\b(?:nrr|retention|churn|cohort)\b|留存|流失|复购/i, conflictMetrics: ["retention", "customer_count"] },
      { id: "com-competition", workstream: "commercial", priority: "P0", item: "Independent competitive positioning & market benchmark", pattern: /competitor|incumbent|moat|竞品|竞争|壁垒/i },
      { id: "tech-arch", workstream: "technology", priority: "P1", item: isHardware ? "BOM cost, mass-production yield & supply chain risk" : "Technical architecture, model/data moat & deployment SLA", pattern: isHardware ? /bom|量产|供应链|硬件/i : /architecture|patent|sla|latency|架构|专利|部署|飞轮/i },
      { id: "team-bg", workstream: "team", priority: "P0", item: "Founder-market fit & key executive reference checks", pattern: /founder|ceo|cto|创始人|履历|团队/i },
      { id: "legal-ip", workstream: "legal", priority: "P1", item: "IP ownership, corporate structure & regulatory compliance", pattern: /patent|compliance|regulation|gdpr|soc2|合规|专利|监管|股权/i },
    ];

    const items: DdChecklistItem[] = rules.map((r) => {
      const hasConflict = r.conflictMetrics?.some((m) => openConflicts.includes(m)) ?? false;
      const matched = r.pattern.test(fullText);
      const status: DdChecklistItem["status"] = hasConflict ? "red_flag" : matched ? "covered" : "missing";
      const note = hasConflict
        ? "Conflicting figures found across materials — requires primary-source verification."
        : matched
          ? "Mentioned in current materials; verify with primary records before IC."
          : "Not found in data room — add to founder request list.";
      return { id: r.id, workstream: r.workstream, priority: r.priority, item: r.item, status, note };
    });

    items.push({
      id: "ext-verify",
      workstream: "commercial",
      priority: "P0",
      item: "External public web & competitor cross-verification",
      status: hasExternal ? "covered" : "missing",
      note: hasExternal ? "Public web leads collected (unverified): confirm each against primary sources before relying on it." : "Run External DD to collect independent public signals.",
    });

    return items;
  }
}
