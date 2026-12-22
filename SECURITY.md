# Segurança — ID Pulse

Este documento descreve as chaves, o modelo de proteção atual e o que ainda precisa ser feito antes de expor o sistema fora da rede local.

## 1. Chaves criptográficas

| Variável | Uso | Onde fica |
|---|---|---|
| `JWT_SECRET` | Assinatura dos tokens de sessão | `config.json` (Electron) ou `.env` (Docker/PM2) |
| `DATA_ENCRYPTION_KEY` | Criptografia das senhas de dispositivos e do token do Telegram (AES-256-GCM) | `config.json` (Electron) ou `.env` |
| `BACKUP_ENCRYPTION_KEY` | Criptografia dos backups `.db.enc` enviados ao Telegram | Opcional; se vazio, usa `DATA_ENCRYPTION_KEY` |

Regras:

1. **Nunca troque `DATA_ENCRYPTION_KEY` sem migrar os dados.** Se ela mudar, as senhas dos dispositivos e o token do Telegram ficam ilegíveis e precisam ser recadastrados.
2. Guarde uma cópia de `DATA_ENCRYPTION_KEY` em local seguro (gerenciador de senhas/cofre). Sem ela, um backup `.db.enc` não pode ser restaurado.
3. No Electron a chave é gerada automaticamente e salva em `%APPDATA%/ID Pulse/config.json`. Faça backup desse arquivo junto com o banco.
4. No Docker/PM2, defina a chave no `.env` e nunca a versione no Git.

Gerar uma chave:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## 2. Credenciais em repouso

- Senhas de dispositivos são gravadas como `enc:v1:<iv>:<tag>:<ciphertext>`.
- O token do bot do Telegram também é gravado criptografado.
- Valores antigos em texto puro são migrados automaticamente no primeiro start (`migrateSecrets`).
- Hashes de senha de usuários continuam em bcrypt (formato adequado para senha).

Limitação conhecida: se você embutir usuário/senha dentro de uma URL RTSP personalizada (`rtsp://user:pass@ip/...`), esse texto não é criptografado. Prefira cadastrar login/senha nos campos do dispositivo e deixar a URL RTSP sem credenciais.

## 3. Backups no Telegram

- O backup diário agora é **opt-in** (desmarcado por padrão).
- O arquivo enviado é `idpulse_backup_AAAA-MM-DD.db.enc` (AES-256-GCM).
- A restauração aceita `.db` (legado) e `.db.enc`.
- Para restaurar um `.db.enc`, o servidor precisa da mesma `DATA_ENCRYPTION_KEY`/`BACKUP_ENCRYPTION_KEY` que gerou o arquivo.
- Ainda assim, o backup contém dados sensíveis (nomes, IPs, contatos, histórico). Mantenha o grupo do Telegram restrito.

## 4. HTTPS e exposição de rede

O servidor embutido fala HTTP. Em rede local compartilhada, use um proxy reverso com TLS.

Exemplo de `Caddyfile`:

```caddyfile
monitor.suaempresa.com.br {
    encode zstd gzip
    reverse_proxy 127.0.0.1:3001
}
```

No Docker, o proxy deve apontar para `control-id-monitor:3001`. Depois defina `TRUST_PROXY=true` para que o rate limit use o IP real do cliente.

No Electron, o acesso pela rede agora começa **desligado** (`allowNetwork: false`). Só habilite na bandeja quando houver uma rede confiável e, de preferência, atrás de HTTPS.

## 5. Assinatura de código e auto-update

O `package.json` ainda está com `verifyUpdateCodeSignature: false` porque o projeto não possui certificado de assinatura. Para produção:

1. Obtenha um certificado de code signing (EV/OV) ou use Azure Trusted Signing.
2. Configure `CSC_LINK` e `CSC_KEY_PASSWORD` no ambiente de build.
3. Troque `verifyUpdateCodeSignature` para `true`.
4. Publique uma release assinada e valide a atualização em uma máquina limpa.

Sem esse passo, um comprometimento do repositório/release do GitHub pode distribuir um instalador malicioso via auto-update.

## 6. Sessões

- Tokens JWT têm validade de 24h.
- `token_version` invalida tokens antigos em logout e troca de senha.
- O token ainda é armazenado em `localStorage` (mitigação pendente: cookie `HttpOnly`/`Secure` ou armazenamento em memória + refresh token).
- Tokens de vídeo RTSP podem ser passados por query string; evite compartilhar URLs de stream e mantenha o acesso à rede restrito.

## 7. Checklist antes de expor na internet

- [ ] `JWT_SECRET` e `DATA_ENCRYPTION_KEY` fortes e fora do Git.
- [ ] HTTPS funcionando (Caddy/Nginx) e `TRUST_PROXY=true`.
- [ ] Firewall liberando apenas 80/443 (não 3001).
- [ ] Backup diário do Telegram desligado ou conscientemente aceito.
- [ ] Senhas de todos os usuários com 8+ caracteres e sem `admin123`.
- [ ] Auto-update assinado (`verifyUpdateCodeSignature: true`).
- [ ] Teste de restauração de backup `.db.enc` realizado.
- [ ] Logs e auditoria sendo revisados.
