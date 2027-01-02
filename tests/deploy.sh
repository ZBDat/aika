#!/usr/bin/env bash
# Run against a local image on a Linux Docker host. All fixture names are unique.
set -euo pipefail
image=${1:?pass the built image}
id="aika-test-$$"
tmp=$(mktemp -d)
mkdir "$tmp/server"
cp "$(dirname -- "$0")"/../deploy/{*.sh,compose.yaml} "$tmp/server/"
cd "$tmp/server"
sed -i "s/^name: .*/name: $id/" compose.yaml
export CADDY_CONTAINER="$id-caddy"
cleanup() {
    docker compose down --timeout 5 || true
    docker rm -fv "$CADDY_CONTAINER" "$id-registry" >/dev/null 2>&1 || true
    docker network rm "$id" >/dev/null 2>&1 || true
    rm -rf -- "$tmp"
}
trap cleanup EXIT
docker network create --internal "$id"
docker run -d --name "$CADDY_CONTAINER" --network "$id" caddy:2-alpine
docker run -d --name "$id-registry" -p 127.0.0.1::5000 registry:2
AIKA_REPOSITORY="$(docker port "$id-registry" 5000)/aika"
export AIKA_REPOSITORY

# A second working release and one that fails Docker's health check.
docker tag "$image" "$AIKA_REPOSITORY:v1.0.0"
printf 'FROM %s\nLABEL test.version=2\n' "$image" |
    docker build --builder default -t "$AIKA_REPOSITORY:latest" -
printf 'FROM %s\nHEALTHCHECK --interval=1s --retries=2 CMD exit 1\n' "$image" |
    docker build --builder default -t "$AIKA_REPOSITORY:main" -
for tag in v1.0.0 latest main; do docker push "$AIKA_REPOSITORY:$tag"; done

expect_running() {
    local cid
    cid=$(docker compose ps -q aika-web)
    test "$(docker inspect -f '{{.Image}}' "$cid")" = "$(docker image inspect -f '{{.Id}}' "$1")"
    test "$(docker inspect -f '{{.State.Health.Status}}' "$cid")" = healthy
    test -z "$(docker port "$cid")"
    docker exec "$CADDY_CONTAINER" wget -Y off -qO- http://aika-web:8000/api/health | grep '"status":"ok"'
}

printf 'test-password\ntest-password\n' | bash start.sh v1.0.0
expect_running "$image"
if grep -Fq test-password .env; then exit 1; fi
printf 'preserve me\n' > vault/test.md
docker compose exec -T aika-web sha256sum /data/session_secret > "$tmp/secret"
if bash rollback.sh; then exit 1; fi
bash update.sh
expect_running "$AIKA_REPOSITORY:latest"
cp .env "$tmp/good"
bash update.sh
cmp .env "$tmp/good"
if bash update.sh main; then exit 1; fi
expect_running "$AIKA_REPOSITORY:latest"
cmp .env "$tmp/good"
if bash update.sh v9.9.9; then exit 1; fi
cmp .env "$tmp/good"
docker stop "$id-registry"
bash rollback.sh
expect_running "$image"
bash start.sh </dev/null
expect_running "$image"
grep -Fx 'preserve me' vault/test.md
docker compose exec -T aika-web sha256sum /data/session_secret | cmp - "$tmp/secret"
