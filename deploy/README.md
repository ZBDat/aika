# 复用已有 Caddy

适用于 Linux x86_64、Bash、Docker Compose 2.24.4+、flock 和 curl。只需要此目录中的文件。服务器无需 Git、Node.js 或 Python。应用容器加入现有 Caddy 的 Docker 网络，不发布宿主机端口。网络上的其他容器也可访问 Aika 的登录页。

## 发布规则

| GitHub 事件 | GitHub Actions 行为 |
| --- | --- |
| 向 main 提交 PR | 构建生产镜像，测试 API、浏览器和部署流程。无发布权限。 |
| 推送或合并到 main | 验证通过后发布 `ghcr.io/zbdat/aika:main` 和 `sha-<完整提交号>`。 |
| 推送正式标签，如 `v0.1.0` | 验证通过后发布同名版本、提交号和 `latest`。 |

仅对准备上线的版本创建新的 `vX.Y.Z` 标签。最后一次成功发布正式标签的任务会更新 `latest`。服务器由管理员主动更新。应用使用精简镜像，笔记 Git 自动提交和模型调用默认关闭。

仓库需允许 GitHub Actions 写入 Packages。工作流使用内置的 GITHUB_TOKEN，只有推送事件的发布任务有 `packages: write`。首次发布后在 GitHub Packages 检查镜像可见性。若为私有包，请在服务器用具有包读取权限的账户执行 `docker login ghcr.io -u <用户名>`，在密码提示时输入有 `read:packages` 的 classic PAT。不要把令牌写入部署文件。

## 首次安装

1. 确认 DNS 指向服务器。已有 Caddy 负责 80、443 和 TLS。默认容器名为 `myrss-caddy`。其他名称请在每次操作前执行 `export CADDY_CONTAINER=你的容器名`。容器需有 wget 和自定义 Docker 网络，官方 `caddy:2-alpine` 包含 wget。
2. 将本目录复制到独立的服务器目录，或在下方命令中将 `main` 换成已发布的版本标签，下载对应的部署文件。

```bash
mkdir -p ~/aika-myrss
cd ~/aika-myrss
curl -fsSL https://codeload.github.com/ZBDat/aika/tar.gz/main -o aika-source.tar.gz
tar -xzf aika-source.tar.gz --strip-components=2 --wildcards '*/deploy/*'
bash start.sh main
```

首个正式标签发布后，首次安装可执行 `bash start.sh`，默认拉取 `latest`。首次运行会设置管理员密码。若 Caddy 有多个网络，选择用于反代的网络。脚本将密码哈希和网络名保存在本目录的 `.env`，笔记与数据分别挂载至 `vault/` 和 `data/`。

3. 将示例域名换为自己的完整域名。此步骤仅在第一次增加站点时需要。

```bash
bash connect.sh aika.example.com
```

脚本检查 Caddy 是否可以访问 Aika，定位挂载在 `/etc/caddy/Caddyfile` 的宿主机文件，备份至本目录的 `Caddyfile.backup.*`，校验后追加站点并热加载。请先确认同一文件内没有其他待发布的修改。发现已有域名记录时跳过写入。热加载失败会尝试恢复原文件，证书超时则保留配置。脚本通过回环地址验证 HTTPS，最后还需在客户机打开 `https://aika.example.com/api/health` 确认公网访问。

如果使用目录挂载或自己维护 Caddy 配置，可以手动添加站点并验证、重载现有服务。

```caddyfile
aika.example.com {
    encode zstd gzip
    reverse_proxy aika-web:8000 {
        flush_interval -1
    }
}
```

若 Caddy 使用出站 HTTP 代理，请将 `aika-web` 加入其 NO_PROXY。自动接入脚本会在 Caddy 支持时为站点设置 `network_proxy none`。

## 从 MyRSS 免构建包迁移

在原来的 `aika-myrss` 目录操作。保留 `.env`、`vault/`、`data/` 和原镜像，先备份原脚本及 Compose 文件，再用上面的下载解压命令更新部署文件。保留原项目名 `aika-myrss` 和服务名 `aika-web`。不要在另一个目录启动同名项目。

```bash
bash start.sh
bash update.sh main
```

首条命令记录现有镜像，第二条升级至 main。若已有域名配置，无需再运行 connect.sh。原离线镜像可作为第一次回滚的目标。旧包未曾启动且没有配置时，按首次安装操作。

## 日常操作

| 命令 | 作用 |
| --- | --- |
| `bash start.sh` | 启动已记录的本地版本 |
| `bash update.sh` | 拉取最新正式版 |
| `bash update.sh v0.1.0` | 切换到指定版本，也可指定 main 或 sha-完整提交号 |
| `bash rollback.sh` | 离线切回上次成功版本，再次执行可切回 |
| `docker compose ps -a` | 查看运行状态 |
| `docker compose logs --tail 60 aika-web` | 查看启动日志 |

如使用受信任的镜像仓库，可在运行命令前设置 `export AIKA_REPOSITORY=registry.example.com/zbdat/aika`。仅拉取指定仓库，不会自动转向其他来源。

更新时先拉取并按镜像 ID 添加本地标签。拉取失败保留运行中的容器。切换时有短暂中断。Docker 健康检查与 Caddy 到应用的连接都通过后才原子更新 `.env` 中的 AIKA_CURRENT 和 AIKA_PREVIOUS。相同镜像不消耗回滚记录。切换失败会尝试恢复原镜像并返回非零状态。中途断电后使用 `bash start.sh` 恢复已记录的版本。更新和回滚均不改动 Caddyfile。

**回滚只切换应用镜像。** 保留本机的两个镜像和 `.env`，不要用 `docker image prune -a` 清掉回滚镜像。涉及数据格式变化时先按发布说明备份笔记和数据库，镜像回退不会撤销数据变更。更新脚本只管理应用，若发布说明要求升级脚本或 Compose 文件，请在原目录同步相应版本的 deploy 文件。不要分享 .env、站点备份或完整的 Compose 配置输出。
