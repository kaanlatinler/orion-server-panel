#!/usr/bin/env bash
# Orion Server Panel — kaldırma scripti
#
#   sudo bash uninstall.sh              # paneli kaldırır, tüm verileri korur
#   sudo bash uninstall.sh --purge      # panelin kendi ayarlarını ve veritabanını da siler
#
# Her iki durumda da SİLİNMEZ: web siteleri ve dosyaları (/var/www ve diğerleri), sitelerin
# Nginx yapılandırmaları, SSL sertifikaları, MySQL/MariaDB/PostgreSQL veritabanları (panelin
# kendi veritabanı dışında), panelden yayınlanan Node.js/Python uygulamaları (çalışmaya devam
# eder), kurulu paketler, UFW kuralları ve /var/backups/orion altındaki yedekler.
#
# Seçenekler:
#   --purge   /etc/orion, /var/lib/orion, /var/log/orion, orion kullanıcısı ve orion_panel
#             veritabanı da silinir. Veritabanının son yedeği /var/backups/orion altına alınır.
#   --yes     Onay sormaz.
set -Eeuo pipefail
umask 022

SRC_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=deploy/lib/common.sh
. "$SRC_DIR/deploy/lib/common.sh"

PURGE=0
YES=0
while (($#)); do
  case "$1" in
    --purge) PURGE=1; shift ;;
    --yes) YES=1; shift ;;
    -h | --help) awk 'NR > 1 && !/^#/ {exit} NR > 1' "$0"; exit 0 ;;
    *) die "Bilinmeyen seçenek: $1 (yardım: --help)" ;;
  esac
done
trap 'code=$?; ((BASH_SUBSHELL)) || printf "\n%sKaldırma \"%s\" adımında durdu (çıkış kodu %s). Script yeniden çalıştırılabilir.%s\n" "$C_RED" "$CURRENT_STEP" "$code" "$C_RESET" >&2' ERR

require_root
acquire_lock

# Panelden yayınlanan uygulamalar: birimleri panelin Node.js sürümünü ve ayar dosyalarını kullanabilir.
mapfile -t APP_UNITS < <(find /etc/systemd/system -maxdepth 1 -name 'orion-app-*.service' -printf '%f\n' 2>/dev/null | sort)

step "Kaldırılacaklar"
info "Servisler: orion-agent, orion-api, orion-web"
info "Program dosyaları: $ORION_ROOT, /usr/local/sbin/orion-admin, /usr/local/sbin/orion-doctor"
info "Panelin Nginx dosyası: $NGINX_PANEL_CONF"
if ((PURGE)); then
  warn "--purge: $ORION_ETC, $ORION_LIB, $ORION_LOG_DIR ve orion_panel veritabanı da silinecek"
else
  info "Korunacak: $ORION_ETC (ayarlar) ve orion_panel veritabanı; yeniden kurulumda kullanılır"
fi
((${#APP_UNITS[@]} == 0)) || info "Çalışmaya devam edecek uygulamalar: ${APP_UNITS[*]}"
if ((!YES)); then
  [[ -t 0 ]] || die "Onay alınamıyor; etkileşimsiz kullanım için --yes verin."
  read -r -p "    Devam etmek için KALDIR yazın: " answer
  [[ "$answer" == KALDIR ]] || die "Vazgeçildi; hiçbir şey değiştirilmedi."
fi

if ((PURGE)) && [[ -s "$API_ENV" ]]; then
  step "Panel veritabanı yedekleniyor"
  MYSQL_DEFAULTS=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("mysqlDefaultsFile") or "")' "$AGENT_JSON" 2>/dev/null || true)
  DB=$(env_get DATABASE_URL | sed -E 's#.*/([^/?]+)(\?.*)?$#\1#')
  DB_USER=$(env_get DATABASE_URL | sed -E 's#^mysql://([^:]+):.*#\1#')
  backup_panel_db || die "Panel veritabanı yedeklenemedi; hiçbir şey silinmedi. MySQL root erişimini düzeltip yeniden deneyin ya da --purge olmadan kaldırın."
fi

step "Servisler durduruluyor"
for u in orion-web orion-api orion-agent; do
  systemctl disable --now "$u" >/dev/null 2>&1 || true
  if [[ -f "/etc/systemd/system/$u.service" ]] && grep -q "^$ORION_MARKER" "/etc/systemd/system/$u.service"; then rm -f "/etc/systemd/system/$u.service"; fi
done
systemctl daemon-reload
ok "Panel servisleri kaldırıldı"

step "Nginx yapılandırması"
if [[ -f "$NGINX_PANEL_CONF" ]] && grep -q "^$ORION_MARKER" "$NGINX_PANEL_CONF"; then
  rm -f "$NGINX_PANEL_LINK" "$NGINX_PANEL_CONF"
  if nginx -t >/dev/null 2>&1; then
    systemctl reload nginx || true
    ok "Panelin adresi kaldırıldı; diğer siteler yayında"
  else
    warn "Nginx testi başarısız (panelden bağımsız bir sorun olabilir): sudo nginx -t"
  fi
else
  info "Panelin Nginx dosyası yok; dokunulmadı"
fi

step "Program dosyaları"
rm -f /usr/local/sbin/orion-admin /usr/local/sbin/orion-doctor
rm -rf --one-file-system -- "$ORION_RELEASES" "$ORION_TOOLCHAIN" "$ORION_CACHE"
rm -f "$ORION_CURRENT"
if ((${#APP_UNITS[@]})) && [[ -d "$ORION_ROOT/runtimes" ]]; then
  info "$ORION_ROOT/runtimes korundu (uygulamalar bu Node.js sürümlerini kullanıyor)"
else
  rm -rf --one-file-system -- "$ORION_ROOT/runtimes"
fi
rmdir "$ORION_ROOT" 2>/dev/null || true
ok "Program dosyaları silindi"

if ((PURGE)); then
  step "Panel verileri siliniyor"
  if [[ -n "${PANEL_DB_NAME:-}" && "${DB_USER:-}" =~ ^[A-Za-z0-9_]+$ ]]; then
    MYSQL=(mysql ${MYSQL_DEFAULTS:+"--defaults-extra-file=$MYSQL_DEFAULTS"})
    "${MYSQL[@]}" -e "DROP DATABASE IF EXISTS \`$PANEL_DB_NAME\`;"
    if [[ "$DB_USER" != root ]]; then
      "${MYSQL[@]}" -e "DROP USER IF EXISTS '$DB_USER'@'localhost', '$DB_USER'@'127.0.0.1';"
    fi
    ok "$PANEL_DB_NAME veritabanı silindi (yedek: $PANEL_DB_BACKUP)"
  fi
  if ((${#APP_UNITS[@]})); then
    find "$ORION_ETC" -mindepth 1 -maxdepth 1 ! -name apps -exec rm -rf --one-file-system -- {} +
    info "$ORION_ETC/apps korundu (uygulamaların ortam değişkenleri)"
  else
    rm -rf --one-file-system -- "$ORION_ETC"
  fi
  rm -rf --one-file-system -- "$ORION_LIB" "$ORION_LOG_DIR"
  userdel "$ORION_USER" 2>/dev/null || true
  groupdel "$ORION_USER" 2>/dev/null || true
  ok "Ayarlar ve panel kullanıcısı silindi"
fi

printf '\n%sOrion kaldırıldı.%s Yedekler duruyor: %s\n' "$C_GREEN" "$C_RESET" "$ORION_BACKUP_DIR"
((PURGE)) || printf '    Yeniden kurmak için: sudo bash install.sh (ayarlar ve panel verisi kullanılır)\n'
exit 0
