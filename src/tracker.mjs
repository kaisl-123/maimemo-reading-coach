#!/usr/bin/env node
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseReadingMarkdown,
  renderHtmlFromMarkdown,
  renderIndexHtml,
  stripAccents,
} from "./renderer.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "..");
const ENV_PATH = join(PROJECT_ROOT, ".env");
const BASIC_VOCAB_PATH = join(__dirname, "basic_vocab.json");
const MAIMEMO_API_BASE = "https://open.maimemo.com/open/";
const API_TIMEOUT_MS = 30_000;
const API_PACE_MS = 220;

const RETRY_INTERVALS = [2, 5, 10]; // days after miss: 1st -> +2d, 2nd -> +5d, 3rd+ -> +10d
const PASSAGE_MIN_WORDS = 105;
const PASSAGE_MAX_WORDS = 175;
const PASSAGE3_MIN_WORDS = 115;
const PASSAGE3_MAX_WORDS = 195;
const QUESTIONS_PER_PASSAGE = 3;
const MIN_BREAKDOWN_SENTENCES = 2;

const IRREGULAR_TO_BASE = {
  am: "be", is: "be", are: "be", was: "be", were: "be", been: "be", being: "be",
  has: "have", had: "have", having: "have",
  does: "do", did: "do", done: "do", doing: "do",
  goes: "go", went: "go", gone: "go", going: "go",
  came: "come", coming: "come",
  saw: "see", seen: "see",
  took: "take", taken: "take",
  gave: "give", given: "give",
  got: "get", gotten: "get",
  made: "make", said: "say", told: "tell", thought: "think",
  knew: "know", known: "know", felt: "feel", found: "find",
  left: "leave", kept: "keep", held: "hold",
  brought: "bring", bought: "buy", caught: "catch", taught: "teach",
  fought: "fight", sought: "seek", sent: "send", spent: "spend", lent: "lend",
  built: "build", meant: "mean", dealt: "deal", slept: "sleep", swept: "sweep",
  met: "meet", sat: "sit", stood: "stand", understood: "understand",
  won: "win", lost: "lose", paid: "pay", laid: "lay", led: "lead", fed: "feed",
  heard: "hear", sold: "sell", chose: "choose", chosen: "choose",
  spoke: "speak", spoken: "speak", broke: "break", broken: "break",
  woke: "wake", woken: "wake", stole: "steal", stolen: "steal",
  froze: "freeze", frozen: "freeze", wore: "wear", worn: "wear",
  tore: "tear", torn: "tear", swore: "swear", sworn: "swear",
  bore: "bear", born: "bear", borne: "bear",
  drove: "drive", driven: "drive", rode: "ride", ridden: "ride",
  wrote: "write", written: "write", rose: "rise", risen: "rise",
  shone: "shine", fell: "fall", fallen: "fall", ate: "eat", eaten: "eat",
  drank: "drink", drunk: "drink", sang: "sing", sung: "sing",
  rang: "ring", rung: "ring", swam: "swim", swum: "swim",
  began: "begin", begun: "begin", ran: "run",
  flew: "fly", flown: "fly", grew: "grow", grown: "grow",
  blew: "blow", blown: "blow", threw: "throw", thrown: "throw",
  drew: "draw", drawn: "draw", shown: "show",
  forgave: "forgive", forgiven: "forgive", forgot: "forget", forgotten: "forget",
  hid: "hide", hidden: "hide", bit: "bite", bitten: "bite",
  shook: "shake", shaken: "shake", struck: "strike", stuck: "stick",
  dug: "dig", hung: "hang", lit: "light", shot: "shoot",
  men: "man", women: "woman", children: "child", teeth: "tooth", feet: "foot",
  mice: "mouse", geese: "goose", leaves: "leaf", knives: "knife", wives: "wife",
  lives: "life", shelves: "shelf", wolves: "wolf", halves: "half", thieves: "thief",
  better: "good", best: "good", worse: "bad", worst: "bad",
};

const IGNORED_ACCIDENTAL_CLICKS = new Set([
  "a", "an", "the", "and", "or", "but", "to", "of", "in", "on", "at", "by", "for", "with", "from", "as",
  "is", "am", "are", "was", "were", "be", "been", "being", "do", "does", "did", "have", "has", "had",
  "i", "me", "my", "you", "your", "he", "him", "his", "she", "her", "it", "its", "we", "us", "our", "they", "them", "their",
  "this", "that", "these", "those", "here", "there", "not", "no", "yes", "so", "if",
  "tom", "anna", "mary", "john", "jack", "lily", "lucy", "mike", "david", "sarah", "emma", "ben", "sam", "alex", "kate", "lisa", "leo", "max", "amy", "mia",
  "ming", "hua", "wei", "lin", "chen", "wang", "li", "zhang",
]);

// ---------- Env, Paths & Runtime Config ----------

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
    if (val !== "") parsed[key] = val;
  }
  return parsed;
}

function buildRuntime() {
  const dotEnv = loadDotEnv(ENV_PATH);
  const env = { ...dotEnv, ...process.env };
  const dataDir = resolve(PROJECT_ROOT, env.MAIMEMO_DATA_DIR || "data");
  const trackerPath = env.TRACKER_FILE ? resolve(env.TRACKER_FILE) : join(dataDir, "reading_tracker.json");
  const readingsDir = env.READINGS_DIR ? resolve(env.READINGS_DIR) : join(dataDir, "readings");
  const draftPath = join(dataDir, "draft_reading.md");
  const customKnownVocabPath = join(dataDir, "known_vocab.txt");

  if (!env.MEMO_API_CONFIG_PATH) {
    env.MEMO_API_CONFIG_PATH = join(dataDir, ".memo-api.json");
  }
  if (env.MAIMEMO_API_TOKEN) {
    env.MAIMEMO_API_TOKEN = env.MAIMEMO_API_TOKEN.replace(/^Bearer\s+/i, "").trim();
  }
  if (!env.MAIMEMO_API_TOKEN) {
    delete env.MAIMEMO_API_TOKEN;
  }

  const config = {
    wordsPerDay: Math.max(9, Math.min(90, Number(env.WORDS_PER_DAY) || 36)),
    attackQuota: Math.max(0, Math.min(30, Number(env.ATTACK_QUOTA) || 12)),
    maxAnnotatedOov: Math.max(0, Math.min(10, Number(env.MAX_ANNOTATED_OOV) || 3)),
    passage3MaxWords: Math.max(150, Math.min(260, Number(env.PASSAGE3_MAX_WORDS) || PASSAGE3_MAX_WORDS)),
    notepadTitle: env.NOTEPAD_TITLE || "AI 阅读卡壳词",
    notepadBrief: "AI 每日三篇阅读复习中记录的卡壳词与易忘词，按日期自动同步",
    notepadTags: ["AI阅读", "卡壳词"],
  };

  return {
    env,
    paths: {
      projectRoot: PROJECT_ROOT,
      dataDir,
      trackerPath,
      readingsDir,
      draftPath,
      customKnownVocabPath,
      basicVocabPath: BASIC_VOCAB_PATH,
    },
    config,
  };
}

const RUNTIME = buildRuntime();

// ---------- Direct Async MaiMemo HTTP Client (Zero Child-Process Overhead) ----------

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

let cachedAuthToken = null;

async function getAuthToken() {
  if (cachedAuthToken) return cachedAuthToken;
  if (RUNTIME.env.MAIMEMO_API_TOKEN) {
    cachedAuthToken = RUNTIME.env.MAIMEMO_API_TOKEN;
    return cachedAuthToken;
  }
  // Fallback to official @maimemo/memo-api OIDC/config resolver (supports auto-refresh)
  process.env.MEMO_API_CONFIG_PATH = RUNTIME.env.MEMO_API_CONFIG_PATH;
  const { resolveToken } = await import("@maimemo/memo-api/dist/lib/auth.js");
  const resolved = await resolveToken({});
  cachedAuthToken = resolved.token;
  return cachedAuthToken;
}

let lastApiCallAt = 0;

async function maimemoApi(path, options = {}, attempt = 0) {
  const token = await getAuthToken();
  // Polite pacing to stay comfortably under MaiMemo rate limits (20 req/10s, 40 req/60s)
  const now = Date.now();
  const waitMs = Math.max(0, API_PACE_MS - (now - lastApiCallAt));
  if (waitMs > 0) await sleep(waitMs);
  lastApiCallAt = Date.now();

  const url = new URL(path.replace(/^\//, ""), MAIMEMO_API_BASE);
  if (options.query) {
    for (const [k, v] of Object.entries(options.query)) {
      url.searchParams.set(k, String(v));
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);

  try {
    const init = {
      method: options.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
    };
    if (options.body !== undefined) {
      init.body = JSON.stringify(options.body);
    }

    const res = await fetch(url.toString(), init);
    if (res.status === 429 && attempt < 3) {
      clearTimeout(timer);
      await sleep(2500 * (attempt + 1));
      return maimemoApi(path, options, attempt + 1);
    }

    const text = await res.text();
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }

    if (!res.ok) {
      if (json?.errors?.length) {
        const msg = json.errors.map((e) => e.message || e.msg || JSON.stringify(e)).join("; ");
        throw new Error(`HTTP ${res.status}: ${msg}`);
      }
      if (res.status === 401) {
        throw new Error("HTTP 401: 认证失败，请更新本地 .env 中的 MAIMEMO_API_TOKEN");
      }
      throw new Error(`HTTP ${res.status}: ${res.statusText || "请求失败"}`);
    }

    if (json?.errors?.length) {
      const msg = json.errors.map((e) => e.message || e.msg || JSON.stringify(e)).join("; ");
      throw new Error(`API 错误: ${msg}`);
    }
    if (json?.success === false) {
      throw new Error("API 错误: 请求未成功");
    }
    return json ? json.data ?? json : {};
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new Error(`请求超时 (${path})`);
    }
    if (err instanceof TypeError && /fetch/i.test(err.message)) {
      throw new Error("网络连接失败（无法访问 open.maimemo.com）");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function getBeijingDate(offsetDays = 0) {
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60_000;
  const bjt = new Date(utcMs + 8 * 3600_000 + offsetDays * 86_400_000);
  const y = bjt.getFullYear();
  const m = String(bjt.getMonth() + 1).padStart(2, "0");
  const d = String(bjt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDaysYMD(ymd, days) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function diffDaysYMD(a, b) {
  const [ya, ma, da] = a.split("-").map(Number);
  const [yb, mb, db] = b.split("-").map(Number);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86_400_000);
}

// ---------- Tracker Persistence ----------

function createEmptyTracker() {
  return {
    version: 2,
    created_at: new Date().toISOString(),
    last_synced_at: null,
    day: 0,
    round: 1,
    defaults: {
      passages_per_day: 3,
      words_per_day: RUNTIME.config.wordsPerDay,
      attack_quota: RUNTIME.config.attackQuota,
      max_annotated_oov_per_passage: RUNTIME.config.maxAnnotatedOov,
      passage_min_words: PASSAGE_MIN_WORDS,
      passage_max_words: PASSAGE_MAX_WORDS,
      passage3_min_words: PASSAGE3_MIN_WORDS,
      passage3_max_words: RUNTIME.config.passage3MaxWords,
    },
    maimemo_stats: {
      total_planned_count: 0,
      studied_count: 0,
      sticking_count: 0,
      today_progress: null,
    },
    notepad: {
      id: null,
      title: RUNTIME.config.notepadTitle,
      status: "UNPUBLISHED",
    },
    pending_draw: null,
    words: {},
    extra_words: {},
    history: [],
  };
}

function loadTracker() {
  if (!existsSync(RUNTIME.paths.trackerPath)) return createEmptyTracker();
  const t = JSON.parse(readFileSync(RUNTIME.paths.trackerPath, "utf-8"));
  t.defaults = {
    passages_per_day: 3,
    words_per_day: RUNTIME.config.wordsPerDay,
    attack_quota: RUNTIME.config.attackQuota,
    max_annotated_oov_per_passage: RUNTIME.config.maxAnnotatedOov,
    passage_min_words: PASSAGE_MIN_WORDS,
    passage_max_words: PASSAGE_MAX_WORDS,
    passage3_min_words: PASSAGE3_MIN_WORDS,
    passage3_max_words: RUNTIME.config.passage3MaxWords,
    ...(t.defaults || {}),
  };
  if (RUNTIME.env.WORDS_PER_DAY) t.defaults.words_per_day = RUNTIME.config.wordsPerDay;
  if (RUNTIME.env.ATTACK_QUOTA) t.defaults.attack_quota = RUNTIME.config.attackQuota;
  if (RUNTIME.env.MAX_ANNOTATED_OOV) t.defaults.max_annotated_oov_per_passage = RUNTIME.config.maxAnnotatedOov;
  if (RUNTIME.env.PASSAGE3_MAX_WORDS) t.defaults.passage3_max_words = RUNTIME.config.passage3MaxWords;
  if (!t.extra_words || typeof t.extra_words !== "object") {
    t.extra_words = {};
  }
  return t;
}

function saveTracker(tracker) {
  const dir = dirname(RUNTIME.paths.trackerPath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(RUNTIME.paths.trackerPath, JSON.stringify(tracker, null, 2) + "\n", "utf-8");
}

function loadCustomKnownWords() {
  const p = RUNTIME.paths.customKnownVocabPath;
  if (!existsSync(p)) return [];
  const raw = readFileSync(p, "utf-8").replace(/^\uFEFF/, "");
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const cleaned = line.replace(/#.*$/, "").trim();
    if (!cleaned) continue;
    for (const part of cleaned.split(/[,，\s]+/)) {
      const w = stripAccents(part).toLowerCase().replace(/^[^a-z]+|[^a-z'-]+$/g, "");
      if (w) out.push(w);
    }
  }
  return [...new Set(out)];
}

// ---------- Adaptive Async Sync ----------

async function queryStudyRecords(body) {
  return maimemoApi("/api/v1/memo/study/query_study_records", {
    method: "POST",
    body: { voc_ids: [], spellings: [], as_count: false, limit: 1000, ...body },
  });
}

async function fetchWindowRecords(startYmd, endYmd, collector, logLines) {
  const range = {
    start: `${startYmd}T00:00:00+08:00`,
    end: `${endYmd}T23:59:59+08:00`,
  };
  const countRes = await queryStudyRecords({ next_study_date: range, as_count: true, limit: 1 });
  const count = countRes.count ?? 0;
  if (count === 0) return;

  const span = diffDaysYMD(startYmd, endYmd);
  if (count >= 1000 && span > 0) {
    const mid = addDaysYMD(startYmd, Math.floor(span / 2));
    const nextAfterMid = addDaysYMD(mid, 1);
    await fetchWindowRecords(startYmd, mid, collector, logLines);
    await fetchWindowRecords(nextAfterMid, endYmd, collector, logLines);
    return;
  }

  const res = await queryStudyRecords({ next_study_date: range, as_count: false, limit: 1000 });
  const recs = res.records || [];
  let studiedInWindow = 0;
  for (const r of recs) {
    if (r.last_response && r.last_response !== "STUDY_RESPONSE_UNSPECIFIED") {
      collector.set(r.voc_spelling.toLowerCase(), r);
      studiedInWindow++;
    }
  }
  const warning = recs.length === 1000 && studiedInWindow === 1000 ? " [WARN: single-day 1000 studied cap hit]" : "";
  logLines.push(`${startYmd}..${endYmd}: total=${count}, fetched=${recs.length}, studied=${studiedInWindow}${warning}`);
}

async function performSync() {
  const startedAt = Date.now();
  const tracker = loadTracker();
  const today = getBeijingDate(0);
  const logLines = [];

  const totalCountRes = await queryStudyRecords({ as_count: true, limit: 1 });
  const progressRes = await maimemoApi("/api/v1/memo/study/get_study_progress", { method: "POST", body: {} });
  const todayRes = await maimemoApi("/api/v1/memo/study/get_today_items", {
    method: "POST",
    body: { voc_ids: [], spellings: [], limit: 1000 },
  });
  const stickingRes = await queryStudyRecords({ tags: ["STICKING"], as_count: false, limit: 1000 });

  const studiedMap = new Map();
  // Isolate today & tomorrow (which may carry unstudied backlog) so future ranges avoid unnecessary splits
  const initialWindows = [
    ["2020-01-01", addDaysYMD(today, -1)],
    [today, today],
    [addDaysYMD(today, 1), addDaysYMD(today, 1)],
    [addDaysYMD(today, 2), addDaysYMD(today, 14)],
    [addDaysYMD(today, 15), addDaysYMD(today, 60)],
    [addDaysYMD(today, 61), addDaysYMD(today, 365)],
    [addDaysYMD(today, 366), "2035-12-31"],
  ];

  for (const [s, e] of initialWindows) {
    await fetchWindowRecords(s, e, studiedMap, logLines);
  }

  const stickingRecords = stickingRes.records || [];
  const stickingSet = new Set();
  for (const r of stickingRecords) {
    const key = r.voc_spelling.toLowerCase();
    stickingSet.add(key);
    if (r.last_response && r.last_response !== "STUDY_RESPONSE_UNSPECIFIED") {
      studiedMap.set(key, r);
    }
  }

  const todayItems = todayRes.today_items || [];
  const todayMap = new Map();
  for (const item of todayItems) {
    todayMap.set(item.voc_spelling.toLowerCase(), item);
  }

  for (const w of Object.values(tracker.words)) {
    w.today_response = null;
    w.is_sticking = false;
  }

  let newlyAdded = 0;
  let migratedFromExtra = 0;

  const promoteExtraIfPresent = (key, targetEntry) => {
    if (tracker.extra_words && tracker.extra_words[key]) {
      const ex = tracker.extra_words[key];
      targetEntry.missed_count = Math.max(targetEntry.missed_count, ex.missed_count || 0);
      targetEntry.retry_stage = Math.max(targetEntry.retry_stage, ex.retry_stage || 0);
      if (ex.next_retry_day !== null && targetEntry.next_retry_day === null) {
        targetEntry.next_retry_day = ex.next_retry_day;
      }
      targetEntry.reading_count = Math.max(targetEntry.reading_count, ex.reading_count || 0);
      delete tracker.extra_words[key];
      migratedFromExtra++;
    }
  };

  for (const [key, rec] of studiedMap.entries()) {
    const existing = tracker.words[key];
    const todayInfo = todayMap.get(key);
    const isSticking = stickingSet.has(key) || (rec.tags || []).includes("STICKING");

    if (!existing) {
      newlyAdded++;
      tracker.words[key] = {
        spelling: rec.voc_spelling,
        voc_id: rec.voc_id,
        is_studied: true,
        first_study_date: rec.first_study_date || null,
        last_study_date: rec.last_study_date || null,
        next_study_date: rec.next_study_date || null,
        study_count: rec.study_count ?? 0,
        last_response: rec.last_response || null,
        is_sticking: isSticking,
        today_response: todayInfo?.first_response || null,
        reading_count: 0,
        last_reading_day: 0,
        last_reading_date: null,
        last_covered_round: 0,
        missed_count: 0,
        retry_stage: 0,
        next_retry_day: null,
      };
      promoteExtraIfPresent(key, tracker.words[key]);
    } else {
      existing.spelling = rec.voc_spelling;
      existing.voc_id = rec.voc_id;
      existing.is_studied = true;
      existing.first_study_date = rec.first_study_date || existing.first_study_date;
      existing.last_study_date = rec.last_study_date || existing.last_study_date;
      existing.next_study_date = rec.next_study_date || existing.next_study_date;
      existing.study_count = rec.study_count ?? existing.study_count;
      existing.last_response = rec.last_response || existing.last_response;
      existing.is_sticking = isSticking;
      existing.today_response = todayInfo?.first_response || null;
      promoteExtraIfPresent(key, existing);
    }
  }

  for (const [key, item] of todayMap.entries()) {
    if (item.is_finished && !tracker.words[key]) {
      newlyAdded++;
      tracker.words[key] = {
        spelling: item.voc_spelling,
        voc_id: item.voc_id,
        is_studied: true,
        first_study_date: `${today}T00:00:00+08:00`,
        last_study_date: `${today}T00:00:00+08:00`,
        next_study_date: null,
        study_count: 1,
        last_response: item.first_response || "FAMILIAR",
        is_sticking: stickingSet.has(key),
        today_response: item.first_response || null,
        reading_count: 0,
        last_reading_day: 0,
        last_reading_date: null,
        last_covered_round: 0,
        missed_count: 0,
        retry_stage: 0,
        next_retry_day: null,
      };
      promoteExtraIfPresent(key, tracker.words[key]);
    } else if (tracker.words[key]) {
      tracker.words[key].today_response = item.first_response || null;
    }
  }

  const allStudied = Object.values(tracker.words).filter((w) => w.is_studied);
  tracker.last_synced_at = new Date().toISOString();
  tracker.maimemo_stats = {
    total_planned_count: totalCountRes.count ?? 0,
    studied_count: allStudied.length,
    sticking_count: allStudied.filter((w) => w.is_sticking).length,
    today_progress: progressRes.progress || null,
  };

  saveTracker(tracker);

  return {
    action: "sync",
    elapsed_ms: Date.now() - startedAt,
    newly_added_studied_words: newlyAdded,
    migrated_from_extra_words: migratedFromExtra,
    windows: logLines,
    status: buildStatusSummary(tracker),
  };
}

async function cmdSync() {
  const result = await performSync();
  console.log(JSON.stringify(result, null, 2));
}

// ---------- Status ----------

function buildStatusSummary(tracker) {
  const studied = Object.values(tracker.words).filter((w) => w.is_studied);
  const extras = Object.values(tracker.extra_words || {});
  const totalStudied = studied.length;
  const totalPlanned = tracker.maimemo_stats.total_planned_count || totalStudied;
  const round = tracker.round;
  const nextDay = tracker.day + 1;

  const roundCovered = studied.filter((w) => w.last_covered_round >= round).length;
  const roundRemaining = totalStudied - roundCovered;
  const everCovered = studied.filter((w) => w.reading_count > 0).length;
  const stickingAll = studied.filter((w) => w.is_sticking);
  const stickingCovered = stickingAll.filter((w) => w.last_covered_round >= round).length;

  const retryStudiedAll = studied.filter((w) => w.next_retry_day !== null);
  const retryExtraAll = extras.filter((w) => w.next_retry_day !== null);
  const retryAllCount = retryStudiedAll.length + retryExtraAll.length;
  const retryDueCount =
    retryStudiedAll.filter((w) => w.next_retry_day <= nextDay).length +
    retryExtraAll.filter((w) => w.next_retry_day <= nextDay).length;

  const customKnownCount = loadCustomKnownWords().length;
  const pct = (a, b) => (b > 0 ? Number(((a / b) * 100).toFixed(1)) : 0);

  return {
    data_dir: RUNTIME.paths.dataDir,
    completed_days: tracker.day,
    current_round: round,
    last_synced_at: tracker.last_synced_at,
    studied_count: totalStudied,
    total_planned_count: totalPlanned,
    round_covered: roundCovered,
    round_remaining: roundRemaining,
    round_coverage_pct: pct(roundCovered, totalStudied),
    full_plan_coverage_pct: pct(everCovered, totalPlanned),
    sticking_covered: stickingCovered,
    sticking_total: stickingAll.length,
    retry_due_next_day: retryDueCount,
    retry_total: retryAllCount,
    extra_reading_words_total: extras.length,
    custom_known_vocab_count: customKnownCount,
    notepad: tracker.notepad,
    has_pending_draw: Boolean(tracker.pending_draw),
    weekly_review_due: tracker.day > 0 && tracker.day % 7 === 0,
    progress_banner: `第 ${round} 轮阅读覆盖：${roundCovered} / ${totalStudied}（${pct(roundCovered, totalStudied)}%）｜全量规划进度：${everCovered} / ${totalPlanned}（${pct(everCovered, totalPlanned)}%）｜顽固词已覆盖：${stickingCovered} / ${stickingAll.length}｜待返场卡壳词：${retryAllCount}`,
  };
}

function cmdStatus() {
  const tracker = loadTracker();
  console.log(JSON.stringify(buildStatusSummary(tracker), null, 2));
}

// ---------- Weekly Review ----------

function cmdWeekly(args) {
  const { opts } = parseFlags(args);
  const windowDays = Math.max(1, Math.min(30, Number(opts.days) || 7));
  const tracker = loadTracker();
  const status = buildStatusSummary(tracker);
  const recentHistory = (tracker.history || []).slice(-windowDays);

  const recentWordsSet = new Set();
  const recentMissedCount = new Map();
  let totalReadingSlots = 0;

  for (const h of recentHistory) {
    for (const w of h.words || []) {
      recentWordsSet.add(w.toLowerCase());
      totalReadingSlots++;
    }
    for (const m of h.missed_words || []) {
      const k = m.toLowerCase();
      recentMissedCount.set(k, (recentMissedCount.get(k) || 0) + 1);
    }
  }

  const allMissedCombined = [
    ...Object.values(tracker.words).map((w) => ({ ...w, source: "maimemo_studied" })),
    ...Object.values(tracker.extra_words || {}).map((w) => ({ ...w, source: "reading_extra" })),
  ]
    .filter((w) => w.missed_count > 0)
    .sort((a, b) => b.missed_count - a.missed_count || (b.study_count || 0) - (a.study_count || 0) || a.spelling.localeCompare(b.spelling))
    .slice(0, 15)
    .map((w) => ({
      spelling: w.spelling,
      source: w.source,
      missed_count: w.missed_count,
      next_retry_day: w.next_retry_day,
      is_sticking: Boolean(w.is_sticking),
      study_count: w.study_count || 0,
    }));

  const recentMissedTop = [...recentMissedCount.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, cnt]) => {
      const entry = tracker.words[k] || (tracker.extra_words || {})[k];
      return {
        spelling: entry?.spelling || k,
        source: tracker.words[k] ? "maimemo_studied" : "reading_extra",
        missed_in_window: cnt,
        total_missed: entry?.missed_count || cnt,
        next_retry_day: entry?.next_retry_day ?? null,
      };
    });

  const avgWordsPerDay =
    recentHistory.length > 0 ? Number((totalReadingSlots / recentHistory.length).toFixed(1)) : tracker.defaults.words_per_day;
  const estDaysLeftThisRound =
    avgWordsPerDay > 0 ? Math.ceil(status.round_remaining / avgWordsPerDay) : null;

  console.log(
    JSON.stringify(
      {
        action: "weekly",
        window_days_requested: windowDays,
        days_completed_in_window: recentHistory.length,
        day_range:
          recentHistory.length > 0
            ? `Day ${recentHistory[0].day} (${recentHistory[0].date}) ~ Day ${recentHistory[recentHistory.length - 1].day} (${recentHistory[recentHistory.length - 1].date})`
            : "暂无已完成记录",
        unique_words_reviewed_in_window: recentWordsSet.size,
        total_word_appearances_in_window: totalReadingSlots,
        avg_words_per_day: avgWordsPerDay,
        est_days_left_current_round: estDaysLeftThisRound,
        missed_in_window: recentMissedTop,
        all_time_top_missed_words: allMissedCombined,
        status,
      },
      null,
      2
    )
  );
}

// ---------- Deterministic Draw & Combined Next ----------

function parseFlags(args) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith("--")) {
        opts[key] = true;
      } else {
        if (key === "missed") {
          const list = [];
          while (i + 1 < args.length && !args[i + 1].startsWith("--")) {
            list.push(args[++i]);
          }
          opts[key] = (opts[key] || []).concat(list);
        } else {
          opts[key] = next;
          i++;
        }
      }
    } else {
      positional.push(a);
    }
  }
  return { opts, positional };
}

function performDraw(args) {
  const { opts } = parseFlags(args);
  const tracker = loadTracker();
  const studied = Object.values(tracker.words).filter((w) => w.is_studied);
  const extras = Object.values(tracker.extra_words || {});
  if (studied.length === 0) {
    throw new Error("词库为空，请先运行 node src/tracker.mjs sync");
  }

  if (tracker.pending_draw && !opts.force) {
    return {
      reused_pending_draw: true,
      note: "检测到尚未 commit 的当日抽词批次，直接复用以防漏词（如需强制重抽请加 --force）。",
      draft_path: RUNTIME.paths.draftPath,
      draw: tracker.pending_draw,
      status: buildStatusSummary(tracker),
    };
  }

  const count = Math.max(9, Math.min(90, Number(opts.count) || tracker.defaults.words_per_day || 36));
  const attackQuota = Math.max(0, Math.min(count, Number(opts.attack) || tracker.defaults.attack_quota || 12));
  const nextDay = tracker.day + 1;
  const todayBjt = getBeijingDate(0);

  let activeRound = tracker.round;
  if (studied.every((w) => w.last_covered_round >= activeRound)) {
    activeRound += 1;
    tracker.round = activeRound;
  }

  const pickedMap = new Map();

  const addPick = (w, bucket, subType, reason, targetRound, isExtra = false) => {
    const key = w.spelling.toLowerCase();
    if (pickedMap.has(key)) return false;
    pickedMap.set(key, {
      spelling: w.spelling,
      bucket,
      sub_type: subType, // "retry_blind" | "today_weak" | "sticking" | "mainline"
      is_extra: isExtra,
      bold_in_passage: subType !== "retry_blind",
      reason,
      target_round: targetRound,
      study_count: w.study_count ?? 0,
      last_response: w.last_response ?? null,
      is_sticking: Boolean(w.is_sticking),
      missed_count: w.missed_count ?? 0,
    });
    return true;
  };

  // Bucket 1: Attack / Retry (up to attackQuota)
  const retryDue = [
    ...studied.filter((w) => w.next_retry_day !== null && w.next_retry_day <= nextDay).map((w) => ({ w, isExtra: false })),
    ...extras.filter((w) => w.next_retry_day !== null && w.next_retry_day <= nextDay).map((w) => ({ w, isExtra: true })),
  ].sort(
    (a, b) =>
      a.w.next_retry_day - b.w.next_retry_day ||
      (a.isExtra ? 1 : 0) - (b.isExtra ? 1 : 0) ||
      b.w.missed_count - a.w.missed_count ||
      a.w.spelling.localeCompare(b.w.spelling)
  );

  for (const { w, isExtra } of retryDue) {
    if (pickedMap.size >= attackQuota) break;
    const tag = isExtra ? "阅读补充词返场·正文不加粗盲测" : "阅读卡壳返场·正文不加粗盲测";
    addPick(w, "attack", "retry_blind", `${tag} (missed=${w.missed_count})`, activeRound, isExtra);
  }

  const todayWeak = studied
    .filter(
      (w) =>
        (w.today_response === "FORGET" || w.today_response === "VAGUE") &&
        (w.last_covered_round < activeRound || nextDay - w.last_reading_day >= 5)
    )
    .sort((a, b) => {
      const rank = (r) => (r === "FORGET" ? 0 : 1);
      return rank(a.today_response) - rank(b.today_response) || b.study_count - a.study_count || a.spelling.localeCompare(b.spelling);
    });

  for (const w of todayWeak) {
    if (pickedMap.size >= attackQuota) break;
    addPick(w, "attack", "today_weak", `今日墨墨${w.today_response === "FORGET" ? "忘记" : "模糊"}`, activeRound, false);
  }

  const stickingUnseen = studied
    .filter((w) => w.is_sticking && w.last_covered_round < activeRound)
    .sort((a, b) => b.study_count - a.study_count || a.spelling.localeCompare(b.spelling));

  for (const w of stickingUnseen) {
    if (pickedMap.size >= attackQuota) break;
    addPick(w, "attack", "sticking", `顽固词 (复习${w.study_count}次)`, activeRound, false);
  }

  // Bucket 2: Mainline Unseen Queue (fill up to count)
  const responseRank = (r) => (r === "FORGET" ? 0 : r === "VAGUE" ? 1 : 2);
  const sortMainline = (a, b) =>
    responseRank(a.last_response) - responseRank(b.last_response) ||
    (a.first_study_date || "9999").localeCompare(b.first_study_date || "9999") ||
    a.spelling.localeCompare(b.spelling);

  const unseenCurrentRound = studied
    .filter((w) => w.last_covered_round < activeRound && !pickedMap.has(w.spelling.toLowerCase()))
    .sort(sortMainline);

  for (const w of unseenCurrentRound) {
    if (pickedMap.size >= count) break;
    addPick(w, "mainline", "mainline", `第${activeRound}轮未覆盖主线词`, activeRound, false);
  }

  let roundCompletedInBatch = false;
  if (pickedMap.size < count) {
    roundCompletedInBatch = true;
    const nextRound = activeRound + 1;
    const nextRoundPool = studied
      .filter((w) => !pickedMap.has(w.spelling.toLowerCase()))
      .sort((a, b) => b.missed_count - a.missed_count || (b.is_sticking ? 1 : 0) - (a.is_sticking ? 1 : 0) || sortMainline(a, b));
    for (const w of nextRoundPool) {
      if (pickedMap.size >= count) break;
      addPick(w, "mainline", "mainline", `第${nextRound}轮主线词`, nextRound, false);
    }
  }

  const items = [...pickedMap.values()];
  const draw = {
    day: nextDay,
    date: todayBjt,
    round: activeRound,
    round_completed_in_batch: roundCompletedInBatch,
    total_count: items.length,
    retry_blind_words: items.filter((x) => !x.bold_in_passage).map((x) => x.spelling),
    bold_target_words: items.filter((x) => x.bold_in_passage).map((x) => x.spelling),
    attack_words: items.filter((x) => x.bucket === "attack").map((x) => x.spelling),
    mainline_words: items.filter((x) => x.bucket === "mainline").map((x) => x.spelling),
    words: items.map((x) => x.spelling),
    items,
  };

  tracker.pending_draw = draw;
  saveTracker(tracker);

  return {
    reused_pending_draw: false,
    draft_path: RUNTIME.paths.draftPath,
    draw,
    status: buildStatusSummary(tracker),
  };
}

function cmdDraw(args) {
  console.log(JSON.stringify(performDraw(args), null, 2));
}

async function cmdNext(args) {
  const syncRes = await performSync();
  const drawRes = performDraw(args);
  // Compact output (avoid duplicating huge per-item metadata twice)
  console.log(
    JSON.stringify(
      {
        action: "next",
        sync: {
          elapsed_ms: syncRes.elapsed_ms,
          newly_added_studied_words: syncRes.newly_added_studied_words,
          migrated_from_extra_words: syncRes.migrated_from_extra_words,
        },
        reused_pending_draw: drawRes.reused_pending_draw,
        draft_path: drawRes.draft_path,
        draw: {
          day: drawRes.draw.day,
          date: drawRes.draw.date,
          round: drawRes.draw.round,
          round_completed_in_batch: drawRes.draw.round_completed_in_batch,
          total_count: drawRes.draw.total_count,
          retry_blind_words: drawRes.draw.retry_blind_words,
          bold_target_words: drawRes.draw.bold_target_words,
          attack_words: drawRes.draw.attack_words,
          mainline_words: drawRes.draw.mainline_words,
          words: drawRes.draw.words,
        },
        status: drawRes.status,
      },
      null,
      2
    )
  );
}

// ---------- Morphology & Verification ----------

function generateInflections(base) {
  const w = stripAccents(base).toLowerCase();
  const forms = new Set([w]);
  forms.add(w + "s");
  forms.add(w + "es");
  if (w.endsWith("y") && w.length > 2 && !/[aeiou]y$/.test(w)) {
    forms.add(w.slice(0, -1) + "ies");
    forms.add(w.slice(0, -1) + "ied");
    forms.add(w.slice(0, -1) + "ier");
    forms.add(w.slice(0, -1) + "iest");
    forms.add(w.slice(0, -1) + "ily");
  }
  if (w.endsWith("f")) forms.add(w.slice(0, -1) + "ves");
  if (w.endsWith("fe")) forms.add(w.slice(0, -2) + "ves");
  forms.add(w + "ed");
  forms.add(w + "ing");
  forms.add(w + "er");
  forms.add(w + "est");
  forms.add(w + "ly");
  forms.add(w + "ally");
  if (w.endsWith("e")) {
    forms.add(w + "d");
    forms.add(w + "r");
    forms.add(w + "st");
    if (w.length > 2 && !w.endsWith("ee")) {
      forms.add(w.slice(0, -1) + "ing");
    }
    if (w.endsWith("le") && w.length > 3) {
      forms.add(w.slice(0, -1) + "y");
    }
  }
  if (/[aeiou][bcdfghjklmnpqrstvwxz]$/.test(w) && !/[wxy]$/.test(w)) {
    const last = w[w.length - 1];
    forms.add(w + last + "ed");
    forms.add(w + last + "ing");
    forms.add(w + last + "er");
    forms.add(w + last + "est");
  }
  if (w.endsWith("ic")) forms.add(w + "ally");
  for (const [irr, root] of Object.entries(IRREGULAR_TO_BASE)) {
    if (root === w) forms.add(irr);
  }
  return forms;
}

function loadAllowedBaseVocabSet() {
  const data = JSON.parse(readFileSync(RUNTIME.paths.basicVocabPath, "utf-8"));
  const set = new Set();
  for (const w of data.words || []) {
    for (const f of generateInflections(w)) set.add(f);
  }
  for (const cw of loadCustomKnownWords()) {
    for (const f of generateInflections(cw)) set.add(f);
  }
  return set;
}

function buildBasicWordListRevIndex() {
  const data = JSON.parse(readFileSync(RUNTIME.paths.basicVocabPath, "utf-8"));
  const index = new Map();
  for (const raw of data.words || []) {
    const base = stripAccents(raw).toLowerCase();
    if (IRREGULAR_TO_BASE[base]) continue;
    for (const form of generateInflections(base)) {
      const arr = index.get(form) || [];
      if (!arr.includes(base)) arr.push(base);
      index.set(form, arr);
    }
  }
  return index;
}

function extractPassages(markdown) {
  const regex = /<!--\s*PASSAGE_START\s*-->([\s\S]*?)<!--\s*PASSAGE_END\s*-->/gi;
  const passages = [];
  let match;
  while ((match = regex.exec(markdown)) !== null) {
    passages.push(match[1].trim());
  }
  return passages;
}

function extractAnnotatedWords(passageText) {
  const normalized = stripAccents(passageText);
  const annotated = new Set();
  const re = /\*{0,2}([A-Za-z][A-Za-z'-]*)\*{0,2}\s*[（(][^）)\n]*[\u4e00-\u9fff][^）)\n]*[）)]/g;
  let m;
  while ((m = re.exec(normalized)) !== null) {
    annotated.add(m[1].toLowerCase());
  }
  return annotated;
}

function extractBoldTokens(passageText) {
  const normalized = stripAccents(passageText);
  const boldSet = new Set();
  const re = /\*\*([^*]+)\*\*/g;
  let m;
  while ((m = re.exec(normalized)) !== null) {
    const tokens = m[1].match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || [];
    for (const t of tokens) {
      boldSet.add(t.replace(/’/g, "'").toLowerCase());
    }
  }
  return boldSet;
}

function tokenizeEnglish(text) {
  const cleaned = stripAccents(text)
    .replace(/[（(][^）)\n]*[\u4e00-\u9fff][^）)\n]*[）)]/g, " ")
    .replace(/\*\*/g, "")
    .replace(/[`*_~]/g, "");
  const matches = cleaned.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || [];
  return matches.map((t) => t.replace(/’/g, "'"));
}

function buildDrawFromHistory(tracker, requestedDay) {
  const history = tracker.history || [];
  if (history.length === 0) {
    throw new Error("还没有任何已归档的阅读记录，无法按历史天数校验或重写");
  }
  const targetDay =
    requestedDay !== undefined && requestedDay !== null && requestedDay !== ""
      ? Number(requestedDay)
      : tracker.day || history[history.length - 1].day;
  if (!Number.isInteger(targetDay) || targetDay <= 0) {
    throw new Error(`无效的天数参数 --day ${requestedDay}`);
  }
  const hist = history.find((h) => h.day === targetDay);
  if (!hist) {
    throw new Error(`找不到 Day ${targetDay} 的归档记录`);
  }
  const words = hist.words || [];
  const retryBlindWords = hist.retry_blind_words || [];
  const blindSet = new Set(retryBlindWords.map((w) => w.toLowerCase()));
  return {
    history: hist,
    draw: {
      day: hist.day,
      date: hist.date,
      round: hist.round,
      total_count: words.length,
      retry_blind_words: retryBlindWords,
      bold_target_words: words.filter((w) => !blindSet.has(w.toLowerCase())),
      attack_words: hist.attack_words || [],
      mainline_words: hist.mainline_words || [],
      words,
    },
  };
}

function verifyDraftFile(filePath, tracker, drawOverride = null) {
  const absPath = resolve(filePath || RUNTIME.paths.draftPath);
  if (!existsSync(absPath)) {
    throw new Error(`找不到草稿文件: ${absPath}`);
  }
  const draw = drawOverride || tracker.pending_draw;
  if (!draw) {
    throw new Error("当前没有 pending_draw，请先运行 node src/tracker.mjs next（或传 --day N 校验历史天数）");
  }

  const md = readFileSync(absPath, "utf-8");
  const passages = extractPassages(md);
  const parsedForRender = parseReadingMarkdown(md);

  const basicSet = loadAllowedBaseVocabSet();
  const studiedSet = new Set();
  for (const w of Object.values(tracker.words)) {
    if (w.is_studied) {
      for (const f of generateInflections(w.spelling)) studiedSet.add(f);
    }
  }
  for (const w of Object.values(tracker.extra_words || {})) {
    for (const f of generateInflections(w.spelling)) studiedSet.add(f);
  }
  const targetMap = new Map();
  for (const tw of draw.words) {
    targetMap.set(tw, generateInflections(tw));
  }

  const retryBlindList = draw.retry_blind_words || [];
  const retryBlindForms = new Map();
  for (const rw of retryBlindList) {
    retryBlindForms.set(rw, generateInflections(rw));
  }

  const allPassageTokens = new Set();
  const allBoldTokens = new Set();
  const passageReports = [];
  const unannotatedOov = new Map();
  const redundantAnnotated = new Map();

  const isKnownWithoutAnnotation = (tok) => {
    if (tok.length <= 1) return true;
    if (basicSet.has(tok) || studiedSet.has(tok)) return true;
    for (const formSet of targetMap.values()) {
      if (formSet.has(tok)) return true;
    }
    return false;
  };

  const isKnownTokenOrCompound = (rawLower) => {
    const noPoss = rawLower.endsWith("'s")
      ? rawLower.slice(0, -2)
      : rawLower.endsWith("s'")
      ? rawLower.slice(0, -1)
      : rawLower;
    if (isKnownWithoutAnnotation(rawLower) || isKnownWithoutAnnotation(noPoss)) return true;
    if (noPoss.includes("-")) {
      const parts = noPoss.split("-").filter(Boolean);
      if (parts.length > 1 && parts.every((p) => isKnownWithoutAnnotation(p))) return true;
    }
    return false;
  };

  const minWords = tracker.defaults.passage_min_words ?? PASSAGE_MIN_WORDS;
  const maxWords = tracker.defaults.passage_max_words ?? PASSAGE_MAX_WORDS;
  const p3MinWords = tracker.defaults.passage3_min_words ?? PASSAGE3_MIN_WORDS;
  const p3MaxWords = tracker.defaults.passage3_max_words ?? PASSAGE3_MAX_WORDS;
  const expectedPerPassage = draw.words.length / 3;
  const minTargetsPerPassage = Math.max(3, Math.floor(expectedPerPassage) - 3);
  const maxTargetsPerPassage = Math.ceil(expectedPerPassage) + 3;

  passages.forEach((text, idx) => {
    const annotated = extractAnnotatedWords(text);
    const annotatedForms = new Set();
    const passageRedundantAnnotated = [];
    for (const aw of annotated) {
      if (isKnownTokenOrCompound(aw)) {
        passageRedundantAnnotated.push(aw);
        const list = redundantAnnotated.get(aw) || [];
        if (!list.includes(idx + 1)) list.push(idx + 1);
        redundantAnnotated.set(aw, list);
      }
      for (const f of generateInflections(aw)) annotatedForms.add(f);
    }

    const boldInPassage = extractBoldTokens(text);
    for (const bt of boldInPassage) allBoldTokens.add(bt);

    const tokens = tokenizeEnglish(text);
    const passageTokenSet = new Set();
    const passageOov = [];

    for (const rawTok of tokens) {
      const lower = rawTok.toLowerCase();
      allPassageTokens.add(lower);
      passageTokenSet.add(lower);

      const noPoss = lower.endsWith("'s") ? lower.slice(0, -2) : lower.endsWith("s'") ? lower.slice(0, -1) : lower;
      allPassageTokens.add(noPoss);
      passageTokenSet.add(noPoss);

      const isAllowed = (tok) => isKnownWithoutAnnotation(tok) || annotatedForms.has(tok);

      let ok = isAllowed(lower) || isAllowed(noPoss);
      if (!ok && noPoss.includes("-")) {
        const parts = noPoss.split("-").filter(Boolean);
        if (parts.length > 1 && parts.every((p) => isAllowed(p))) {
          ok = true;
        }
      }

      if (!ok) {
        passageOov.push(rawTok);
        const list = unannotatedOov.get(lower) || [];
        if (!list.includes(idx + 1)) list.push(idx + 1);
        unannotatedOov.set(lower, list);
      }
    }

    const targetsHitInPassage = [];
    for (const [tw, formSet] of targetMap.entries()) {
      for (const f of formSet) {
        if (passageTokenSet.has(f)) {
          targetsHitInPassage.push(tw);
          break;
        }
      }
    }

    const renderedSec = parsedForRender.sections[idx];
    const qCount = renderedSec ? renderedSec.questions.length : 0;
    const validOptionsOk = renderedSec
      ? renderedSec.questions.every((q) => q.options.length >= 3)
      : false;

    const pMin = idx === 2 ? p3MinWords : minWords;
    const pMax = idx === 2 ? p3MaxWords : maxWords;

    passageReports.push({
      passage: idx + 1,
      word_count: tokens.length,
      expected_word_range: `${pMin}–${pMax}`,
      word_count_ok: tokens.length >= pMin && tokens.length <= pMax,
      target_words_hit_count: targetsHitInPassage.length,
      target_balance_ok:
        targetsHitInPassage.length >= minTargetsPerPassage &&
        targetsHitInPassage.length <= maxTargetsPerPassage,
      question_count: qCount,
      questions_ok: qCount === QUESTIONS_PER_PASSAGE && validOptionsOk,
      annotated_oov_count: annotated.size,
      annotated_oov_words: [...annotated],
      redundant_annotated_words: passageRedundantAnnotated,
      unannotated_oov_words: [...new Set(passageOov)],
    });
  });

  const missingTargets = [];
  const hitTargets = [];
  for (const [tw, formSet] of targetMap.entries()) {
    let found = false;
    for (const f of formSet) {
      if (allPassageTokens.has(f)) {
        found = true;
        break;
      }
    }
    if (found) hitTargets.push(tw);
    else missingTargets.push(tw);
  }

  const wronglyBoldedRetries = [];
  for (const [rw, formSet] of retryBlindForms.entries()) {
    for (const f of formSet) {
      if (allBoldTokens.has(f)) {
        wronglyBoldedRetries.push(rw);
        break;
      }
    }
  }

  const maxAnnotated = tracker.defaults.max_annotated_oov_per_passage ?? 3;
  const tooManyAnnotated = passageReports.filter((p) => p.annotated_oov_count > maxAnnotated);
  const badLengthPassages = passageReports.filter((p) => !p.word_count_ok);
  const badBalancePassages = passageReports.filter((p) => !p.target_balance_ok);
  const badQuestionPassages = passageReports.filter((p) => !p.questions_ok);

  const missingAnswerKeys = [];
  for (let p = 1; p <= 3; p++) {
    for (let q = 1; q <= QUESTIONS_PER_PASSAGE; q++) {
      const k = `p${p}_q${q}`;
      if (!parsedForRender.answerKey[k]?.answer) {
        missingAnswerKeys.push(`P${p}-${q}`);
      }
    }
  }
  const breakdownOk =
    parsedForRender.hasBreakdownSection && parsedForRender.breakdownCount >= MIN_BREAKDOWN_SENTENCES;

  const errors = [];
  if (passages.length !== 3) {
    errors.push(`需要恰好 3 篇使用 <!-- PASSAGE_START --> ... <!-- PASSAGE_END --> 包裹的文章，实际检测到 ${passages.length} 篇`);
  }
  if (parsedForRender.sections.length !== 3) {
    errors.push(`需要恰好 3 个 '### Passage 1/2/3: ...' 标题以便渲染网页，实际检测到 ${parsedForRender.sections.length} 个`);
  }
  if (missingTargets.length > 0) {
    errors.push(`遗漏了 ${missingTargets.length} 个当日目标词：${missingTargets.join(", ")}`);
  }
  if (unannotatedOov.size > 0) {
    errors.push(`检测到 ${unannotatedOov.size} 个未加中文注释的超纲词：${[...unannotatedOov.keys()].join(", ")}`);
  }
  if (redundantAnnotated.size > 0) {
    errors.push(
      `检测到 ${redundantAnnotated.size} 个已学/基础词被多余添加了中文注释（请去掉括号避免剧透）：${[...redundantAnnotated.keys()].join(", ")}`
    );
  }
  if (tooManyAnnotated.length > 0) {
    errors.push(`部分文章注释超纲词超过上限（${maxAnnotated}个）：第 ${tooManyAnnotated.map((p) => p.passage).join(", ")} 篇`);
  }
  if (badLengthPassages.length > 0) {
    errors.push(
      `篇幅超出范围：${badLengthPassages
        .map((p) => `第 ${p.passage} 篇(${p.word_count}词，要求 ${p.expected_word_range}词)`)
        .join("、")}`
    );
  }
  if (badBalancePassages.length > 0) {
    errors.push(
      `目标词分布不均衡（建议每篇 ${minTargetsPerPassage}–${maxTargetsPerPassage} 词）：${badBalancePassages
        .map((p) => `第 ${p.passage} 篇(${p.target_words_hit_count}词)`)
        .join("、")}`
    );
  }
  if (badQuestionPassages.length > 0) {
    errors.push(
      `题目结构不完整（每篇需 3 道题且每题含 A/B/C 选项）：${badQuestionPassages
        .map((p) => `第 ${p.passage} 篇(检测到${p.question_count}题)`)
        .join("、")}`
    );
  }
  if (wronglyBoldedRetries.length > 0) {
    errors.push(
      `以下卡壳返场词按规则应取消加粗（盲测检验），但在正文中被加粗了：${wronglyBoldedRetries.join(", ")}`
    );
  }
  if (missingAnswerKeys.length > 0) {
    errors.push(
      `折叠区缺少可机读的参考答案（共缺 ${missingAnswerKeys.length} 题：${missingAnswerKeys.join(", ")}；请使用 '- **P1-1: A** — 解析' 格式）`
    );
  }
  if (!breakdownOk) {
    errors.push(
      `折叠区缺少「#### Passage 3 考研长难句主干拆解」板块或拆解句数不足 ${MIN_BREAKDOWN_SENTENCES} 句（当前检测到 ${parsedForRender.breakdownCount} 句）`
    );
  }

  return {
    passed: errors.length === 0,
    day: draw.day,
    passage_count: passages.length,
    target_coverage: `${hitTargets.length} / ${draw.words.length}`,
    missing_targets: missingTargets,
    wrongly_bolded_retries: wronglyBoldedRetries,
    unannotated_oov: Object.fromEntries(unannotatedOov),
    redundant_annotated: Object.fromEntries(redundantAnnotated),
    answer_keys_found: Object.keys(parsedForRender.answerKey).length,
    missing_answer_keys: missingAnswerKeys,
    has_p3_breakdown: parsedForRender.hasBreakdownSection,
    p3_breakdown_count: parsedForRender.breakdownCount,
    limits: {
      passage_1_2_words: `${minWords}–${maxWords}`,
      passage_3_words: `${p3MinWords}–${p3MaxWords}`,
      targets_per_passage: `${minTargetsPerPassage}–${maxTargetsPerPassage}`,
      questions_per_passage: QUESTIONS_PER_PASSAGE,
      max_annotated_oov: maxAnnotated,
      min_p3_breakdown_sentences: MIN_BREAKDOWN_SENTENCES,
    },
    passages: passageReports,
    errors,
  };
}

function cmdVerify(args) {
  const { opts, positional } = parseFlags(args);
  const targetFile = positional[0] || RUNTIME.paths.draftPath;
  const tracker = loadTracker();
  const drawOverride = opts.day !== undefined ? buildDrawFromHistory(tracker, opts.day).draw : null;
  const report = verifyDraftFile(targetFile, tracker, drawOverride);
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exit(1);
}

// ---------- Render & Index CLI ----------

function cmdRender(args) {
  const { opts, positional } = parseFlags(args);
  const tracker = loadTracker();
  const status = buildStatusSummary(tracker);

  if (opts.all) {
    const rendered = [];
    const skipped = [];
    for (const h of tracker.history || []) {
      const mdPath = join(RUNTIME.paths.dataDir, h.file);
      if (!existsSync(mdPath)) {
        skipped.push(h.file);
        continue;
      }
      const htmlPath = renderHtmlFromMarkdown(mdPath, {
        day: h.day,
        date: h.date,
        progressBanner: status.progress_banner,
        retryBlindWords: h.retry_blind_words || [],
        contentVersion: h.rewritten_at || "",
      });
      rendered.push({ day: h.day, html_path: htmlPath });
    }
    const indexPath = renderIndexHtml(tracker, status, RUNTIME.paths.readingsDir, getBeijingDate(0));
    console.log(
      JSON.stringify({ action: "render-all", rendered_count: rendered.length, rendered, skipped, index_path: indexPath }, null, 2)
    );
    return;
  }

  if (!positional[0]) {
    console.error("用法: node src/tracker.mjs render <阅读Markdown路径> | node src/tracker.mjs render --all");
    process.exit(1);
  }
  const absTarget = resolve(positional[0]);
  const targetBase = basename(absTarget);
  const matchedHistory = (tracker.history || []).find((h) => basename(h.file) === targetBase);
  const htmlPath = renderHtmlFromMarkdown(absTarget, {
    day: matchedHistory?.day,
    date: matchedHistory?.date || getBeijingDate(0),
    progressBanner: status.progress_banner,
    retryBlindWords: matchedHistory?.retry_blind_words || [],
    contentVersion: matchedHistory?.rewritten_at || "",
  });
  console.log(JSON.stringify({ action: "render", day: matchedHistory?.day ?? null, html_path: htmlPath }, null, 2));
}

function cmdIndex() {
  const tracker = loadTracker();
  const status = buildStatusSummary(tracker);
  const indexPath = renderIndexHtml(tracker, status, RUNTIME.paths.readingsDir, getBeijingDate(0));
  console.log(JSON.stringify({ action: "index", index_path: indexPath }, null, 2));
}

// ---------- Commit & In-Place Rewrite (Built-in 9-Point Verification) ----------

function cmdRewrite(args) {
  const { opts, positional } = parseFlags(args);
  const tracker = loadTracker();
  const { history: targetHistory, draw } = buildDrawFromHistory(tracker, opts.day);

  if (opts.prepare) {
    console.log(
      JSON.stringify(
        {
          action: "rewrite-prepare",
          day: draw.day,
          date: draw.date,
          round: draw.round,
          archive_file: join(RUNTIME.paths.dataDir, targetHistory.file),
          draft_path: RUNTIME.paths.draftPath,
          total_count: draw.total_count,
          retry_blind_words: draw.retry_blind_words,
          bold_target_words: draw.bold_target_words,
          words: draw.words,
          note: "请使用这批完全相同的目标词重写 3 篇阅读写入 draft_path，然后执行 node src/tracker.mjs rewrite --day " + draw.day,
        },
        null,
        2
      )
    );
    return;
  }

  const draftFile = positional[0] || RUNTIME.paths.draftPath;
  const report = verifyDraftFile(draftFile, tracker, draw);
  if (!report.passed) {
    console.error(`Day ${draw.day} 重写校验未通过，拒绝覆盖原文章！请先修复以下问题：`);
    console.log(JSON.stringify(report, null, 2));
    process.exit(1);
  }

  const archivePath = join(RUNTIME.paths.dataDir, targetHistory.file);
  const archiveDir = dirname(archivePath);
  if (!existsSync(archiveDir)) mkdirSync(archiveDir, { recursive: true });
  copyFileSync(resolve(draftFile), archivePath);

  targetHistory.quiz_result = null;
  targetHistory.rewritten_at = new Date().toISOString();
  saveTracker(tracker);

  const status = buildStatusSummary(tracker);
  const htmlPath = renderHtmlFromMarkdown(archivePath, {
    day: targetHistory.day,
    date: targetHistory.date,
    progressBanner: status.progress_banner,
    retryBlindWords: targetHistory.retry_blind_words || [],
    contentVersion: targetHistory.rewritten_at,
  });
  const indexPath = renderIndexHtml(tracker, status, RUNTIME.paths.readingsDir, getBeijingDate(0));

  console.log(
    JSON.stringify(
      {
        action: "rewrite",
        day: targetHistory.day,
        date: targetHistory.date,
        rewritten_at: targetHistory.rewritten_at,
        archived_to: archivePath,
        html_path: htmlPath,
        index_path: indexPath,
        covered_words_count: draw.words.length,
        verify_summary: {
          target_coverage: report.target_coverage,
          word_counts: report.passages.map((p) => p.word_count),
          targets_per_passage: report.passages.map((p) => p.target_words_hit_count),
          p3_breakdown_count: report.p3_breakdown_count,
        },
        status,
      },
      null,
      2
    )
  );
}

function cmdCommit(args) {
  const { positional } = parseFlags(args);
  const draftFile = positional[0] || RUNTIME.paths.draftPath;
  const tracker = loadTracker();
  const report = verifyDraftFile(draftFile, tracker);
  if (!report.passed) {
    console.error("校验未通过，拒绝写入进度！请先修复以下问题：");
    console.log(JSON.stringify(report, null, 2));
    process.exit(1);
  }

  const draw = tracker.pending_draw;
  if (!existsSync(RUNTIME.paths.readingsDir)) mkdirSync(RUNTIME.paths.readingsDir, { recursive: true });
  const dayStr = String(draw.day).padStart(3, "0");
  const archiveName = `Day-${dayStr}_${draw.date}.md`;
  const archivePath = join(RUNTIME.paths.readingsDir, archiveName);
  copyFileSync(resolve(draftFile), archivePath);

  let maxTargetRound = tracker.round;
  for (const item of draw.items) {
    const key = item.spelling.toLowerCase();
    if (item.is_extra && tracker.extra_words[key]) {
      const ex = tracker.extra_words[key];
      ex.reading_count += 1;
      ex.last_reading_day = draw.day;
      ex.last_reading_date = draw.date;
      ex.next_retry_day = null;
      continue;
    }
    const w = tracker.words[key];
    if (!w) continue;
    w.reading_count += 1;
    w.last_reading_day = draw.day;
    w.last_reading_date = draw.date;
    w.last_covered_round = Math.max(w.last_covered_round, item.target_round);
    w.next_retry_day = null;
    if (item.target_round > maxTargetRound) maxTargetRound = item.target_round;
  }

  tracker.day = draw.day;
  tracker.round = maxTargetRound;
  tracker.history.push({
    day: draw.day,
    date: draw.date,
    round: draw.round,
    file: `readings/${archiveName}`,
    html_file: `readings/${archiveName.replace(/\.md$/i, ".html")}`,
    words: draw.words,
    retry_blind_words: draw.retry_blind_words || [],
    attack_words: draw.attack_words,
    mainline_words: draw.mainline_words,
    missed_words: [],
    feedback_synced_at: null,
    quiz_result: null,
  });
  tracker.pending_draw = null;
  saveTracker(tracker);

  const status = buildStatusSummary(tracker);
  const htmlPath = renderHtmlFromMarkdown(archivePath, {
    day: draw.day,
    date: draw.date,
    progressBanner: status.progress_banner,
    retryBlindWords: draw.retry_blind_words || [],
  });
  const indexPath = renderIndexHtml(tracker, status, RUNTIME.paths.readingsDir, getBeijingDate(0));

  console.log(
    JSON.stringify(
      {
        action: "commit",
        day: draw.day,
        archived_to: archivePath,
        html_path: htmlPath,
        index_path: indexPath,
        covered_words_count: draw.words.length,
        verify_summary: {
          target_coverage: report.target_coverage,
          word_counts: report.passages.map((p) => p.word_count),
          targets_per_passage: report.passages.map((p) => p.target_words_hit_count),
        },
        weekly_review_due: status.weekly_review_due,
        status,
      },
      null,
      2
    )
  );
}

// ---------- Cloud Notepad & Feedback ----------

async function ensureNotepad(tracker) {
  const targetTitle = tracker.notepad?.title || RUNTIME.config.notepadTitle;
  if (tracker.notepad?.id) {
    try {
      const existing = await maimemoApi(`/api/v1/memo/notepads/${tracker.notepad.id}`, { method: "GET" });
      if (existing?.notepad && existing.notepad.status !== "DELETED") {
        return existing.notepad;
      }
    } catch {
      // fall through
    }
  }

  const listRes = await maimemoApi("/api/v1/memo/notepads", {
    method: "GET",
    query: { limit: "10", offset: "0" },
  });
  const found = (listRes.notepads || []).find(
    (n) => n.title === targetTitle && n.status !== "DELETED"
  );
  if (found) {
    tracker.notepad = { id: found.id, title: found.title, status: found.status };
    saveTracker(tracker);
    const full = await maimemoApi(`/api/v1/memo/notepads/${found.id}`, { method: "GET" });
    return full.notepad;
  }

  const createRes = await maimemoApi("/api/v1/memo/notepads", {
    method: "POST",
    body: {
      notepad: {
        status: "UNPUBLISHED",
        content: "# 初始化\n# 每次阅读练习后反馈的卡壳词将按日期章节自动追加至此\n",
        title: targetTitle,
        brief: RUNTIME.config.notepadBrief,
        tags: RUNTIME.config.notepadTags,
      },
    },
  });
  const created = createRes.notepad;
  tracker.notepad = {
    id: created.id,
    title: created.title,
    status: created.status,
  };
  saveTracker(tracker);
  return created;
}

async function cmdInitNotepad() {
  const tracker = loadTracker();
  const notepad = await ensureNotepad(tracker);
  console.log(
    JSON.stringify(
      {
        action: "init-notepad",
        notepad: {
          id: notepad.id,
          title: notepad.title,
          status: notepad.status,
          brief: notepad.brief,
        },
      },
      null,
      2
    )
  );
}

function buildReverseInflectionIndex(wordDict) {
  const index = new Map();
  for (const [key, entry] of Object.entries(wordDict || {})) {
    for (const form of generateInflections(entry.spelling || key)) {
      const arr = index.get(form) || [];
      if (!arr.includes(key)) arr.push(key);
      index.set(form, arr);
    }
  }
  return index;
}

function resolveFeedbackToken(rawToken, tracker, studiedRevIndex, extraRevIndex, basicRevIndex, targetDayWordSet) {
  let clean = stripAccents(rawToken)
    .replace(/’/g, "'")
    .trim()
    .replace(/^[^A-Za-z]+|[^A-Za-z'-]+$/g, "")
    .toLowerCase();
  if (!clean) return { kind: "ignored", raw: rawToken, reason: "空字符" };

  if (clean.endsWith("'s")) clean = clean.slice(0, -2);
  else if (clean.endsWith("s'")) clean = clean.slice(0, -1);

  if (clean.includes("'") || clean.length <= 1 || IGNORED_ACCIDENTAL_CLICKS.has(clean)) {
    return { kind: "ignored", raw: rawToken, normalized: clean, reason: "停用词/人名/缩写误点" };
  }

  const pickBest = (candidates) => {
    if (!candidates || candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];
    const inTargetDay = candidates.find((c) => targetDayWordSet.has(c));
    return inTargetDay || [...candidates].sort()[0];
  };

  if (tracker.words[clean]) {
    return { kind: "studied", key: clean, matched_from: rawToken };
  }
  const irrBase = IRREGULAR_TO_BASE[clean];
  if (irrBase && tracker.words[irrBase]) {
    return { kind: "studied", key: irrBase, matched_from: rawToken };
  }
  const studiedHit = pickBest(studiedRevIndex.get(clean));
  if (studiedHit) {
    return { kind: "studied", key: studiedHit, matched_from: rawToken };
  }

  if (tracker.extra_words[clean]) {
    return { kind: "extra", key: clean, matched_from: rawToken };
  }
  if (irrBase && tracker.extra_words[irrBase]) {
    return { kind: "extra", key: irrBase, matched_from: rawToken };
  }
  const extraHit = pickBest(extraRevIndex.get(clean));
  if (extraHit) {
    return { kind: "extra", key: extraHit, matched_from: rawToken };
  }

  let canonicalExtra = irrBase || clean;
  if (!irrBase && basicRevIndex.has(clean)) {
    const basicCandidates = basicRevIndex.get(clean);
    if (basicCandidates && !basicCandidates.includes(clean)) {
      canonicalExtra = pickBest(basicCandidates) || clean;
    }
  }
  return { kind: "extra", key: canonicalExtra, matched_from: rawToken };
}

function parseAnswersInput(rawStr) {
  const cleaned = String(rawStr || "").trim().toUpperCase();
  if (!cleaned) return {};
  const map = {};
  const groups = cleaned
    .split(/[/,，]+/)
    .map((g) => g.replace(/[^A-D_]/g, ""))
    .filter(Boolean);
  if (groups.length === 3) {
    groups.forEach((g, pIdx) => {
      for (let qIdx = 0; qIdx < g.length; qIdx++) {
        if (g[qIdx] !== "_") map[`p${pIdx + 1}_q${qIdx + 1}`] = g[qIdx];
      }
    });
    return map;
  }
  const flat = cleaned.replace(/[^A-D_]/g, "");
  if (flat.length === 3 * QUESTIONS_PER_PASSAGE) {
    for (let i = 0; i < flat.length; i++) {
      if (flat[i] !== "_") {
        const p = Math.floor(i / QUESTIONS_PER_PASSAGE) + 1;
        const q = (i % QUESTIONS_PER_PASSAGE) + 1;
        map[`p${p}_q${q}`] = flat[i];
      }
    }
  }
  return map;
}

function gradeAnswersAgainstArchive(rawAnswersStr, archiveRelFile) {
  const userMap = parseAnswersInput(rawAnswersStr);
  if (Object.keys(userMap).length === 0) return null;
  const archiveAbs = join(RUNTIME.paths.dataDir, archiveRelFile);
  if (!existsSync(archiveAbs)) return null;
  const md = readFileSync(archiveAbs, "utf-8");
  const { answerKey } = parseReadingMarkdown(md);
  const keys = Object.keys(answerKey);
  if (keys.length === 0) return null;

  let correct = 0;
  let total = 0;
  const wrongKeys = [];
  for (let p = 1; p <= 3; p++) {
    for (let q = 1; q <= QUESTIONS_PER_PASSAGE; q++) {
      const k = `p${p}_q${q}`;
      if (!answerKey[k]?.answer) continue;
      total += 1;
      if (userMap[k] === answerKey[k].answer) {
        correct += 1;
      } else {
        wrongKeys.push(`P${p}-${q}`);
      }
    }
  }
  return {
    answers_raw: String(rawAnswersStr).trim(),
    correct,
    total,
    wrong_keys: wrongKeys,
  };
}

async function cmdFeedback(args) {
  const { opts } = parseFlags(args);
  const rawTokens = (opts.missed || [])
    .flatMap((s) => String(s).split(/[,，\s]+/))
    .map((s) => s.trim())
    .filter(Boolean);
  const hasAnswers = typeof opts.answers === "string" && opts.answers.trim().length > 0;

  if (rawTokens.length === 0 && !hasAnswers && !opts["no-missed"]) {
    console.error(
      "用法: node src/tracker.mjs feedback [--missed w1 w2 ...] [--answers \"ABB/BBA/ABB\"] [--day N] [--no-missed] [--no-notepad] [--no-advance]"
    );
    process.exit(1);
  }

  const tracker = loadTracker();
  const currentDay = tracker.day || 0;
  const requestedDay = opts.day !== undefined ? Number(opts.day) : null;
  const targetDay = requestedDay && Number.isInteger(requestedDay) && requestedDay > 0 ? requestedDay : currentDay;
  const retryAnchorDay = Math.max(currentDay, targetDay);

  let targetHistory = null;
  if (tracker.history.length > 0) {
    targetHistory =
      tracker.history.find((h) => h.day === targetDay) ||
      tracker.history[tracker.history.length - 1];
  }
  const chapterDate = targetHistory?.date || getBeijingDate(0);
  const targetDayWordSet = new Set((targetHistory?.words || []).map((w) => w.toLowerCase()));

  const studiedRevIndex = buildReverseInflectionIndex(tracker.words);
  const extraRevIndex = buildReverseInflectionIndex(tracker.extra_words);
  const basicRevIndex = buildBasicWordListRevIndex();

  const seenStudied = new Set();
  const seenExtra = new Set();
  const pendingStudied = [];
  const pendingExtra = [];
  const ignoredClicks = [];
  const allCanonicalForNotepad = [];

  // Phase 1: Purely resolve tokens in memory (zero mutations before network sync succeeds)
  for (const raw of rawTokens) {
    const resolved = resolveFeedbackToken(
      raw,
      tracker,
      studiedRevIndex,
      extraRevIndex,
      basicRevIndex,
      targetDayWordSet
    );
    if (resolved.kind === "ignored") {
      ignoredClicks.push(resolved);
      continue;
    }

    if (resolved.kind === "studied") {
      if (seenStudied.has(resolved.key)) continue;
      seenStudied.add(resolved.key);
      const w = tracker.words[resolved.key];
      pendingStudied.push({
        key: resolved.key,
        spelling: w.spelling,
        voc_id: w.voc_id || null,
        matched_from: resolved.matched_from,
      });
      allCanonicalForNotepad.push(w.spelling);
    } else if (resolved.kind === "extra") {
      if (seenExtra.has(resolved.key)) continue;
      seenExtra.add(resolved.key);
      const existingEx = tracker.extra_words[resolved.key];
      const spelling = existingEx?.spelling || resolved.key;
      pendingExtra.push({
        key: resolved.key,
        spelling,
        matched_from: resolved.matched_from,
      });
      allCanonicalForNotepad.push(spelling);
    }
  }

  // Phase 2: Perform MaiMemo network sync FIRST so any network/401 error never dirties local state or double-counts retries
  let notepadResult = null;
  if (!opts["no-notepad"] && allCanonicalForNotepad.length > 0) {
    const notepad = await ensureNotepad(tracker);
    const chapterHeader = `# Day ${targetDay} (${chapterDate})`;
    const addition = `${chapterHeader}\n${allCanonicalForNotepad.join("\n")}\n`;
    const baseContent = (notepad.content || "").trimEnd();
    const newContent = baseContent ? `${baseContent}\n\n${addition}` : addition;

    const updateRes = await maimemoApi(`/api/v1/memo/notepads/${notepad.id}`, {
      method: "POST",
      body: {
        notepad: {
          status: "UNPUBLISHED",
          content: newContent,
          title: notepad.title || RUNTIME.config.notepadTitle,
          brief: notepad.brief || RUNTIME.config.notepadBrief,
          tags: RUNTIME.config.notepadTags,
        },
      },
    });
    notepadResult = {
      id: updateRes.notepad?.id || notepad.id,
      title: updateRes.notepad?.title || notepad.title,
      appended_chapter: chapterHeader,
      appended_words: allCanonicalForNotepad,
    };
  } else if (!opts["no-notepad"] && allCanonicalForNotepad.length === 0) {
    notepadResult = { skipped: true, reason: "本次无卡壳词，已跳过云词本追加" };
  }

  let advanceResult = null;
  if (!opts["no-advance"] && pendingStudied.length > 0) {
    try {
      const vocIds = [];
      const needLookup = [];
      for (const u of pendingStudied) {
        if (u.voc_id) vocIds.push(u.voc_id);
        else needLookup.push(u.spelling);
      }
      if (needLookup.length > 0) {
        const qRes = await maimemoApi("/api/v1/memo/vocabulary/query", {
          method: "POST",
          body: { spellings: needLookup, ids: [] },
        });
        for (const v of qRes.voc || []) {
          if (v.id) vocIds.push(v.id);
        }
      }
      if (vocIds.length > 0) {
        advanceResult = await maimemoApi("/api/v1/memo/study/advance_study", {
          method: "POST",
          body: { voc_ids: vocIds },
        });
      }
    } catch (err) {
      if (opts["no-notepad"]) throw err;
      advanceResult = { error: err instanceof Error ? err.message : String(err) };
    }
  } else if (!opts["no-advance"] && pendingStudied.length === 0) {
    advanceResult = {
      skipped: true,
      reason:
        allCanonicalForNotepad.length === 0
          ? "本次无卡壳词，已跳过 study advance"
          : "本次卡壳词均非墨墨已背词，已安全跳过 study advance",
    };
  }

  // Phase 3: Commit deterministic local mutations, stamp feedback_synced_at, save ledger, and rebuild index.html
  const scheduledStudied = [];
  for (const item of pendingStudied) {
    const w = tracker.words[item.key];
    w.missed_count += 1;
    w.retry_stage = Math.min(w.retry_stage + 1, RETRY_INTERVALS.length);
    const interval = RETRY_INTERVALS[w.retry_stage - 1];
    w.next_retry_day = retryAnchorDay + interval;
    scheduledStudied.push({
      spelling: w.spelling,
      matched_from: item.matched_from,
      missed_count: w.missed_count,
      next_retry_day: w.next_retry_day,
      interval_days: interval,
    });
  }

  const scheduledExtra = [];
  for (const item of pendingExtra) {
    if (!tracker.extra_words[item.key]) {
      tracker.extra_words[item.key] = {
        spelling: item.key,
        source: "reading_extra",
        first_missed_day: targetDay,
        reading_count: 0,
        last_reading_day: targetDay,
        last_reading_date: chapterDate,
        missed_count: 0,
        retry_stage: 0,
        next_retry_day: null,
      };
    }
    const ex = tracker.extra_words[item.key];
    ex.missed_count += 1;
    ex.retry_stage = Math.min(ex.retry_stage + 1, RETRY_INTERVALS.length);
    const interval = RETRY_INTERVALS[ex.retry_stage - 1];
    ex.next_retry_day = retryAnchorDay + interval;
    scheduledExtra.push({
      spelling: ex.spelling,
      matched_from: item.matched_from,
      missed_count: ex.missed_count,
      next_retry_day: ex.next_retry_day,
      interval_days: interval,
      note: "非墨墨已背词：已加入本地返场与云词本，不计入主线分母、不改动墨墨复习计划",
    });
  }

  let quizResult = null;
  if (targetHistory) {
    if (allCanonicalForNotepad.length > 0) {
      targetHistory.missed_words = [
        ...new Set([...(targetHistory.missed_words || []), ...allCanonicalForNotepad.map((w) => w.toLowerCase())]),
      ];
    }
    if (hasAnswers) {
      quizResult = gradeAnswersAgainstArchive(opts.answers, targetHistory.file);
      if (quizResult) targetHistory.quiz_result = quizResult;
    }
    targetHistory.feedback_synced_at = new Date().toISOString();
  }
  saveTracker(tracker);
  const updatedStatus = buildStatusSummary(tracker);
  if (existsSync(RUNTIME.paths.readingsDir)) {
    renderIndexHtml(tracker, updatedStatus, RUNTIME.paths.readingsDir, getBeijingDate(0));
  }

  console.log(
    JSON.stringify(
      {
        action: "feedback",
        day: targetDay,
        quiz_result: quizResult,
        feedback_synced_at: targetHistory?.feedback_synced_at ?? null,
        scheduled_studied_retries: scheduledStudied,
        extra_reading_words: scheduledExtra,
        ignored_clicks: ignoredClicks,
        notepad_sync: notepadResult,
        maimemo_advance: advanceResult,
        status: updatedStatus,
      },
      null,
      2
    )
  );
}

// ---------- Main ----------

function printHelp() {
  console.log(
    [
      "墨墨全覆盖阅读复习引擎 (src/tracker.mjs)",
      "",
      "用法: node src/tracker.mjs <命令> [选项]",
      "",
      "命令:",
      "  next [--count 36] [--attack 12]             【推荐】一步完成墨墨实时同步 + 锁定当日目标词",
      "  sync                                        从墨墨 API 全量实时同步所有已学词汇（直连提速）",
      "  draw [--count 36] [--attack 12]             确定性抽取当日 3 篇阅读目标词并锁单",
      "  verify [草稿.md] [--day N]                  单独运行 9 项硬指标机检（加 --day N 可按历史词单校验）",
      "  commit [草稿.md]                            内置 9 项机检；通过后归档 .md/.html 并更新总目录",
      "  rewrite [--prepare] [--day N] [草稿.md]     换文章不换词：复用某天原词单过 9 项机检并原位重写",
      "  status                                      查看当前轮次覆盖进度与待返场词统计",
      "  weekly [--days 7]                           生成周复盘统计报告（覆盖数、卡壳 Top 词、剩余天数）",
      "  render <阅读.md> | render --all             将单篇或全部历史阅读渲染为最新交互式 HTML 页面",
      "  index                                       重建阅读总目录网页 data/readings/index.html",
      "  init-notepad                                在墨墨创建私有云词本（默认《AI 阅读卡壳词》）",
      "  feedback [--missed w1 ...] [--answers ...]  归档成绩+词形还原+返场排期+云词本+已背词提前复习",
    ].join("\n")
  );
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
    printHelp();
    return;
  }

  const [cmd, ...rest] = args;

  switch (cmd) {
    case "next":
      await cmdNext(rest);
      break;
    case "sync":
      await cmdSync();
      break;
    case "status":
      cmdStatus();
      break;
    case "weekly":
      cmdWeekly(rest);
      break;
    case "draw":
      cmdDraw(rest);
      break;
    case "verify":
      cmdVerify(rest);
      break;
    case "commit":
      cmdCommit(rest);
      break;
    case "rewrite":
      cmdRewrite(rest);
      break;
    case "render":
      cmdRender(rest);
      break;
    case "index":
      cmdIndex();
      break;
    case "init-notepad":
      await cmdInitNotepad();
      break;
    case "feedback":
      await cmdFeedback(rest);
      break;
    default:
      console.error(`未知命令: ${cmd}`);
      printHelp();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
