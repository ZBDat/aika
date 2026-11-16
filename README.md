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

## M0 已实现

登录会话、md 读写（ETag 乐观锁、路径校验、frontmatter 保留原格式）、SQLite 索引与重建、
文件监听 + WebSocket 变更推送、vault git 自动提交、React 最小界面（列表 / 阅读 / 编辑 / 删除）。

未做（后续里程碑）：CodeMirror、未来节点、图视图、引导、淡化、FTS 搜索界面、骨架生成、TLS。
