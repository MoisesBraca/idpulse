# ID Pulse — Painel Central de Licenças e Privilégios

Servidor leve em Node.js + SQLite (`sql.js`) com assinatura criptográfica **Ed25519** para controlar clientes, status (`Ativa` / `Aviso` / `Desativada`), privilégios por módulo e limites de condomínios/funcionários.

## Subir na VM Debian 12 (Proxmox)

1. Copie a pasta `license-server/` para a VM (ex.: `~/license-server`).
2. Crie o arquivo `.env` na pasta `~/license-server`:
   ```env
   ADMIN_USER=admin
   ADMIN_PASS=SuaSenhaForteAqui
   GRACE_DAYS=3
   ```
3. Suba com Docker Compose:
   ```bash
   docker compose up -d --build
   ```
4. Acesse o **Painel Admin** pela sua rede privada do Tailscale (ou LAN):
   - `http://100.71.40.46:4000` (ou `http://192.168.0.161:4000`)
5. A rota pública para os clientes (via Tailscale Funnel já configurado) fica em:
   - `https://painel.taild919a9.ts.net/api/license/health`
   - `https://painel.taild919a9.ts.net/api/license/validate`
