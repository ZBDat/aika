#!/usr/bin/env bash
# Linux · bash start-aika.sh [--no-build] [aika.example.com]
set +x
set -euo pipefail
umask 077

fail() { printf '启动中止 — %s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'HELP'
用法  bash start-aika.sh [--no-build] [域名]
首次运行会询问域名和管理员密码。请先把域名指向本机，开放 TCP 80、443。
需要 Docker、Compose 2.24.4 或更新版本以及 curl。
在已有项目中使用本地源码。单独运行时下载固定版本到脚本旁的 aika/。
再次执行会复用配置，按当前源码构建并启动。不会自动升级或清空数据。
--no-build  直接使用已导入或构建好的本地应用镜像，忽略源码更新。
HELP
}
build=true
if [[ ${1:-} == --no-build ]]; then build=false; shift; fi
case ${1:-} in -h|--help) usage; exit 0;; esac
(( $# <= 1 )) || { usage; exit 2; }
for bin in docker curl awk; do
  command -v "$bin" >/dev/null || fail "找不到 $bin。请先安装。"
done
version=$(docker compose version --short) || fail '请先安装 Docker Compose 插件。'
version=${version#v}
[[ $version =~ ^([0-9]+)\.([0-9]+)\.([0-9]+) ]] || fail "无法识别 Compose 版本 $version"
(( BASH_REMATCH[1] > 2 || (BASH_REMATCH[1] == 2 &&
   (BASH_REMATCH[2] > 24 || (BASH_REMATCH[2] == 24 && BASH_REMATCH[3] >= 4))) )) ||
  fail '请将 Docker Compose 升级到 2.24.4 或更新版本。'
docker info >/dev/null || fail '请启动 Docker 并确认当前用户有权访问。'

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
tmp=$(mktemp -d)
pending=
cleanup() {
  if [[ -n $pending ]]; then rm -f -- "$pending"; fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
is_aika() { [[ -f $1/docker-compose.yml && -f $1/app/src/aikg/main.py && -f $1/app/Dockerfile ]]; }

if ! is_aika .; then
  if [[ ! -e aika && ! -L aika ]]; then
    revision=8a5a3c811c243170b10129c0f81fe66e80164ad0
    digest=7884f69869b152c1f434e1cd6318ff5e83b8be1a40804bba9d5eb61662b71751
    printf '正在下载 Aika 源码 …\n'
    curl -fsSL --retry 2 --connect-timeout 15 --max-time 120 \
      "https://codeload.github.com/ZBDat/aika/tar.gz/$revision" -o "$tmp/source.tar.gz"
    printf '%s  %s\n' "$digest" "$tmp/source.tar.gz" | sha256sum -c - >/dev/null ||
      fail '源码校验失败。可将脚本放入已有的 Aika 项目根目录再执行。'
    mkdir "$tmp/source"
    tar -xzf "$tmp/source.tar.gz" -C "$tmp/source" --strip-components=1
    is_aika "$tmp/source" || fail '源码目录不完整。'
    mv -T -- "$tmp/source" aika
  fi
  is_aika aika || fail '已有的 aika 目录不完整，请把脚本放入 Aika 项目根目录。'
  cd aika
fi
printf '项目目录  %s\n' "$PWD"

# 显式指定文件，避免继承终端中其他项目的配置或管理员凭据。
unset AIKA_DOMAIN ADMIN_PASSWORD ADMIN_PASSWORD_HASH GIT_ENABLED
base=(docker compose -f docker-compose.yml)
https=(docker compose -f docker-compose.yml -f docker-compose.override.yml)
cat >"$tmp/override.yml" <<'COMPOSE'
# Aika · 公网 HTTPS 部署。与仓库的 docker-compose.yml 放在同一目录。
# 需要 Docker Compose v2.24.4 或更新版本。先在 .env 设置 AIKA_DOMAIN、
# ADMIN_PASSWORD_HASH 及 GIT_ENABLED=false。域名不含协议和路径。
# 生成密码哈希时只用基础配置，避免以下缺少哈希的保护阻止命令执行。
# docker compose -f docker-compose.yml run --rm --build --no-deps app aikg hash-password
services:
  app:
    environment:
      COOKIE_SECURE: "true"
      ADMIN_PASSWORD: ""
      ADMIN_PASSWORD_HASH: "${ADMIN_PASSWORD_HASH:?Set ADMIN_PASSWORD_HASH in .env first}"
  caddy:
    ports: !override
      - "80:80"
      - "443:443"
    configs:
      - source: aika_https
        target: /etc/caddy/Aika.Caddyfile
    command: ["caddy", "run", "--config", "/etc/caddy/Aika.Caddyfile", "--adapter", "caddyfile"]

configs:
  aika_https:
    content: |
      ${AIKA_DOMAIN:?Set AIKA_DOMAIN in .env first} {
          encode zstd gzip
          reverse_proxy app:8000 {
              flush_interval -1
          }
      }
COMPOSE
if [[ -e docker-compose.override.yml || -L docker-compose.override.yml ]]; then
  cmp -s "$tmp/override.yml" docker-compose.override.yml ||
    fail '检测到自定义 docker-compose.override.yml，已保留。请先确认现有反代和端口配置。'
fi
[[ ! -L .env ]] || fail '检测到 .env 符号链接，已保留。请在实际项目目录中运行。'
if [[ ! -e .env ]]; then
  printf 'GIT_ENABLED=false\nLLM_ENABLED=false\n' > .env
fi
[[ -f .env ]] || fail '.env 不是普通文件。'
# 交给 Compose 解析引号和变量，绝不把 .env 当作 shell 脚本执行。
setting() {
  "${base[@]}" config --environment |
    awk -v key="$1" 'index($0,key "=")==1 {print substr($0,length(key)+2)}'
}
saved=$(setting AIKA_DOMAIN)
domain=${1:-$saved}
if [[ -z $domain ]]; then
  read -r -p '公网域名（如 aika.example.com） ' domain || fail '请在终端运行或传入域名。'
fi
domain=${domain,,}
label='[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
[[ ${#domain} -le 253 && $domain =~ ^($label\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$ ]] ||
  fail '请输入完整域名，不含 https://、端口或路径。中文域名请用 Punycode。'
[[ -z $saved || ${saved,,} == "$domain" ]] ||
  fail '已有域名与参数不同。若要切换域名，请先修改 .env 的 AIKA_DOMAIN。'

hash=$(setting ADMIN_PASSWORD_HASH)
if [[ -z $hash ]]; then
  password=$(setting ADMIN_PASSWORD)
  if [[ -z $password || $password == changeme ]]; then
    [[ -t 0 ]] || fail '首次设置密码请在交互式终端运行。'
    read -r -s -p '设置管理员密码（8 至 512 个字符） ' password
    printf '\n'
    read -r -s -p '再次输入密码 ' confirm
    printf '\n'
    [[ $password == "$confirm" ]] || fail '两次输入的密码不同。'
    unset confirm
  else
    printf '将已有管理员密码转为 Argon2 哈希，登录密码不变。\n'
  fi
  [[ $password != changeme && ${#password} -ge 8 && ${#password} -le 512 ]] ||
    fail '请设置符合长度要求的非默认密码。'
fi

if [[ $build == true ]]; then
  printf '正在构建应用镜像 …\n'
  "${base[@]}" build app
else
  image=$("${base[@]}" config --images app)
  docker image inspect "$image" >/dev/null 2>&1 ||
    fail "未找到本地应用镜像 $image。请先导入镜像，或去掉 --no-build 重新运行。"
  git_enabled=$(setting GIT_ENABLED)
  case ${git_enabled,,} in
    0|false|f|no|n|off) ;;
    *) docker run --rm --network none --pull never "$image" git --version >/dev/null 2>&1 ||
         fail '当前配置需要 Git。请去掉 --no-build 重新构建，或在 .env 明确设置 GIT_ENABLED=false。' ;;
  esac
  printf '复用本地应用镜像 %s，跳过构建。\n' "$image"
fi
if [[ -z $hash ]]; then
  # 密码仅通过标准输入传递，不进入命令参数或日志。
  hash=$(printf '%s' "$password" | "${base[@]}" run --rm --no-deps -T app \
    python -c 'import sys; from aikg.auth import hash_password; print(hash_password(sys.stdin.read()))')
  unset password
fi
[[ $hash =~ ^\$argon2(id|i|d)\$[a-zA-Z0-9=,+/$.-]+$ ]] ||
  fail '管理员哈希格式无效，请检查 .env 中的 ADMIN_PASSWORD_HASH 及其单引号。'

# 仅更新部署所需字段。临时文件与目标同目录，避免写入中断破坏已有设置。
pending=$(mktemp .env.aika.XXXXXX)
awk '!/^[[:space:]]*(export[[:space:]]+)?(AIKA_DOMAIN|ADMIN_PASSWORD|ADMIN_PASSWORD_HASH|COOKIE_SECURE)[[:space:]]*=/' .env > "$pending"
printf "AIKA_DOMAIN=%s\nADMIN_PASSWORD_HASH='%s'\nCOOKIE_SECURE=true\n" "$domain" "$hash" >> "$pending"
unset hash
if [[ ! -f docker-compose.override.yml ]]; then
  cp "$tmp/override.yml" docker-compose.override.yml
fi
"${https[@]}" --env-file "$pending" config --quiet
mv -f -- "$pending" .env
pending=

printf '正在启动 Aika 和 Caddy …\n'
if ! "${https[@]}" up -d --no-build --wait --wait-timeout 150; then
  "${https[@]}" ps -a >&2 || true
  fail '请检查 80、443 端口是否被占用。在项目目录执行 docker compose logs --tail=80 app caddy。'
fi
printf '正在等待 HTTPS 证书及健康检查 …\n'
url="https://$domain"
for ((i=0;i<30;i++)); do
  if response=$(curl --noproxy '*' --resolve "$domain:443:127.0.0.1" \
    --max-time 4 -fsS "$url/api/health" 2>"$tmp/https.log") &&
    [[ $response =~ \"status\"[[:space:]]*:[[:space:]]*\"ok\" ]]; then
    printf 'HTTPS 健康检查通过。请在客户机浏览器打开 %s\n' "$url"
    printf '笔记目录  %s/vault\n数据目录  %s/data\n' "$PWD" "$PWD"
    exit 0
  fi
  sleep 3
done
cat "$tmp/https.log" >&2
printf '容器已启动，尚未确认 HTTPS 可用。检查域名 A/AAAA 记录、TCP 80/443 和 docker compose logs --tail=80 caddy。\n' >&2
exit 1
