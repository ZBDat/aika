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

## 主题与阅读

侧栏「创建主题骨架」支持手动输入大纲，每行一个节点，每深入一层缩进两个空格。主题本身为第 0 层，不在大纲里重复输入。例如主题为「光学」时：

```text
反射
  镜面反射
折射
  折射率
```

默认深度 2，每个父节点最多 5 个分支。MAX_GENERATION_NODES 限制新增文件总数，包含主题文件。已有笔记可以通过标题、文件名或别名作为叶子引用。新建概念可以在同层共享，跨层重复会提示调整。

打开笔记后可切换全库、一跳、两跳。侧栏「阅读轨迹」显示最近 40 次打开记录。最近 7 天打开至少 3 次的节点加粗，超过 FADE_AFTER_DAYS 天未再打开的节点淡化。图谱重新加载时更新。

「关系与合并」可编辑当前笔记的关系字段。移除关系不会删除正文链接。匹配的标题、别名或文件名会列为合并候选。预览后确认将目标正文、别名、主题、关系并入当前笔记。原稿保存在 vault/.trash/ 下，目标的其他自定义属性只在原稿中保留。撤销按钮在当前笔记界面有效，合并后文件发生变化将阻止撤销。

## DeepSeek（可选）

默认关闭。需要使用时在服务器 .env 设置 LLM_ENABLED=true、DEEPSEEK_API_KEY 和 DEEPSEEK_MODEL 后重启。模型名称按实际可用型号填写。请求由后端发往 https://api.deepseek.com/chat/completions。

- 「用 DeepSeek 拟大纲」发送主题、范围和生成参数，返回可修改的大纲。点击「按大纲创建」才会写入笔记。
- 选中正文后点击「DeepSeek 提取选区」会发送笔记标题和选中文本，自动保存最多 5 个未来节点。已存在的名称、别名和拒绝记录会跳过。「拒绝本批」保留拒绝记录。
- 普通划选、手动创建、阅读与合并无需模型。
