#!/usr/bin/env bash
# Moves the dedicated PostgreSQL 17/main cluster and uploads to an already mounted ext4 disk.
# Does not format disks or write /etc/fstab. Original directories are retained.
set -Eeuo pipefail
[[ $EUID -eq 0 ]] || { echo "Execute com sudo."; exit 1; }
MOUNT="${1:-}"
[[ "$MOUNT" == /mnt/* && "$MOUNT" != *" "* && "$MOUNT" != *".."* ]] || { echo "Uso: sudo bash move-to-hdd.sh /mnt/website-data"; exit 1; }
MOUNT="$(realpath -e -- "$MOUNT")"
mountpoint -q "$MOUNT" || { echo "O HD precisa estar montado neste caminho."; exit 1; }
[[ "$(findmnt -n -o FSTYPE --target "$MOUNT")" == ext4 ]] || { echo "Use um volume ext4 já preparado."; exit 1; }
findmnt --fstab --target "$MOUNT" >/dev/null || { echo "Configure primeiro a montagem persistente em /etc/fstab."; exit 1; }
TARGET="$MOUNT/localserver"
[[ ! -e "$TARGET" && ! -L /var/lib/localserver/uploads && ! -L /var/backups/localserver ]] || { echo "Migração já iniciada ou destino existente."; exit 1; }
DATA="$(runuser -u postgres -- psql -XAtqc 'SHOW data_directory')"
[[ "$DATA" == /var/lib/postgresql/17/main ]] || { echo "Cluster diferente do esperado: $DATA"; exit 1; }
OTHERS="$(runuser -u postgres -- psql -XAtqc "SELECT count(*) FROM pg_database WHERE NOT datistemplate AND datname NOT IN ('postgres','localserver')")"
[[ "$OTHERS" == 0 ]] || { echo "Existem outros bancos neste cluster. Migração automática cancelada."; exit 1; }
FREE="$(df -B1 --output=avail "$MOUNT" | tail -n1 | tr -d ' ')"
REQUIRED="$(du -sb "$DATA" /var/lib/localserver/uploads /var/backups/localserver | awk '{sum+=$1} END {printf "%.0f",sum+1073741824}')"
[[ "$FREE" -gt "$REQUIRED" ]] || { echo "Espaço insuficiente no HD."; exit 1; }
bash /opt/localserver/deploy/backup.sh
systemctl stop localserver-backup.timer localserver-publish.timer localserver
pg_ctlcluster 17 main stop
echo "Serviços parados. Se houver erro a partir daqui, mantenha os diretórios originais e siga o procedimento de recuperação do README."
install -d -m 0755 "$TARGET"
install -d -o postgres -g postgres -m 0700 "$TARGET/postgresql"
install -d -o localserver -g localserver -m 0700 "$TARGET/uploads"
install -d -m 0700 "$TARGET/backups"
rsync -aH "$DATA/" "$TARGET/postgresql/"
rsync -aH /var/lib/localserver/uploads/ "$TARGET/uploads/"
rsync -aH /var/backups/localserver/ "$TARGET/backups/"
STAMP="$(date +%Y%m%d-%H%M%S)"
cp /etc/postgresql/17/main/postgresql.conf "$TARGET/postgresql.conf.before-hdd"
pg_conftool 17 main set data_directory "$TARGET/postgresql"
mv /var/lib/localserver/uploads "/var/lib/localserver/uploads.before-hdd-$STAMP"
mv /var/backups/localserver "/var/backups/localserver.before-hdd-$STAMP"
ln -s "$TARGET/uploads" /var/lib/localserver/uploads
ln -s "$TARGET/backups" /var/backups/localserver
for UNIT in localserver postgresql@17-main localserver-backup; do
    install -d "/etc/systemd/system/$UNIT.service.d"
    printf '[Unit]\nRequiresMountsFor=%s\n' "$TARGET" > "/etc/systemd/system/$UNIT.service.d/hdd.conf"
done
install -d /etc/systemd/system/localserver.service.d
printf '[Service]\nReadWritePaths=%s/uploads\n' "$TARGET" > /etc/systemd/system/localserver.service.d/hdd-write.conf
systemctl daemon-reload
systemctl start postgresql@17-main
systemctl start localserver localserver-publish.timer localserver-backup.timer
runuser -u postgres -- psql -XAtqc 'SHOW data_directory'
echo "Migração concluída. Originais preservados; confirme o site e reinicie o Raspberry para testar a montagem."
