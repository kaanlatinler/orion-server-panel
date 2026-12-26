# shellcheck shell=bash
# Orion Server Panel — install.sh ve update.sh için ortak fonksiyonlar.
# Bu dosya doğrudan çalıştırılmaz; scriptler tarafından "source" edilir.

ORION_ROOT=${ORION_ROOT:-/opt/orion}
ORION_RELEASES="$ORION_ROOT/releases"
ORION_CURRENT="$ORION_ROOT/current"
ORION_TOOLCHAIN="$ORION_ROOT/toolchain"
ORION_ETC=/etc/orion
ORION_LIB=/var/lib/orion
ORION_LOG_DIR=/var/log/orion
ORION_BACKUP_DIR=/var/backups/orion
ORION_CACHE=/var/cache/orion
ORION_USER=orion
API_ENV="$ORION_ETC/api.env"
AGENT_JSON="$ORION_ETC/agent.json"
AGENT_TOKEN="$ORION_ETC/agent.token"
INSTALL_ENV="$ORION_ETC/install.env"
NGINX_PANEL_CONF=/etc/nginx/sites-available/orion-panel.conf
NGINX_PANEL_LINK=/etc/nginx/sites-enabled/orion-panel.conf
ORION_MARKER="# Orion Server Panel"
NODE_MIN_MAJOR=20
NODE_MIN_MINOR=11
NODE_INSTALL_MAJOR=22
GO_MIN="1.24"
KEEP_RELEASES=3

# ───────────────────────────── çıktı ─────────────────────────────
if [[ -t 1 ]]; then
  C_RESET=$'\e[0m'; C_BOLD=$'\e[1m'; C_DIM=$'\e[2m'; C_RED=$'\e[31m'; C_GREEN=$'\e[32m'; C_YELLOW=$'\e[33m'; C_BLUE=$'\e[34m'
else
  C_RESET=''; C_BOLD=''; C_DIM=''; C_RED=''; C_GREEN=''; C_YELLOW=''; C_BLUE=''
fi
CURRENT_STEP=''
step() { CURRENT_STEP="$*"; printf '\n%s==>%s %s%s%s\n' "$C_BLUE" "$C_RESET" "$C_BOLD" "$*" "$C_RESET"; }
info() { printf '    %s\n' "$*"; }
ok() { printf '    %s✓%s %s\n' "$C_GREEN" "$C_RESET" "$*"; }
warn() { printf '    %s!%s %s\n' "$C_YELLOW" "$C_RESET" "$*" >&2; }
die() { printf '\n%sHATA:%s %s\n' "$C_RED" "$C_RESET" "$*" >&2; exit 1; }

# Komutu çalıştırır; başarısızsa çıktısını gösterip durur.
run_quiet() {
  local out
  if ! out=$("$@" 2>&1); then
    printf '%s\n' "$out" | tail -n 40 >&2
    die "Komut başarısız: $*"
  fi
}

require_root() { [[ $EUID -eq 0 ]] || die "Bu script root olarak çalıştırılmalı: sudo bash $0"; }

acquire_lock() {
  exec 9>/run/orion-install.lock
  flock -n 9 || die "Başka bir kurulum/güncelleme işlemi çalışıyor."
}

start_log() {
  mkdir -p "$ORION_LOG_DIR"
  chmod 0750 "$ORION_LOG_DIR"
  LOG_FILE="$ORION_LOG_DIR/$1-$(date +%Y%m%d-%H%M%S).log"
  exec > >(tee -a "$LOG_FILE") 2>&1
  info "Günlük: $LOG_FILE"
}

# ───────────────────────────── sistem ─────────────────────────────
check_os() {
  [[ -r /etc/os-release ]] || die "/etc/os-release bulunamadı."
  # shellcheck disable=SC1091
  . /etc/os-release
  [[ "${ID:-}" == "ubuntu" ]] || die "Yalnızca Ubuntu 22.04 ve 24.04 desteklenir (bulunan: ${PRETTY_NAME:-bilinmiyor})."
  case "${VERSION_ID:-}" in
    22.04 | 24.04) ok "$PRETTY_NAME" ;;
    *) die "Yalnızca Ubuntu 22.04 ve 24.04 desteklenir (bulunan: $PRETTY_NAME)." ;;
  esac
  case "$(uname -m)" in
    x86_64) ARCH_NODE=x64; ARCH_GO=amd64 ;;
    aarch64) ARCH_NODE=arm64; ARCH_GO=arm64 ;;
    *) die "Desteklenmeyen işlemci mimarisi: $(uname -m)" ;;
  esac
  local mem_mb disk_mb
  mem_mb=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
  disk_mb=$(df -Pm /opt 2>/dev/null | awk 'NR==2{print $4}')
  (( mem_mb >= 900 )) || warn "Bellek ${mem_mb} MB. Derleme için en az 1 GB önerilir (swap ekleyin)."
  (( ${disk_mb:-0} >= 3000 )) || die "/opt üzerinde en az 3 GB boş alan gerekli (boş: ${disk_mb:-?} MB)."
}

version_ge() { # $1 >= $2 ?
  [[ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" == "$2" ]]
}

# Sunucuda kurulu MySQL uyumlu veritabanı: mariadb | mysql | (yok)
detect_db_server() {
  if command -v mariadbd >/dev/null 2>&1; then echo mariadb
  elif command -v mysqld >/dev/null 2>&1; then echo mysql
  fi
}

# TCP portunu dinleyen süreç(ler)in adı; port boşsa hiçbir şey yazmaz.
port_owner() { ss -Hltnp "sport = :$1" 2>/dev/null | grep -oE '\(\("[^"]+' | cut -c4- | sort -u | tr '\n' ' ' | sed 's/ $//' || true; }
port_busy() { [[ -n "$(ss -Hltn "sport = :$1" 2>/dev/null)" ]]; }

# Paket kurmadan önce: 80/443 Nginx dışında bir sunucudaysa (Apache, Caddy…) mevcut siteler
# bozulmasın diye hiçbir şey değiştirmeden durur.
check_web_server() {
  local p owner
  for p in 80 443; do
    owner=$(port_owner "$p")
    [[ -z "$owner" || "$owner" == nginx ]] && continue
    die "Port $p şu an \"$owner\" tarafından kullanılıyor. Orion, Nginx ile çalışır; mevcut sitelerinizi bozmamak için hiçbir değişiklik yapılmadı. Önce siteleri Nginx'e taşıyın ya da o servisi kapatın."
  done
}

# Yalnızca eksik paketler kurulur. Kurulu veritabanı sunucusu, PHP, Certbot veya Composer
# (depo dışından gelse bile) değiştirilmez; yanına ikinci bir sürüm eklenmez.
install_packages() {
  local pkgs=(nginx ufw curl ca-certificates tar gzip unzip xz-utils git openssl python3 python3-venv rsync)
  DB_SERVICE=$(detect_db_server)
  if [[ -z "$DB_SERVICE" ]]; then
    pkgs+=(mysql-server)
    DB_SERVICE=mysql
  else
    info "Kurulu veritabanı sunucusu kullanılacak: $DB_SERVICE"
  fi
  command -v certbot >/dev/null 2>&1 || pkgs+=(certbot)
  compgen -G '/etc/php/*/fpm' >/dev/null || pkgs+=(php-fpm php-mysql php-mbstring php-xml php-curl php-zip)
  command -v composer >/dev/null 2>&1 || pkgs+=(composer)
  local missing=()
  for p in "${pkgs[@]}"; do
    dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q "install ok installed" || missing+=("$p")
  done
  if ((${#missing[@]})); then
    info "Kurulacak paketler: ${missing[*]}"
    # needrestart, paket kurulumundan sonra çalışan servisleri kendiliğinden yeniden başlatmasın.
    export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l NEEDRESTART_SUSPEND=1
    run_quiet apt-get update -q
    # IPv6'sı kapalı çekirdekte paketin örnek sitesindeki "listen [::]:80" yüzünden Nginx başlamaz ve
    # kurulumu yarım kalır. Yalnızca Nginx bu adımda ilk kez kuruluyorsa o satır kaldırılıp tamamlanır.
    if [[ ! -s /proc/net/if_inet6 && "$(dpkg-query -W -f='${db:Status-Status}' nginx 2>/dev/null)" != installed && " ${missing[*]} " == *" nginx "* ]]; then
      apt-get install -y -q --no-install-recommends nginx >/dev/null 2>&1 || true
      [[ ! -f /etc/nginx/sites-available/default ]] || sed -i '/^\s*listen \[::\]:80/d' /etc/nginx/sites-available/default
      run_quiet dpkg --configure -a
    fi
    run_quiet apt-get install -y -q --no-install-recommends "${missing[@]}"
  fi
  ok "Sistem paketleri hazır"
}

# Node.js: sistemdeki sürüm yeterliyse onu, değilse nodejs.org'dan doğrulanmış resmi
# paketi /opt/orion/toolchain/node altına kurar (sistemdeki node'a dokunmaz).
ensure_node() {
  local candidates=("$ORION_TOOLCHAIN/node/bin/node" /usr/bin/node /usr/local/bin/node)
  for n in "${candidates[@]}"; do
    [[ -x "$n" ]] || continue
    local v
    v=$("$n" -p 'process.versions.node' 2>/dev/null) || continue
    if version_ge "$v" "$NODE_MIN_MAJOR.$NODE_MIN_MINOR.0"; then
      NODE_BIN="$n"
      ok "Node.js $v ($n)"
      export PATH="$(dirname "$NODE_BIN"):$PATH"
      return
    fi
  done
  info "Node.js $NODE_INSTALL_MAJOR indiriliyor (nodejs.org)…"
  local base="https://nodejs.org/dist/latest-v${NODE_INSTALL_MAJOR}.x"
  local tmp
  tmp=$(mktemp -d)
  run_quiet curl -fsSL --retry 3 -o "$tmp/SHASUMS256.txt" "$base/SHASUMS256.txt"
  local file
  file=$(awk -v a="linux-$ARCH_NODE.tar.xz" '$2 ~ a"$" {print $2; exit}' "$tmp/SHASUMS256.txt")
  [[ -n "$file" ]] || die "Node.js paketi bulunamadı."
  run_quiet curl -fsSL --retry 3 -o "$tmp/$file" "$base/$file"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c --status) || die "Node.js paketinin sağlama toplamı doğrulanamadı."
  mkdir -p "$ORION_TOOLCHAIN"
  rm -rf "$ORION_TOOLCHAIN/node.new"
  mkdir "$ORION_TOOLCHAIN/node.new"
  tar -xJf "$tmp/$file" -C "$ORION_TOOLCHAIN/node.new" --strip-components=1
  rm -rf "$ORION_TOOLCHAIN/node"
  mv "$ORION_TOOLCHAIN/node.new" "$ORION_TOOLCHAIN/node"
  rm -rf "$tmp"
  NODE_BIN="$ORION_TOOLCHAIN/node/bin/node"
  export PATH="$ORION_TOOLCHAIN/node/bin:$PATH"
  ok "Node.js $("$NODE_BIN" -p 'process.versions.node') kuruldu ($NODE_BIN)"
}

# Go (yalnızca agent'ı derlemek için): yeterli sürüm yoksa go.dev'den doğrulanmış paketi kurar.
ensure_go() {
  local candidates=("$ORION_TOOLCHAIN/go/bin/go" /usr/local/go/bin/go /usr/bin/go)
  for g in "${candidates[@]}"; do
    [[ -x "$g" ]] || continue
    local v
    v=$(GOTOOLCHAIN=local "$g" env GOVERSION 2>/dev/null | sed 's/^go//') || continue
    if version_ge "$v" "$GO_MIN"; then
      GO_BIN="$g"
      ok "Go $v ($g)"
      return
    fi
  done
  info "Go indiriliyor (go.dev)…"
  local tmp meta file sum
  tmp=$(mktemp -d)
  run_quiet curl -fsSL --retry 3 -o "$tmp/go.json" "https://go.dev/dl/?mode=json"
  meta=$(python3 - "$tmp/go.json" "$ARCH_GO" <<'PY'
import json, sys
rel = json.load(open(sys.argv[1]))
for r in rel:
    if not r.get("stable"):
        continue
    for f in r["files"]:
        if f["os"] == "linux" and f["arch"] == sys.argv[2] and f["kind"] == "archive":
            print(f["filename"], f["sha256"]); sys.exit(0)
sys.exit(1)
PY
) || die "Go sürüm bilgisi alınamadı."
  read -r file sum <<<"$meta"
  run_quiet curl -fsSL --retry 3 -o "$tmp/$file" "https://go.dev/dl/$file"
  echo "$sum  $tmp/$file" | sha256sum -c --status || die "Go paketinin sağlama toplamı doğrulanamadı."
  mkdir -p "$ORION_TOOLCHAIN"
  rm -rf "$ORION_TOOLCHAIN/go"
  tar -xzf "$tmp/$file" -C "$ORION_TOOLCHAIN"
  rm -rf "$tmp"
  GO_BIN="$ORION_TOOLCHAIN/go/bin/go"
  ok "Go $(GOTOOLCHAIN=local "$GO_BIN" env GOVERSION) kuruldu"
}

ensure_user_and_dirs() {
  if ! getent group "$ORION_USER" >/dev/null; then groupadd --system "$ORION_USER"; fi
  if ! id -u "$ORION_USER" >/dev/null 2>&1; then
    useradd --system --gid "$ORION_USER" --home-dir "$ORION_LIB" --no-create-home --shell /usr/sbin/nologin "$ORION_USER"
  fi
  install -d -m 0755 -o root -g root "$ORION_ROOT" "$ORION_RELEASES"
  install -d -m 0750 -o root -g "$ORION_USER" "$ORION_ETC" "$ORION_LOG_DIR"
  install -d -m 0750 -o "$ORION_USER" -g "$ORION_USER" "$ORION_LIB"
  install -d -m 0700 -o "$ORION_USER" -g "$ORION_USER" "$ORION_LIB/uploads"
  install -d -m 0700 -o root -g root "$ORION_BACKUP_DIR" "$ORION_CACHE"
  install -d -m 0755 -o root -g root /var/www /var/www/letsencrypt
  chown root:"$ORION_USER" "$ORION_LOG_DIR"
  ok "Kullanıcı ($ORION_USER) ve dizinler hazır"
}

rand_hex() { openssl rand -hex "$1"; }

# KEY=VALUE dosyasında anahtar yoksa ekler (varsa dokunmaz).
env_default() {
  local key=$1 value=$2 file=$3
  grep -q "^${key}=" "$file" 2>/dev/null || printf '%s=%s\n' "$key" "$value" >>"$file"
}
# Anahtarı verilen değere ayarlar.
env_set() {
  local key=$1 value=$2 file=$3
  if grep -q "^${key}=" "$file" 2>/dev/null; then
    local tmp
    tmp=$(mktemp)
    awk -v k="$key" -v v="$value" 'BEGIN{FS=OFS="="} $1==k {print k"="v; next} {print}' "$file" >"$tmp"
    cat "$tmp" >"$file"
    rm -f "$tmp"
  else
    printf '%s=%s\n' "$key" "$value" >>"$file"
  fi
}
env_get() { grep -m1 "^$1=" "$API_ENV" 2>/dev/null | cut -d= -f2- | sed 's/^"//; s/"$//'; }

install_env_get() { sed -n "s/^$1=//p" "$INSTALL_ENV" 2>/dev/null | tail -n1 || true; }

# İç portlar: kayıtlı değer korunur; ilk kurulumda 4000/3000 doluysa boş bir port seçilir.
free_port() { # $1 tercih edilen, $2 aralık başı
  local p=$1
  port_busy "$p" || { echo "$p"; return; }
  for ((p = $2; p < $2 + 100; p++)); do port_busy "$p" || { echo "$p"; return; }; done
  return 1
}
load_ports() {
  API_PORT=$(env_get API_PORT); API_PORT=${API_PORT:-4000}
  WEB_PORT=$(install_env_get WEB_PORT)
  # install.env'i olmayan eski kurulumlarda çalışan servisin portu geçerlidir.
  [[ -n "$WEB_PORT" ]] || WEB_PORT=$(sed -n 's/^Environment=PORT=//p' /etc/systemd/system/orion-web.service 2>/dev/null | head -n1 || true)
  WEB_PORT=${WEB_PORT:-3000}
}

# ───────────────────────────── panelin Nginx dosyası ─────────────────────────────
render_panel_conf() { # $1 listen, $2 server_name, $3 cert, $4 key, $5 http bloğu ekle (0/1)
  local out
  out=$(mktemp)
  if [[ "$5" == 1 ]]; then
    sed "s#__SERVER_NAME__#$2#g" "$ORION_CURRENT/deploy/nginx/orion-panel-http.conf" >>"$out"
    echo >>"$out"
  fi
  sed -e "s#__LISTEN__#$1#g" -e "s#__SERVER_NAME__#$2#g" -e "s#__CERT__#$3#g" -e "s#__KEY__#$4#g" \
    -e "s#__API_PORT__#$API_PORT#g" -e "s#__WEB_PORT__#$WEB_PORT#g" \
    "$ORION_CURRENT/deploy/nginx/orion-panel.conf" >>"$out"
  [[ -s /proc/net/if_inet6 ]] || sed -i '/listen \[::\]/d' "$out"
  { echo "$ORION_MARKER — install.sh tarafından oluşturuldu."; cat "$out"; } >"$NGINX_PANEL_CONF"
  rm -f "$out"
  ln -sfn "$NGINX_PANEL_CONF" "$NGINX_PANEL_LINK"
}

backup_panel_conf() {
  NGINX_BACKUP=''
  [[ -f "$NGINX_PANEL_CONF" ]] || return 0
  NGINX_BACKUP=$(mktemp)
  cp -a "$NGINX_PANEL_CONF" "$NGINX_BACKUP"
}

# Test geçerse Nginx'i yeniden yükler; geçmezse panel dosyasını önceki hâline döndürür.
apply_nginx() {
  if nginx -t >/dev/null 2>&1; then
    systemctl reload nginx
    return 0
  fi
  nginx -t 2>&1 | tail -n 5 >&2 || true
  if [[ -n "$NGINX_BACKUP" ]]; then cp -a "$NGINX_BACKUP" "$NGINX_PANEL_CONF"; else rm -f "$NGINX_PANEL_CONF" "$NGINX_PANEL_LINK"; fi
  nginx -t >/dev/null 2>&1 && systemctl reload nginx || true
  return 1
}

# Güncellemede: adres ve sertifika mevcut dosyadan okunur, geri kalanı yeni şablondan üretilir.
refresh_panel_conf() {
  [[ -f "$NGINX_PANEL_CONF" ]] && grep -q "^$ORION_MARKER" "$NGINX_PANEL_CONF" || return 0
  local listen name cert key http=0
  listen=$(sed -nE 's/^\s*listen ([0-9]+ ssl[^;]*);.*/\1/p' "$NGINX_PANEL_CONF" | head -n1)
  cert=$(awk '$1=="ssl_certificate"{gsub(";","",$2); print $2; exit}' "$NGINX_PANEL_CONF")
  key=$(awk '$1=="ssl_certificate_key"{gsub(";","",$2); print $2; exit}' "$NGINX_PANEL_CONF")
  name=$(awk '/listen .*ssl/ {f=1} f && $1=="server_name" {gsub(";","",$2); print $2; exit}' "$NGINX_PANEL_CONF")
  [[ -n "$listen" && -n "$cert" && -n "$key" && -n "$name" ]] || { warn "Panelin Nginx dosyası tanınmadı; olduğu gibi bırakıldı."; return 0; }
  grep -qE '^\s*listen 80;' "$NGINX_PANEL_CONF" && http=1
  backup_panel_conf
  render_panel_conf "$listen" "$name" "$cert" "$key" "$http"
  if apply_nginx; then ok "Panelin Nginx yapılandırması güncel"; else warn "Yeni panel Nginx şablonu testten geçmedi; eskisi korundu."; fi
  rm -f "$NGINX_BACKUP"
}

load_api_env() {
  set -a
  # shellcheck disable=SC1090
  . "$API_ENV"
  set +a
}

# ───────────────────────────── derleme ─────────────────────────────
# Kaynak kodu yeni bir sürüm dizinine kopyalar ve derler. Çalışan sürüme dokunmaz.
build_release() {
  local src=$1
  RELEASE_ID=$(date +%Y%m%d-%H%M%S)
  RELEASE_DIR="$ORION_RELEASES/$RELEASE_ID"
  [[ -e "$RELEASE_DIR" ]] && die "Sürüm dizini zaten var: $RELEASE_DIR"
  info "Kaynak: $src"
  info "Sürüm dizini: $RELEASE_DIR"
  mkdir -p "$RELEASE_DIR"
  rsync -a --delete \
    --exclude '.git' --exclude 'node_modules' --exclude '.next' --exclude 'dist' \
    --exclude 'agent/bin' --exclude '*.tsbuildinfo' --exclude '.env' --exclude 'apps/*/.env' \
    "$src"/ "$RELEASE_DIR"/
  (cd "$src" && git rev-parse --short HEAD 2>/dev/null) >"$RELEASE_DIR/REVISION" || echo "yerel" >"$RELEASE_DIR/REVISION"

  info "npm bağımlılıkları kuruluyor (birkaç dakika sürebilir)…"
  (cd "$RELEASE_DIR" && run_quiet env npm_config_cache="$ORION_CACHE/npm" npm ci --no-audit --no-fund --loglevel=error)
  info "Prisma istemcisi oluşturuluyor…"
  (cd "$RELEASE_DIR/apps/api" && run_quiet npx prisma generate)
  info "API derleniyor…"
  (cd "$RELEASE_DIR/apps/api" && run_quiet npm run build)
  [[ -f "$RELEASE_DIR/apps/api/dist/main.js" ]] || die "API derlemesi çıktı üretmedi."
  info "Web arayüzü derleniyor…"
  (cd "$RELEASE_DIR/apps/web" && run_quiet env NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 "API_INTERNAL_URL=http://127.0.0.1:$API_PORT" npx next build)
  local standalone="$RELEASE_DIR/apps/web/.next/standalone/apps/web"
  [[ -f "$standalone/server.js" ]] || die "Web derlemesi standalone çıktı üretmedi."
  mkdir -p "$standalone/.next"
  cp -a "$RELEASE_DIR/apps/web/.next/static" "$standalone/.next/static"
  [[ -d "$RELEASE_DIR/apps/web/public" ]] && cp -a "$RELEASE_DIR/apps/web/public" "$standalone/public"
  info "Agent derleniyor…"
  (cd "$RELEASE_DIR/agent" && run_quiet env GOTOOLCHAIN=local GOFLAGS=-mod=readonly GOCACHE="$ORION_CACHE/go-build" GOMODCACHE="$ORION_CACHE/go-mod" CGO_ENABLED=0 \
    "$GO_BIN" build -trimpath -ldflags "-s -w" -o bin/orion-agent ./cmd/orion-agent)
  chown -R root:root "$RELEASE_DIR"
  chmod -R go-w "$RELEASE_DIR"
  ok "Sürüm $RELEASE_ID derlendi"
}

# ───────────────────────────── systemd ─────────────────────────────
install_units() {
  local unitdir=/etc/systemd/system ts
  ts=$(date +%Y%m%d-%H%M%S)
  for u in orion-agent orion-api orion-web; do
    local target="$unitdir/$u.service"
    if [[ -f "$target" ]] && ! grep -q "^$ORION_MARKER" "$target"; then
      install -d -m 0700 "$ORION_ETC/backup/$ts"
      cp -a "$target" "$ORION_ETC/backup/$ts/"
      warn "Mevcut $u.service yedeklendi: $ORION_ETC/backup/$ts/"
    fi
    sed -e "s#__ROOT__#$ORION_CURRENT#g" -e "s#__NODE__#$NODE_BIN#g" -e "s#__API_PORT__#$API_PORT#g" -e "s#__WEB_PORT__#$WEB_PORT#g" \
      "$ORION_CURRENT/deploy/systemd/$u.service" >"$target.tmp"
    mv "$target.tmp" "$target"
  done
  install -m 0755 "$ORION_CURRENT/deploy/bin/orion-admin" /usr/local/sbin/orion-admin
  sed -i "s#__NODE__#$NODE_BIN#g; s#__ROOT__#$ORION_CURRENT#g" /usr/local/sbin/orion-admin
  install -m 0755 "$ORION_CURRENT/deploy/bin/orion-doctor" /usr/local/sbin/orion-doctor
  systemctl daemon-reload
  systemctl enable orion-agent orion-api orion-web >/dev/null 2>&1
  ok "systemd servisleri kuruldu"
}

switch_release() { # $1 = sürüm dizini
  ln -sfn "$1" "$ORION_CURRENT.new"
  mv -Tf "$ORION_CURRENT.new" "$ORION_CURRENT"
}

restart_services() {
  systemctl restart orion-agent
  sleep 1
  systemctl restart orion-api orion-web
}

# API, web ve agent yanıt verene kadar bekler (en fazla 90 sn).
wait_healthy() {
  local i api_ok=0 web_ok=0 agent_ok=0
  for ((i = 0; i < 45; i++)); do
    [[ $agent_ok == 1 ]] || { [[ -S /run/orion/agent.sock ]] && systemctl is-active --quiet orion-agent && agent_ok=1; }
    [[ $api_ok == 1 ]] || { curl --noproxy '*' -fsS --max-time 3 http://127.0.0.1:$API_PORT/api/v1/health 2>/dev/null | grep -q '"status":"ok"' && api_ok=1; }
    [[ $web_ok == 1 ]] || { curl --noproxy '*' -fsS --max-time 3 -o /dev/null http://127.0.0.1:$WEB_PORT/login 2>/dev/null && web_ok=1; }
    if [[ $api_ok$web_ok$agent_ok == 111 ]]; then
      ok "Agent, API ve web arayüzü çalışıyor"
      return 0
    fi
    sleep 2
  done
  [[ $agent_ok == 1 ]] || warn "Agent yanıt vermiyor: journalctl -u orion-agent -n 50"
  [[ $api_ok == 1 ]] || warn "API yanıt vermiyor: journalctl -u orion-api -n 50"
  [[ $web_ok == 1 ]] || warn "Web arayüzü yanıt vermiyor: journalctl -u orion-web -n 50"
  return 1
}

prune_releases() {
  local current
  current=$(readlink -f "$ORION_CURRENT" 2>/dev/null || true)
  local all=()
  mapfile -t all < <(ls -1d "$ORION_RELEASES"/*/ 2>/dev/null | sed 's#/$##' | sort -r)
  local kept=0
  for r in "${all[@]}"; do
    if [[ "$r" == "$current" ]] || ((kept < KEEP_RELEASES)); then
      kept=$((kept + 1))
      continue
    fi
    rm -rf --one-file-system "$r"
  done
}

run_migrations() {
  load_api_env
  (cd "$1/apps/api" && run_quiet npx prisma migrate deploy)
  ok "Veritabanı şeması güncel"
}

# Panel veritabanının yedeği (güncelleme öncesi).
backup_panel_db() {
  local db
  db=$(env_get DATABASE_URL | sed -E 's#.*/([^/?]+)(\?.*)?$#\1#')
  [[ "$db" =~ ^[A-Za-z0-9_]+$ ]] || { warn "Panel veritabanı adı çözülemedi; yedek atlandı."; return 1; }
  PANEL_DB_BACKUP="$ORION_BACKUP_DIR/panel-$db-$(date +%Y%m%d-%H%M%S).sql.gz"
  if mysqldump ${MYSQL_DEFAULTS:+"--defaults-extra-file=$MYSQL_DEFAULTS"} --single-transaction --routines --triggers --no-tablespaces -- "$db" 2>/dev/null | gzip >"$PANEL_DB_BACKUP" && [[ -s "$PANEL_DB_BACKUP" ]]; then
    chmod 0600 "$PANEL_DB_BACKUP"
    ok "Panel veritabanı yedeklendi: $PANEL_DB_BACKUP"
    PANEL_DB_NAME=$db
    return 0
  fi
  rm -f "$PANEL_DB_BACKUP"
  PANEL_DB_BACKUP=''
  warn "Panel veritabanı yedeklenemedi (root MySQL erişimi gerekli)."
  return 1
}

# sshd'nin dinlediği portlar + şu anki SSH bağlantısının portu (boşluklu liste).
detect_ssh_ports() {
  local out=''
  if command -v sshd >/dev/null 2>&1; then
    out=$(sshd -T 2>/dev/null | awk '$1=="port"{print $2}' || true)
  fi
  if [[ -n "${SSH_CONNECTION:-}" ]]; then
    out+=$'\n'$(awk '{print $4}' <<<"$SSH_CONNECTION")
  fi
  printf '%s\n' "$out" | grep -E '^[0-9]+$' | sort -un | tr '\n' ' ' | sed 's/ $//' || true
}
