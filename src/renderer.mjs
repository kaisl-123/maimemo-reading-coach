import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export function stripAccents(str) {
  return String(str).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineMdToClickableHtml(line, clickableWords = true) {
  const parts = line.split(/(\*\*[^*]+\*\*)/g);
  return parts
    .map((part) => {
      const isBold = part.startsWith("**") && part.endsWith("**") && part.length > 4;
      const inner = isBold ? part.slice(2, -2) : part;
      const rendered = clickableWords ? wrapEnglishWords(inner) : escapeHtml(inner);
      return isBold ? `<strong class="target-word">${rendered}</strong>` : rendered;
    })
    .join("");
}

function wrapEnglishWords(text) {
  const tokens = text.split(/([A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’-][A-Za-zÀ-ÖØ-öø-ÿ]+)*)/g);
  return tokens
    .map((tok, i) => {
      if (i % 2 === 1) {
        const clean = stripAccents(tok).replace(/’/g, "'").toLowerCase().replace(/^'+|'+$/g, "");
        return `<span class="w-tok" data-word="${escapeHtml(clean)}">${escapeHtml(tok)}</span>`;
      }
      return escapeHtml(tok);
    })
    .join("");
}

function renderDetailsBlockHtml(innerMd) {
  const lines = innerMd.split(/\r?\n/);
  const out = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    if (trimmed.startsWith("- ")) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`  <li>${inlineMdToClickableHtml(trimmed.slice(2), false)}</li>`);
    } else {
      closeList();
      if (trimmed.startsWith("#### ")) out.push(`<h4>${escapeHtml(trimmed.slice(5))}</h4>`);
      else if (trimmed.startsWith("### ")) out.push(`<h3>${escapeHtml(trimmed.slice(4))}</h3>`);
      else out.push(`<p>${inlineMdToClickableHtml(trimmed, false)}</p>`);
    }
  }
  closeList();
  return out.join("\n");
}

export function parseReadingMarkdown(md) {
  let mainPart = md;
  let detailsHtml = "";
  const detailsMatch = md.match(/<details>([\s\S]*?)<\/details>/i);
  if (detailsMatch) {
    mainPart = md.slice(0, detailsMatch.index).trim();
    const inner = detailsMatch[1].replace(/<summary>[\s\S]*?<\/summary>/i, "").trim();
    detailsHtml = renderDetailsBlockHtml(inner);
  }

  const sections = [];
  const lines = mainPart.split(/\r?\n/);
  let current = null;
  let inPassageBody = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^#{2,3}\s+Passage\s+\d+/i.test(line)) {
      if (current) sections.push(current);
      current = {
        title: line.replace(/^#{2,3}\s+/, ""),
        meta: "",
        paragraphs: [],
        questions: [],
      };
      inPassageBody = false;
      continue;
    }
    if (!current) continue;
    if (/^<!--\s*PASSAGE_START\s*-->$/i.test(line)) {
      inPassageBody = true;
      continue;
    }
    if (/^<!--\s*PASSAGE_END\s*-->$/i.test(line)) {
      inPassageBody = false;
      continue;
    }
    if (!line || line === "---") continue;

    if (inPassageBody) {
      current.paragraphs.push(line);
    } else if (/^\*\(.*\)\*$/.test(line) && !current.meta) {
      current.meta = line.slice(1, -1);
    } else if (/^\d+\.\s+/.test(line)) {
      current.questions.push({ prompt: line, options: [] });
    } else if (/^[A-D]\.\s+/.test(line) && current.questions.length > 0) {
      current.questions[current.questions.length - 1].options.push({
        label: line[0],
        text: line.slice(2).trim(),
      });
    }
  }
  if (current) sections.push(current);

  return { sections, detailsHtml };
}

export function renderHtmlFromMarkdown(mdPath, options = {}) {
  const absMd = resolve(mdPath);
  const md = readFileSync(absMd, "utf-8");
  const { sections, detailsHtml } = parseReadingMarkdown(md);
  const dayLabel = options.day ? `Day ${options.day}` : basename(absMd, ".md");
  const dateLabel = options.date || "";
  const banner = options.progressBanner || "";
  const retryBlindWords = options.retryBlindWords || [];
  const storageKey = `maimemo_reading_state_${basename(absMd, ".md")}`;

  const passagesHtml = sections
    .map((sec, pIdx) => {
      const pNum = pIdx + 1;
      const bodyHtml = sec.paragraphs
        .map((para) => `<p class="passage-p">${inlineMdToClickableHtml(para, true)}</p>`)
        .join("\n");

      const qHtml = sec.questions
        .map((q, qIdx) => {
          const qKey = `p${pNum}_q${qIdx + 1}`;
          const optsHtml = q.options
            .map(
              (o) => `
              <label class="opt-item">
                <input type="radio" name="${qKey}" value="${escapeHtml(o.label)}" onchange="onAnswerChange()">
                <span class="opt-badge">${escapeHtml(o.label)}</span>
                <span class="opt-text">${inlineMdToClickableHtml(o.text, false)}</span>
              </label>`
            )
            .join("");
          return `
            <div class="q-block" data-passage="${pNum}" data-q="${qIdx + 1}">
              <div class="q-prompt">${inlineMdToClickableHtml(q.prompt, false)}</div>
              <div class="opt-list">${optsHtml}</div>
            </div>`;
        })
        .join("\n");

      return `
        <article class="card">
          <h2>${escapeHtml(sec.title)}</h2>
          ${sec.meta ? `<div class="meta-note">${escapeHtml(sec.meta)}</div>` : ""}
          <div class="passage-body">${bodyHtml}</div>
          <div class="questions">${qHtml}</div>
        </article>`;
    })
    .join("\n");

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(dayLabel)} 墨墨阅读复习${dateLabel ? ` (${escapeHtml(dateLabel)})` : ""}</title>
<style>
  :root {
    --bg: #f6f7f9;
    --card: #ffffff;
    --text: #1f2937;
    --muted: #6b7280;
    --accent: #2563eb;
    --missed-bg: #fef3c7;
    --missed-border: #f59e0b;
    --missed-text: #92400e;
    --border: #e5e7eb;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 24px 16px 140px;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    line-height: 1.75;
  }
  .container { max-width: 820px; margin: 0 auto; }
  header {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 18px 22px;
    margin-bottom: 20px;
  }
  .header-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
  header h1 { margin: 0; font-size: 22px; }
  .nav-link { font-size: 13px; color: var(--accent); text-decoration: none; font-weight: 600; }
  .nav-link:hover { text-decoration: underline; }
  .banner { font-size: 14px; color: var(--accent); font-weight: 600; margin-bottom: 6px; }
  .tip { font-size: 13px; color: var(--muted); }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 22px 26px;
    margin-bottom: 20px;
  }
  .card h2 { margin: 0 0 8px; font-size: 19px; color: #111827; }
  .meta-note { font-size: 13px; color: var(--muted); margin-bottom: 14px; }
  .passage-body {
    font-size: 17px;
    line-height: 1.9;
    padding: 14px 18px;
    background: #fafafa;
    border-radius: 10px;
    border: 1px solid #f0f0f0;
    margin-bottom: 18px;
  }
  .passage-p { margin: 0 0 12px; }
  .passage-p:last-child { margin-bottom: 0; }
  .target-word { font-weight: 700; color: #111827; }
  .w-tok {
    cursor: pointer;
    border-radius: 4px;
    padding: 1px 2px;
    transition: background 0.12s;
  }
  .w-tok:hover { background: #e0ecff; }
  .w-tok.missed {
    background: var(--missed-bg);
    color: var(--missed-text);
    box-shadow: inset 0 -2px 0 var(--missed-border);
    font-weight: 600;
  }
  .q-block { margin-bottom: 16px; }
  .q-prompt { font-weight: 600; margin-bottom: 8px; font-size: 15px; }
  .opt-list { display: flex; flex-direction: column; gap: 6px; }
  .opt-item {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 8px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    cursor: pointer;
    font-size: 14.5px;
    background: #fff;
  }
  .opt-item:hover { border-color: #93c5fd; background: #f8fbff; }
  .opt-item input { margin-top: 4px; }
  .opt-badge { font-weight: 700; color: var(--accent); min-width: 16px; }
  details.answer-box {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 16px 22px;
    margin-top: 16px;
  }
  details.answer-box summary { cursor: pointer; font-weight: 700; font-size: 15px; }
  details.answer-box ul { padding-left: 20px; margin: 8px 0; }
  details.answer-box h4 { margin: 14px 0 6px; font-size: 14.5px; }
  .dock {
    position: fixed;
    left: 0; right: 0; bottom: 0;
    background: rgba(255, 255, 255, 0.96);
    backdrop-filter: blur(8px);
    border-top: 1px solid var(--border);
    padding: 12px 18px;
    box-shadow: 0 -4px 16px rgba(0, 0, 0, 0.06);
  }
  .dock-inner {
    max-width: 820px;
    margin: 0 auto;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .dock-info { flex: 1; min-width: 240px; font-size: 13.5px; }
  .chip-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: var(--missed-bg);
    color: var(--missed-text);
    border: 1px solid var(--missed-border);
    border-radius: 999px;
    padding: 1px 9px;
    font-size: 12.5px;
    cursor: pointer;
  }
  .chip:hover { filter: brightness(0.96); }
  .btn {
    border: none;
    border-radius: 8px;
    padding: 9px 14px;
    font-size: 13.5px;
    font-weight: 600;
    cursor: pointer;
  }
  .btn-primary { background: var(--accent); color: #fff; }
  .btn-primary:hover { background: #1d4ed8; }
  .btn-ghost { background: #f3f4f6; color: #374151; }
  .btn-ghost:hover { background: #e5e7eb; }
</style>
</head>
<body>
  <div class="container">
    <header>
      <div class="header-top">
        <h1>${escapeHtml(dayLabel)} 每日三篇阅读复习${dateLabel ? ` · ${escapeHtml(dateLabel)}` : ""}</h1>
        <a class="nav-link" href="./index.html">← 返回阅读总目录</a>
      </div>
      ${banner ? `<div class="banner">${escapeHtml(banner)}</div>` : ""}
      <div class="tip">使用说明：阅读正文时<strong>直接单击任何没认出来的单词</strong>即可标黄记入卡壳词；作答进度与卡壳词自动暂存本地，刷新不丢失。做完点右下角「一键复制反馈」发给 AI 即可。${retryBlindWords.length > 0 ? `（提示：今天包含 ${retryBlindWords.length} 个未加粗的返场盲测词）` : ""}</div>
    </header>

    ${passagesHtml}

    ${detailsHtml ? `<details class="answer-box"><summary>点击展开：参考答案与当日目标词极简速查</summary><div>${detailsHtml}</div></details>` : ""}
  </div>

  <div class="dock">
    <div class="dock-inner">
      <div class="dock-info">
        <div><strong>当前作答：</strong><span id="ansPreview">未作答</span></div>
        <div class="chip-list" id="missedChips"><span style="color:#6b7280">未勾选卡壳词（单击文中任意单词可勾选）</span></div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-ghost" type="button" onclick="resetAll()">重置本页</button>
        <button class="btn btn-primary" type="button" id="copyBtn" onclick="copyFeedback()">一键复制反馈发给 AI</button>
      </div>
    </div>
  </div>

<script>
  const DAY_LABEL = ${JSON.stringify(dayLabel)};
  const STORAGE_KEY = ${JSON.stringify(storageKey)};
  const PASSAGE_COUNT = ${sections.length};
  const missedSet = new Set();

  function escHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function saveState() {
    try {
      const answers = {};
      document.querySelectorAll('input[type="radio"]:checked').forEach((inp) => {
        answers[inp.name] = inp.value;
      });
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ missed: [...missedSet], answers }));
    } catch {}
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (Array.isArray(saved.missed)) {
        saved.missed.forEach((w) => { if (w) missedSet.add(w); });
      }
      if (saved.answers && typeof saved.answers === 'object') {
        Object.entries(saved.answers).forEach(([name, val]) => {
          const inp = document.querySelector('input[name="' + name + '"][value="' + val + '"]');
          if (inp) inp.checked = true;
        });
      }
    } catch {}
  }

  function syncHighlights() {
    document.querySelectorAll('.w-tok').forEach((el) => {
      const w = el.dataset.word;
      el.classList.toggle('missed', missedSet.has(w));
    });
    const chips = document.getElementById('missedChips');
    if (missedSet.size === 0) {
      chips.innerHTML = '<span style="color:#6b7280">未勾选卡壳词（单击文中任意单词可勾选）</span>';
    } else {
      chips.innerHTML = [...missedSet].map((w) =>
        '<button type="button" class="chip" data-remove-word="' + escHtml(w) + '">' + escHtml(w) + ' ×</button>'
      ).join('');
    }
  }

  function toggleWord(word) {
    if (!word) return;
    if (missedSet.has(word)) missedSet.delete(word);
    else missedSet.add(word);
    syncHighlights();
    saveState();
  }

  function resetAll() {
    missedSet.clear();
    document.querySelectorAll('input[type="radio"]:checked').forEach((inp) => {
      inp.checked = false;
    });
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
    syncHighlights();
    updateSummary();
  }

  function collectAnswers() {
    const groups = [];
    for (let p = 1; p <= PASSAGE_COUNT; p++) {
      let s = '';
      const qCount = document.querySelectorAll('.q-block[data-passage="' + p + '"]').length;
      for (let q = 1; q <= qCount; q++) {
        const checked = document.querySelector('input[name="p' + p + '_q' + q + '"]:checked');
        s += checked ? checked.value : '_';
      }
      groups.push(s);
    }
    return groups.join(' / ');
  }

  function updateSummary() {
    document.getElementById('ansPreview').textContent = collectAnswers();
  }

  function onAnswerChange() {
    updateSummary();
    saveState();
  }

  function copyFeedback() {
    const ans = collectAnswers();
    const missed = [...missedSet];
    const text = DAY_LABEL + ' 反馈：答案 ' + ans + (missed.length > 0 ? '，卡壳词：' + missed.join(', ') : '，今天没有卡壳词');
    const onDone = () => {
      const btn = document.getElementById('copyBtn');
      btn.textContent = '已复制！直接粘贴发给 AI';
      setTimeout(() => { btn.textContent = '一键复制反馈发给 AI'; }, 2200);
    };
    const fallbackCopy = () => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        if (document.execCommand('copy')) { onDone(); return; }
      } catch {}
      finally { document.body.removeChild(ta); }
      prompt('请手动复制以下反馈发给 AI：', text);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onDone).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }
  }

  document.addEventListener('click', (e) => {
    const removeChip = e.target.closest('[data-remove-word]');
    if (removeChip) {
      toggleWord(removeChip.dataset.removeWord);
      return;
    }
    const tok = e.target.closest('.w-tok');
    if (tok) toggleWord(tok.dataset.word);
  });

  loadState();
  syncHighlights();
  updateSummary();
</script>
</body>
</html>
`;

  const htmlPath = absMd.replace(/\.md$/i, ".html");
  writeFileSync(htmlPath, html, "utf-8");
  return htmlPath;
}

export function renderIndexHtml(tracker, status, readingsDir, updatedDate) {
  if (!existsSync(readingsDir)) mkdirSync(readingsDir, { recursive: true });
  const historyDesc = [...(tracker.history || [])].reverse();

  const cardsHtml =
    historyDesc.length === 0
      ? `<div class="empty">还没有正式打卡记录，在聊天框对 AI 说 <strong>「开始 Day 1」</strong> 后，每天的阅读卡片会自动出现在这里。</div>`
      : historyDesc
          .map((h) => {
            const href = basename(h.html_file || h.file.replace(/\.md$/i, ".html"));
            const missed = h.missed_words || [];
            const missedHtml =
              missed.length > 0
                ? `<div class="missed-row">卡壳词（${missed.length}）：${missed.map((w) => `<span class="tag">${escapeHtml(w)}</span>`).join("")}</div>`
                : `<div class="missed-row ok">卡壳词：暂无 / 全部通过</div>`;
            return `
              <a class="day-card" href="./${escapeHtml(href)}">
                <div class="day-top">
                  <span class="day-title">Day ${h.day} · ${escapeHtml(h.date)}</span>
                  <span class="badge">第 ${h.round} 轮 · ${(h.words || []).length} 词</span>
                </div>
                ${missedHtml}
              </a>`;
          })
          .join("\n");

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>墨墨全覆盖阅读复习 · 总目录</title>
<style>
  :root {
    --bg: #f6f7f9; --card: #ffffff; --text: #1f2937; --muted: #6b7280;
    --accent: #2563eb; --border: #e5e7eb; --tag-bg: #fef3c7; --tag-text: #92400e;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 28px 16px 60px; background: var(--bg); color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  .container { max-width: 820px; margin: 0 auto; }
  .panel {
    background: var(--card); border: 1px solid var(--border); border-radius: 14px;
    padding: 20px 24px; margin-bottom: 20px;
  }
  h1 { margin: 0 0 8px; font-size: 22px; }
  .sub { font-size: 13.5px; color: var(--muted); margin-bottom: 14px; }
  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); gap: 10px; }
  .stat { background: #f9fafb; border: 1px solid #eef0f3; border-radius: 10px; padding: 10px 14px; }
  .stat-k { font-size: 12px; color: var(--muted); }
  .stat-v { font-size: 18px; font-weight: 700; color: #111827; margin-top: 2px; }
  .bar-wrap { height: 8px; background: #e5e7eb; border-radius: 999px; overflow: hidden; margin-top: 14px; }
  .bar-fill { height: 100%; background: var(--accent); border-radius: 999px; }
  .list { display: flex; flex-direction: column; gap: 12px; }
  .day-card {
    display: block; text-decoration: none; color: inherit;
    background: var(--card); border: 1px solid var(--border); border-radius: 12px;
    padding: 16px 20px; transition: border-color 0.15s, box-shadow 0.15s;
  }
  .day-card:hover { border-color: #93c5fd; box-shadow: 0 4px 14px rgba(37,99,235,0.08); }
  .day-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .day-title { font-size: 16px; font-weight: 700; color: #111827; }
  .badge { font-size: 12px; color: var(--accent); background: #eff6ff; padding: 2px 10px; border-radius: 999px; font-weight: 600; }
  .missed-row { margin-top: 8px; font-size: 13px; color: var(--muted); display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .missed-row.ok { color: #059669; }
  .tag { background: var(--tag-bg); color: var(--tag-text); padding: 1px 8px; border-radius: 999px; font-size: 12px; }
  .empty { text-align: center; padding: 40px 20px; color: var(--muted); background: var(--card); border: 1px dashed var(--border); border-radius: 14px; }
</style>
</head>
<body>
  <div class="container">
    <div class="panel">
      <h1>墨墨全覆盖阅读复习 · 每日总目录</h1>
      <div class="sub">建议收藏本页：每天生成阅读后会自动置顶新增入口（最近更新：${escapeHtml(updatedDate)}）</div>
      <div class="stats">
        <div class="stat"><div class="stat-k">已完成天数</div><div class="stat-v">Day ${status.completed_days}</div></div>
        <div class="stat"><div class="stat-k">第 ${status.current_round} 轮已背词覆盖</div><div class="stat-v">${status.round_covered} / ${status.studied_count} (${status.round_coverage_pct}%)</div></div>
        <div class="stat"><div class="stat-k">全量规划进度</div><div class="stat-v">${status.full_plan_coverage_pct}% (${status.total_planned_count} 词)</div></div>
        <div class="stat"><div class="stat-k">顽固词 / 待返场</div><div class="stat-v">${status.sticking_covered}/${status.sticking_total} · ${status.retry_total} 返场</div></div>
      </div>
      <div class="bar-wrap"><div class="bar-fill" style="width:${Math.min(100, status.round_coverage_pct)}%"></div></div>
    </div>
    <div class="list">
      ${cardsHtml}
    </div>
  </div>
</body>
</html>
`;

  const indexPath = join(readingsDir, "index.html");
  writeFileSync(indexPath, html, "utf-8");
  return indexPath;
}
