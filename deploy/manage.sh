#!/usr/bin/env bash
set +x
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
source ./common.sh

action=${1:-}
version=${2:-latest}
repo=${AIKA_REPOSITORY:-ghcr.io/zbdat/aika}
case "$action" in
    start|update) (( $# <= 2 )) || fail "用法 bash $action.sh [vX.Y.Z|latest|main|sha-…]" ;;
    rollback) (( $# == 1 )) || fail '用法 bash rollback.sh' ;;
    *) fail '请使用 start.sh、update.sh 或 rollback.sh。' ;;
esac
[[ $version =~ ^(latest|main|v[0-9]+\.[0-9]+\.[0-9]+|sha-[0-9a-f]{40})$ ]] || fail '版本标签无效。'

# Registry tags can move. Keep a local tag for each exact image, including the
# image of a running container from the earlier offline package.
pin() {
    local id ref
    id=$(docker image inspect -f '{{.Id}}' "$1") || return 1
    ref="aika-managed:${id#sha256:}"
    docker tag "$id" "$ref" || return 1
    printf '%s\n' "$ref"
}

verify_pin() {
    [[ $1 =~ ^aika-managed:[0-9a-f]{64}$ ]] &&
        [[ $(docker image inspect -f '{{.Id}}' "$1") == "sha256:${1#*:}" ]]
}

initialize() {
    local password confirm hash
    read -r -s -p '设置管理员密码（8 至 512 个字符） ' password
    printf '\n'
    read -r -s -p '再次输入密码 ' confirm
    printf '\n'
    [[ $password == "$confirm" ]] || fail '两次输入不一致。'
    [[ ${#password} -ge 8 && ${#password} -le 512 && $password != changeme ]] || fail '请设置符合要求的非默认密码。'
    hash=$(printf '%s' "$password" | docker run --pull never --rm -i --network none "$candidate" \
        python -c 'import sys; from aikg.auth import hash_password; print(hash_password(sys.stdin.read()))')
    [[ $hash == \$argon2id\$* ]] || fail '生成密码哈希失败。'
    (set -o noclobber; printf "AIKA_CADDY_NET=%s\nAIKA_ADMIN_HASH='%s'\n" "$net" "$hash" > .env)
}

activate() {
    AIKA_CURRENT="$1" "${dc[@]}" up -d --no-build --pull never --wait --wait-timeout 120 aika-web || return 1
    check_upstream
}

# Start from the same directory as the original installation. Avoid accidentally
# replacing a different Compose project with the same name and empty mounts.
current=
previous=
net=
if [[ -f .env ]]; then
    net=$(setting AIKA_CADDY_NET)
    [[ -n $net ]] || fail '已有配置不属于共享 Caddy 的部署，已保留。'
    current=$(setting AIKA_CURRENT)
    previous=$(setting AIKA_PREVIOUS)
elif [[ $action != start ]]; then
    fail '请先在部署目录执行 bash start.sh。'
fi
networks=$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$caddy")
mapfile -t candidates < <(printf '%s\n' "$networks" | grep -Ev '^(bridge|host|none|)$')
(( ${#candidates[@]} )) || fail 'Caddy 需要自定义 Docker 网络。'
if [[ -z $net ]]; then
    if (( ${#candidates[@]} == 1 )); then
        net=${candidates[0]}
    else
        printf '请选择 Caddy 的反向代理网络。\n'
        select net in "${candidates[@]}"; do [[ -n "$net" ]] && break; done
    fi
fi
if [[ ! ${net:-} =~ ^[[:alnum:]][[:alnum:]_.-]*$ ]] || ! grep -Fxq -- "$net" <<< "$networks"; then
    fail '请核对 .env 中的 AIKA_CADDY_NET。'
fi

container=$(AIKA_ADMIN_HASH=placeholder AIKA_CADDY_NET="$net" "${dc[@]}" ps -aq aika-web)
if [[ -n $container ]]; then
    for dir in vault data; do
        mount=$(docker inspect -f "{{range .Mounts}}{{if eq .Destination \"/$dir\"}}{{.Source}}{{end}}{{end}}" "$container")
        [[ $mount == "$(pwd -P)/$dir" ]] || fail "发现另一处部署 $mount，请到原目录运行。"
    done
    [[ -f .env ]] || fail '现有部署缺少 .env，请先恢复原配置。'
    live=$(pin "$(docker inspect -f '{{.Image}}' "$container")")
    if [[ -n $current && $current != "$live" && $action != start ]]; then
        fail '容器镜像与上次成功记录不一致。请先用 bash start.sh 恢复已确认版本。'
    fi
    current=${current:-$live}
elif [[ -z $current && -f .env ]] && docker image inspect aika-local:3c15f05-amd64 >/dev/null 2>&1; then
    current=$(pin aika-local:3c15f05-amd64)
fi
if [[ -n $current ]]; then
    verify_pin "$current" || fail '本地当前镜像缺失或已变更，请恢复镜像后重试。'
fi

if [[ $action == rollback ]]; then
    [[ -n $previous ]] || fail '还没有可回滚的版本。'
    verify_pin "$previous" || fail '回滚镜像缺失或被替换，未切换服务。'
    candidate=$previous
elif [[ $action == start && -n $current ]]; then
    (( $# == 1 )) || fail '已有安装，请用 bash update.sh 指定版本。'
    candidate=$current
else
    printf '拉取 %s:%s …\n' "$repo" "$version"
    docker pull "$repo:$version"
    candidate=$(pin "$repo:$version")
fi
[[ -f .env ]] || initialize
mkdir -p vault data

# Only commit the new pair once both Docker and the existing proxy see a
# healthy service. An interrupted or failed switch leaves the old pair intact.
pending=$(mktemp .env.tmp.XXXXXXXX)
cleanup() {
    local code=$?
    trap - EXIT INT TERM
    if [[ -e $pending ]]; then
        rm -f -- "$pending"
        if [[ -n $current && $current != "$candidate" ]]; then
            printf '切换失败，恢复 %s …\n' "$current" >&2
            if activate "$current"; then
                printf '已恢复原版本。\n' >&2
            else
                printf '恢复失败，请检查 docker compose logs --tail 50 aika-web 并重试 bash start.sh。\n' >&2
            fi
        fi
    fi
    exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if [[ $current != "$candidate" ]]; then previous=$current; fi
awk '!/^(AIKA_CURRENT|AIKA_PREVIOUS)=/' .env > "$pending"
printf 'AIKA_CURRENT=%s\nAIKA_PREVIOUS=%s\n' "$candidate" "$previous" >> "$pending"
activate "$candidate" || fail '应用或 Caddy 上游检查失败。'
mv -f -- "$pending" .env
printf '健康检查通过。当前镜像 %s\n' "$candidate"
