// Tests hermétiques du tool site-score — aucun appel réseau.
import { describe, expect, test, afterAll } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendHistory,
  buildPlan,
  extractObs,
  extractPsi,
  normalizeTarget,
  parseFlags,
  psiUrl,
  readHistory,
  readPsiKey,
  stripHtml,
} from "./score.ts";

const psiFixture = {
  loadingExperience: {
    overall_category: "MODERATE",
    metrics: { FCP: { percentile: 2200, category: "AVERAGE" } },
  },
  lighthouseResult: {
    finalUrl: "https://exemple.com/",
    categories: {
      performance: { score: 0.95, auditRefs: [{ id: "render-blocking" }, { id: "passed-audit" }] },
      accessibility: { score: 0.88, auditRefs: [{ id: "label" }, { id: "passed-audit" }] },
    },
    audits: {
      "render-blocking": {
        id: "render-blocking",
        title: "Reduce unused blocking",
        score: 0,
        displayValue: "Potential savings of 1,230 ms",
        details: { type: "opportunity", overallSavingsMs: 1234, overallSavingsBytes: 50000 },
      },
      label: { id: "label", title: "Form elements lack labels", score: 0, displayValue: "2 issues" },
      "passed-audit": { id: "passed-audit", title: "Fine", score: 1 },
    },
  },
};

describe("extractPsi", () => {
  const r = extractPsi(psiFixture);
  test("scores arrondis sur 100", () => {
    expect(r.scores.performance).toBe(95);
    expect(r.scores.accessibility).toBe(88);
  });
  test("occurrences triées par gain", () => {
    expect(r.opportunities.length).toBe(1);
    expect(r.opportunities[0].savingsMs).toBe(1234);
  });
  test("échecs par catégorie, audits passés exclus", () => {
    expect(r.failed.performance.total).toBe(1);
    expect(r.failed.accessibility.items[0].id).toBe("label");
    expect(r.failed.accessibility.items.some((i: any) => i.id === "passed-audit")).toBe(false);
  });
  test("données terrain", () => {
    expect(r.fieldData).toBe("MODERATE");
    expect(r.metrics[0].id).toBe("FCP");
  });
});

describe("extractObs", () => {
  const r = extractObs({
    scan: {
      grade: "C",
      score: 65,
      tests_failed: 2,
      tests_quantity: 12,
      scanned_at: "2026-01-01T00:00:00Z",
      details_url: "https://developer.mozilla.org/en-US/observatory/analyze?host=exemple.com",
    },
    tests: {
      csp: {
        name: "content-security-policy",
        title: "<b>Content Security Policy</b>",
        pass: false,
        score_modifier: -25,
        result: "csp-not-implemented",
        recommendation: "<p>Implement one, see <a href='/x'>docs</a>.</p>",
        link: "/en-US/docs/Web/x",
      },
      hsts: { name: "strict-transport-security", title: "HSTS", pass: false, score_modifier: -5, result: "hsts-missing", recommendation: "", link: "" },
      cookies: { name: "cookies", title: "Cookies", pass: true, score_modifier: 0 },
    },
  });
  test("note et score", () => {
    expect(r.grade).toBe("C");
    expect(r.score).toBe(65);
    expect(r.testsFailed).toBe(2);
  });
  test("échecs triés du pire au moins pire, HTML nettoyé, lien MDN absolu", () => {
    expect(r.failed.length).toBe(2);
    expect(r.failed[0].modifier).toBe(-25);
    expect(r.failed[0].recommendation).toBe("Implement one, see docs.");
    expect(r.failed[0].link).toBe("https://developer.mozilla.org/en-US/docs/Web/x");
    expect(r.failed[1].modifier).toBe(-5);
  });
});

describe("buildPlan", () => {
  test("observatory d'abord, puis occasions, puis autres audits ; priorités séquentielles", () => {
    const obs = extractObs({
      scan: { grade: "C", score: 60, tests_failed: 1, tests_quantity: 12 },
      tests: { csp: { name: "csp", title: "CSP", pass: false, score_modifier: -25, recommendation: "add csp", link: "/x" } },
    });
    const psi = extractPsi(psiFixture);
    const plan = buildPlan(obs, psi);
    expect(plan[0].engine).toBe("observatory");
    expect(plan[1].engine).toBe("pagespeed");
    expect(plan[1].id).toBe("render-blocking");
    expect(plan.map((p) => p.priority)).toEqual([1, 2, 3]);
  });
  test("plafond respecté", () => {
    const plan = buildPlan(null, { opportunities: Array.from({ length: 20 }, (_, i) => ({ id: `a${i}`, title: `t${i}`, savingsMs: 1000 })) }, 5);
    expect(plan.length).toBe(5);
  });
});

describe("outils de base", () => {
  test("stripHtml décode les entités et tronque", () => {
    expect(stripHtml("<p>A &amp; B</p>")).toBe("A & B");
    expect(stripHtml("x".repeat(300), 10).length).toBe(10);
  });
  test("normalizeTarget valide et normalise", () => {
    const t = normalizeTarget("https://Exemple.com/chemin#section");
    expect(t.host).toBe("exemple.com");
    expect(t.href).toBe("https://exemple.com/chemin");
    expect(() => normalizeTarget("exemple.com")).toThrow();
    expect(() => normalizeTarget("ftp://exemple.com")).toThrow();
  });
  test("normalizeTarget retire les identifiants userinfo", () => {
    const t = normalizeTarget("https://bob:s3cret@exemple.com/page");
    expect(t.host).toBe("exemple.com");
    expect(t.href).toBe("https://exemple.com/page");
  });
  test("parseFlags valide les options", () => {
    expect(parseFlags(["--url", "https://a.b", "--strategy", "desktop"], { url: "value", strategy: "value" }).strategy).toBe("desktop");
    expect(() => parseFlags(["--inconnu"], { url: "value" })).toThrow();
    expect(() => parseFlags(["--url"], { url: "value" })).toThrow();
  });
  test("psiUrl encode la cible et n'ajoute la clé que si fournie", () => {
    expect(psiUrl("https://exemple.com/a b", "mobile", "")).toContain("url=https%3A%2F%2Fexemple.com%2Fa%20b");
    expect(psiUrl("https://exemple.com", "mobile", "")).not.toContain("key=");
    expect(psiUrl("https://exemple.com", "mobile", "abc")).toContain("&key=abc");
    expect(psiUrl("https://exemple.com", "desktop", "")).toContain("strategy=desktop");
  });
});

describe("readPsiKey", () => {
  test("clé lue depuis le fichier de config, chaîne vide si absent", () => {
    const dir = mkdtempSync(join(tmpdir(), "site-score-cfg-"));
    try {
      process.env.OPEN_BOT_CONFIG_DIR = dir;
      expect(readPsiKey()).toBe("");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "plugin-site-score.json"), JSON.stringify({ configs: { psi_api_key: "  k-test  " } }));
      expect(readPsiKey()).toBe("k-test");
    } finally {
      delete process.env.OPEN_BOT_CONFIG_DIR;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("historique", () => {
  const dir = mkdtempSync(join(tmpdir(), "site-score-hist-"));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  test("append + lecture + filtre + plafond", () => {
    process.env.SITE_SCORE_STATE_DIR = dir;
    try {
      appendHistory({ ts: "t1", host: "a.com", strategy: "mobile", psi: { performance: 90 }, obs: { grade: "B", score: 80 } });
      appendHistory({ ts: "t2", host: "b.com", strategy: "mobile", psi: null, obs: null });
      appendHistory({ ts: "t3", host: "a.com", strategy: "desktop", psi: { performance: 92 }, obs: null });
      const all = readHistory(undefined, 10);
      expect(all.items.length).toBe(3);
      expect(all.truncated).toBe(false);
      const filtered = readHistory("a.com", 10);
      expect(filtered.items.length).toBe(2);
      expect(filtered.items.every((e) => e.host === "a.com")).toBe(true);
      const capped = readHistory(undefined, 2);
      expect(capped.items.length).toBe(2);
      expect(capped.truncated).toBe(true);
      expect(capped.items[capped.items.length - 1].ts).toBe("t3");
    } finally {
      delete process.env.SITE_SCORE_STATE_DIR;
    }
  });
});
