# MaiMemo Reading Coach · 墨墨全覆盖阅读复习系统

基于墨墨背单词官方开放平台 CLI（`@maimemo/memo-api`）+ AI Agent（支持 Antigravity / Claude Code / Codex / Cursor 等识别 `AGENTS.md` 的助手）打造的**零遗漏、可控词汇每日三篇阅读复习系统**。

核心思路：**程序管账防漏词与机检，AI 负责写自然可读的短文**——让你用每天 3 篇轻松读懂的短篇阅读，把墨墨里已背过以及未来新背的每一个单词在真实语境中 100% 扎实复习一遍。

---

## 核心特性

- **100% 零遗漏、不乱重复**：自适应分窗全量同步墨墨已学词汇，确定性队列锁单（默认每天 36 词 = 12 词 × 3 篇），本轮全部覆盖完再进入下一轮；你在墨墨新背的词每天自动增量接力。
- **9 项程序硬机检（不通过不输出）**：
  1. 3 篇结构完整 + 100% 当日目标词命中；
  2. **梯度语法与篇幅控制**：Passage 1 & 2 为流畅复合句（`105–175` 词），Passage 3 为**考研句式进阶篇**（`115–195` 词，用可控词汇融入 2–3 个考研高频复杂句式），且目标词均匀分布（`9–15` 词/篇）；
  3. 每篇必须包含 3 道完整的 A/B/C 选择题，且折叠区包含全部 **9 题可机读答案与解析**及 **Passage 3 考研长难句主干拆解**（≥2 句）；
  4. **可控词汇零未标注超纲词**：仅允许使用 `src/basic_vocab.json`（小学初中基础词）+ 可选个人已知词 `data/known_vocab.txt` + 你的墨墨已背词；允许每篇最多 `3` 个带中文括号标注的超纲词（如 `vet（兽医）`，同篇复数/变形自动放行），兼顾自然度与可读性；
  5. **返场词盲测防加粗**：上次阅读卡壳返场的词严禁在正文加粗，检验真实识别力。
- **清爽本地交互阅读网页 + 自动批改 + 总目录实时联动**：每次打卡自动生成纯静态本地网页 `data/readings/Day-NNN_YYYY-MM-DD.html` 与总目录 `data/readings/index.html`——单击正文任意英文词标黄记卡壳、点选 A/B/C 后**点击「提交批改」即可当场红绿判分+查看解析并持久留痕**（支持仅「重做题目」保留卡壳词）；总目录页自动读取 `localStorage` 实时联动显示本地自批成绩与暂存卡壳词，并通过时间戳双状态徽章（`🟡 本地暂存·待发 AI 同步` vs `🟢 已同步归档`）清晰区分同步状态。
- **卡壳词五联动闭环**：反馈时永久归档得分与同步时间戳、自动词形还原（如 `indicated` → `indicate`、`boxes` → `box`）、支持 `--day N` 跨天补交与 0 卡壳词打卡、过滤人名/缩写误点、按 `+2/+5/+10` 天安排不加粗返场、追加进墨墨私有云词本（`UNPUBLISHED`），且**仅对墨墨已背词**触发 `study advance` 提前复习（非规划词安全跳过，不污染主线分母也不改你的墨墨规划）。
- **每 7 天周复盘**：自动汇总本周覆盖量、日均速度、剩余天数估算与反复卡壳 Top 词。
- **代码与个人数据彻底隔离**：个人词库、进度账本、每日阅读网页与 Token 全部存放在 `.gitignore` 忽略的 `.env` 和 `data/` 中（并支持通过 `MAIMEMO_DATA_DIR` 迁到项目外任意文件夹或网盘）。

---

## 目录结构

```text
.
├── AGENTS.md               # AI 常驻出题与反馈 SOP（抗上下文压缩与新对话遗忘）
├── README.md
├── LICENSE                 # MIT
├── .env.example            # 环境变量配置模板
├── .gitignore              # 整目录忽略 .env 与 data/
├── package.json
├── src/                    # 项目代码与公共静态资源
│   ├── memo.mjs            # 墨墨 CLI 封装（自动加载 .env，修复非交互 stdin 阻塞）
│   ├── tracker.mjs         # 同步 / 抽词 / 9 项机检 / 周复盘 / 云词本闭环引擎
│   ├── renderer.mjs        # 纯静态交互阅读网页（含自动批改）与总目录联动渲染模块
│   └── basic_vocab.json    # 小学 + 初中公共基础词表（2,212 词）
└── data/                   # 【仅本地，git 忽略】个人词库、账本、草稿与每日阅读网页
    ├── reading_tracker.json
    ├── known_vocab.txt     # （可选）个人额外已知词白名单，每行一词，支持 # 注释
    ├── draft_reading.md
    └── readings/
        ├── index.html
        └── Day-001_YYYY-MM-DD.html
```

---

## 5 分钟快速上手

> **AI 懒人一键上手（推荐）**：克隆本仓库后，直接用支持 `AGENTS.md` 的 AI 助手（Antigravity / Claude Code / Cursor / Codex）打开本项目目录，发送一句 **「帮我初始化配置」**，AI 会自动检查依赖、帮你创建 `.env` 模板、引导获取墨墨 Token 并完成首次同步与云词本初始化。

如果你想手动命令行配置，按以下 4 步即可：

### 1. 环境准备
需要 **Node.js >= 18**，克隆仓库后安装依赖：

```bash
npm install
```

### 2. 配置墨墨开放 API Token
1. 打开墨墨背单词手机 App → **我的** → **更多设置** → **实验功能** → **开放 API**，生成并复制你的 Token（或访问 `https://open.maimemo.com/open/api/v1/tokens/openapi` 获取）。
2. 复制配置模板并填入 Token：
   ```bash
   cp .env.example .env
   ```
   编辑 `.env`，将 Token 填入 `MAIMEMO_API_TOKEN=` 后保存（可顺手按需调整 `WORDS_PER_DAY`、`MAIMEMO_DATA_DIR` 等可选项）。

### 3. 首次同步词库与初始化私有云词本
```bash
npm run sync
npm run init-notepad
npm run index
```

### 4. 开始每日循环
在支持 `AGENTS.md` 的 AI 助手（如 Antigravity、Claude Code、Cursor）中打开本工作区：
1. 对 AI 说：**「开始 Day 1」**（AI 会通过 3 步极速流程：`next` 实时直连同步+锁词 → 写草稿 → `commit` 内置 9 项机检并归档生成网页，直接把当天 HTML 链接发给你）。
2. 在浏览器打开 `data/readings/Day-001_YYYY-MM-DD.html`（建议收藏 `data/readings/index.html` 总目录）读完文章、单击标黄卡壳词、选好 A/B/C 点 **「提交批改」** 查看得分与解析，最后点 **「一键复制反馈发给 AI」**。
3. 粘贴回聊天框，AI 自动逐题批改、结合原句精讲卡壳词，并同步排期返场、更新墨墨私有云词本与提前复习。

---

## 常用脚本命令

```bash
npm run next            # 【推荐】一步完成墨墨实时直连同步 + 锁定今日目标词
npm run sync            # 单独执行墨墨最新已学词汇全量实时同步
npm run tracker:status  # 查看当前轮次覆盖进度与统计
npm run weekly          # 生成近 7 天周复盘报告
npm run index           # 重建本地总目录 data/readings/index.html
npm run render:all      # 用最新网页模板批量重新渲染所有历史阅读 HTML 与总目录
node src/tracker.mjs rewrite --prepare --day 1  # 换文章不换词：调取某天原词单并重写（过 9 项机检）
npm run draw            # 单独锁定今日目标词（默认 36 词）
npm run init-notepad    # 创建或关联墨墨私有云词本
npm run snapshot        # 一键导出墨墨原始学习数据快照（JSON）
```

---

## License

MIT License. 详见 [LICENSE](LICENSE)。
