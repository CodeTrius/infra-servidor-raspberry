# ArchiLyra — versão local para Raspberry Pi

A versão alternativa está implementada nesta pasta. O projeto original em `C:\Users\Kirlian\Desktop\Website` permanece separado.

Leia **GUIA-RASPBERRY.md** para instalar, importar os dados, criar o administrador, configurar e-mail, fazer backup e migrar posteriormente para o HD.

- `website-raspberry/`: cópia adaptada do site React, sem SDK Supabase.
- `server/`: API local, autenticação e arquivos.
- `db/001-initial.sql`: banco PostgreSQL 17 com tabelas, funções e policies.
- `deploy/`: Nginx, systemd, instalação, backup e migração para HD.
- `scripts/`: build, exportação, importação e gestão de conta local.
- `test/`: testes da API e da migração em PostgreSQL temporário.
- `release/`: pacote para transferir ao Raspberry; `LATEST.txt` indica a pasta mais recente.
- `copy-verification.json`: hashes do site original no momento da cópia.

Comandos no computador: `npm ci`, `npm --prefix website-raspberry ci`, `npm test`, `npm run build`.

A instalação no Raspberry e a importação dos dados reais ainda precisam ser executadas. A primeira depende do acesso ao aparelho; a segunda exige a conexão PostgreSQL de origem, configurada em `.env.export`. O Supabase remoto não foi alterado. Google/Facebook não estão configurados nesta versão; contas locais usam usuário/e-mail e senha. Recuperação por e-mail exige SMTP.
