#!/usr/bin/env bash
set -Eeuo pipefail
[[ $EUID -eq 0 ]] || { echo "Execute com sudo."; exit 1; }
PACKAGE="$(cd -- "$(dirname -- "$0")/.." && pwd)"
SITE_URL="${1:-http://raspberrypi.local}"
[[ "$SITE_URL" =~ ^https?://[a-zA-Z0-9.-]+(:[0-9]+)?$ ]] || { echo "Informe somente a origem do site: http://IP ou https://dominio"; exit 1; }
[[ -f "$PACKAGE/site/index.html" ]] || { echo "Compile no computador com npm run build e transfira o pacote release."; exit 1; }
[[ ! -e /opt/localserver && ! -e /etc/localserver.env ]] || { echo "Instalação existente encontrada. Não sobrescrevi."; exit 1; }
. /etc/os-release
[[ "$VERSION_ID" == 13 ]] || { echo "Este instalador foi preparado para Debian/Raspberry Pi OS 13 (trixie)."; exit 1; }
ARCH="$(dpkg --print-architecture)"
[[ "$ARCH" == armhf || "$ARCH" == arm64 || "$ARCH" == amd64 ]] || { echo "Arquitetura não validada: $ARCH"; exit 1; }
apt-get update
apt-get install -y nodejs npm postgresql-17 nginx ngspice rsync curl openssl
[[ "$(node -p 'Number(process.versions.node.split(".")[0])')" -ge 22 ]] || { echo "Node.js 22 ou superior é necessário."; exit 1; }
systemctl enable --now postgresql
SERVER_VERSION="$(runuser -u postgres -- psql -XAtqc 'SHOW server_version_num')"
[[ "$SERVER_VERSION" -ge 170000 && "$SERVER_VERSION" -lt 180000 ]] || { echo "O PostgreSQL acessível precisa ser da versão 17. Verifique pg_lsclusters."; exit 1; }
if [[ "$(runuser -u postgres -- psql -XAtqc "SELECT count(*) FROM pg_database WHERE datname='localserver'")" != 0 ]]; then
    echo "Banco localserver já existe. Não sobrescrevi."; exit 1
fi
if [[ "$(runuser -u postgres -- psql -XAtqc "SELECT count(*) FROM pg_roles WHERE rolname LIKE 'localserver_%'")" != 0 ]]; then
    echo "Roles localserver já existem. Verifique uma instalação anterior."; exit 1
fi
id localserver >/dev/null 2>&1 || useradd --system --home-dir /var/lib/localserver --shell /usr/sbin/nologin localserver
install -d -m 0755 /opt/localserver
rsync -a --exclude=node_modules --exclude=.env --exclude=.env.export --exclude=export --exclude=release "$PACKAGE/" /opt/localserver/
cd /opt/localserver
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
chown -R root:root /opt/localserver
chmod -R a+rX /opt/localserver
install -d -o localserver -g localserver -m 0700 /var/lib/localserver/uploads
install -d -m 0700 /var/backups/localserver
runuser -u postgres -- createdb localserver
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d localserver -f /opt/localserver/db/001-initial.sql
API_PASSWORD="$(openssl rand -hex 32)"
AUTH_PASSWORD="$(openssl rand -hex 32)"
SESSION_SECRET="$(openssl rand -hex 48)"
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d localserver <<SQL
ALTER ROLE localserver_api PASSWORD '$API_PASSWORD';
ALTER ROLE localserver_auth PASSWORD '$AUTH_PASSWORD';
REVOKE CONNECT ON DATABASE localserver FROM PUBLIC;
GRANT CONNECT ON DATABASE localserver TO localserver_api,localserver_auth;
SQL
umask 077
cat > /etc/localserver.env <<ENV
PORT=3001
HOST=127.0.0.1
PUBLIC_SITE_URL=$SITE_URL
DATABASE_URL=postgresql://localserver_api:$API_PASSWORD@127.0.0.1:5432/localserver
AUTH_DATABASE_URL=postgresql://localserver_auth:$AUTH_PASSWORD@127.0.0.1:5432/localserver
SESSION_SECRET=$SESSION_SECRET
COOKIE_SECURE=false
UPLOAD_DIR=/var/lib/localserver/uploads
ALLOW_REGISTRATION=false
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASSWORD=
SMTP_FROM=
ENV
unset API_PASSWORD AUTH_PASSWORD SESSION_SECRET
if [[ "$SITE_URL" == https://* ]]; then
    sed -i 's/COOKIE_SECURE=false/COOKIE_SECURE=true/' /etc/localserver.env
fi
install -m 0644 /opt/localserver/deploy/localserver*.service /opt/localserver/deploy/localserver*.timer /etc/systemd/system/
if [[ -e /etc/nginx/sites-enabled/default ]]; then
    cp -L /etc/nginx/sites-enabled/default /var/backups/localserver/nginx-default-before-install.conf
    unlink /etc/nginx/sites-enabled/default
fi
install -m 0644 /opt/localserver/deploy/nginx.conf /etc/nginx/sites-available/localserver
ln -s /etc/nginx/sites-available/localserver /etc/nginx/sites-enabled/localserver
nginx -t
systemctl daemon-reload
systemctl enable --now localserver localserver-publish.timer localserver-backup.timer nginx
systemctl reload nginx
for attempt in {1..20}; do
    if curl -fsS http://127.0.0.1:3001/api/health >/dev/null; then
        echo "API e banco respondendo. Site: $SITE_URL"
        echo "Importe os dados ANTES de criar contas locais. Leia /opt/localserver/README.md."
        exit 0
    fi
    sleep 1
done
echo "A API não respondeu. Consulte journalctl -u localserver -n 60."
exit 1
