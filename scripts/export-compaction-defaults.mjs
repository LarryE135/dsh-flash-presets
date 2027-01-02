#!/usr/bin/env node
// 输出供离线评测器审核的默认值。只读包内预设，不加载用户环境、面板设置或执行 YAML。
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PRESET_IDS } from "../lib/preset-catalog.js";
import { compactionExpression, resolveCompactionConfig } from "../lib/compaction-config.js";

const policies = {};
for (const id of PRESET_IDS) {
  const source = readFileSync(new URL("../presets/" + id + ".patch.yml", import.meta.url), "utf8");
  const expr = compactionExpression(id);
  if (!source.split(/\r?\n/).some(line => line.trim() === "config: !!js " + expr)) {
    throw new Error("压缩表达式与预设不一致 " + id);
  }
  const defaults = version => resolveCompactionConfig(null, {}, null, id, null, version);
  const { thresholdRatio, retainTokens, auto } = defaults();
  const tail = defaults("0.4.0-rc.1");
  const quotes = defaults("0.4.0-rc.2");
  policies[id] = {
    expressionSha256: createHash("sha256").update(expr).digest("hex"),
    defaults: { thresholdRatio, retainTokens, auto },
    tail: { retainTail: tail.retainTail },
    quotes: { retainTail: quotes.retainTail, quoteTokens: quotes.quoteTokens },
  };
}
console.log(JSON.stringify(policies, null, 2));
