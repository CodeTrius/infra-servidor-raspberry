#!/usr/bin/env bash
set -Eeuo pipefail
[[ $EUID -eq 0 ]] || { echo "Execute com sudo."; exit 1; }
SOURCE="${1:-}"
[[ -f "$SOURCE/snapshot.json" ]] || { echo "Informe a pasta que contém snapshot.json e files/."; exit 1; }
SOURCE="$(realpath -e -- "$SOURCE")"
runuser -u postgres -- test -r "$SOURCE/snapshot.json" || { echo "O usuário postgres precisa poder ler a pasta exportada."; exit 1; }
UPLOADS="$(realpath -e /var/lib/localserver/uploads)"
[[ "$UPLOADS" == /var/lib/localserver/uploads || "$UPLOADS" == /mnt/*/localserver/uploads ]] || { echo "Diretório de uploads inesperado."; exit 1; }
exec 9>/run/localserver-backup.lock
flock -n 9 || { echo "Backup em andamento."; exit 1; }
ACTIVE=()
for UNIT in localserver localserver-publish.timer localserver-backup.timer; do
    if systemctl is-active --quiet "$UNIT"; then ACTIVE+=("$UNIT"); fi
done
finish() {
    chown -R localserver:localserver "$UPLOADS"
    if [[ ${#ACTIVE[@]} -gt 0 ]]; then systemctl start "${ACTIVE[@]}"; fi
}
trap finish EXIT
systemctl stop localserver localserver-publish.timer localserver-backup.timer
chown -R postgres:postgres "$UPLOADS"
runuser -u postgres -- env UPLOAD_DIR="$UPLOADS" node /opt/localserver/scripts/import.mjs "$SOURCE"
