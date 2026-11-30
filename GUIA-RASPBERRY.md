# ArchiLyra no Raspberry Pi — instalação nativa

Este pacote substitui as funções usadas pelo site por Nginx, Node.js 22+ e PostgreSQL 17. Não instala Supabase nem Docker. O alvo é Raspberry Pi 3 Model B com Raspberry Pi OS/Debian 13 Trixie de 32 bits, inclusive a edição com interface gráfica.

O código original em C:\Users\Kirlian\Desktop\Website permanece intacto. O desenvolvimento desta versão ocorre em LocalServer e website-raspberry.

## O que está implementado

- Site React compilado no computador, servido como arquivos estáticos pelo Nginx.
- API local para consultas, edição de conteúdo, projetos, categorias, comentários, favoritos, progresso, tempo de estudo e estatísticas.
- Contas locais, senhas bcrypt, cookies HttpOnly, sessões persistentes no PostgreSQL, logout e redefinição de senha.
- PostgreSQL com as 15 tabelas do inventário, chaves, índices, SQL e policies adaptadas. O backup de fórmulas é preservado, sem ser exposto pela API.
- Arquivos locais nos quatro buckets existentes, limite de 200 MiB por envio e verificação de proprietário nas exclusões.
- Simulador ngspice nativo, com uma simulação por vez e limite de tempo.
- Publicação agendada por systemd a cada minuto, início automático e reinício da API em caso de falha.
- Exportação de dados/contas/arquivos e importação transacional com conferência de integridade, preservação dos IDs e reescrita dos links.
- Backup diário às 03:30 no horário configurado no Raspberry, com pequena variação para o início.
- Transferência posterior do banco, uploads e backups para um HD ext4 já montado.

Google/Facebook não estão configurados: os botões foram removidos desta cópia. Contas existentes sem senha, como contas criadas por OAuth, precisarão de senha local. Recuperação por e-mail requer SMTP. O cadastro está desativado por padrão; ao ativá-lo, a conta local fica disponível imediatamente, sem confirmação de e-mail. Contas importadas não confirmadas, excluídas ou bloqueadas continuam sem acesso; a importação não as reativa.

Vídeos incorporados, serviços de terceiros e ferramentas que já carregavam recursos externos continuam dependendo desses serviços. Esta migração elimina a dependência do Supabase para os serviços do site; não transforma todo conteúdo da internet em conteúdo offline.

## 1. Pacote pronto no Windows

O pacote preparado fica em release/. O arquivo release/LATEST.txt identifica a pasta mais recente. Transfira apenas o pacote, sem node_modules do Windows.

Para gerar novamente após uma edição:

    cd C:\Users\Kirlian\Desktop\LocalServer
    npm ci
    npm --prefix website-raspberry ci
    npm test
    npm run build

No PowerShell, compacte e transfira. Substitua USUARIO e IP_DO_RASPBERRY pelos seus dados:

    $pacoteLocal = (Get-Content .\release\LATEST.txt -Raw).Trim()
    tar -czf .\release\archilyra-raspberry.tar.gz -C $pacoteLocal .
    scp .\release\archilyra-raspberry.tar.gz USUARIO@IP_DO_RASPBERRY:/tmp/

O SSH precisa estar habilitado no Raspberry. Também é possível transferir o arquivo por pendrive.

## 2. Instalar no Raspberry, ainda sem HD

No terminal do Raspberry:

    mkdir -p ~/archilyra-local
    tar -xzf /tmp/archilyra-raspberry.tar.gz -C ~/archilyra-local
    cd ~/archilyra-local
    sudo bash deploy/install.sh http://IP_DO_RASPBERRY

Use o endereço pelo qual abrirá o site. A API aceita alterações somente a partir dessa origem, para proteger as sessões. Para desenvolvimento local com Vite, configure PUBLIC_SITE_URL=http://localhost:5173 no .env da API.

O instalador usa pacotes do Debian, cria um banco dedicado localserver, roles com permissões limitadas e credenciais aleatórias em /etc/localserver.env. A API escuta somente em 127.0.0.1:3001. O Nginx oferece o site na porta 80. O serviço usa o usuário localserver, sem privilégios de administrador.

A página padrão do Nginx é guardada em /var/backups/localserver/nginx-default-before-install.conf. O instalador recusa sobrescrever uma instalação ou banco localserver existente.

A interface gráfica do Raspberry não é desativada. Compile no computador e reserve o Raspberry para servir o site; sua RAM é limitada. O desempenho com seus dados e tráfego reais precisa ser medido no aparelho.

## 3. Escolher: importar o site atual ou começar vazio

Para preservar o site atual, importe ANTES de criar qualquer conta local. O importador exige banco vazio e recusa sobrescrever dados existentes.

### Exportar do Supabase, no Windows

Copie .env.export.example para .env.export e preencha somente no computador:

- SOURCE_DATABASE_URL: connection string PostgreSQL do seu projeto, com senha do banco e leitura em public, auth e storage. O botão Connect do Supabase fornece a string; em rede IPv4, use o session pooler.
- SOURCE_STORAGE_URL: https://hxrznwmxaazhnysmytwz.supabase.co
- SOURCE_CA_FILE: opcional, caminho do certificado CA obtido no painel do projeto se o certificado não for reconhecido pelo computador. O exportador verifica TLS.

Não use a chave anon como senha do PostgreSQL. Caracteres reservados da senha precisam estar codificados na URL. Não envie as credenciais no chat.

    node --env-file=.env.export scripts/export.mjs

A exportação usa uma transação de leitura consistente para os registros e depois baixa os arquivos públicos dos quatro buckets. Evite editar o site durante a exportação, pois o armazenamento de arquivos não participa da transação do PostgreSQL. O Supabase de origem não é alterado.

A pasta de saída contém snapshot.json e files/. Snapshot só é gravado após concluir os downloads. Exportações interrompidas não devem ser importadas. O snapshot contém e-mails e hashes de senha: mantenha-o privado. Sessões antigas não são migradas; os usuários farão login novamente.

Compacte a pasta concluída e transfira, substituindo PASTA_EXPORTADA:

    tar -czf .\export\dados-supabase.tar.gz -C PASTA_EXPORTADA .
    scp .\export\dados-supabase.tar.gz USUARIO@IP_DO_RASPBERRY:/tmp/

### Importar no Raspberry

    sudo install -d -o postgres -g postgres -m 700 /var/lib/localserver/importacao
    sudo chown postgres:postgres /tmp/dados-supabase.tar.gz
    sudo chmod 600 /tmp/dados-supabase.tar.gz
    sudo -u postgres tar -xzf /tmp/dados-supabase.tar.gz -C /var/lib/localserver/importacao
    sudo bash /opt/localserver/deploy/import-data.sh /var/lib/localserver/importacao

A API é parada durante a importação e reiniciada ao final. Os IDs e as funções de administrador existentes são preservados. Nomes de usuário ausentes são derivados do nome do perfil e recebem sufixos quando necessário. O login por e-mail continua disponível. Senhas bcrypt exportadas continuam válidas; quem não possuía senha pode usar a recuperação configurada ou a redefinição local abaixo.

A importação inclui contacts, progressos e visualizações. Os endereços do armazenamento do projeto dentro dos registros são convertidos para /files/. As chaves estrangeiras são conferidas ao concluir a transação. Falhas revertem os registros e removem apenas os arquivos criados pela tentativa.

### Começar vazio

Em vez da importação, crie uma conta administradora:

    cd /opt/localserver
    sudo -u postgres node scripts/manage-user.mjs create-admin SEU_EMAIL seu_usuario

O terminal pede e confirma a senha sem exibi-la. A conta é criada no banco local.

Para redefinir a senha de uma conta local já existente, inclusive uma conta OAuth importada:

    cd /opt/localserver
    sudo -u postgres node scripts/manage-user.mjs reset-password SEU_EMAIL

Esse comando invalida as sessões antigas; ele não reativa uma conta bloqueada.

## 4. Configurar cadastro e e-mail

    sudo nano /etc/localserver.env

Para permitir novos cadastros, altere ALLOW_REGISTRATION=true. Para recuperação de senha por e-mail, preencha SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD e SMTP_FROM. Porta 465 usa TLS direto; porta 587 usa STARTTLS quando oferecido pelo servidor. Após editar:

    sudo systemctl restart localserver

A alteração de e-mail de uma conta não está disponível na interface desta versão. Nome, senha, fuso e meta de estudo podem ser atualizados no perfil.

## 5. Validar no Raspberry

    curl http://127.0.0.1:3001/api/health
    sudo systemctl status localserver --no-pager
    sudo nginx -t
    sudo systemctl list-timers 'localserver-*'
    sudo journalctl -u localserver -n 60 --no-pager

Abra http://IP_DO_RASPBERRY, faça login, abra uma aula, edite um registro de teste, envie um arquivo e confirme a persistência após reiniciar o aparelho.

A configuração inicial usa a rede local. Para acesso pela internet, ainda será necessário configurar domínio/DNS, acesso à rede (incluindo eventual CGNAT) e HTTPS. Configure um certificado válido no Nginx antes de usar https:// no PUBLIC_SITE_URL e COOKIE_SECURE=true. Não exponha a porta 5432 do PostgreSQL nem a porta 3001 da API no roteador.

## 6. Backups e recuperação

Para um backup manual:

    sudo bash /opt/localserver/deploy/backup.sh

Cada pasta em /var/backups/localserver contém database.dump, uploads.tar, localserver.env, SHA256SUMS e o marcador COMPLETE. A API para brevemente durante a cópia para manter banco e arquivos coerentes. O banco PostgreSQL permanece ligado. Backups incompletos não recebem COMPLETE.

Os backups não são apagados automaticamente. O script interrompe a cópia se faltar espaço, preservando uma margem de 512 MiB. Acompanhe o espaço do cartão e mantenha cópias fora do Raspberry; depois transfira os backups para o HD. Um backup no mesmo disco não protege contra defeito físico desse disco.

Restaure primeiro em um banco separado para verificar o arquivo, mantendo as roles criadas pelo instalador:

    sudo -u postgres createdb localserver_restore_test
    sudo -u postgres pg_restore --exit-on-error --single-transaction -d localserver_restore_test < /CAMINHO/DO/BACKUP/database.dump

Se o backup estiver em pasta acessível apenas ao root, execute a linha de restauração em um terminal aberto com sudo -i, para que o redirecionamento consiga ler o arquivo.

Para recuperar a instalação em uso, pare API e timers, faça uma cópia do estado atual, restaure o dump no banco localserver com pg_restore --clean --if-exists --exit-on-error --single-transaction e restaure uploads.tar em uma pasta vazia destinada aos uploads. Ajuste o proprietário para localserver:localserver. Não mescle arquivos antigos com a restauração. Mantenha /etc/localserver.env da instalação atual quando suas credenciais de banco continuarem válidas. Em outro sistema, recrie primeiro as roles pelo instalador; o dump do banco não inclui roles globais nem suas senhas.

O original Website e o projeto Supabase continuam disponíveis para voltar a usar o site anterior. Nenhum comando deste pacote cancela ou apaga o projeto remoto.

## 7. Quando conectar o HD

O script não formata discos. Prepare um volume ext4, descubra o UUID e monte-o de forma persistente em /mnt/website-data. Exemplo de entrada em /etc/fstab, substituindo UUID_REAL:

    UUID=UUID_REAL /mnt/website-data ext4 defaults,noatime,nofail,x-systemd.device-timeout=10s 0 2

Valide antes de migrar:

    sudo mkdir -p /mnt/website-data
    sudo mount -a
    findmnt /mnt/website-data
    df -h /mnt/website-data

Então:

    sudo bash /opt/localserver/deploy/move-to-hdd.sh /mnt/website-data

O procedimento faz backup, para os serviços, copia o cluster PostgreSQL 17/main, uploads e backups, altera data_directory e adiciona dependência de montagem aos serviços. A versão antiga do banco fica em /var/lib/postgresql/17/main; os diretórios antigos de uploads e backups recebem o sufixo before-hdd-DATA. Nada é formatado ou apagado.

O script exige um cluster dedicado: se houver outros bancos além de postgres e localserver, ele cancela. Depois confirme SHOW data_directory, abra o site e reinicie o Raspberry para testar a montagem. Se o HD faltar, os serviços devem falhar em vez de criar dados novos no cartão.

Se a transferência falhar após parar os serviços, não apague os originais. Restaure o postgresql.conf salvo no destino, volte os links de uploads/backups aos diretórios before-hdd correspondentes e remova somente os arquivos de configuração hdd.conf/hdd-write.conf criados em /etc/systemd/system. Execute systemctl daemon-reload e reinicie o cluster e os serviços. Procure ajuda antes disso se já houve novas gravações no HD: voltar ao original antigo perderia essas gravações.

Use alimentação estável para o Raspberry e o HD. O comportamento elétrico e o desempenho do USB precisam ser conferidos com o disco conectado.

## Verificações realizadas e limites

- Esquema, policies e funções executados em PostgreSQL via PGlite temporário.
- Testes da API: autenticação, permissões, consultas, favoritos, progresso, arquivos, sessões persistentes, recuperação e migração com rollback.
- Compilação do site no Windows e teste real em Edge com dados fictícios.
- Sintaxe dos scripts Bash conferida.
- Nenhum comando de instalação, importação ou migração de HD foi executado no Raspberry nesta conversa. O IP/acesso SSH ainda não foi informado.
- Nenhuma exportação real foi realizada: falta configurar a conexão PostgreSQL de origem.
- SMTP, ngspice nativo, systemd, Nginx e desempenho no hardware precisam da verificação final no Raspberry.

Referências: [PostgreSQL 17 — RLS](https://www.postgresql.org/docs/17/ddl-rowsecurity.html), [backup lógico](https://www.postgresql.org/docs/17/backup-dump.html), [Node.js no Debian Trixie](https://packages.debian.org/trixie/nodejs), [pg_conftool](https://manpages.debian.org/trixie/postgresql-common/pg_conftool.1.en.html).
