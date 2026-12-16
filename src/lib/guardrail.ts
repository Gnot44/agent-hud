import fs from "node:fs";
import path from "node:path";
import type { MatchedRule, RiskLevel } from "./types";

interface RawRule {
  id: string;
  title: string;
  severity: "medium" | "high";
  category: string;
  pattern_b64: string;
  reason: string;
}

interface CompiledRule {
  id: string;
  title: string;
  severity: "medium" | "high";
  reason: string;
  regex: RegExp;
}

export interface GuardrailScanResult {
  risk_level: RiskLevel;
  matched_rules: MatchedRule[];
}

const DEFAULT_RULES_PATH = path.join(process.cwd(), "rules", "global-rules.json");
let cachedRules: CompiledRule[] | null = null;

export function loadGlobalRules(rulesPath = DEFAULT_RULES_PATH): CompiledRule[] {
  if (rulesPath === DEFAULT_RULES_PATH && cachedRules) {
    return cachedRules;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(rulesPath, "utf-8")) as RawRule[];
    if (!Array.isArray(raw)) return [];
    const compiled = raw.map((r) => ({
      id: r.id,
      title: r.title,
      severity: r.severity,
      reason: r.reason,
      regex: new RegExp(Buffer.from(r.pattern_b64, "base64").toString("utf-8"), "i"),
    }));
    if (rulesPath === DEFAULT_RULES_PATH) {
      cachedRules = compiled;
    }
    return compiled;
  } catch {
    return [];
  }
}

export function scanCommandText(
  text: string,
  rulesPath = DEFAULT_RULES_PATH
): GuardrailScanResult {
  if (!text || !text.trim()) {
    return { risk_level: "low", matched_rules: [] };
  }
  const rules = loadGlobalRules(rulesPath);
  const matched: MatchedRule[] = [];
  let risk: RiskLevel = "low";

  for (const r of rules) {
    if (r.regex.test(text)) {
      matched.push({
        id: r.id,
        title: r.title,
        severity: r.severity,
        reason: r.reason,
      });
      if (r.severity === "high") {
        risk = "high";
      } else if (risk !== "high") {
        risk = "medium";
      }
    }
  }
  return { risk_level: risk, matched_rules: matched };
}
