# Aika · 个人知识星图

围绕问题建立一组 Markdown 笔记，沿着概念间的联系继续读。图谱、检索、寻径和编辑都能离线使用。产品规格见 [SPEC.md](SPEC.md)。

## 第一次进入

- 空库可以直接新建笔记，也可以点「试读示例」。确认后会写入 9 篇关于彩虹的短文和 2 条未来线索。示例只在空库可用。
- 点左上角 Aika 打开目录，在「＋」中可输入主题大纲，先预览，再取消不想展开的分支。手动创建无需配置模型。
- 点一个圆点，再选「阅读」打开笔记，或选「探索」查看一跳、两跳关系。点空白取消选中，点「全图」回到原视野。鼠标停在节点上可看摘录，停在连线上可看关系。右下角可暂停动效、缩放或让整张图回到画面中。
- 点击「漫游」优先打开有正文的未读笔记。「可继续」显示直接关联和理由。「寻径」可选终点，查看一条沿已有连线得到的最短路径。也可以让系统在两到四跳内找一个意外的联系，优先选择未读、跨主题的笔记。沿途的标签表示关系及方向，随时可以退出。
- 关闭右侧笔记后，「接着上次读」可恢复最近一次阅读，旁边的箭头可展开近期笔记的未读分支。收藏、阅读位置、日夜主题和动效偏好保存在当前浏览器。正文发生修改后会忽略旧的滚动位置。
- 长文有至少两个小节时，工具栏显示文章目录。手机和桌面均可开启专注阅读。按 Ctrl/⌘ K 搜索，Ctrl/⌘ S 保存。编辑时输入 `[[` 可搜索并补全笔记链接，也支持 `[[目标|显示文字]]`。

## Linux 服务器已有 Caddy

使用 [deploy/ 部署指南](deploy/README.md)。GitHub Actions 测试并发布 Linux amd64 镜像。服务器仅运行 Aika，复用现有 Caddy 网络和证书，不占用新的宿主机端口。之前使用 MyRSS 免构建包的用户请在原目录升级。

安装后在部署目录运行 `bash update.sh` 获取最新正式版，或运行 `bash rollback.sh` 切回上次成功版本。首个正式标签发布前可以显式指定 `main`。合并 PR 不会触发服务器更新。

## Linux 独立部署（由 Aika 启动 Caddy）

先将域名的 A 记录指向服务器。如有 AAAA 记录，也要确保 IPv6 地址可达。在安全组和防火墙中放行 TCP 80、443，确认两端口可供 Caddy 使用。服务器需要 Bash、Docker、Docker Compose 2.24.4 或更新版本和 curl。

在仓库根目录执行以下命令，把示例域名换成自己的域名。

```bash
bash start-aika.sh aika.example.com
```

使用精简构建时，请在完整项目目录运行 [start-aika.sh](start-aika.sh)。单独下载脚本且本地没有项目时，脚本会下载并校验固定版本 `8a5a3c8` 到脚本旁的 `aika/`。该版本仍使用旧构建方式。宿主机无需安装 Git。

- 首次运行按提示设置管理员密码。脚本将 Argon2 哈希写入 `.env`，生成 `docker-compose.override.yml`，使用 Caddy 自动申请证书。已有非默认明文密码会转为哈希。检测到不同的自定义覆盖文件时会停止并保留原文件。
- 新建配置默认关闭笔记 Git 自动提交和模型调用。已有配置沿用原设置。笔记和应用数据分别保存在项目目录下的 `vault/` 和 `data/`。
- 本机 HTTPS 健康检查通过后，在客户机浏览器打开 `https://aika.example.com`。如无法访问，在项目目录执行 `docker compose ps` 和 `docker compose logs --tail=80 app caddy`，并核对域名解析和公网端口。

### 加快部署

- **已构建或导入应用镜像**　执行 `bash start-aika.sh --no-build`。首次启动可在末尾加上域名。脚本复用本地应用镜像，仍会检查 HTTPS。首次运行可能需要下载 Caddy。
- **更新了源码或切换 Git 开关**　执行 `bash start-aika.sh`。局域网部署执行 `docker compose up -d --build`。保留 Docker 的 BuildKit 缓存，单独改动后端代码时可以复用 Python 依赖和前端构建结果。
- **笔记版本历史**　新安装默认使用 `GIT_ENABLED=false`，镜像省去 Git 及其系统依赖。需要每 5 分钟自动提交时将 `.env` 改为 `GIT_ENABLED=true` 并重新构建。为兼容旧安装，Compose 在缺少该项时仍启用 Git。关闭自动提交会保留已有笔记与 Git 历史。

跨机器构建时，先在相同架构的机器上用同一份源码及相同的 `GIT_ENABLED` 构建。两端都使用默认的 `aika` 项目名时，可以用 `docker image save -o aika-app.tar aika-app:latest` 导出，再在服务器执行 `docker image load -i aika-app.tar`。自定义项目名时，可用 `docker compose -f docker-compose.yml config --images app` 确认所需标签。

## 本机启动（局域网）

```bash
cp .env.example .env          # 首次：改掉里面的 ADMIN_PASSWORD
docker compose up -d --build
```

打开 `http://<本机局域网 IP>:8080`，用 `.env` 里的 `ADMIN_PASSWORD` 登录。

- vault（md 文件）挂载在 `./vault`，索引在 `./data/index.sqlite`（可删，自动重建）
- 用 `docker compose run --rm app aikg rebuild` 重建索引。笔记 Git 历史可按上文启用。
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

可选的浏览器回归测试使用临时空库和本地端口。安装 Playwright 后可执行以下命令。已有 Chromium 可设置 `CHROMIUM_PATH` 指向可执行文件并跳过浏览器安装。

```bash
npm ci --prefix web
npm run build --prefix web
python -m pip install playwright
python -m playwright install chromium
python -m pytest -q app/tests/test_reader_browser.py
```

## 阅读和维护

图谱接口 `GET /api/graph` 支持按标题、文件名和别名解析链接。
默认显示星图。目录按需展开，笔记在右侧阅读窗中打开，手机上显示在星图下方。
打开笔记会聚焦到对应节点，保留节点之间的相对位置。只有主动拖动才会改动已布局的节点坐标。全库概览最多显示 300 个节点，仍可通过搜索打开未显示的笔记。
图谱默认只显示正式笔记。打开右上角「线索」后会显示未来节点和待创建的链接。已拒绝的记录始终隐藏。

阅读与探索：侧栏支持标题、别名、路径、主题和正文子串搜索。关闭笔记后可接着上次读。
笔记下方显示可继续、反向链接和未链接提及。访问记录保存在 SQLite，删除数据库会清除阅读历史。

通过笔记的「更多操作」添加未来节点，也可选中正文点「留作线索」。通过探索图或可继续打开候选，
可编辑 Markdown 属性、展开为骨架或拒绝并即时撤销。正式笔记支持切换骨架、提纲、完整状态。

阅读时选中正文，点击「摘录」或侧栏「随手记」保存摘录、出处和位置。摘录以 Markdown 存在
`_inbox/`，整理前不进入图谱和搜索。在收件箱展开一条记录，可新建笔记、并入笔记、
记为来源或丢弃。记为来源会在 `sources/` 建立来源笔记，并通过 related 关联原笔记。
「来源对照」展示关联来源与 sources 字段指定的来源笔记，每条预览前 350 字。
「偏好与工具」中的「知识缺口」筛选孤立笔记、骨架和含未建链接的笔记。

## 主题与阅读

侧栏「创建主题骨架」支持手动输入大纲，每行一个节点，每深入一层缩进两个空格。主题本身为第 0 层，不在大纲里重复输入。例如主题为「光学」时：

```text
反射
  镜面反射
折射
  折射率
```

默认深度 2，每个父节点最多 5 个分支。MAX_GENERATION_NODES 限制新增文件总数，包含主题文件。已有笔记可以通过标题、文件名或别名作为叶子引用。新建概念可以在同层共享，跨层重复会提示调整。

打开笔记后可切换全库、一跳、两跳。侧栏「阅读轨迹」显示最近 40 次打开记录。超过 FADE_AFTER_DAYS 天未再打开的节点淡化。图谱重新加载时更新。

- 节点大小随关联数变化。完整笔记和结晶用金色标出。来源、多主题节点和未来节点空心，待创建的链接用虚线圆圈。
- 一次最多两颗明星有呼吸光晕。优先展示收藏，再参考最近七天内至少三次访问、笔记状态、主题和关联数。悬停或选中后，焦点光晕保持常亮。
- 打开笔记时星空和光晕暂停。系统设置减少动态效果时也使用静态画面。

「关系与合并」可编辑当前笔记的关系字段。移除关系不会删除正文链接。匹配的标题、别名或文件名会列为合并候选。预览后确认将目标正文、别名、主题、关系并入当前笔记。原稿保存在 vault/.trash/ 下，目标的其他自定义属性只在原稿中保留。撤销按钮在当前笔记界面有效，合并后文件发生变化将阻止撤销。

## DeepSeek（可选）

默认关闭。需要使用时在服务器 .env 设置 LLM_ENABLED=true、DEEPSEEK_API_KEY 和 DEEPSEEK_MODEL 后重启。模型名称按实际可用型号填写。请求由后端发往 https://api.deepseek.com/chat/completions。

- 「用 DeepSeek 拟大纲」发送主题、范围和生成参数，返回可修改的大纲。点击「按大纲创建」才会写入笔记。
- 选中正文后点击「DeepSeek 提取选区」会发送笔记标题和选中文本，自动保存最多 5 个未来节点。已存在的名称、别名和拒绝记录会跳过。「拒绝本批」保留拒绝记录。
- 普通划选、手动创建、阅读与合并无需模型。
