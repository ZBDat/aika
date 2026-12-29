# aikg

topic 驱动的个人知识图谱工具：给一个 topic，长出一张可浏览的骨架，然后靠阅读慢慢扩散。
完整需求见对话中的 v1.0 规格；这里只放**怎么把它跑起来**。

## 本机启动（局域网）

```bash
cp .env.example .env          # 首次：改掉里面的 ADMIN_PASSWORD
docker compose up -d --build
```

打开 `http://<本机局域网 IP>:8080`，用 `.env` 里的 `ADMIN_PASSWORD` 登录。

- vault（md 文件）挂载在 `./vault`，索引在 `./data/index.sqlite`（可删，自动重建）
- `vault/` 是独立 git 仓库，后台每 5 分钟自动提交；`docker compose run --rm app aikg rebuild` 可重建索引
- 换密码：`docker compose run --rm app aikg hash-password` → 输出粘进 `.env` 的 `ADMIN_PASSWORD_HASH`，并删掉 `ADMIN_PASSWORD`
- Linux 服务器上如果 `vault/` 属主不对（容器默认 root），在 compose 的 `app` 下加 `user: "1000:1000"`

## 开发

```bash
# 后端（仓库根目录，读 .env）
.venv\Scripts\python -m uvicorn aikg.main:create_app --factory --port 8000 --reload

# 前端（另开一个终端）
cd web && npm install && npm run dev     # http://localhost:5173，/api 代理到 8000
```

测试：`cd app && ..\.venv\Scripts\python -m pytest -q`

## 已实现

M0（除 HTTPS）：登录会话、md 读写（ETag 乐观锁、路径校验、frontmatter 保留原格式）、
SQLite 索引与重建、文件监听 + WebSocket 变更推送、vault git 自动提交、
React 最小界面（列表 / 阅读 / 编辑 / 删除）。

图视图 v0：链接目标解析（标题 / 文件名 / aliases）、`GET /api/graph`；
工作区三栏：左侧笔记列表、中间全库图、右侧笔记内容（选中笔记时出现）。
打开笔记不会重排图，只平移聚焦到对应节点；节点对之间只画一条连线，图会缓慢浮动。
列表与图默认只显示正式笔记：未来节点与未建链接只在"探索模式"下出现
（未来节点 = 虚线圆，未建链接 = 红色虚线菱形）；rejected 墓碑始终不展示。

阅读与探索：侧栏支持标题、别名、路径、主题和正文子串搜索。关闭笔记后可接着上次读。
笔记下方显示可继续、反向链接和未链接提及。访问记录保存在 SQLite，删除数据库会清除阅读历史。

点击「＋ 未来节点」手动添加候选，可先选中正文预填名称。通过探索图或可继续打开候选，
可编辑 Markdown 属性、展开为骨架或拒绝并即时撤销。正式笔记支持切换骨架、提纲、完整状态。

阅读时选中正文，点击侧栏「随手记」保存摘录、出处和位置。摘录以 Markdown 存在
`_inbox/`，整理前不进入图谱和搜索。在收件箱展开一条记录，可新建笔记、并入笔记、
记为来源或丢弃。记为来源会在 `sources/` 建立来源笔记，并通过 related 关联原笔记。
「来源对照」展示关联来源与 sources 字段指定的来源笔记，每条预览前 350 字。
「查看知识缺口」筛选孤立笔记、骨架和含未建链接的笔记。

未做：CodeMirror、自动划选提取、主题骨架生成、淡化、去重合并、TLS。
