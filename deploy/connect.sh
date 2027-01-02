#!/usr/bin/env bash
# Explicit, one-time Caddy setup. Updates never write to the proxy.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
source ./common.sh
domain=${1:-}
domain=${domain,,}
label='[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
[[ $# == 1 && ${#domain} -le 253 && $domain =~ ^($label\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$ ]] ||
    fail '用法 bash connect.sh aika.example.com'
command -v curl >/dev/null || fail '请先安装 curl。'
check_upstream || fail 'Caddy 无法访问 Aika，请先执行 bash start.sh。'

dest=/etc/caddy/Caddyfile
src=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/caddy/Caddyfile"}}{{.Source}}{{end}}{{end}}' "$caddy")
[[ -n $src && -f $src && -r $src && -w $src ]] || fail "无法读写单文件挂载 $src。请按 README 手动接入。"
exec 8< "$src"
flock -n 8 || fail '无法锁定 Caddyfile。'
docker exec "$caddy" cat "$dest" | cmp -s "$src" - || fail '宿主机与容器的 Caddyfile 不一致，请检查挂载。'

append_site() {
    local backup
    backup=$(mktemp ./Caddyfile.backup.XXXXXXXX)
    cat "$src" > "$backup"
    printf '原配置已备份到 %s/%s\n' "$PWD" "$backup"
    candidate=$(mktemp)
    trap 'rm -f -- "$candidate"' EXIT
    {
        printf '\n%s {\n\tencode zstd gzip\n\treverse_proxy aika-web:8000 {\n\t\tflush_interval -1\n' "$domain"
        if docker exec "$caddy" caddy list-modules | grep -Fx 'caddy.network_proxy.none' >/dev/null; then
            printf '\t\ttransport http {\n\t\t\tnetwork_proxy none\n\t\t}\n'
        fi
        printf '\t}\n}\n'
    } > "$candidate"
    cat "$backup" "$candidate" | docker exec -i -w /etc/caddy "$caddy" caddy validate --config - --adapter caddyfile ||
        fail '校验失败，原配置未改动。'
    cmp -s "$backup" "$src" || fail '校验期间文件已变化，请核对后重试。'
    # Preserve the inode of the bind-mounted file.
    if ! cat "$candidate" >> "$src" ||
       ! docker exec "$caddy" caddy reload --config "$dest" --adapter caddyfile; then
        cat "$backup" > "$src" || fail "恢复失败，请用 $backup 恢复原配置。"
        fail '写入或热加载失败，已恢复原文件。'
    fi
}

if grep -Fiq -- "$domain" "$src"; then
    printf '已有域名记录，跳过写入和热加载。\n'
else
    append_site
fi
printf '等待证书并验证 HTTPS …\n'
for _ in {1..24}; do
    if response=$(curl --noproxy '*' --resolve "$domain:443:127.0.0.1" --max-time 4 -fsS "https://$domain/api/health" 2>/dev/null) &&
       [[ $response =~ \"status\"[[:space:]]*:[[:space:]]*\"ok\" ]]; then
        printf '本机 HTTPS 检查通过。用客户机访问 https://%s\n' "$domain"
        exit 0
    fi
    sleep 3
done
fail "尚未确认 HTTPS 可用，已保留配置。请检查 DNS 和 docker logs --tail 40 $caddy。"
