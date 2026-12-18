#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "..");
const ENV_PATH = join(PROJECT_ROOT, ".env");
const MEMO_BIN = join(PROJECT_ROOT, "node_modules", "@maimemo", "memo-api", "dist", "index.js");

function loadDotEnv(filePath) {
  const parsed = {};
  if (!existsSync(filePath)) return parsed;
  const content = readFileSync(filePath, "utf-8").replace(/^\uFEFF/, "");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let val = line.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (val !== "") {
      parsed[key] = val;
    }
  }
  return parsed;
}

function buildEnv() {
  const dotEnv = loadDotEnv(ENV_PATH);
  const env = { ...dotEnv, ...process.env };
  const dataDir = resolve(PROJECT_ROOT, env.MAIMEMO_DATA_DIR || "data");
  if (!env.MEMO_API_CONFIG_PATH) {
    env.MEMO_API_CONFIG_PATH = join(dataDir, ".memo-api.json");
  }
  if (env.MAIMEMO_API_TOKEN) {
    env.MAIMEMO_API_TOKEN = env.MAIMEMO_API_TOKEN.replace(/^Bearer\s+/i, "").trim();
  }
  if (!env.MAIMEMO_API_TOKEN) {
    delete env.MAIMEMO_API_TOKEN;
  }
  return { env, dataDir };
}

function runMemoJson(args, env) {
  const res = spawnSync(process.execPath, [MEMO_BIN, ...args, "-O", "json", "--no-color"], {
    env,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout = (res.stdout || "").trim();
  const stderr = (res.stderr || "").trim();
  if (res.status !== 0) {
    return { ok: false, error: stderr || stdout || `exit code ${res.status}` };
  }
  try {
    return { ok: true, data: JSON.parse(stdout) };
  } catch {
    return { ok: false, error: `Invalid JSON output: ${stdout.slice(0, 200)}` };
  }
}

function formatBeijingDateOffset(daysOffset) {
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60_000;
  const bjt = new Date(utcMs + 8 * 3600_000 + daysOffset * 86_400_000);
  const y = bjt.getFullYear();
  const m = String(bjt.getMonth() + 1).padStart(2, "0");
  const d = String(bjt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function parseSnapshotArgs(args) {
  let days = 7;
  let limit = 200;
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === "--days" || args[i] === "-d") && args[i + 1]) {
      days = Math.max(1, Math.min(90, Number(args[++i]) || 7));
    } else if ((args[i] === "--limit" || args[i] === "-l") && args[i + 1]) {
      limit = Math.max(1, Math.min(1000, Number(args[++i]) || 200));
    }
  }
  return { days, limit };
}

async function runSnapshot(args, env) {
  const { days, limit } = parseSnapshotArgs(args);
  const startDate = formatBeijingDateOffset(0);
  const endDate = formatBeijingDateOffset(days);

  const steps = [];
  if (!env.MAIMEMO_API_TOKEN) {
    steps.push(["user", ["auth", "whoami"]]);
  }
  steps.push(
    ["progress", ["study", "progress"]],
    ["today", ["study", "today", "-l", String(limit)]],
    ["sticking", ["study", "records", "-t", "STICKING", "-l", String(limit)]],
    ["sticking_total", ["study", "records", "-t", "STICKING", "-c"]],
    [
      "upcoming",
      [
        "study",
        "records",
        "-S",
        `${startDate}T00:00:00+08:00`,
        "-E",
        `${endDate}T23:59:59+08:00`,
        "-l",
        String(limit),
      ],
    ],
    ["total_learned", ["study", "records", "-c"]],
    ["notepads", ["notepad", "list", "-l", "10"]]
  );

  const result = {
    fetched_at: new Date().toISOString(),
    range: { start_date: startDate, end_date: endDate, days, limit },
  };

  for (const [key, cmdArgs] of steps) {
    const res = runMemoJson(cmdArgs, env);
    result[key] = res.ok ? res.data : { error: res.error };
    await sleep(300);
  }

  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

function runStatus(env, dataDir) {
  const configPath = env.MEMO_API_CONFIG_PATH;
  const hasEnvToken = Boolean(env.MAIMEMO_API_TOKEN);
  let hasOidc = false;
  let hasConfigToken = false;
  if (existsSync(configPath)) {
    try {
      const cfg = JSON.parse(readFileSync(configPath, "utf-8"));
      hasOidc = Boolean(cfg?.at?.token);
      hasConfigToken = Boolean(cfg?.apiToken);
    } catch {
      // ignore malformed config
    }
  }
  const status = {
    data_dir: dataDir,
    config_path: configPath,
    authenticated: hasEnvToken || hasConfigToken || hasOidc,
    methods: {
      env_api_token: hasEnvToken,
      config_api_token: hasConfigToken,
      oidc_login: hasOidc,
    },
  };
  process.stdout.write(JSON.stringify(status, null, 2) + "\n");
}

async function main() {
  if (!existsSync(MEMO_BIN)) {
    console.error("未找到 @maimemo/memo-api，请先运行 npm install");
    process.exit(1);
  }

  const { env, dataDir } = buildEnv();
  const args = process.argv.slice(2);

  if (args.length === 0) {
    console.log(
      [
        "用法: node src/memo.mjs <命令> [选项]",
        "",
        "快捷命令:",
        "  status                  检查当前登录/凭证配置与数据目录状态（不泄露密钥）",
        "  snapshot [--days 7]     一次性拉取学习进度、今日词汇、顽固词、近期复习与云词本 JSON",
        "",
        "官方 CLI 透传示例:",
        "  auth login              打开浏览器进行官方 OIDC 登录",
        "  auth whoami             查看当前 OIDC 登录账号",
        "  study progress          查看今日学习进度",
        "  study today             查看今日学习单词",
        "  study records -t STICKING  查看顽固单词",
        "  notepad list            查看云词本列表",
        "  voc get --spelling=apple   查询单词详情",
      ].join("\n")
    );
    return;
  }

  if (args[0] === "status") {
    runStatus(env, dataDir);
    return;
  }

  if (args[0] === "snapshot") {
    await runSnapshot(args.slice(1), env);
    return;
  }

  if (args[0] === "auth" && args[1] === "login" && !existsSync(dataDir)) {
    mkdirSync(dataDir, { recursive: true });
  }

  const needsStdin =
    args.includes("-") ||
    args.includes("--stdin") ||
    (args.includes("delete") && !args.includes("-f") && !args.includes("--force"));
  const forwardArgs = args.filter((a) => a !== "--stdin");

  const child = spawn(process.execPath, [MEMO_BIN, ...forwardArgs], {
    env,
    stdio: [needsStdin ? "inherit" : "ignore", "inherit", "inherit"],
  });

  child.on("exit", (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
    } else {
      process.exit(code ?? 0);
    }
  });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
