#!/usr/bin/env bash
# Shared by manage.sh and connect.sh, in the deployment directory.
fail() { printf 'Aika — %s\n' "$*" >&2; exit 1; }

umask 077
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_ENV_FILES AIKA_CADDY_NET AIKA_ADMIN_HASH AIKA_CURRENT AIKA_PREVIOUS
dc=(docker compose -f compose.yaml)
exec 9>.deploy.lock
flock -n 9 || fail '已有部署命令正在运行。'
[[ ! -L .env ]] || fail '检测到 .env 符号链接，已保留。'

# Only read generated non-secret fields. Never execute the server's .env.
setting() {
    if [[ -f .env ]]; then
        "${dc[@]}" config --environment |
            awk -v key="$1" 'index($0,key "=")==1 {print substr($0,length(key)+2)}'
    fi
}

caddy=${CADDY_CONTAINER:-myrss-caddy}
[[ $(docker inspect -f '{{.State.Running}}' "$caddy") == true ]] ||
    fail "未找到运行中的 $caddy。可设置 CADDY_CONTAINER。"

check_upstream() {
    local response
    response=$(docker exec "$caddy" wget -Y off -T 5 -qO- http://aika-web:8000/api/health) || return 1
    [[ $response =~ \"status\"[[:space:]]*:[[:space:]]*\"ok\" ]]
}
