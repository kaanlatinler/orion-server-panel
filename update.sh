#!/usr/bin/env bash
# Orion Server Panel — güncelleme scripti
#
# Yeni kodu içeren dizinden çalıştırın (ör. git pull sonrası):
#   cd ~/orion-server-panel && git pull && sudo bash update.sh
#
# Adımlar: yeni sürüm ayrı bir dizinde derlenir (çalışan panel etkilenmez) → panel
# veritabanı yedeklenir → migration'lar uygulanır → yeni sürüme geçilir → sağlık
# kontrolü. Yeni sürüm sağlıklı başlamazsa önceki sürüme ve (migration uygulandıysa)
# önceki veritabanı yedeğine otomatik dönülür.
#
# Seçenekler:
#   --rollback   Bir önceki derlenmiş sürüme geri döner (veritabanına dokunmaz).
set -Eeuo pipefail
umask 022

SRC_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=deploy/lib/common.sh
. "$SRC_DIR/deploy/lib/common.sh"

ROLLBACK=0
while (($#)); do
  case "$1" in
    --rollback) ROLLBACK=1; shift ;;
    -h | --help) awk 'NR > 1 && !/^#/ {exit} NR > 1' "$0"; exit 0 ;;
    *) die "Bilinmeyen seçenek: $1" ;;
  esac
done

on_error() {
  local code=$?
  ((BASH_SUBSHELL == 0)) || return 0
  printf '\n%sGüncelleme "%s" adımında durdu (çıkış kodu %s).%s\n' "$C_RED" "$CURRENT_STEP" "$code" "$C_RESET" >&2
  printf 'Çalışan sürüm değiştirilmediyse panel etkilenmedi. Ayrıntılar: %s\n' "${LOG_FILE:-}" >&2
  if [[ -n "${PANEL_DB_BACKUP:-}" && "$CURRENT_STEP" == 4/6* ]]; then
    printf 'Migration yarıda kaldıysa veritabanını şu yedekten geri yükleyebilirsiniz: %s\n' "$PANEL_DB_BACKUP" >&2
  fi
}
trap on_error ERR

require_root
acquire_lock
start_log update
[[ -L "$ORION_CURRENT" && -s "$API_ENV" ]] || die "Orion kurulumu bulunamadı. Önce: sudo bash install.sh"
PREVIOUS=$(readlink -f "$ORION_CURRENT")
# install.sh'in kurduğu Node.js'i bul (birim dosyasından).
NODE_BIN=$(awk '/^ExecStart=/{sub(/^ExecStart=/,""); print $1; exit}' /etc/systemd/system/orion-web.service)
[[ -x "$NODE_BIN" ]] || die "Node.js bulunamadı ($NODE_BIN). install.sh'i yeniden çalıştırın."
export PATH="$(dirname "$NODE_BIN"):$PATH"

load_ports

if ((ROLLBACK)); then
  step "Önceki sürüme dönülüyor"
  CUR_ID=$(basename "$PREVIOUS")
  TARGET=''
  for d in $(find "$ORION_RELEASES" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort -r); do
    if [[ "$d" < "$CUR_ID" ]]; then TARGET="$ORION_RELEASES/$d"; break; fi
  done
  [[ -n "$TARGET" ]] || die "Dönülecek önceki sürüm yok."
  switch_release "$TARGET"
  restart_services
  wait_healthy || die "Önceki sürüm de sağlıklı başlamadı. journalctl -u orion-api -n 100"
  ok "Şu an çalışan sürüm: $(basename "$TARGET")"
  warn "Veritabanı geri alınmadı. Yeni sürüm migration uyguladıysa $ORION_BACKUP_DIR altındaki panel-*.sql.gz yedeğini kullanın."
  exit 0
fi

step "1/6 Ön kontroller"
check_os
MYSQL_DEFAULTS=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("mysqlDefaultsFile") or "")' "$ORION_ETC/agent.json" 2>/dev/null || true)
ensure_go
ok "Çalışan sürüm: $(basename "$PREVIOUS") ($(cat "$PREVIOUS/REVISION" 2>/dev/null || echo '?'))"
NEW_REV=$(cd "$SRC_DIR" && git rev-parse --short HEAD 2>/dev/null || echo yerel)
info "Yeni kod: $SRC_DIR ($NEW_REV)"

step "2/6 Yeni sürüm derleniyor (panel çalışmaya devam ediyor)"
build_release "$SRC_DIR"

step "3/6 Panel veritabanı yedekleniyor"
backup_panel_db || die "Yedek alınamadan güncelleme yapılmayacak."

step "4/6 Migration'lar"
load_api_env
MIGRATIONS_BEFORE=$(cd "$PREVIOUS/apps/api" && ls prisma/migrations 2>/dev/null | grep -c '^[0-9]' || true)
MIGRATIONS_AFTER=$(cd "$RELEASE_DIR/apps/api" && ls prisma/migrations 2>/dev/null | grep -c '^[0-9]' || true)
run_migrations "$RELEASE_DIR"
MIGRATED=0
((MIGRATIONS_AFTER > MIGRATIONS_BEFORE)) && MIGRATED=1

step "5/6 Yeni sürüme geçiliyor"
switch_release "$RELEASE_DIR"
install_units
restart_services
if ! wait_healthy; then
  warn "Yeni sürüm sağlıklı başlamadı; geri alınıyor."
  if ((MIGRATED)) && [[ -n "${PANEL_DB_BACKUP:-}" ]]; then
    systemctl stop orion-api orion-web
    info "Veritabanı güncelleme öncesi yedekten geri yükleniyor…"
    MYSQL=(mysql ${MYSQL_DEFAULTS:+"--defaults-extra-file=$MYSQL_DEFAULTS"})
    # Yeni migration'ın oluşturduğu tablolar kalmasın diye veritabanı boşaltılıp yeniden kurulur
    # (kullanıcı yetkileri veritabanı adına bağlı olduğundan korunur).
    if "${MYSQL[@]}" -e "DROP DATABASE \`$PANEL_DB_NAME\`; CREATE DATABASE \`$PANEL_DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;" &&
      gunzip -c "$PANEL_DB_BACKUP" | "${MYSQL[@]}" -- "$PANEL_DB_NAME"; then
      ok "Veritabanı geri yüklendi"
    else
      warn "Veritabanı geri yüklenemedi; yedek: $PANEL_DB_BACKUP"
    fi
  fi
  switch_release "$PREVIOUS"
  install_units
  restart_services
  rm -rf -- "$RELEASE_DIR"
  wait_healthy && warn "Önceki sürüme dönüldü: $(basename "$PREVIOUS")" || warn "Önceki sürüm de başlatılamadı!"
  die "Güncelleme başarısız. Günlükler: journalctl -u orion-api -u orion-web -u orion-agent -n 100"
fi

step "6/6 Nginx yapılandırması ve temizlik"
refresh_panel_conf
prune_releases
find "$ORION_BACKUP_DIR" -maxdepth 1 -name 'panel-*.sql.gz' -mtime +30 -delete 2>/dev/null || true
/usr/local/sbin/orion-doctor >/dev/null || warn "Sağlık kontrolü sorun buldu: sudo orion-doctor"
ok "Güncel sürüm: $RELEASE_ID ($NEW_REV). Önceki sürüme dönmek için: sudo bash update.sh --rollback"
exit 0
