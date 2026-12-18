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
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts
    .map((part) => {
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        const inner = part.slice(2, -2);
        const rendered = clickableWords ? wrapEnglishWords(inner) : escapeHtml(inner);
        return `<strong class="target-word">${rendered}</strong>`;
      }
      if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
        const inner = part.slice(1, -1);
        return `<code class="inline-code">${escapeHtml(inner)}</code>`;
      }
      return clickableWords ? wrapEnglishWords(part) : escapeHtml(part);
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

function isAnswerHeading(headingText) {
  return /参考答案/.test(headingText);
}

function isBreakdownHeading(headingText) {
  return /Passage\s*3.*(?:长难句|主干拆解|句式拆解)|考研长难句/i.test(headingText);
}

function cleanExplanationText(raw) {
  let text = String(raw || "").trim();
  if (!text) return "";
  if (
    (text.startsWith("（") && text.endsWith("）")) ||
    (text.startsWith("(") && text.endsWith(")"))
  ) {
    text = text.slice(1, -1).trim();
  }
  text = text.replace(/^[—–\-:：]\s*/, "").trim();
  return text;
}

export function parseDetailsContent(innerMd) {
  const lines = String(innerMd || "").split(/\r?\n/);
  const answerKey = {};
  let hasBreakdownSection = false;
  let breakdownCount = 0;

  let sectionKind = "other"; // "answers" | "breakdown" | "other"
  const out = [];
  let inList = false;
  let inBreakdownCard = false;

  const closeList = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };

  const closeBreakdownCard = () => {
    if (inBreakdownCard) {
      out.push("</div>");
      inBreakdownCard = false;
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const indentMatch = rawLine.match(/^(\s*)/);
    const indentLen = indentMatch ? indentMatch[1].replace(/\t/g, "  ").length : 0;

    if (!trimmed) {
      closeList();
      closeBreakdownCard();
      continue;
    }

    if (trimmed.startsWith("#### ") || trimmed.startsWith("### ")) {
      closeList();
      closeBreakdownCard();
      const level = trimmed.startsWith("#### ") ? 4 : 3;
      const headingText = trimmed.slice(level + 1).trim();
      if (isAnswerHeading(headingText)) {
        sectionKind = "answers";
      } else if (isBreakdownHeading(headingText)) {
        sectionKind = "breakdown";
        hasBreakdownSection = true;
      } else {
        sectionKind = "other";
      }
      out.push(`<h${level}${sectionKind === "breakdown" ? ' class="breakdown-title"' : ""}>${escapeHtml(headingText)}</h${level}>`);
      continue;
    }

    // Parse answer keys strictly inside the answer heading section
    if (sectionKind === "answers") {
      // Standard per-question format: - **P1-1: A** — 简短解析... (supports P1-Q1, **P1-1**：**A**, etc.)
      const perQ = trimmed.match(
        /^[-*]\s*\*{0,2}P(\d+)\s*[-_.·]\s*Q?(\d+)\*{0,2}\s*[:：]\s*\*{0,2}([A-D])\*{0,2}(.*)$/i
      );
      if (perQ) {
        const key = `p${Number(perQ[1])}_q${Number(perQ[2])}`;
        answerKey[key] = {
          answer: perQ[3].toUpperCase(),
          explanation: cleanExplanationText(perQ[4]),
        };
      } else {
        // Legacy compact format (e.g. Day 1): - **Passage 1**：1. **A**　2. **B**　3. **B**
        const compactP = trimmed.match(/^[-*]\s*\*{0,2}Passage\s*(\d+)\*{0,2}\s*[:：](.+)$/i);
        if (compactP) {
          const pNum = Number(compactP[1]);
          const qMatches = compactP[2].matchAll(/(\d+)\s*[.、]\s*\*{0,2}([A-D])\*{0,2}/gi);
          for (const qm of qMatches) {
            const key = `p${pNum}_q${Number(qm[1])}`;
            answerKey[key] = {
              answer: qm[2].toUpperCase(),
              explanation: "",
            };
          }
        }
      }
    }

    // Render breakdown section as structured cards
    if (sectionKind === "breakdown") {
      const isTopBullet = indentLen < 2 && (/^[-*]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed));
      const isSubBullet = indentLen >= 2 && /^[-*]\s+/.test(trimmed);

      if (isTopBullet) {
        closeList();
        closeBreakdownCard();
        breakdownCount += 1;
        const body = trimmed.replace(/^([-*]|\d+\.)\s+/, "");
        out.push('<div class="breakdown-card">');
        out.push(`  <div class="breakdown-head">${inlineMdToClickableHtml(body, false)}</div>`);
        inBreakdownCard = true;
        continue;
      }
      if (isSubBullet && inBreakdownCard) {
        const body = trimmed.replace(/^[-*]\s+/, "");
        out.push(`  <div class="breakdown-sub">${inlineMdToClickableHtml(body, false)}</div>`);
        continue;
      }
      if (inBreakdownCard) {
        out.push(`  <div class="breakdown-sub">${inlineMdToClickableHtml(trimmed, false)}</div>`);
        continue;
      }
    }

    // Standard markdown bullets & paragraphs
    if (trimmed.startsWith("- ")) {
      closeBreakdownCard();
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`  <li>${inlineMdToClickableHtml(trimmed.slice(2), false)}</li>`);
    } else {
      closeList();
      closeBreakdownCard();
      out.push(`<p>${inlineMdToClickableHtml(trimmed, false)}</p>`);
    }
  }

  closeList();
  closeBreakdownCard();

  return {
    detailsHtml: out.join("\n"),
    answerKey,
    hasBreakdownSection,
    breakdownCount,
  };
}

export function parseReadingMarkdown(md) {
  let mainPart = md;
  let detailsParsed = {
    detailsHtml: "",
    answerKey: {},
    hasBreakdownSection: false,
    breakdownCount: 0,
  };
  const detailsMatch = md.match(/<details>([\s\S]*?)<\/details>/i);
  if (detailsMatch) {
    mainPart = md.slice(0, detailsMatch.index).trim();
    const inner = detailsMatch[1].replace(/<summary>[\s\S]*?<\/summary>/i, "").trim();
    detailsParsed = parseDetailsContent(inner);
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

  return {
    sections,
    detailsHtml: detailsParsed.detailsHtml,
    answerKey: detailsParsed.answerKey,
    hasBreakdownSection: detailsParsed.hasBreakdownSection,
    breakdownCount: detailsParsed.breakdownCount,
  };
}

// ---------- Day Page CSS & Script Helpers ----------

function renderDayStyles() {
  return `
  :root {
    --bg: #f6f7f9;
    --card: #ffffff;
    --text: #1f2937;
    --muted: #6b7280;
    --accent: #2563eb;
    --missed-bg: #fef3c7;
    --missed-border: #f59e0b;
    --missed-text: #92400e;
    --ok-bg: #ecfdf5;
    --ok-border: #10b981;
    --ok-text: #065f46;
    --err-bg: #fef2f2;
    --err-border: #ef4444;
    --err-text: #991b1b;
    --border: #e5e7eb;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 24px 16px 156px;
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
  .score-banner {
    display: none;
    margin-top: 12px;
    padding: 10px 14px;
    border-radius: 10px;
    font-size: 14px;
    font-weight: 600;
  }
  .score-banner.show { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
  .score-banner.perfect { background: var(--ok-bg); color: var(--ok-text); border: 1px solid #a7f3d0; }
  .score-banner.partial { background: #fffbeb; color: #92400e; border: 1px solid #fde68a; }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 22px 26px;
    margin-bottom: 20px;
  }
  .card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
  .card h2 { margin: 0; font-size: 19px; color: #111827; }
  .kaoyan-tag {
    display: inline-block;
    font-size: 12px;
    font-weight: 600;
    color: #5b21b6;
    background: #f5f3ff;
    border: 1px solid #ddd6fe;
    border-radius: 999px;
    padding: 2px 10px;
  }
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
  .inline-code {
    background: #f3f4f6;
    color: #111827;
    padding: 1px 5px;
    border-radius: 4px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.92em;
  }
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
  .q-block { margin-bottom: 18px; padding: 10px 12px; border-radius: 10px; transition: background 0.15s; }
  .q-block.q-wrong { background: #fff8f8; }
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
    transition: border-color 0.12s, background 0.12s;
  }
  .opt-item:hover { border-color: #93c5fd; background: #f8fbff; }
  .opt-item.locked { cursor: default; }
  .opt-item.locked:hover { background: #fff; border-color: var(--border); }
  .opt-item.opt-correct, .opt-item.opt-correct:hover {
    background: var(--ok-bg);
    border-color: var(--ok-border);
    color: var(--ok-text);
  }
  .opt-item.opt-wrong, .opt-item.opt-wrong:hover {
    background: var(--err-bg);
    border-color: var(--err-border);
    color: var(--err-text);
  }
  .opt-item.opt-reveal, .opt-item.opt-reveal:hover {
    background: var(--ok-bg);
    border-color: var(--ok-border);
    border-style: dashed;
    color: var(--ok-text);
  }
  .opt-item input { margin-top: 4px; }
  .opt-badge { font-weight: 700; color: var(--accent); min-width: 16px; }
  .opt-correct .opt-badge, .opt-reveal .opt-badge { color: var(--ok-text); }
  .opt-wrong .opt-badge { color: var(--err-text); }
  .q-feedback {
    display: none;
    margin-top: 8px;
    padding: 8px 12px;
    border-radius: 8px;
    font-size: 13.5px;
    line-height: 1.6;
  }
  .q-feedback.show { display: block; }
  .q-feedback.ok { background: var(--ok-bg); color: var(--ok-text); border-left: 3px solid var(--ok-border); }
  .q-feedback.err { background: var(--err-bg); color: var(--err-text); border-left: 3px solid var(--err-border); }
  details.answer-box {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 16px 22px;
    margin-top: 16px;
  }
  details.answer-box summary { cursor: pointer; font-weight: 700; font-size: 15px; }
  details.answer-box ul { padding-left: 20px; margin: 8px 0; }
  details.answer-box h4 { margin: 16px 0 8px; font-size: 14.5px; color: #111827; }
  details.answer-box h4.breakdown-title { color: #5b21b6; }
  .breakdown-card {
    background: #faf9ff;
    border: 1px solid #e9e5ff;
    border-left: 4px solid #7c3aed;
    border-radius: 8px;
    padding: 10px 14px;
    margin-bottom: 10px;
    font-size: 14px;
  }
  .breakdown-head { font-weight: 600; color: #1f2937; margin-bottom: 4px; }
  .breakdown-sub { color: #4b5563; margin-top: 3px; padding-left: 6px; font-size: 13.5px; }
  .dock {
    position: fixed;
    left: 0; right: 0; bottom: 0;
    background: rgba(255, 255, 255, 0.96);
    backdrop-filter: blur(8px);
    border-top: 1px solid var(--border);
    padding: 12px 18px;
    box-shadow: 0 -4px 16px rgba(0, 0, 0, 0.06);
    z-index: 20;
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
  .dock-actions { display: flex; gap: 8px; flex-wrap: wrap; }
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
    padding: 8px 13px;
    font-size: 13.5px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.12s, opacity 0.12s;
  }
  .btn-primary { background: var(--accent); color: #fff; }
  .btn-primary:hover { background: #1d4ed8; }
  .btn-success { background: #059669; color: #fff; }
  .btn-success:hover { background: #047857; }
  .btn-ghost { background: #f3f4f6; color: #374151; }
  .btn-ghost:hover { background: #e5e7eb; }
  .btn-hidden { display: none; }
`;
}

function safeJsonForScript(val) {
  return JSON.stringify(val)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function renderDayScript({ dayLabel, storageKey, passageCount, answerKey, contentVersion = "" }) {
  return `
  const DAY_LABEL = ${safeJsonForScript(dayLabel)};
  const STORAGE_KEY = ${safeJsonForScript(storageKey)};
  const PASSAGE_COUNT = ${passageCount};
  const ANSWER_KEY = ${safeJsonForScript(answerKey)};
  const CONTENT_VERSION = ${safeJsonForScript(contentVersion)};
  const HAS_ANSWER_KEY = Object.keys(ANSWER_KEY).length > 0;

  const missedSet = new Set();
  let stateMeta = {
    graded: false,
    score: null,
    missedUpdatedAt: 0,
    answersUpdatedAt: 0,
  };

  function escHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function renderInlineExplanation(s) {
    return escHtml(s)
      .replace(/\`([^\`]+)\`/g, '<code class="inline-code">$1</code>')
      .replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
  }

  function getCheckedAnswers() {
    const answers = {};
    document.querySelectorAll('input[type="radio"]:checked').forEach((inp) => {
      answers[inp.name] = inp.value;
    });
    return answers;
  }

  function saveState() {
    try {
      const payload = {
        contentVersion: CONTENT_VERSION,
        missed: [...missedSet],
        missedUpdatedAt: stateMeta.missedUpdatedAt,
        answers: getCheckedAnswers(),
        graded: stateMeta.graded,
        score: stateMeta.score,
        answersUpdatedAt: stateMeta.answersUpdatedAt,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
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
      stateMeta.missedUpdatedAt = Number(saved.missedUpdatedAt) || (missedSet.size > 0 ? 1 : 0);

      // If this day's article was rewritten, discard stale quiz answers/grades while keeping missed words
      const quizStale = Boolean(CONTENT_VERSION) && saved.contentVersion !== CONTENT_VERSION;
      if (quizStale) {
        stateMeta.answersUpdatedAt = 0;
        stateMeta.graded = false;
        stateMeta.score = null;
        saveState();
        return;
      }

      if (saved.answers && typeof saved.answers === 'object') {
        Object.entries(saved.answers).forEach(([name, val]) => {
          if (!/^p\d+_q\d+$/.test(name) || !/^[A-D]$/.test(String(val))) return;
          const inp = document.querySelector('input[name="' + name + '"][value="' + val + '"]');
          if (inp) inp.checked = true;
        });
      }
      stateMeta.answersUpdatedAt = Number(saved.answersUpdatedAt) || 0;
      stateMeta.graded = Boolean(saved.graded) && HAS_ANSWER_KEY;
      stateMeta.score = saved.score || null;
    } catch {}
  }

  function syncHighlights() {
    document.querySelectorAll('.w-tok').forEach((el) => {
      el.classList.toggle('missed', missedSet.has(el.dataset.word));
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
    stateMeta.missedUpdatedAt = Date.now();
    syncHighlights();
    saveState();
  }

  function clearGradingVisuals() {
    document.querySelectorAll('.q-block').forEach((blk) => blk.classList.remove('q-wrong'));
    document.querySelectorAll('.opt-item').forEach((item) => {
      item.classList.remove('locked', 'opt-correct', 'opt-wrong', 'opt-reveal');
      const inp = item.querySelector('input[type="radio"]');
      if (inp) inp.disabled = false;
    });
    document.querySelectorAll('.q-feedback').forEach((fb) => {
      fb.className = 'q-feedback';
      fb.innerHTML = '';
    });
    const banner = document.getElementById('scoreBanner');
    if (banner) {
      banner.className = 'score-banner';
      banner.innerHTML = '';
    }
    const gradeBtn = document.getElementById('gradeBtn');
    const redoBtn = document.getElementById('redoBtn');
    if (gradeBtn) gradeBtn.classList.toggle('btn-hidden', !HAS_ANSWER_KEY);
    if (redoBtn) redoBtn.classList.add('btn-hidden');
  }

  function applyGradingVisuals() {
    if (!stateMeta.graded || !HAS_ANSWER_KEY) {
      clearGradingVisuals();
      return;
    }
    const answers = getCheckedAnswers();
    let correct = 0;
    let total = 0;
    const wrongKeys = [];

    document.querySelectorAll('.q-block').forEach((blk) => {
      const p = blk.dataset.passage;
      const q = blk.dataset.q;
      const qKey = 'p' + p + '_q' + q;
      const keyEntry = ANSWER_KEY[qKey];
      if (!keyEntry) return;
      total += 1;

      const userAns = answers[qKey] || '';
      const expected = keyEntry.answer;
      const isOk = userAns === expected;
      if (isOk) {
        correct += 1;
        blk.classList.remove('q-wrong');
      } else {
        wrongKeys.push('P' + p + '-' + q);
        blk.classList.add('q-wrong');
      }

      blk.querySelectorAll('.opt-item').forEach((item) => {
        const inp = item.querySelector('input[type="radio"]');
        const val = inp ? inp.value : '';
        item.classList.add('locked');
        item.classList.remove('opt-correct', 'opt-wrong', 'opt-reveal');
        if (inp) inp.disabled = true;

        if (val === expected && isOk) item.classList.add('opt-correct');
        else if (val === userAns && !isOk) item.classList.add('opt-wrong');
        else if (val === expected && !isOk) item.classList.add('opt-reveal');
      });

      const fb = document.getElementById('fb_' + qKey);
      if (fb) {
        const expHtml = keyEntry.explanation ? ' · ' + renderInlineExplanation(keyEntry.explanation) : '';
        if (isOk) {
          fb.className = 'q-feedback show ok';
          fb.innerHTML = '<strong>✓ 回答正确</strong>' + expHtml;
        } else if (userAns) {
          fb.className = 'q-feedback show err';
          fb.innerHTML = '<strong>✗ 回答错误（选了 ' + escHtml(userAns) + '，正确答案：' + escHtml(expected) + '）</strong>' + expHtml;
        } else {
          fb.className = 'q-feedback show err';
          fb.innerHTML = '<strong>未作答（正确答案：' + escHtml(expected) + '）</strong>' + expHtml;
        }
      }
    });

    stateMeta.score = { correct, total, wrongKeys };
    const banner = document.getElementById('scoreBanner');
    if (banner && total > 0) {
      const isPerfect = correct === total;
      banner.className = 'score-banner show ' + (isPerfect ? 'perfect' : 'partial');
      banner.innerHTML = isPerfect
        ? '<span>🎉 批改完成：得分 ' + correct + ' / ' + total + '（全部正确！）</span>'
        : '<span>📝 批改完成：得分 ' + correct + ' / ' + total + '（错题：' + escHtml(wrongKeys.join('、')) + '）</span>';
    }
    const gradeBtn = document.getElementById('gradeBtn');
    const redoBtn = document.getElementById('redoBtn');
    if (gradeBtn) gradeBtn.classList.add('btn-hidden');
    if (redoBtn) redoBtn.classList.remove('btn-hidden');
  }

  function submitGrading() {
    if (!HAS_ANSWER_KEY) return;
    const allBlocks = [...document.querySelectorAll('.q-block')];
    const firstUnanswered = allBlocks.find((blk) => {
      const key = 'p' + blk.dataset.passage + '_q' + blk.dataset.q;
      return !document.querySelector('input[name="' + key + '"]:checked');
    });
    if (firstUnanswered) {
      const unansweredCount = allBlocks.filter((blk) => {
        const key = 'p' + blk.dataset.passage + '_q' + blk.dataset.q;
        return !document.querySelector('input[name="' + key + '"]:checked');
      }).length;
      const ok = confirm('还有 ' + unansweredCount + ' 道题未作答，确定直接提交批改吗？（点取消可跳回继续作答）');
      if (!ok) {
        firstUnanswered.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
    stateMeta.graded = true;
    stateMeta.answersUpdatedAt = Date.now();
    applyGradingVisuals();
    updateSummary();
    saveState();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function redoQuizOnly() {
    stateMeta.graded = false;
    stateMeta.score = null;
    stateMeta.answersUpdatedAt = Date.now();
    document.querySelectorAll('input[type="radio"]:checked').forEach((inp) => {
      inp.checked = false;
    });
    clearGradingVisuals();
    updateSummary();
    saveState();
  }

  function resetAll() {
    if (!confirm('确定清空本页所有作答记录、批改结果和已勾选的卡壳词吗？')) return;
    missedSet.clear();
    stateMeta = { graded: false, score: null, missedUpdatedAt: 0, answersUpdatedAt: 0 };
    document.querySelectorAll('input[type="radio"]:checked').forEach((inp) => {
      inp.checked = false;
    });
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
    clearGradingVisuals();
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
    const ans = collectAnswers();
    const scorePart = stateMeta.graded && stateMeta.score
      ? ' · 得分 ' + stateMeta.score.correct + '/' + stateMeta.score.total
      : '';
    document.getElementById('ansPreview').textContent = ans + scorePart;
  }

  function onAnswerChange() {
    stateMeta.answersUpdatedAt = Date.now();
    updateSummary();
    saveState();
  }

  function copyFeedback() {
    const ans = collectAnswers();
    const missed = [...missedSet];
    const scoreNote = stateMeta.graded && stateMeta.score
      ? '（已自批 ' + stateMeta.score.correct + '/' + stateMeta.score.total +
        (stateMeta.score.wrongKeys.length > 0 ? '，错题：' + stateMeta.score.wrongKeys.join(', ') : '，全对') + '）'
      : '';
    const text = DAY_LABEL + ' 反馈：答案 ' + ans + scoreNote +
      (missed.length > 0 ? '，卡壳词：' + missed.join(', ') : '，今天没有卡壳词');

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
  applyGradingVisuals();
  updateSummary();
`;
}

export function renderHtmlFromMarkdown(mdPath, options = {}) {
  const absMd = resolve(mdPath);
  const md = readFileSync(absMd, "utf-8");
  const { sections, detailsHtml, answerKey, hasBreakdownSection } = parseReadingMarkdown(md);
  const dayLabel = options.day ? `Day ${options.day}` : basename(absMd, ".md");
  const dateLabel = options.date || "";
  const banner = options.progressBanner || "";
  const retryBlindWords = options.retryBlindWords || [];
  const contentVersion = options.contentVersion || "";
  const storageKey = `maimemo_reading_state_${basename(absMd, ".md")}`;
  const hasAnswerKey = Object.keys(answerKey).length > 0;

  const passagesHtml = sections
    .map((sec, pIdx) => {
      const pNum = pIdx + 1;
      const showKaoyanTag = pNum === 3 && hasBreakdownSection;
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
              <div class="q-feedback" id="fb_${qKey}"></div>
            </div>`;
        })
        .join("\n");

      return `
        <article class="card">
          <div class="card-head">
            <h2>${escapeHtml(sec.title)}</h2>
            ${showKaoyanTag ? `<span class="kaoyan-tag">考研句式进阶 · 含长难句拆解</span>` : ""}
          </div>
          ${sec.meta ? `<div class="meta-note">${escapeHtml(sec.meta)}</div>` : ""}
          <div class="passage-body">${bodyHtml}</div>
          <div class="questions">${qHtml}</div>
        </article>`;
    })
    .join("\n");

  const summaryTitle = hasBreakdownSection
    ? "点击展开：参考答案、Passage 3 长难句主干拆解与当日目标词速查"
    : "点击展开：参考答案与当日目标词极简速查";

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(dayLabel)} 墨墨阅读复习${dateLabel ? ` (${escapeHtml(dateLabel)})` : ""}</title>
<style>${renderDayStyles()}</style>
</head>
<body>
  <div class="container">
    <header>
      <div class="header-top">
        <h1>${escapeHtml(dayLabel)} 每日三篇阅读复习${dateLabel ? ` · ${escapeHtml(dateLabel)}` : ""}</h1>
        <a class="nav-link" href="./index.html">← 返回阅读总目录</a>
      </div>
      ${banner ? `<div class="banner">${escapeHtml(banner)}</div>` : ""}
      <div class="tip">使用说明：阅读时<strong>单击任何不认识的单词</strong>标黄记入卡壳词；做完点击「提交批改」立刻判分并留痕；最后点「一键复制反馈发给 AI」即可同步至墨墨云词本与复习计划。${retryBlindWords.length > 0 ? `（提示：今天包含 ${retryBlindWords.length} 个未加粗的返场盲测词）` : ""}</div>
      <div class="score-banner" id="scoreBanner"></div>
    </header>

    ${passagesHtml}

    ${detailsHtml ? `<details class="answer-box"><summary>${escapeHtml(summaryTitle)}</summary><div>${detailsHtml}</div></details>` : ""}
  </div>

  <div class="dock">
    <div class="dock-inner">
      <div class="dock-info">
        <div><strong>当前作答：</strong><span id="ansPreview">未作答</span></div>
        <div class="chip-list" id="missedChips"><span style="color:#6b7280">未勾选卡壳词（单击文中任意单词可勾选）</span></div>
      </div>
      <div class="dock-actions">
        <button class="btn btn-success${hasAnswerKey ? "" : " btn-hidden"}" type="button" id="gradeBtn" onclick="submitGrading()">提交批改</button>
        <button class="btn btn-ghost btn-hidden" type="button" id="redoBtn" onclick="redoQuizOnly()">重做题目</button>
        <button class="btn btn-ghost" type="button" onclick="resetAll()">清空本页</button>
        <button class="btn btn-primary" type="button" id="copyBtn" onclick="copyFeedback()">一键复制反馈发给 AI</button>
      </div>
    </div>
  </div>

<script>${renderDayScript({ dayLabel, storageKey, passageCount: sections.length, answerKey, contentVersion })}</script>
</body>
</html>
`;

  const htmlPath = absMd.replace(/\.md$/i, ".html");
  writeFileSync(htmlPath, html, "utf-8");
  return htmlPath;
}

// ---------- Index Page Renderer (with Dual-Status localStorage Sync) ----------

function renderIndexScript() {
  return `
  function escHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function renderInlineExplanation(s) {
    return escHtml(s)
      .replace(/\`([^\`]+)\`/g, '<code class="inline-code">$1</code>')
      .replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
  }

  function renderScoreHtml(scoreObj, partialCount, totalExpected) {
    if (scoreObj && typeof scoreObj.correct === 'number' && typeof scoreObj.total === 'number' && scoreObj.total > 0) {
      const wrong = Array.isArray(scoreObj.wrongKeys)
        ? scoreObj.wrongKeys
        : Array.isArray(scoreObj.wrong_keys)
        ? scoreObj.wrong_keys
        : [];
      if (scoreObj.correct === scoreObj.total) {
        return '<span class="score-pill ok">✓ ' + scoreObj.correct + '/' + scoreObj.total + ' 全对</span>';
      }
      return '<span class="score-pill warn">📝 ' + scoreObj.correct + '/' + scoreObj.total +
        (wrong.length > 0 ? ' · 错 ' + escHtml(wrong.join(', ')) : '') + '</span>';
    }
    if (partialCount > 0) {
      return '<span class="score-pill pending">⏳ 作答中 ' + partialCount + '/' + totalExpected + '</span>';
    }
    return '';
  }

  function hydrateCards() {
    let pendingSyncDays = 0;
    document.querySelectorAll('.day-card[data-storage-key]').forEach((card) => {
      const key = card.dataset.storageKey;
      const syncedAt = Number(card.dataset.syncedAt) || 0;
      const cardVersion = card.dataset.contentVersion || '';
      let syncedMissed = [];
      let syncedScore = null;
      try { syncedMissed = JSON.parse(card.dataset.syncedMissed || '[]'); } catch {}
      try { syncedScore = JSON.parse(card.dataset.syncedScore || 'null'); } catch {}

      let local = null;
      try {
        const raw = localStorage.getItem(key);
        if (raw) local = JSON.parse(raw);
      } catch {}

      const quizStale = Boolean(cardVersion) && local && local.contentVersion !== cardVersion;
      const localMissed = Array.isArray(local?.missed) ? local.missed : [];
      const localMissedAt = Number(local?.missedUpdatedAt) || (localMissed.length > 0 ? 1 : 0);
      const localAnsCount = !quizStale && local?.answers && typeof local.answers === 'object'
        ? Object.keys(local.answers).length
        : 0;
      const localGraded = !quizStale && Boolean(local?.graded);
      const localAnsAt = !quizStale ? (Number(local?.answersUpdatedAt) || (localGraded ? 1 : 0)) : 0;

      // Determine active score display (prefer newer of local vs synced archive)
      const scoreSlot = card.querySelector('.score-slot');
      if (scoreSlot) {
        let activeScore = syncedScore;
        let partial = 0;
        if (localGraded && local?.score && localAnsAt >= syncedAt) {
          activeScore = local.score;
        } else if (!activeScore && localAnsCount > 0) {
          partial = localAnsCount;
        }
        scoreSlot.innerHTML = renderScoreHtml(activeScore, partial, 9);
      }

      // Determine missed words & sync status badge via timestamp comparison
      const missedRow = card.querySelector('.missed-row');
      const syncSlot = card.querySelector('.sync-slot');
      if (!missedRow || !syncSlot) return;

      const hasUnsyncedLocalMissed = localMissed.length > 0 && localMissedAt > syncedAt;
      const hasUnsyncedLocalGrade = localGraded && localAnsAt > syncedAt;

      if (hasUnsyncedLocalMissed) {
        pendingSyncDays += 1;
        syncSlot.innerHTML = '<span class="sync-pill local">🟡 本地暂存·待发 AI 同步</span>';
        const archivedHint = syncedMissed.length > 0
          ? '<span class="archived-hint">（此前已归档 ' + syncedMissed.length + ' 词）</span>'
          : '';
        missedRow.className = 'missed-row';
        missedRow.innerHTML = '卡壳词（' + localMissed.length + '）：' +
          localMissed.map((w) => '<span class="tag">' + escHtml(w) + '</span>').join('') +
          archivedHint;
      } else if (syncedAt > 0) {
        syncSlot.innerHTML = hasUnsyncedLocalGrade
          ? '<span class="sync-pill local">🟡 成绩已更新·可同步</span>'
          : '<span class="sync-pill synced">🟢 已同步归档</span>';
        if (hasUnsyncedLocalGrade) pendingSyncDays += 1;
        if (syncedMissed.length > 0) {
          missedRow.className = 'missed-row';
          missedRow.innerHTML = '卡壳词（' + syncedMissed.length + '）：' +
            syncedMissed.map((w) => '<span class="tag">' + escHtml(w) + '</span>').join('');
        } else {
          missedRow.className = 'missed-row ok';
          missedRow.textContent = '卡壳词：无（全部通过）';
        }
      } else if (hasUnsyncedLocalGrade) {
        pendingSyncDays += 1;
        syncSlot.innerHTML = '<span class="sync-pill local">🟡 已自批·待发 AI 同步</span>';
        missedRow.className = 'missed-row ok';
        missedRow.textContent = '卡壳词：无（点进本页可复制反馈给 AI 归档）';
      } else {
        syncSlot.innerHTML = '';
      }
    });

    const notice = document.getElementById('syncNotice');
    if (notice) {
      if (pendingSyncDays > 0) {
        notice.style.display = 'block';
        notice.textContent = '提示：检测到 ' + pendingSyncDays + ' 天有本地暂存的卡壳词或自批成绩，记得点击对应页面右下角「一键复制反馈发给 AI」，同步写入墨墨云词本与复习计划。';
      } else {
        notice.style.display = 'none';
      }
    }
  }

  window.addEventListener('storage', hydrateCards);
  window.addEventListener('focus', hydrateCards);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) hydrateCards();
  });
  hydrateCards();
`;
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
            const mdBase = basename(h.file, ".md");
            const storageKey = `maimemo_reading_state_${mdBase}`;
            const syncedAtMs = h.feedback_synced_at ? Date.parse(h.feedback_synced_at) || 0 : 0;
            const missed = h.missed_words || [];
            const quizResult = h.quiz_result || null;

            const missedHtml =
              missed.length > 0
                ? `<div class="missed-row">卡壳词（${missed.length}）：${missed.map((w) => `<span class="tag">${escapeHtml(w)}</span>`).join("")}</div>`
                : syncedAtMs > 0
                ? `<div class="missed-row ok">卡壳词：无（全部通过）</div>`
                : `<div class="missed-row">卡壳词：暂无 / 待做题反馈</div>`;

            let initialScoreHtml = "";
            if (quizResult && typeof quizResult.correct === "number" && quizResult.total > 0) {
              const wrong = quizResult.wrong_keys || [];
              initialScoreHtml =
                quizResult.correct === quizResult.total
                  ? `<span class="score-pill ok">✓ ${quizResult.correct}/${quizResult.total} 全对</span>`
                  : `<span class="score-pill warn">📝 ${quizResult.correct}/${quizResult.total}${wrong.length > 0 ? ` · 错 ${escapeHtml(wrong.join(", "))}` : ""}</span>`;
            }

            const initialSyncHtml =
              syncedAtMs > 0 ? `<span class="sync-pill synced">🟢 已同步归档</span>` : "";

            return `
              <a class="day-card" href="./${escapeHtml(href)}"
                 data-storage-key="${escapeHtml(storageKey)}"
                 data-synced-at="${syncedAtMs}"
                 data-content-version="${escapeHtml(h.rewritten_at || "")}"
                 data-synced-missed="${escapeHtml(JSON.stringify(missed))}"
                 data-synced-score="${escapeHtml(JSON.stringify(quizResult))}">
                <div class="day-top">
                  <div class="day-title-wrap">
                    <span class="day-title">Day ${h.day} · ${escapeHtml(h.date)}</span>
                    <span class="score-slot">${initialScoreHtml}</span>
                  </div>
                  <div class="day-badges">
                    <span class="sync-slot">${initialSyncHtml}</span>
                    <span class="badge">第 ${h.round} 轮 · ${(h.words || []).length} 词</span>
                  </div>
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
  .sub { font-size: 13px; color: var(--muted); margin-bottom: 14px; line-height: 1.6; }
  .sync-notice {
    display: none;
    background: #fffbeb;
    border: 1px solid #fde68a;
    color: #92400e;
    border-radius: 10px;
    padding: 10px 14px;
    font-size: 13px;
    margin-bottom: 14px;
  }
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
  .day-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
  .day-title-wrap { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .day-badges { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .day-title { font-size: 16px; font-weight: 700; color: #111827; }
  .badge { font-size: 12px; color: var(--accent); background: #eff6ff; padding: 2px 10px; border-radius: 999px; font-weight: 600; }
  .score-pill { font-size: 12px; padding: 2px 9px; border-radius: 999px; font-weight: 600; }
  .score-pill.ok { background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; }
  .score-pill.warn { background: #fef2f2; color: #991b1b; border: 1px solid #fecaca; }
  .score-pill.pending { background: #f3f4f6; color: #4b5563; }
  .sync-pill { font-size: 11.5px; padding: 2px 9px; border-radius: 999px; font-weight: 600; }
  .sync-pill.local { background: #fef3c7; color: #92400e; }
  .sync-pill.synced { background: #ecfdf5; color: #065f46; }
  .missed-row { margin-top: 8px; font-size: 13px; color: var(--muted); display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .missed-row.ok { color: #059669; }
  .archived-hint { font-size: 12px; color: #6b7280; }
  .tag { background: var(--tag-bg); color: var(--tag-text); padding: 1px 8px; border-radius: 999px; font-size: 12px; }
  .empty { text-align: center; padding: 40px 20px; color: var(--muted); background: var(--card); border: 1px dashed var(--border); border-radius: 14px; }
</style>
</head>
<body>
  <div class="container">
    <div class="panel">
      <h1>墨墨全覆盖阅读复习 · 每日总目录</h1>
      <div class="sub">建议收藏本页：每天生成阅读后会自动置顶新增入口（最近更新：${escapeHtml(updatedDate)}）。Chrome / Edge 下可实时联动显示每日网页的本地自批成绩与暂存卡壳词；发给 AI 执行反馈后自动转为「🟢 已同步归档」。</div>
      <div class="sync-notice" id="syncNotice"></div>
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
<script>${renderIndexScript()}</script>
</body>
</html>
`;

  const indexPath = join(readingsDir, "index.html");
  writeFileSync(indexPath, html, "utf-8");
  return indexPath;
}
