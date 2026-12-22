# Plano de Correção — ID Pulse

Legenda: ✅ aplicado neste repositório · 🟡 em andamento / depende de infraestrutura · ⬜ pendente

## Fase 0 — Contenção imediata (P0)

### ✅ 0.1 Criptografia de credenciais em repouso
- Novo módulo `backend/services/secrets.js` (AES-256-GCM).
- Senhas de dispositivos e token do Telegram criptografados no banco.
- Migração automática e idempotente de valores legados no start (`migrateSecrets`).
- Descriptografia centralizada em `monitor.js`, `rtsp.js` e `telegram.js`.
- Chave própria no Electron (`dataEncryptionKey` em `config.json`), com fallback documentado para `JWT_SECRET` em Docker/PM2.

**Validação:** cadastrar um dispositivo, reiniciar, confirmar que o login HTTP/SIP/RTSP continua funcionando. No banco, o campo `senha` deve começar com `enc:v1:`.

### ✅ 0.2 Backups do Telegram protegidos
- Backup diário agora é **opt-in** (padrão desligado).
- Arquivo enviado como `.db.enc` (AES-256-GCM), nunca o `.db` em texto puro.
- Restauração aceita `.db` e `.db.enc`; erro claro quando a chave não confere.
- UI atualizada para indicar backup criptografado.

**Validação:** gerar backup no Telegram, baixar o `.db.enc`, restaurar em uma instalação com a mesma chave.

### ✅ 0.3 Exposição de rede
- Electron passa a iniciar com `allowNetwork: false` (apenas `127.0.0.1`).
- Documentação de HTTPS com Caddy em `SECURITY.md`.
- `TRUST_PROXY` documentado e disponível no Compose.
- CSP habilitada no backend (allowlist para Google Fonts, inline styles e WebSocket).

**Pendente 🟡:** certificado TLS real e proxy em produção; teste de acesso LAN após habilitar.

### 🟡 0.4 Assinatura do auto-update
- Risco documentado em `SECURITY.md`.
- **Depende de certificado de code signing.** Passos:
  1. Obter certificado.
  2. Configurar `CSC_LINK` / `CSC_KEY_PASSWORD`.
  3. Mudar `verifyUpdateCodeSignature` para `true`.
  4. Publicar release assinada.

## Fase 1 — Segurança e confiabilidade (P1)

### ✅ 1.1 Invalidação de sessão
- Coluna `users.token_version` (SQLite e PostgreSQL).
- JWT carrega `tv`; middleware rejeita token com versão antiga.
- `POST /api/logout` incrementa a versão.
- Troca de senha e reset por admin incrementam a versão; troca própria devolve token novo para não derrubar a sessão atual.

**Pendente 🟡:** migrar o token de `localStorage` para cookie `HttpOnly`/`Secure` (exige ajuste de CORS/CSRF) ou usar memória + refresh token.

### ✅ 1.2 Alarmes com janela minimizada
- `backgroundThrottling: false` na `BrowserWindow`.
- Mantém timers/áudio ativos quando o app está na bandeja.

**Pendente ⬜:** mover o alarme crítico para o processo principal (main) como redundância.

### ✅ 1.3 Robustez operacional
- Chamadas abertas no banco são encerradas no start (`closeStaleCalls`).
- Rotas `/api/*` desconhecidas retornam 404 JSON.
- Relatórios semanais/diários do Telegram têm guarda contra sobreposição.
- Docker instala `iputils` + `libcap` e aplica `cap_net_raw` no `ping`.
- `go2rtc` procura binário por plataforma (`go2rtc`/`go2rtc.exe`) e aceita `GO2RTC_BIN`.
- Healthcheck do app no Docker Compose.
- `npm ci` no Dockerfile para build reproduzível.

### ✅ 1.4 Política de senha
- Criação/reset de usuário exige 8+ caracteres (backend e UI).
- Login de contas legadas com senha curta continua permitido até a troca.

**Pendente ⬜:** bloqueio progressivo por conta, 2FA opcional, histórico de senhas.

### ✅ 1.5 Testes e CI
- `backend/test/secrets.test.js` (round-trip, chave errada, migração, backup).
- Script `npm test` no backend.
- Workflow `.github/workflows/ci.yml` com testes do backend, lint e build do frontend.

## Fase 2 — Performance e escala (P2)

### ⬜ 2.1 SQLite
- Substituir `sql.js` (export/rewrite do arquivo inteiro a cada 3s) por `better-sqlite3` com WAL e transações.
- Migração de dados e teste de carga com 30–90 dias de histórico.
- Alternativa de curto prazo: persistência assíncrona + `VACUUM` periódico.

### ⬜ 2.2 Consultas e relatórios
- Paginação real e agregação em SQL para `calls` e `events`.
- Cache curto para relatórios.
- Timeout e limite de concorrência nos testes ao vivo.
- Evitar duplicação da lógica de estatísticas em `calls.js`, `telegram.js` e `telegramBot.js`.

### ⬜ 2.3 Frontend
- Dividir `App.jsx` (~815 linhas) e `Modals.jsx`/`SettingsModal.jsx`.
- Error Boundary global.
- Rotas reais/deep link.
- Remover dependência de Google Fonts (offline) ou empacotar a fonte.

### ⬜ 2.4 Observabilidade e manutenção
- Logs estruturados com rotação.
- Métricas (latência dos ciclos, fila, erros por dispositivo).
- Expurgo/retenção de `audit_logs`, backups `.backup-antes-*` e relatórios antigos.
- Migrations versionadas (hoje são `CREATE TABLE IF NOT EXISTS` + `ALTER` pontual).

### ⬜ 2.5 Dependências
- Atualizar/substituir `xlsx@0.18.5` (versão antiga com CVEs; uso atual é só exportação).
- Rodar `npm audit` no CI.

## Fase 3 — Produto (opcional)

- 2FA para administradores.
- Rotação de chaves com re-criptografia.
- Modo multi-instância (hoje `activeCalls`, sessões SIP e rate limit são em memória).
- Auditoria de login (sucesso/falha) e de acesso a vídeo.
- Testes E2E do fluxo de alarme (VPN cai → banner → som → Telegram → retorno).

## Como validar o que já foi aplicado

```bash
# Backend
npm test --prefix backend

# Frontend
npm run lint --prefix frontend
npm run build --prefix frontend

# Docker
docker compose build
docker compose up -d
curl http://localhost:3001/api/health
```

Checklist manual:

1. Subir o backend com `DATA_ENCRYPTION_KEY` definida.
2. Verificar no banco que `devices.senha` e `settings.telegram_bot_token` começam com `enc:v1:`.
3. Testar refresh/SIP/reboot de um dispositivo.
4. Fazer backup no Telegram e restaurar o `.db.enc`.
5. Fazer logout e confirmar que o token antigo retorna 401.
6. Minimizar o app na bandeja e confirmar que o alarme sonoro continua tocando.
7. Acessar uma rota `/api/inexistente` e receber 404 JSON.

## Rollback

- O código aceita dados legados em texto puro; para reverter a criptografia, basta manter o código antigo e restaurar um backup `.db` anterior.
- Backups `.db.enc` só abrem com a chave correta. Guarde a chave fora do servidor.
- A mudança de `allowNetwork` padrão não altera instalações existentes (o `config.json` já gravado é respeitado).
