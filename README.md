# gdgame crawler

把 [gdgame.org](https://www.gdgame.org) 的热门游戏榜单抓成静态 JSON，供微信小程序读取。需要 **Node.js >= 20.18**。

- 只抓 **Top 50 页**（约 1500 款），按浏览量降序
- **串行 + 4–6 秒间隔**，不并发，避免给源站压力
- 出错指数退避，连续失败自动停止，**断点续爬**
- 每周增量：未变化的游戏只读列表、不重抓详情
- 输出 `data/index.json` + `data/detail/{id}.json`
- 可选：跑完自动 `git commit && push`

## 快速开始

首次把代码推上去（`--push` 只提交 `data/`，代码需要单独提交）：

```bash
npm install
git add -A
git commit -m "init crawler"
git push -u origin main
```

然后先小规模验证，再正式跑：

```bash
node src/crawl.js --pages=1 --limit=2     # 1 页、2 条详情
node src/crawl.js                          # 正式：Top 50 页
```

第一次全量约 2 小时（约 1550 次请求，4–6 秒/次）；之后每周增量通常 10–20 分钟。

## 命令

| 命令 | 说明 |
|---|---|
| `npm run crawl` | 增量抓取 Top 50 页 |
| `npm run crawl:full` | 忽略快照，重抓所有详情 |
| `npm run crawl:push` | 抓取后提交并推送 `data/` |
| `npm run crawl:full:push` | 全量 + 推送 |

## 常用参数

```bash
node src/crawl.js \
  --pages=50 \          # 抓多少页，30 条/页
  --interval=4000 \     # 每次请求前至少等 4 秒
  --jitter=2000 \       # 再随机加 0–2 秒
  --timeout=30000 \     # 单请求超时
  --retries=4 \         # 单 URL 重试次数
  --max-failures=3 \    # 连续 3 个 URL 失败就停止
  --limit=0 \           # 只抓前 N 条详情，测试用
  --with-review         # 额外抓 Steam 好评率/价格（请求量翻倍）
  --with-download-links # 把网盘链接写进详情（默认不写，合规考虑）
  --no-prune            # 保留已跌出榜单的详情文件
  --push                # 抓完 commit + push
```

## 输出结构

```
data/
├── index.json              # 轻量榜单，启动时加载
├── detail/
│   ├── 51.json
│   └── ...
└── meta/
    ├── snapshot.json       # id -> 列表页更新时间，用于下周增量
    ├── stats.json          # 每次运行统计
    └── errors.json         # 抓取失败的条目
```

`data/index.json`：

```json
{
  "generated_at": "2026-12-07T18:00:00.000Z",
  "source": "https://www.gdgame.org",
  "rank_by": "views",
  "total": 1498,
  "games": [
    {
      "id": "1364",
      "cate": "1",
      "url": "https://www.gdgame.org/n-1/1364.html",
      "title": "使命召唤7：黑色行动|8G大小|...",
      "cover": "https://shared.cdn.queniuqe.com/...",
      "views": 6381,
      "updated": "2026-11-28",
      "categories": ["电脑游戏", "动作游戏"],
      "detail": "detail/1364.json"
    }
  ]
}
```

`data/detail/{id}.json` 额外包含：

```json
{
  "release": "2025 年 11 月 13 日",
  "specs": { "游戏名称": "...", "版本号": "...", "游戏大小": "7.84 GB" },
  "description": "...",
  "sysreq": { "minimum": ["..."], "recommended": ["..."] },
  "screenshots": ["..."],
  "video": "...",
  "steam": { "app_id": "3606480", "url": "https://store.steampowered.com/app/3606480/" },
  "listing_updated": "2026-11-28",
  "crawled_at": "..."
}
```

## 增量与断点

- **快照**：`data/meta/snapshot.json` 记录每个 id 的列表页更新时间。下次只重抓“新增”或“更新时间变了”的详情。
- **断点**：`.cache/checkpoint-<out>.json` 记录本次已完成的详情 id。中途停止（Ctrl+C、被封、超时）后重跑会跳过已完成部分。
- **原子写**：所有 JSON 先写 `.tmp` 再 rename，不会留下半截文件。
- **失败处理**：单个详情失败会记录到 `errors.json` 并继续；连续 3 个 URL 失败则整体停止（视为被限流），退出码 2。

## 部署到服务器（pm2）

> **先确认网络**：源站在海外，服务器必须能访问它：
> ```bash
> curl -sS -o /dev/null -w "%{http_code}\n" --max-time 10 https://www.gdgame.org
> ```
> 返回 `200` 才能直接跑；返回 `000`（超时）说明这台机器没有国际出口，
> 需要配代理（见下），或改用 GitHub Actions / 本地电脑。
>
> 代理用法（Node >= 24）：启动 pm2 时把 `HTTPS_PROXY` 传进去即可，
> `ecosystem.config.cjs` 会自动加上 `--use-env-proxy`：
> ```bash
> HTTPS_PROXY=http://127.0.0.1:7890 pm2 start ecosystem.config.cjs
> ```
> 小规模验证同理：
> ```bash
> HTTPS_PROXY=http://127.0.0.1:7890 pm2 start src/crawl.js \
>   --name gdgame-test --no-autorestart --node-args="--use-env-proxy" \
>   -- --pages=2 --interval=2500 --jitter=500
> ```

以 `/home/gdgamecdn` 为例（路径可改）。服务器需要 Node >= 20.18、git、pm2：

```bash
node -v
npm i -g pm2

# 拉代码
cd /home
git clone https://github.com/mr-zixiao/gdgamecdn.git
cd gdgamecdn
npm ci
mkdir -p logs

# 小规模验证：2 页约 58 条，跑完自动退出
pm2 delete gdgame-test 2>/dev/null || true
pm2 start src/crawl.js --name gdgame-test --no-autorestart -- \
  --pages=2 --interval=2500 --jitter=500
pm2 logs gdgame-test --nostream --lines 40

# 检查结果
node -e "console.log(require('./data/index.json').total)"
ls data/detail/*.json | wc -l
```

预期：`index.json` 的 `total` 约 58，`data/detail/` 下约 58 个文件。

验证通过后启动正式任务：

```bash
pm2 delete gdgame-test
pm2 start ecosystem.config.cjs      # 每周一 02:00，--pages=50 --push
pm2 save
pm2 startup                          # 按提示执行它输出的命令，保证开机自启
```

- 日志：`logs/crawl.out.log`、`logs/crawl.err.log`
- 临时改参数：`CRAWL_ARGS="--pages=2" pm2 restart gdgame-crawler`
- `--push` 需要服务器能推 GitHub（部署 SSH key），否则去掉 `--push`，改成同步到云存储
- 也可以直接用脚本：`APP_DIR=/home/gdgamecdn bash scripts/deploy.sh test`

## 定时运行

### 方案 1：自己的服务器 / 电脑（需要能访问源站）

> 国内无国际出口的服务器（访问 gdgame.org 超时）不适合这一方案。
> 先跑上面的 `curl` 自检；能返回 `200` 再用。

Windows 任务计划或 Linux cron，每周一次：

```cron
0 2 * * 1 cd /path/to/gdgamecdn && /usr/bin/node src/crawl.js --push >> crawl.log 2>&1
```

### 方案 2：GitHub Actions（服务器没国际出口时首选）

`.github/workflows/crawl.yml` 已内置，每周一 02:00（北京时间）运行。
GitHub 的 runner 有国际出口，不需要自己的服务器，也不需要代理。

注意：

- Actions 单 job 上限 6 小时，本爬虫默认配置约 2 小时，够用；
- Actions 出口 IP 可能被源站限流，如果连续失败，改回自己的服务器跑；
- 需要仓库开启 Actions 写权限（workflow 里已声明 `contents: write`）。

### 方案 3：服务器 + 代理

如果坚持用这台服务器，给它一个能出海的 HTTP 代理（本机 7890、局域网、或另一台海外机器都行），然后：

```bash
HTTPS_PROXY=http://127.0.0.1:7890 pm2 start ecosystem.config.cjs
pm2 save
```

Node 24 通过 `--use-env-proxy` 让 `fetch()` 走代理；`ecosystem.config.cjs` 已自动处理。
代理不可用时爬虫会在连续失败后停下（退出码 2），不会继续空跑。

## 小程序怎么读

爬虫只负责产出 `data/`，不负责分发。二选一：

1. **微信云开发**：把 `data/` 同步到云存储，小程序 `wx.cloud.downloadFile({ fileID: 'cloud://...' })`，不需要域名/备案。
2. **自己的备案域名 + COS/OSS**：小程序 `wx.request('https://data.你的域名.com/index.json')`。

不要用 jsDelivr / GitHub raw / Gitee raw 作为 `wx.request` 地址：微信要求域名 ICP 备案。

## 合规提醒

- 只做资料展示，默认不输出网盘链接（需要时加 `--with-download-links`）；
- 小程序里建议只跳转 Steam 商店，不提供下载；
- 源站内容版权归原作者，公开使用前请自行评估。
