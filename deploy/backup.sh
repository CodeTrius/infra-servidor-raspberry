#!/usr/bin/env bash
set -Eeuo pipefail
[[ $EUID -eq 0 ]] || { echo "Execute com sudo."; exit 1; }
exec 9>/run/localserver-backup.lock
flock -n 9 || { echo "Backup em andamento."; exit 1; }
ROOT=/var/backups/localserver
install -d -m 0700 "$ROOT"
DB_SIZE="$(runuser -u postgres -- psql -XAt -d localserver -c "SELECT pg_database_size(current_database())")"
UPLOAD_SIZE="$(du -sb /var/lib/localserver/uploads/ | cut -f1)"
FREE="$(df -B1 --output=avail "$ROOT" | tail -n1 | tr -d ' ')"
NEEDED=$((DB_SIZE + UPLOAD_SIZE + 536870912))
[[ "$FREE" -gt "$NEEDED" ]] || { echo "Espaço insuficiente para backup com margem de 512 MiB."; exit 1; }
TARGET="$ROOT/$(date +%Y%m%d-%H%M%S)"
mkdir -m 0700 "$TARGET"
WAS_ACTIVE=0
systemctl is-active --quiet localserver && WAS_ACTIVE=1
resume() { if [[ "$WAS_ACTIVE" == 1 ]]; then systemctl start localserver; fi; }
trap resume EXIT
systemctl stop localserver
runuser -u postgres -- pg_dump -Fc localserver > "$TARGET/database.dump"
tar -C /var/lib/localserver/uploads -cf "$TARGET/uploads.tar" .
cp /etc/localserver.env "$TARGET/localserver.env"
sha256sum "$TARGET/database.dump" "$TARGET/uploads.tar" > "$TARGET/SHA256SUMS"
touch "$TARGET/COMPLETE"
echo "Backup completo: $TARGET"
