#!/usr/bin/env bash
# Halaqa: the sheikhs' own WhatsApp numbers, the bridge (docs/WHATSAPP.md).
#
# A second, separate wuzapi instance («halaqa-wa»), apart from Fatura's
# «fatura-wa»: its own system user, port, admin token, data dir, and device
# name «حلقة». Same pinned wuzapi commit and the same send-only patch
# (no-inbound.patch, copied from Fatura's server/wa-own/), so nothing a sheikh
# receives is stored, downloaded or forwarded.
#
# The binary: by default it is copied from /opt/fatura-wa when that build's
# VERSION names the pinned commit (same code, already built and verified on
# this box); `--build` builds it here instead, exactly as Fatura's install.sh does.
#
# Never prints a secret. Safe to re-run: an existing /etc/halaqa-wa/env (and so
# the store key, without which every linked session is lost) is never overwritten.
#
# Run as root on the VPS, from a checkout of the Halaqa repo:
#   sudo bash server/wa/install.sh [--build] [--env /home/deploy/halaqa_src_current/server/.env]
set -euo pipefail

WUZAPI_REPO="https://github.com/asternic/wuzapi.git"
WUZAPI_TAG="v1.1.0"
WUZAPI_COMMIT="49bf3dd7d15117954781a317fe61d71dfcca2f03"
GO_VERSION="1.26.11"
GO_SHA256="9849f4e04ee35303714e34fbc3ac8ab44ea3e448a95aa182f91e3b9b79c710ec"

PORT="${HALAQA_WA_PORT:-8096}"
SVC_USER="halaqa-wa"
PREFIX="/opt/halaqa-wa"
ETC="/etc/halaqa-wa"
GO_ROOT="/opt/fatura-wa-go/go${GO_VERSION}"
APP_ENV="/home/deploy/halaqa_src_current/server/.env"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --build) BUILD=1 ;;
    --env) APP_ENV="$2"; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

say() { printf '[halaqa-wa] %s\n' "$*"; }
die() { printf '[halaqa-wa] ERROR: %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "run as root"
command -v openssl >/dev/null || die "openssl is required"
[[ -f "$HERE/no-inbound.patch" && -f "$HERE/halaqa-wa.service" ]] || die "run from the repo: server/wa/ is incomplete"

if ss -ltn "sport = :$PORT" 2>/dev/null | grep -q LISTEN; then
  systemctl is-active --quiet halaqa-wa 2>/dev/null || die "port $PORT is taken by something else; set HALAQA_WA_PORT"
fi

if ! id "$SVC_USER" >/dev/null 2>&1; then
  say "creating system user $SVC_USER"
  useradd --system --home-dir /var/lib/halaqa-wa --no-create-home --shell /usr/sbin/nologin "$SVC_USER"
fi

stage="$(mktemp -d /tmp/halaqa-wa-build.XXXXXX)"
trap 'rm -rf "$stage"' EXIT

if [[ $BUILD -eq 0 && -x /opt/fatura-wa/wuzapi ]] && grep -q "$WUZAPI_COMMIT" /opt/fatura-wa/VERSION 2>/dev/null; then
  say "reusing Fatura's verified build of $WUZAPI_TAG ($WUZAPI_COMMIT)"
  cp /opt/fatura-wa/wuzapi "$stage/wuzapi"
  cp -r /opt/fatura-wa/static "$stage/static"
else
  command -v git >/dev/null || die "git is required"
  [[ "$(uname -m)" == "x86_64" ]] || die "the pinned Go toolchain is linux-amd64"
  if [[ ! -x "$GO_ROOT/bin/go" ]]; then
    say "fetching Go $GO_VERSION"
    curl -fsSL -o "$stage/go.tgz" "https://go.dev/dl/go${GO_VERSION}.linux-amd64.tar.gz"
    echo "${GO_SHA256}  $stage/go.tgz" | sha256sum -c --quiet - || die "Go archive checksum mismatch"
    mkdir -p "$GO_ROOT"
    tar -C "$GO_ROOT" --strip-components=1 -xzf "$stage/go.tgz"
  fi
  GO="$GO_ROOT/bin/go"
  say "cloning wuzapi $WUZAPI_TAG"
  git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$WUZAPI_TAG" "$WUZAPI_REPO" "$stage/src"
  [[ "$(git -C "$stage/src" rev-parse HEAD)" == "$WUZAPI_COMMIT" ]] || die "the tag moved; refusing"
  git -C "$stage/src" apply "$HERE/no-inbound.patch" || die "the patch no longer applies"
  (
    cd "$stage/src"
    export GOPATH="$stage/gopath" GOMODCACHE="$stage/gopath/mod" GOCACHE="$stage/gocache" GOFLAGS="-mod=readonly" GOTOOLCHAIN=local CGO_ENABLED=0
    "$GO" mod download
    "$GO" mod verify
    "$GO" build -trimpath -ldflags "-s -w" -o "$stage/wuzapi" .
  )
  cp -r "$stage/src/static" "$stage/static"
fi

systemctl stop halaqa-wa 2>/dev/null || true
install -d -o root -g root -m 0755 "$PREFIX"
install -o root -g root -m 0755 "$stage/wuzapi" "$PREFIX/wuzapi"
rm -rf "$PREFIX/static"
cp -r "$stage/static" "$PREFIX/static"
rm -rf "$PREFIX/static/client"
chown -R root:root "$PREFIX/static"
install -d -o "$SVC_USER" -g "$SVC_USER" -m 0700 "$PREFIX/files"
printf '%s %s %s\n' "$WUZAPI_TAG" "$WUZAPI_COMMIT" "$(date -u +%FT%TZ)" > "$PREFIX/VERSION"

install -d -o root -g "$SVC_USER" -m 0750 "$ETC"
if [[ ! -f "$ETC/env" ]]; then
  say "writing $ETC/env (new admin token and keys; not shown)"
  umask 077
  {
    echo "WUZAPI_ADMIN_TOKEN=$(openssl rand -hex 32)"
    echo "WUZAPI_GLOBAL_ENCRYPTION_KEY=$(openssl rand -hex 16)"
    echo "WUZAPI_GLOBAL_HMAC_KEY=$(openssl rand -hex 32)"
    echo "SESSION_DEVICE_NAME=حلقة"
    echo "SESSION_PLATFORM_TYPE=DESKTOP"
    echo "FATURA_NO_INBOUND=1"
    echo "HALAQA_WA_PORT=$PORT"
    echo "TZ=Africa/Tripoli"
  } > "$ETC/env"
  umask 022
else
  say "keeping the existing $ETC/env"
  grep -q '^FATURA_NO_INBOUND=1' "$ETC/env" || die "$ETC/env lacks FATURA_NO_INBOUND=1"
fi
chown root:"$SVC_USER" "$ETC/env"
chmod 0640 "$ETC/env"

install -o root -g root -m 0644 "$HERE/halaqa-wa.service" /etc/systemd/system/halaqa-wa.service
if [[ ! -f /etc/systemd/journald@halaqa-wa.conf ]]; then
  printf '[Journal]\nStorage=persistent\nMaxRetentionSec=7day\nSystemMaxUse=50M\n' > /etc/systemd/journald@halaqa-wa.conf
fi
systemctl daemon-reload
systemctl enable --now halaqa-wa
sleep 2
systemctl is-active --quiet halaqa-wa || die "halaqa-wa did not start: journalctl --namespace=halaqa-wa -u halaqa-wa -n 50"
port_now="$(grep '^HALAQA_WA_PORT=' "$ETC/env" | cut -d= -f2)"
ss -ltn "sport = :$port_now" | grep -q "127.0.0.1:$port_now" || die "not listening on 127.0.0.1:$port_now"
tok="$(grep '^WUZAPI_ADMIN_TOKEN=' "$ETC/env" | cut -d= -f2)"
code="$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: $tok" "http://127.0.0.1:$port_now/admin/users")"
[[ "$code" == "200" ]] || die "admin API answered $code"
say "bridge up on 127.0.0.1:$port_now"

if [[ -f "$APP_ENV" ]]; then
  if grep -q '^HALAQA_WA_ADMIN_TOKEN=' "$APP_ENV"; then
    say "$APP_ENV already names the bridge; left as it is"
  else
    cp -p "$APP_ENV" "$APP_ENV.bak-$(date +%Y%m%d%H%M%S)"
    {
      echo ""
      echo "# WhatsApp from the sheikh's own number (docs/WHATSAPP.md)"
      echo "HALAQA_WA_URL=http://127.0.0.1:$port_now"
      echo "HALAQA_WA_ADMIN_TOKEN=$tok"
    } >> "$APP_ENV"
    say "added HALAQA_WA_URL and HALAQA_WA_ADMIN_TOKEN to $APP_ENV (value not shown); restart halaqa-api to use them"
  fi
else
  say "WARNING: $APP_ENV not found; add HALAQA_WA_URL and HALAQA_WA_ADMIN_TOKEN (from $ETC/env) by hand"
fi
unset tok
say "done."
