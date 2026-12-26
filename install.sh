#!/usr/bin/env bash
# Orion Server Panel — kurulum scripti
#
#   sudo bash install.sh                                  # etkileşimli
#   sudo bash install.sh --domain panel.ornek.com --email admin@ornek.com
#   sudo bash install.sh --non-interactive --admin-user admin
#
# Seçenekler:
#   --domain ALAN_ADI     Panel bu alan adında, Let's Encrypt sertifikasıyla 443'ten yayınlanır.
#                         Verilmezse (veya sertifika alınamazsa) panel https://SUNUCU_IP:8443
#                         adresinde, kendinden imzalı sertifikayla çalışır.
#   --email E_POSTA       Let's Encrypt bildirim adresi (alan adıyla birlikte önerilir).
#   --api-port / --web-port PORT  Panelin yalnızca 127.0.0.1'de dinleyen iç portları
#                         (varsayılan 4000/3000; doluysa ilk kurulumda boş port seçilir).
#   --port PORT           Alan adı yoksa kullanılacak HTTPS portu (varsayılan 8443).
#   --ip-only             Kayıtlı panel alan adını bırakıp IP:port adresine döner.
#   --admin-user AD       İlk yönetici kullanıcı adı (varsayılan admin).
#   --enable-firewall     UFW kapalıysa SSH, 80, 443 ve panel portuna izin verip etkinleştirir.
#   --non-interactive     Soru sormaz; ilk yönetici parolası üretilip sonda bir kez gösterilir.
#   --mysql-defaults FILE MySQL root parolalıysa: [client] user/password içeren dosya.
#
# Script tekrar çalıştırılabilir: mevcut ayarlar, gizli anahtarlar, veritabanı ve panel
# adresi (/etc/orion/install.env) korunur.
# Mevcut web sitelerine ve Orion dışı Nginx yapılandırmalarına dokunmaz.
set -Eeuo pipefail
umask 022

SRC_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=deploy/lib/common.sh
. "$SRC_DIR/deploy/lib/common.sh"

DOMAIN=''
EMAIL=''
PANEL_PORT=8443
ADMIN_USER='admin'
ENABLE_FIREWALL=0
INTERACTIVE=1
MYSQL_DEFAULTS=''
IP_ONLY=0
OPT_API_PORT=''
OPT_WEB_PORT=''
[[ -t 0 ]] || INTERACTIVE=0

# Önceki kurulumun panel adresi ayarları (yeniden çalıştırmada korunur; bayraklar önceliklidir).
DOMAIN=$(install_env_get PANEL_DOMAIN)
EMAIL=$(install_env_get PANEL_EMAIL)
PANEL_PORT=$(install_env_get PANEL_PORT)
PANEL_PORT=${PANEL_PORT:-8443}

while (($#)); do
  case "$1" in
    --domain) DOMAIN=${2:-}; shift 2 ;;
    --email) EMAIL=${2:-}; shift 2 ;;
    --port) PANEL_PORT=${2:-}; shift 2 ;;
    --api-port) OPT_API_PORT=${2:-}; shift 2 ;;
    --web-port) OPT_WEB_PORT=${2:-}; shift 2 ;;
    --admin-user) ADMIN_USER=${2:-}; shift 2 ;;
    --ip-only) IP_ONLY=1; shift ;;
    --enable-firewall) ENABLE_FIREWALL=1; shift ;;
    --non-interactive) INTERACTIVE=0; shift ;;
    --mysql-defaults) MYSQL_DEFAULTS=${2:-}; shift 2 ;;
    -h | --help) awk 'NR > 1 && !/^#/ {exit} NR > 1' "$0"; exit 0 ;;
    *) die "Bilinmeyen seçenek: $1 (yardım: --help)" ;;
  esac
done

((IP_ONLY)) && DOMAIN='' && EMAIL=''
DOMAIN=${DOMAIN,,}
REQUESTED_DOMAIN=$DOMAIN
[[ -z "$DOMAIN" || "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] || die "Geçersiz alan adı: $DOMAIN"
[[ -z "$EMAIL" || "$EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || die "Geçersiz e-posta: $EMAIL"
[[ "$PANEL_PORT" =~ ^[0-9]+$ ]] && ((PANEL_PORT >= 1024 && PANEL_PORT <= 65535)) || die "Geçersiz port: $PANEL_PORT"
for p in "$OPT_API_PORT" "$OPT_WEB_PORT"; do
  [[ -z "$p" ]] || { [[ "$p" =~ ^[0-9]+$ ]] && ((p >= 1024 && p <= 65535)); } || die "Geçersiz iç port: $p"
done
[[ "$ADMIN_USER" =~ ^[a-z][a-z0-9_.-]{2,31}$ ]] || die "Geçersiz yönetici kullanıcı adı: $ADMIN_USER"
[[ -z "$MYSQL_DEFAULTS" || -r "$MYSQL_DEFAULTS" ]] || die "MySQL ayar dosyası okunamıyor: $MYSQL_DEFAULTS"

on_error() {
  local code=$?
  ((BASH_SUBSHELL == 0)) || return 0
  printf '\n%sKurulum "%s" adımında durdu (çıkış kodu %s).%s\n' "$C_RED" "$CURRENT_STEP" "$code" "$C_RESET" >&2
  printf 'Çalışan bir Orion sürümü varsa etkilenmedi. Ayrıntılar: %s\n' "${LOG_FILE:-}" >&2
  printf 'Sorunu giderdikten sonra scripti yeniden çalıştırabilirsiniz.\n' >&2
}
trap on_error ERR

require_root
acquire_lock
start_log install

printf '%sOrion Server Panel kurulumu%s\n' "$C_BOLD" "$C_RESET"

# ─────────────────────────────────────────────────────────────────────────────
step "1/12 İşletim sistemi kontrol ediliyor"
check_os
check_web_server
FIRST_INSTALL=1
[[ -L "$ORION_CURRENT" ]] && FIRST_INSTALL=0
if [[ -d "$ORION_ROOT" && ! -L "$ORION_CURRENT" && -n "$(ls -A "$ORION_ROOT" 2>/dev/null | grep -v -e '^releases$' -e '^toolchain$' -e '^runtimes$' || true)" ]]; then
  LEGACY="$ORION_ROOT.legacy-$(date +%Y%m%d-%H%M%S)"
  warn "$ORION_ROOT altında eski düzende bir kurulum bulundu; $LEGACY olarak saklanıyor."
  mv "$ORION_ROOT" "$LEGACY"
  install -d -m 0755 "$ORION_ROOT"
  # Panelden kurulan Node.js sürümleri çalışan uygulamalarca kullanılıyor: yerinde kalmalı.
  for keep in runtimes releases toolchain; do
    if [[ -e "$LEGACY/$keep" ]]; then mv "$LEGACY/$keep" "$ORION_ROOT/$keep"; fi
  done
fi
((FIRST_INSTALL)) && info "Yeni kurulum" || info "Mevcut kurulum bulundu: ayarlar korunacak"

step "2/12 Gerekli paketler kontrol ediliyor"
install_packages
systemctl enable --now "$DB_SERVICE" >/dev/null 2>&1 || true
systemctl enable --now nginx >/dev/null 2>&1 || true

step "3/12 Node.js ve Go hazırlanıyor"
ensure_node
ensure_go

step "4/12 Kullanıcı, dizinler ve gizli anahtarlar"
ensure_user_and_dirs
if [[ ! -s "$AGENT_TOKEN" ]]; then
  rand_hex 32 >"$AGENT_TOKEN"
  ok "Agent token oluşturuldu"
fi
chown root:"$ORION_USER" "$AGENT_TOKEN"
chmod 0640 "$AGENT_TOKEN"

step "5/12 Veritabanı bağlantısı hazırlanıyor ($DB_SERVICE)"
MYSQL=(mysql --protocol=socket)
[[ -n "$MYSQL_DEFAULTS" ]] && MYSQL=(mysql "--defaults-extra-file=$MYSQL_DEFAULTS")
for i in {1..15}; do "${MYSQL[@]}" -e 'SELECT 1' >/dev/null 2>&1 && break; sleep 2; done
"${MYSQL[@]}" -e 'SELECT 1' >/dev/null 2>&1 || die "$DB_SERVICE sunucusuna root olarak bağlanılamadı. Root parolalıysa --mysql-defaults ile [client] user/password içeren bir dosya verin."
touch "$API_ENV"
chown root:"$ORION_USER" "$API_ENV"
chmod 0640 "$API_ENV"
if [[ -z "$(env_get DATABASE_URL)" ]]; then
  DB_PASS=$(rand_hex 24)
  # Sunucu TCP dinlemiyorsa (skip-networking) Unix soketi kullanılır; veritabanı ayarları değiştirilmez.
  DB_PORT=$("${MYSQL[@]}" -N -e 'SELECT @@port')
  DB_QUERY=''
  if [[ "$("${MYSQL[@]}" -N -e 'SELECT @@skip_networking')" == 1 ]]; then
    DB_QUERY="?socket=$("${MYSQL[@]}" -N -e 'SELECT @@socket')"
  fi
  "${MYSQL[@]}" <<SQL
CREATE DATABASE IF NOT EXISTS \`orion_panel\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'orion_panel'@'localhost' IDENTIFIED BY '$DB_PASS';
CREATE USER IF NOT EXISTS 'orion_panel'@'127.0.0.1' IDENTIFIED BY '$DB_PASS';
ALTER USER 'orion_panel'@'localhost' IDENTIFIED BY '$DB_PASS';
ALTER USER 'orion_panel'@'127.0.0.1' IDENTIFIED BY '$DB_PASS';
GRANT ALL PRIVILEGES ON \`orion_panel\`.* TO 'orion_panel'@'localhost';
GRANT ALL PRIVILEGES ON \`orion_panel\`.* TO 'orion_panel'@'127.0.0.1';
FLUSH PRIVILEGES;
SQL
  env_set DATABASE_URL "\"mysql://orion_panel:$DB_PASS@$([[ -n "$DB_QUERY" ]] && echo localhost || echo "127.0.0.1:$DB_PORT")/orion_panel$DB_QUERY\"" "$API_ENV"
  ok "orion_panel veritabanı ve kullanıcısı oluşturuldu"
else
  ok "Mevcut veritabanı bağlantısı kullanılacak"
fi
if [[ -z "$(env_get APP_SECRET)" || "$(env_get APP_SECRET)" == CHANGE_ME* ]]; then
  env_set APP_SECRET "$(rand_hex 32)" "$API_ENV"
  ok "Uygulama gizli anahtarı oluşturuldu"
fi
env_set NODE_ENV production "$API_ENV"
env_default API_HOST 127.0.0.1 "$API_ENV"
if [[ -n "$OPT_API_PORT" ]]; then env_set API_PORT "$OPT_API_PORT" "$API_ENV"; fi
[[ -n "$(env_get API_PORT)" ]] || env_set API_PORT "$(free_port 4000 14000)" "$API_ENV"
WEB_PORT=${OPT_WEB_PORT:-$(install_env_get WEB_PORT)}
# install.env'i olmayan eski kurulumda çalışan servisin portu korunur.
[[ -n "$WEB_PORT" ]] || WEB_PORT=$(sed -n 's/^Environment=PORT=//p' /etc/systemd/system/orion-web.service 2>/dev/null | head -n1 || true)
[[ -n "$WEB_PORT" ]] || WEB_PORT=$(free_port 3000 13000)
API_PORT=$(env_get API_PORT)
[[ "$API_PORT" != "$WEB_PORT" ]] || die "API ve web portları aynı olamaz: $API_PORT"
[[ "$API_PORT" == 4000 && "$WEB_PORT" == 3000 ]] || info "Panel iç portları: API $API_PORT, web $WEB_PORT"
env_set AGENT_URL unix:///run/orion/agent.sock "$API_ENV"
env_set AGENT_TOKEN_FILE "$AGENT_TOKEN" "$API_ENV"
env_set COOKIE_SECURE true "$API_ENV"
env_default TRUST_PROXY 1 "$API_ENV"
env_default UPLOAD_DIR "$ORION_LIB/uploads" "$API_ENV"
env_default UPLOAD_MAX_MB 1024 "$API_ENV"

# agent.json: yoksa örnekten oluşturulur; varsa korunur. Her iki durumda da panelin kendi
# veritabanı ve MySQL kullanıcısı korumalı listelere eklenir (panelden silinemesinler).
AGENT_JSON_EXISTED=0
[[ -s "$AGENT_JSON" ]] && AGENT_JSON_EXISTED=1
python3 - "$SRC_DIR/deploy/agent.json.example" "$AGENT_JSON" "$MYSQL_DEFAULTS" "$(env_get DATABASE_URL)" <<'PY'
import json, os, sys
from urllib.parse import urlparse
example, target, defaults, db_url = sys.argv[1:5]
if os.path.exists(target) and os.path.getsize(target) > 0:
    cfg = json.load(open(target))
else:
    cfg = json.load(open(example))
    cfg.update({"listen": "unix:///run/orion/agent.sock", "socketGroup": "orion",
                "allowedUsers": ["orion"], "tokenFile": "/etc/orion/agent.token"})
if defaults:
    cfg["mysqlDefaultsFile"] = defaults
u = urlparse(db_url.strip('"'))
for key, value in (("mysqlProtectedDatabases", u.path.lstrip("/")), ("mysqlProtectedUsers", u.username)):
    lst = cfg.get(key) or []
    if value and value not in lst:
        lst.append(value)
    cfg[key] = lst
tmp = target + ".tmp"
with open(tmp, "w") as f:
    json.dump(cfg, f, indent=2)
os.chmod(tmp, 0o600)
os.replace(tmp, target)
PY
if ((AGENT_JSON_EXISTED)); then ok "Mevcut agent yapılandırması korunuyor"; else ok "Agent yapılandırması oluşturuldu: $AGENT_JSON"; fi
chown root:root "$AGENT_JSON"
chmod 0600 "$AGENT_JSON"

step "6/12 Panel derleniyor (agent, API, web)"
PREVIOUS=''
[[ -L "$ORION_CURRENT" ]] && PREVIOUS=$(readlink -f "$ORION_CURRENT")
build_release "$SRC_DIR"

step "7/12 Veritabanı migration'ları"
if [[ -n "$PREVIOUS" ]]; then backup_panel_db || die "Panel veritabanı yedeklenemedi; güncelleme durduruldu."; fi
run_migrations "$RELEASE_DIR"

step "8/12 systemd servisleri"
switch_release "$RELEASE_DIR"
install_units
restart_services
if ! wait_healthy; then
  if [[ -n "$PREVIOUS" ]]; then
    warn "Yeni sürüm sağlıklı başlamadı; önceki sürüme dönülüyor."
    switch_release "$PREVIOUS"
    restart_services
    wait_healthy || true
  fi
  die "Servisler başlatılamadı. Ayrıntılar: journalctl -u orion-api -u orion-web -u orion-agent -n 100"
fi

step "9/12 Nginx yapılandırması"
PUBLIC_IP=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}')
HAS_IPV6=0
[[ -s /proc/net/if_inet6 ]] && HAS_IPV6=1
if [[ -f "$NGINX_PANEL_CONF" ]] && ! grep -q "^$ORION_MARKER" "$NGINX_PANEL_CONF"; then
  die "$NGINX_PANEL_CONF Orion tarafından oluşturulmamış; üzerine yazılmayacak. Dosyayı taşıyıp tekrar deneyin."
fi
backup_panel_conf

PANEL_URL=''
if [[ -n "$DOMAIN" ]]; then
  # Panel adresi başka bir sitede tanımlıysa o siteyi gölgelememek için durulur.
  TAKEN=$(nginx -T 2>/dev/null | awk -v d="$DOMAIN" -v own="orion-panel" '
    /^# configuration file / {f=$4; sub(/:$/, "", f); next}
    $1=="server_name" && f !~ own {for (i=2; i<=NF; i++) {n=$i; sub(/;$/, "", n); if (n==d) {print f; exit}}}' || true)
  [[ -z "$TAKEN" ]] || die "$DOMAIN zaten $TAKEN dosyasında bir site olarak tanımlı. Panel için ayrı bir alt alan adı kullanın (ör. panel.${DOMAIN#*.})."
  CERT_DIR="/etc/letsencrypt/live/$DOMAIN"
  if [[ ! -s "$CERT_DIR/fullchain.pem" ]]; then
    # Sertifika alınana kadar mevcut panel yapılandırmasına dokunulmaz; ACME doğrulaması için
    # yalnızca geçici bir HTTP bloğu eklenir ve işlem bitince kaldırılır.
    ACME_CONF=/etc/nginx/sites-enabled/orion-panel-acme.conf
    { echo "$ORION_MARKER — geçici (sertifika bekleniyor)"; sed "s#__SERVER_NAME__#$DOMAIN#g" "$ORION_CURRENT/deploy/nginx/orion-panel-http.conf"; } >"$ACME_CONF"
    ((HAS_IPV6)) || sed -i '/listen \[::\]/d' "$ACME_CONF"
    if nginx -t >/dev/null 2>&1; then
      systemctl reload nginx
    else
      nginx -t 2>&1 | tail -n 5 >&2 || true
      rm -f "$ACME_CONF"
      die "Geçici ACME yapılandırması Nginx testini geçemedi; değişiklik geri alındı."
    fi
    RESOLVED=$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk 'NR==1{print $1}' || true)
    if [[ -n "$PUBLIC_IP" && "$RESOLVED" != "$PUBLIC_IP" ]]; then
      if [[ -z "$RESOLVED" ]]; then
        warn "$DOMAIN henüz hiçbir adrese çözümlenmiyor; A kaydını $PUBLIC_IP olarak ekleyin."
      else
        warn "$DOMAIN şu an $RESOLVED adresine çözümleniyor, bu sunucu $PUBLIC_IP. (CDN/NAT varsa normaldir.)"
      fi
    fi
    CERTBOT=(certbot certonly --webroot -w /var/www/letsencrypt -d "$DOMAIN" --cert-name "$DOMAIN" --non-interactive --agree-tos --keep-until-expiring --deploy-hook "systemctl reload nginx")
    if [[ -n "$EMAIL" ]]; then CERTBOT+=(--email "$EMAIL"); else CERTBOT+=(--register-unsafely-without-email); fi
    if "${CERTBOT[@]}" >/tmp/orion-certbot.log 2>&1; then
      ok "Let's Encrypt sertifikası alındı"
    else
      tail -n 8 /tmp/orion-certbot.log | sed 's/^/      /' >&2
      warn "Sertifika alınamadı. Alan adının A kaydı bu sunucuyu gösterdiğinde scripti tekrar çalıştırın."
      warn "Şimdilik panel https://${PUBLIC_IP:-SUNUCU_IP}:$PANEL_PORT adresinde kendinden imzalı sertifikayla açılıyor."
      DOMAIN=''
    fi
    rm -f "$ACME_CONF"
  fi
  if [[ -n "$DOMAIN" ]]; then
    render_panel_conf "443 ssl http2" "$DOMAIN" "$CERT_DIR/fullchain.pem" "$CERT_DIR/privkey.pem" 1
    apply_nginx || die "Nginx yapılandırma testi başarısız; değişiklik geri alındı."
    PANEL_URL="https://$DOMAIN"
  fi
fi
if [[ -z "$DOMAIN" ]]; then
  SELF_DIR="$ORION_ETC/tls"
  install -d -m 0700 "$SELF_DIR"
  if [[ ! -s "$SELF_DIR/panel.crt" ]]; then
    SAN="DNS:$(hostname -f 2>/dev/null || hostname)"
    [[ -n "$PUBLIC_IP" ]] && SAN="$SAN,IP:$PUBLIC_IP"
    run_quiet openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=Orion Server Panel" \
      -addext "subjectAltName=$SAN" -keyout "$SELF_DIR/panel.key" -out "$SELF_DIR/panel.crt"
    chmod 0600 "$SELF_DIR/panel.key"
    ok "Kendinden imzalı sertifika oluşturuldu"
  fi
  render_panel_conf "$PANEL_PORT ssl http2" "_" "$SELF_DIR/panel.crt" "$SELF_DIR/panel.key" 0
  apply_nginx || die "Nginx yapılandırma testi başarısız; değişiklik geri alındı. Port $PANEL_PORT başka bir uygulama tarafından kullanılıyor olabilir (--port ile değiştirin)."
  PANEL_URL="https://${PUBLIC_IP:-SUNUCU_IP}:$PANEL_PORT"
fi
[[ -n "$NGINX_BACKUP" ]] && rm -f "$NGINX_BACKUP"
printf '# Orion Server Panel — install.sh panel adresi ayarları\nPANEL_DOMAIN=%s\nPANEL_EMAIL=%s\nPANEL_PORT=%s\nWEB_PORT=%s\n' \
  "$REQUESTED_DOMAIN" "$EMAIL" "$PANEL_PORT" "$WEB_PORT" >"$INSTALL_ENV"
chmod 0600 "$INSTALL_ENV"
ok "Panel adresi: $PANEL_URL"

step "10/12 Güvenlik duvarı (UFW)"
SSH_PORTS=$(detect_ssh_ports)
SSH_PORTS=${SSH_PORTS:-22}
FW_PORTS=(80 443)
[[ "$PANEL_URL" == *":$PANEL_PORT" ]] && FW_PORTS+=("$PANEL_PORT")
UFW_STATUS=$(ufw status 2>/dev/null | head -n1 || true)
if [[ "$UFW_STATUS" == *"active"* && "$UFW_STATUS" != *"inactive"* ]]; then
  for p in $SSH_PORTS; do ufw allow "$p/tcp" comment 'SSH' >/dev/null; done
  for p in "${FW_PORTS[@]}"; do ufw allow "$p/tcp" comment 'Orion' >/dev/null; done
  ok "UFW etkin; SSH ($SSH_PORTS) ve ${FW_PORTS[*]} portlarına izin verildi"
elif ((ENABLE_FIREWALL)); then
  # Önce SSH, sonra etkinleştirme: mevcut bağlantı kesilmez.
  for p in $SSH_PORTS; do ufw allow "$p/tcp" comment 'SSH' >/dev/null; done
  for p in "${FW_PORTS[@]}"; do ufw allow "$p/tcp" comment 'Orion' >/dev/null; done
  ufw --force enable >/dev/null
  ok "UFW etkinleştirildi; SSH ($SSH_PORTS) ve ${FW_PORTS[*]} açık"
else
  warn "UFW kapalı; dokunulmadı. Etkinleştirmek için: sudo bash install.sh --enable-firewall"
fi

step "11/12 Yönetici hesabı"
load_api_env
USER_COUNT=$(cd "$ORION_CURRENT/apps/api" && runuser -u "$ORION_USER" --preserve-environment -- "$NODE_BIN" -e '
  const { PrismaClient } = require("@prisma/client");
  const p = new PrismaClient();
  p.user.count().then((n) => { console.log(n); return p.$disconnect(); }).catch(() => { console.log("?"); process.exit(0); });
' 2>/dev/null || echo '?')
ADMIN_PASSWORD=''
if [[ "$USER_COUNT" == "0" ]]; then
  if ((INTERACTIVE)); then
    info "İlk yönetici hesabını oluşturun."
    orion-admin </dev/tty
  else
    ADMIN_PASSWORD="$(rand_hex 6)$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | head -c 14)"
    printf '%s' "$ADMIN_PASSWORD" | orion-admin --username "$ADMIN_USER" --password-stdin >/dev/null
    ok "Yönetici hesabı oluşturuldu: $ADMIN_USER"
  fi
elif [[ "$USER_COUNT" == "?" ]]; then
  warn "Yönetici hesabı kontrol edilemedi. Gerekirse: sudo orion-admin"
else
  ok "Yönetici hesabı zaten var (parolayı sıfırlamak için: sudo orion-admin --reset)"
fi

step "12/12 Kurulum raporu"
prune_releases
printf "\nSağlık kontrolü (orion-doctor):\n"
/usr/local/sbin/orion-doctor || warn "Sağlık kontrolü sorun buldu; yukarıdaki ✗ satırlarına bakın."
REPORT="$ORION_ETC/install-report.txt"
{
  echo "Orion Server Panel kurulum raporu — $(date '+%Y-%m-%d %H:%M:%S %Z')"
  echo "Sürüm:            $(cat "$ORION_CURRENT/REVISION" 2>/dev/null) ($(basename "$(readlink -f "$ORION_CURRENT")"))"
  echo "Panel adresi:     $PANEL_URL"
  echo "Node.js:          $NODE_BIN ($("$NODE_BIN" -v))"
  echo "Servisler:        orion-agent=$(systemctl is-active orion-agent) orion-api=$(systemctl is-active orion-api) orion-web=$(systemctl is-active orion-web) nginx=$(systemctl is-active nginx) $DB_SERVICE=$(systemctl is-active "$DB_SERVICE")"
  echo "Kod:              $ORION_CURRENT"
  echo "Ayarlar:          $ORION_ETC (api.env, agent.json, agent.token)"
  echo "Yedekler:         /var/backups/orion"
  echo "Günlük:           $LOG_FILE"
} >"$REPORT"
chmod 0600 "$REPORT"
echo
cat "$REPORT" | sed 's/^/    /'
echo
printf '%sKurulum tamamlandı.%s Panel: %s%s%s\n' "$C_GREEN" "$C_RESET" "$C_BOLD" "$PANEL_URL" "$C_RESET"
if [[ -n "$ADMIN_PASSWORD" ]]; then
  # Parola günlük dosyasına yazılmasın diye doğrudan terminale gösterilir; terminal yoksa
  # yalnızca root'un okuyabildiği bir dosyaya yazılır.
  if { printf '\n    Yönetici: %s   Parola: %s\n    Bu parola günlüğe kaydedilmedi; ilk girişte değiştirin.\n' "$ADMIN_USER" "$ADMIN_PASSWORD" >/dev/tty; } 2>/dev/null; then
    :
  else
    (umask 077; printf 'Kullanıcı: %s\nParola: %s\n' "$ADMIN_USER" "$ADMIN_PASSWORD" >"$ORION_ETC/initial-admin-password")
    printf '\n    Yönetici: %s — parola %s dosyasında (okuduktan sonra silin).\n' "$ADMIN_USER" "$ORION_ETC/initial-admin-password"
  fi
fi
[[ "$PANEL_URL" == *":$PANEL_PORT" ]] && printf '\n    %sTarayıcı kendinden imzalı sertifika uyarısı gösterecek. Alan adı bağlamak için:%s\n    sudo bash install.sh --domain panel.ornek.com --email siz@ornek.com\n' "$C_DIM" "$C_RESET"
exit 0
