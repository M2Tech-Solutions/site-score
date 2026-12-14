#!/usr/bin/env bun
// site-score — audit combiné PageSpeed Insights + Mozilla HTTP Observatory.
// Une seule ligne JSON compacte sur stdout; diagnostics sur stderr.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const ID = "site-score";
const PSI_CATEGORIES = ["performance", "accessibility", "best-practices", "seo"];
const PSI_TIMEOUT_MS = 100_000;
const OBS_TIMEOUT_MS = 90_000;
const HISTORY_MAX_LINES = 600;
const OBS_API = "https://observatory-api.mdn.mozilla.net";
const MDN_BASE = "https://developer.mozilla.org";

const HELP = `site-score — audit PageSpeed Insights + Mozilla HTTP Observatory

Usage :
  ob-plugin-${ID}-score audit --url https://exemple.com [--strategy mobile|desktop] [--file RAPPORT.md] [--overwrite]
      Audit complet des deux moteurs en parallèle (peut prendre ~3 min ; prévois
      un timeout bash ≥ 210 s), plan de correctifs priorisé, rapport .md,
      entrée d'historique. Une seule ligne JSON. --file refuse d'écraser un
      fichier existant sauf avec --overwrite.
  ob-plugin-${ID}-score psi --url URL [--strategy mobile|desktop]
      PageSpeed Insights seul (4 catégories Lighthouse + données terrain CrUX).
  ob-plugin-${ID}-score obs --host exemple.com
      Mozilla HTTP Observatory seul (note, score, échecs avec recommandations).
  ob-plugin-${ID}-score history [--url exemple.com] [--last 10]
      Progression des notes des audits précédents (max 50).
  ob-plugin-${ID}-score help

Clé API PSI optionnelle : config psi_api_key (Plugins → Réglages). Sans clé, le
quota anonyme de Google peut renvoyer 429 — l'erreur le dit explicitement.
`;

// ---------- helpers ----------

function out(obj: unknown): void {
  console.log(redact(JSON.stringify(obj)));
}

function redact(s: string): string {
  return String(s).replace(/(key=)[^&\s"']+/gi, "$1***");
}

function fail(msg: string): never {
  out({ error: redact(msg) });
  process.exit(1);
}

function diag(msg: string): void {
  console.error(redact(msg));
}

export function stripHtml(s: string, max = 200): string {
  const txt = (s ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
  return txt.length > max ? txt.slice(0, max - 1) + "…" : txt;
}

export function normalizeTarget(raw: string): { href: string; host: string } {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error(`URL invalide : « ${raw} » — exemple : https://exemple.com`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error(`Protocole non supporté : ${u.protocol} — utilise http(s)`);
  }
  u.hash = "";
  u.username = "";
  u.password = "";
  return { href: u.href, host: u.hostname.toLowerCase() };
}

export function parseFlags(
  argv: string[],
  spec: Record<string, "value" | "bool">,
): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`argument inattendu « ${a} » — voir help`);
    const key = a.slice(2);
    const kind = spec[key];
    if (!kind) throw new Error(`option inconnue --${key} — voir help`);
    if (kind === "bool") {
      flags[key] = true;
    } else {
      const val = argv[++i];
      if (val === undefined) throw new Error(`--${key} attend une valeur`);
      flags[key] = val;
    }
  }
  return flags;
}

function requireUrl(flags: Record<string, string | boolean>): { href: string; host: string } {
  const raw = flags.url;
  if (typeof raw === "string" && raw.trim()) return normalizeTarget(raw);
  const host = flags.host;
  if (typeof host === "string" && host.trim()) return normalizeTarget(`https://${host.trim()}`);
  throw new Error("--url requis (ou --host pour obs) — exemple : --url https://exemple.com");
}

function configPath(): string {
  const base = process.env.OPEN_BOT_CONFIG_DIR ?? join(homedir(), ".config", "open-bot");
  return join(base, `plugin-${ID}.json`);
}

export function readPsiKey(): string {
  try {
    const cfg = JSON.parse(readFileSync(configPath(), "utf8"));
    const val = cfg?.configs?.psi_api_key ?? cfg?.vault?.psi_api_key ?? "";
    return typeof val === "string" ? val.trim() : "";
  } catch {
    return "";
  }
}

function stateDir(): string {
  return process.env.SITE_SCORE_STATE_DIR ?? join(homedir(), ".open-bot", "pages-data", ID);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url: string, init: RequestInit, timeoutMs: number, tries = 2): Promise<any> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      const text = await res.text();
      let data: any;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error(`réponse non-JSON (HTTP ${res.status}) : ${text.slice(0, 160)}`);
      }
      if (!res.ok) {
        const msg: string = data?.error?.message ?? data?.message ?? text.slice(0, 160);
        if (res.status === 429 && /quota|rate.?limit/i.test(msg)) {
          throw new Error(
            `quota Google épuisé (429) : ${stripHtml(msg, 120)}. Configure la clé psi_api_key (gratuite, voir CONFIG.md) ou réessaie plus tard.`,
          );
        }
        if (res.status === 429 || res.status >= 500) {
          lastErr = new Error(`HTTP ${res.status} : ${stripHtml(msg, 160)}`);
          if (attempt < tries) {
            diag(`tentative ${attempt} échouée (${res.status}), nouvelle tentative dans 5 s…`);
            await sleep(5000);
            continue;
          }
          throw lastErr;
        }
        throw new Error(`HTTP ${res.status} : ${stripHtml(msg, 160)}`);
      }
      return data;
    } catch (e) {
      lastErr = e;
      const str = String(e);
      if (/quota Google/.test(str)) throw e;
      if (attempt < tries && !/HTTP 4\d\d/.test(str)) {
        diag(`erreur réseau (${str.slice(0, 120)}), nouvelle tentative dans 5 s…`);
        await sleep(5000);
        continue;
      }
      throw e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

// ---------- moteurs ----------

export function psiUrl(href: string, strategy: string, key: string): string {
  const cats = PSI_CATEGORIES.map((c) => `category=${c}`).join("&");
  const k = key ? `&key=${encodeURIComponent(key)}` : "";
  return `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(href)}&strategy=${strategy}&locale=fr&${cats}${k}`;
}

async function runPsi(href: string, strategy: string, key: string): Promise<any> {
  diag(`PageSpeed Insights en cours (${strategy})…`);
  return await fetchJson(psiUrl(href, strategy, key), { method: "GET" }, PSI_TIMEOUT_MS);
}

export function extractPsi(data: any): any {
  const lr = data?.lighthouseResult ?? {};
  const cats: any = lr.categories ?? {};
  const audits: any = lr.audits ?? {};
  const scores: Record<string, number | null> = {};
  const failed: Record<string, any> = {};
  for (const [key, cat] of Object.entries(cats)) {
    const raw = (cat as any)?.score;
    scores[key] = typeof raw === "number" ? Math.round(raw * 100) : null;
    const refs: any[] = (cat as any)?.auditRefs ?? [];
    const bad = refs
      .map((r) => audits?.[r?.id])
      .filter((a) => a && typeof a.score === "number" && a.score < 1)
      .sort((a, b) => a.score - b.score)
      .map((a) => ({ id: a.id, title: stripHtml(a.title, 120), score: a.score, display: stripHtml(a.displayValue ?? "", 60) }));
    failed[key] = { total: bad.length, items: bad.slice(0, 10), truncated: bad.length > 10 };
  }
  const oppsRaw = Object.values(audits).filter(
    (a: any) => a?.details?.type === "opportunity" && (a.details.overallSavingsMs ?? 0) > 0,
  ) as any[];
  oppsRaw.sort((a, b) => (b.details.overallSavingsMs ?? 0) - (a.details.overallSavingsMs ?? 0));
  const opportunities = oppsRaw.slice(0, 8).map((a) => ({
    id: a.id,
    title: stripHtml(a.title, 120),
    savingsMs: Math.round(a.details.overallSavingsMs),
    savingsBytes: a.details.overallSavingsBytes ?? null,
  }));
  const le: any = data?.loadingExperience ?? {};
  const metrics = Object.entries(le.metrics ?? {}).slice(0, 8).map(([id, m]: [string, any]) => ({
    id,
    percentile: m?.percentile ?? null,
    category: m?.category ?? null,
  }));
  return {
    scores,
    fieldData: le.overall_category ?? null,
    metrics,
    opportunities,
    opportunitiesTruncated: oppsRaw.length > 8,
    failed,
    finalUrl: lr.finalUrl ?? null,
    runtimeError: lr.runtimeError?.message ?? null,
  };
}

async function runObs(host: string): Promise<any> {
  diag(`Mozilla HTTP Observatory en cours (${host})…`);
  const url = `${OBS_API}/api/v2/analyze?host=${encodeURIComponent(host)}`;
  return await fetchJson(url, { method: "POST" }, OBS_TIMEOUT_MS, 2);
}

export function extractObs(data: any): any {
  const scan: any = data?.scan ?? data ?? {};
  const tests: any = data?.tests ?? {};
  const bad = Object.values(tests)
    .filter((t: any) => t?.pass === false)
    .sort((a: any, b: any) => (a.score_modifier ?? 0) - (b.score_modifier ?? 0) || String(a.name).localeCompare(String(b.name)))
    .map((t: any) => ({
      id: t.name,
      title: stripHtml(t.title, 100),
      modifier: t.score_modifier ?? 0,
      result: t.result ?? null,
      recommendation: stripHtml(t.recommendation || t.score_description || "", 180),
      link: t.link ? MDN_BASE + t.link : "",
    }));
  return {
    grade: scan.grade ?? null,
    score: scan.score ?? null,
    testsFailed: scan.tests_failed ?? bad.length,
    testsQuantity: scan.tests_quantity ?? null,
    scannedAt: scan.scanned_at ?? null,
    detailsUrl: scan.details_url ?? null,
    failed: bad.slice(0, 10),
    truncated: bad.length > 10,
  };
}

// ---------- plan ----------

export function buildPlan(obs: any, psi: any, cap = 14): any[] {
  const items: any[] = [];
  for (const f of obs?.failed ?? []) {
    items.push({
      engine: "observatory",
      id: f.id,
      title: f.title,
      impact: `${f.modifier} pts`,
      detail: f.recommendation,
      link: f.link,
    });
  }
  for (const o of psi?.opportunities ?? []) {
    items.push({
      engine: "pagespeed",
      id: o.id,
      title: o.title,
      impact: `+${(o.savingsMs / 1000).toFixed(1)} s`,
      detail: `occasion Lighthouse (gain estimé ${(o.savingsMs / 1000).toFixed(1)} s)`,
      link: "",
    });
  }
  for (const key of ["accessibility", "best-practices", "seo"]) {
    for (const f of psi?.failed?.[key]?.items ?? []) {
      items.push({
        engine: "pagespeed",
        id: f.id,
        title: f.title,
        impact: `${key} : score ${f.score}`,
        detail: f.display,
        link: "",
      });
    }
  }
  return items.slice(0, cap).map((it, i) => ({ priority: i + 1, ...it }));
}

// ---------- rapport ----------

function outDir(): string {
  const ws = join(homedir(), "workspace");
  return process.env.SITE_SCORE_OUT_DIR ?? (existsSync(ws) ? ws : process.cwd());
}

export function buildReportMd(args: {
  ts: string; href: string; host: string; strategy: string; psi: any; obs: any; warnings: string[];
}): string {
  const { ts, href, host, strategy, psi, obs, warnings } = args;
  const L: string[] = [];
  L.push(`# Audit Site Score — ${host}`);
  L.push("");
  L.push(`Généré le ${ts} · stratégie ${strategy} · cible ${href}`);
  if (psi?.runtimeError) L.push(`⚠️ Lighthouse : ${psi.runtimeError}`);
  for (const w of warnings) L.push(`⚠️ ${redact(w)}`);
  L.push("");
  L.push("## Scores");
  L.push("");
  if (psi) {
    const s = psi.scores ?? {};
    L.push(`| Catégorie PageSpeed | Note |`);
    L.push(`| --- | --- |`);
    L.push(`| Performance | ${s.performance ?? "—"} /100 |`);
    L.push(`| Accessibilité | ${s.accessibility ?? "—"} /100 |`);
    L.push(`| Bonnes pratiques | ${s["best-practices"] ?? "—"} /100 |`);
    L.push(`| SEO | ${s.seo ?? "—"} /100 |`);
    L.push("");
    L.push(`Données terrain (CrUX) : ${psi.fieldData ?? "aucune donnée"}`);
  } else {
    L.push("PageSpeed Insights : indisponible (voir avertissements).");
  }
  L.push("");
  if (obs) {
    L.push(
      `**Mozilla HTTP Observatory** : note ${obs.grade ?? "—"} (${obs.score ?? "—"}/100) — ${obs.testsFailed} échec(s) sur ${obs.testsQuantity ?? "?"} tests · [rapport complet](${obs.detailsUrl ?? "https://developer.mozilla.org/en-US/observatory"})`,
    );
  } else {
    L.push("Mozilla HTTP Observatory : indisponible (voir avertissements).");
  }
  L.push("");
  if (psi?.metrics?.length) {
    L.push("### Données terrain détaillées");
    L.push("");
    L.push(`| Métrique | Percentile | Catégorie |`);
    L.push(`| --- | --- | --- |`);
    for (const m of psi.metrics) L.push(`| ${m.id} | ${m.percentile ?? "—"} | ${m.category ?? "—"} |`);
    L.push("");
  }
  const plan = buildPlan(obs, psi);
  if (plan.length) {
    L.push("## Plan de correctifs priorisé");
    L.push("");
    L.push("Ordre recommandé : en-têtes Observatory d'abord (rapides et à fort impact), puis occasions Lighthouse par gain décroissant, puis audits accessibilité / bonnes pratiques / SEO.");
    L.push("");
    for (const p of plan) {
      L.push(`${p.priority}. **[${p.engine}] ${p.title}** — ${p.impact}${p.detail ? ` — ${p.detail}` : ""}${p.link ? ` ([docs MDN](${p.link}))` : ""}`);
    }
    L.push("");
  }
  if (psi?.opportunities?.length) {
    L.push("### Occasions Lighthouse (performance)");
    L.push("");
    for (const o of psi.opportunities) {
      L.push(`- ${o.title} — gain ~${(o.savingsMs / 1000).toFixed(1)} s${o.savingsBytes ? ` · ~${Math.round(o.savingsBytes / 1024)} Kio` : ""}`);
    }
    L.push("");
  }
  for (const key of ["performance", "accessibility", "best-practices", "seo"]) {
    const f = psi?.failed?.[key];
    if (f?.total) {
      L.push(`### Échecs ${key} (${f.total}${f.truncated ? ", liste tronquée" : ""})`);
      L.push("");
      for (const it of f.items) {
        L.push(`- ${it.title} — score ${it.score}${it.display ? ` — ${it.display}` : ""}`);
      }
      L.push("");
    }
  }
  if (obs?.failed?.length) {
    L.push(`### Échecs Observatory (${obs.testsFailed}${obs.truncated ? ", liste tronquée" : ""})`);
    L.push("");
    for (const t of obs.failed) {
      L.push(`- ${t.title} (${t.id}) — ${t.modifier} pts — ${t.recommendation}${t.link ? ` ([docs](${t.link}))` : ""}`);
    }
    L.push("");
  }
  L.push("## Prochaines étapes");
  L.push("");
  L.push("1. Sauvegarde réversible du site (branche git ou copie).");
  L.push("2. Appliquer **au plus 3 correctifs** du plan — les plus importants seulement (Observatory ≤ −5 pts ou gain ≥ 0,5 s) ; pas de micro-ajustements.");
  L.push("3. **Un seul** re-audit de vérification, puis livrer l'avant/après — pas de boucle d'itérations.");
  L.push("");
  return L.join("\n");
}

// ---------- historique ----------

export function appendHistory(entry: Record<string, unknown>): void {
  const dir = stateDir();
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "history.jsonl");
  let lines: string[] = [];
  try {
    lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  } catch {
    // premier audit
  }
  lines.push(JSON.stringify(entry));
  if (lines.length > HISTORY_MAX_LINES) lines = lines.slice(-HISTORY_MAX_LINES);
  writeFileSync(file, lines.join("\n") + "\n");
}

export function readHistory(hostFilter?: string, last = 10): { items: any[]; truncated: boolean } {
  let lines: string[] = [];
  try {
    lines = readFileSync(join(stateDir(), "history.jsonl"), "utf8").split("\n").filter(Boolean);
  } catch {
    return { items: [], truncated: false };
  }
  let parsed = lines
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean) as any[];
  if (hostFilter) parsed = parsed.filter((e) => String(e.host ?? "").includes(hostFilter.toLowerCase()));
  const truncated = parsed.length > last;
  const items = parsed.slice(-last).map((e) => ({
    ts: e.ts,
    host: e.host,
    strategy: e.strategy,
    psi: e.psi ?? null,
    obs: e.obs ?? null,
  }));
  return { items, truncated };
}

// ---------- commandes ----------

function psiSummary(extracted: any) {
  return {
    scores: extracted.scores,
    fieldData: extracted.fieldData,
    opportunities: extracted.opportunities,
    opportunitiesTruncated: extracted.opportunitiesTruncated,
    failed: extracted.failed,
    runtimeError: extracted.runtimeError ?? undefined,
  };
}

function psiScoresForHistory(extracted: any) {
  const s = extracted?.scores ?? {};
  return { performance: s.performance ?? null, accessibility: s.accessibility ?? null, "best-practices": s["best-practices"] ?? null, seo: s.seo ?? null };
}

async function cmdAudit(flags: Record<string, string | boolean>): Promise<void> {
  const target = requireUrl(flags);
  const strategy = flags.strategy === "desktop" ? "desktop" : "mobile";
  const key = readPsiKey();
  const t0 = Date.now();
  const [psiRes, obsRes] = await Promise.allSettled([
    runPsi(target.href, strategy, key),
    runObs(target.host),
  ]);
  const warnings: string[] = [];
  let psi: any = null;
  let obs: any = null;
  if (psiRes.status === "fulfilled") psi = extractPsi(psiRes.value);
  else warnings.push(`PageSpeed Insights indisponible : ${String(psiRes.reason).slice(0, 220)}`);
  if (obsRes.status === "fulfilled") obs = extractObs(obsRes.value);
  else warnings.push(`Observatory indisponible : ${String(obsRes.reason).slice(0, 220)}`);
  if (!psi && !obs) fail(`les deux moteurs ont échoué — ${warnings.join(" | ")}`);
  const ts = new Date().toISOString();
  let reportPath: string | null = null;
  const md = buildReportMd({ ts, href: target.href, host: target.host, strategy, psi, obs, warnings });
  try {
    const file = typeof flags.file === "string" && flags.file.trim()
      ? flags.file.trim()
      : join(outDir(), `site-score-${target.host}-${ts.slice(0, 10)}-${ts.slice(11, 19).replaceAll(":", "")}.md`);
    if (existsSync(file) && flags.overwrite !== true) {
      throw new Error(`le rapport existe déjà : ${file} — relance avec --overwrite pour l'écraser`);
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, md);
    reportPath = file;
  } catch (e) {
    warnings.push(`rapport non écrit : ${String(e).slice(0, 120)}`);
  }
  try {
    appendHistory({
      ts,
      url: target.href,
      host: target.host,
      strategy,
      psi: psi ? psiScoresForHistory(psi) : null,
      fieldData: psi?.fieldData ?? null,
      obs: obs ? { grade: obs.grade, score: obs.score, testsFailed: obs.testsFailed } : null,
    });
  } catch (e) {
    warnings.push(`historique non écrit : ${String(e).slice(0, 120)}`);
  }
  out({
    ok: true,
    url: target.href,
    host: target.host,
    strategy,
    psi: psi ? psiSummary(psi) : null,
    observatory: obs
      ? {
          grade: obs.grade,
          score: obs.score,
          testsFailed: obs.testsFailed,
          testsQuantity: obs.testsQuantity,
          failed: obs.failed,
          truncated: obs.truncated,
        }
      : null,
    plan: buildPlan(obs, psi),
    warnings: warnings.length ? warnings : undefined,
    report: reportPath ?? undefined,
    ms: Date.now() - t0,
  });
}

async function cmdPsi(flags: Record<string, string | boolean>): Promise<void> {
  const target = requireUrl(flags);
  const strategy = flags.strategy === "desktop" ? "desktop" : "mobile";
  const t0 = Date.now();
  const data = await runPsi(target.href, strategy, readPsiKey());
  const extracted = extractPsi(data);
  try {
    appendHistory({
      ts: new Date().toISOString(),
      url: target.href,
      host: target.host,
      strategy,
      psi: psiScoresForHistory(extracted),
      fieldData: extracted.fieldData ?? null,
      obs: null,
    });
  } catch (e) {
    diag(`historique non écrit : ${String(e).slice(0, 120)}`);
  }
  out({ ok: true, url: target.href, strategy, psi: psiSummary(extracted), ms: Date.now() - t0 });
}

async function cmdObs(flags: Record<string, string | boolean>): Promise<void> {
  const target = requireUrl(flags);
  const t0 = Date.now();
  const data = await runObs(target.host);
  const extracted = extractObs(data);
  try {
    appendHistory({
      ts: new Date().toISOString(),
      url: target.href,
      host: target.host,
      strategy: null,
      psi: null,
      obs: { grade: extracted.grade, score: extracted.score, testsFailed: extracted.testsFailed },
    });
  } catch (e) {
    diag(`historique non écrit : ${String(e).slice(0, 120)}`);
  }
  out({
    ok: true,
    url: target.href,
    host: target.host,
    observatory: {
      grade: extracted.grade,
      score: extracted.score,
      testsFailed: extracted.testsFailed,
      testsQuantity: extracted.testsQuantity,
      failed: extracted.failed,
      truncated: extracted.truncated,
      scannedAt: extracted.scannedAt,
      detailsUrl: extracted.detailsUrl,
    },
    ms: Date.now() - t0,
  });
}

function historyHost(flags: Record<string, string | boolean>): string | undefined {
  const raw = flags.url ?? flags.host;
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const v = raw.trim();
  return v.includes("://") ? normalizeTarget(v).host : v.toLowerCase();
}

function cmdHistory(flags: Record<string, string | boolean>): void {
  const host = historyHost(flags);
  const last = Math.min(Math.max(Number(flags.last ?? 10) || 10, 1), 50);
  const { items, truncated } = readHistory(host, last);
  out({ ok: true, count: items.length, truncated, items });
}

// ---------- point d'entrée ----------

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    switch (cmd) {
      case "audit":
        await cmdAudit(parseFlags(rest, { url: "value", strategy: "value", file: "value", overwrite: "bool" }));
        break;
      case "psi":
        await cmdPsi(parseFlags(rest, { url: "value", strategy: "value" }));
        break;
      case "obs":
        await cmdObs(parseFlags(rest, { url: "value", host: "value" }));
        break;
      case "history":
        cmdHistory(parseFlags(rest, { url: "value", host: "value", last: "value" }));
        break;
      case "help":
      case "--help":
      case undefined:
        console.log(HELP.trimEnd());
        break;
      default:
        fail(`commande inconnue « ${cmd} » — utilise audit | psi | obs | history | help`);
    }
  } catch (e) {
    fail(String(e instanceof Error ? e.message : e).slice(0, 300));
  }
}
