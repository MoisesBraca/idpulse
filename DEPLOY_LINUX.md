# Guia de Deploy no Linux (Produção)

Este projeto foi preparado para rodar perfeitamente em ambientes Linux. A arquitetura atual permite que o backend (Node.js) sirva automaticamente o frontend (React) construído, tudo rodando em uma única porta (3001).

Escolha um dos dois métodos abaixo para hospedar a aplicação.

---

## 🛠️ Método 1: Usando Docker (Recomendado)

O uso do Docker garante que a aplicação rode exatamente igual em qualquer distribuição Linux, sem se preocupar em instalar versões específicas do Node.js.

### Pré-requisitos
Ter o `docker` e `docker compose` instalados no servidor.

### Passos
1. Faça o clone ou cópia desta pasta completa (`Api_conect`) para o seu servidor Linux.
2. Acesse a pasta do projeto pelo terminal:
   ```bash
   cd /caminho/para/Api_conect
   ```
3. Crie o arquivo `.env` na raiz do projeto (ao lado do `docker-compose.yml`). **O `JWT_SECRET` é obrigatório** — sem ele o container do backend reinicia em loop:
   ```env
   JWT_SECRET=gere-um-segredo-forte-com-64-caracteres-hex
   DATA_ENCRYPTION_KEY=gere-outra-chave-forte-e-guarde-em-local-seguro
   # Opcional: chave separada para backups .db.enc
   BACKUP_ENCRYPTION_KEY=
   ADMIN_USERNAME=admin
   ADMIN_PASSWORD=troque-esta-senha
   DB_PASS=troque-esta-senha-do-banco
   CORS_ORIGIN=https://seu-dominio
   TRUST_PROXY=true
   ```
   > Gere `JWT_SECRET` e `DATA_ENCRYPTION_KEY` com `openssl rand -hex 32`.
   >
   > ⚠️ `DATA_ENCRYPTION_KEY` **não pode ser trocada** depois de cadastrar dispositivos, ou as senhas salvas ficarão ilegíveis. Guarde-a no cofre de senhas junto com o backup.
4. Construa a imagem e inicie os containers:
   ```bash
   docker compose up -d --build
   ```

**Pronto!** A aplicação estará rodando na porta **3001** e configurada para reiniciar automaticamente (`restart: always`) caso o servidor seja reiniciado.

Os dados ficam salvos no volume Docker `pgdata` (PostgreSQL). Para atualizar sem perder nada, rode `git pull && docker compose up -d --build`. **Nunca use `docker compose down -v`**, pois a flag `-v` apaga o volume do banco de dados.

> Se `ADMIN_PASSWORD` for deixado como `admin123` (ou se algum usuário ainda usar `admin123`), o sistema exigirá a troca de senha no primeiro login.

---

## ⚙️ Método 2: Usando PM2 (Gerenciador de Processos Node.js)

Se você prefere não usar Docker, pode rodar diretamente usando o PM2 com PostgreSQL ou SQLite.

### Pré-requisitos
1. **Node.js** (v18 ou superior; recomendado v22) instalado no Linux.
2. **PM2** instalado globalmente: `npm install -g pm2`
3. **PostgreSQL** instalado e configurado (ou configure `DB_DRIVER=sqlite` no `backend/.env`).

### Passos
1. Copie a pasta do projeto para o Linux e acesse-a:
   ```bash
   cd /caminho/para/Api_conect
   ```

2. Configure o arquivo `backend/.env` usando `backend/.env.example` como base (defina `JWT_SECRET`, `DB_DRIVER`, credenciais do banco, `ADMIN_PASSWORD` e `CORS_ORIGIN`).

3. Compile o Frontend:
   ```bash
   cd frontend
   npm install
   npm run build
   cd ..
   ```

4. Instale as dependências do Backend:
   ```bash
   cd backend
   npm install --omit=dev
   cd ..
   ```

5. Inicie o sistema via PM2 usando o arquivo de configuração na raiz do projeto (`ecosystem.config.js`):
   ```bash
   pm2 start ecosystem.config.js
   ```

6. Para garantir que o PM2 inicie junto com o servidor em caso de reinicialização da máquina, execute:
   ```bash
   pm2 startup
   pm2 save
   ```

**Acessando:** A aplicação estará rodando na porta **3001**.

---

## 🔐 HTTPS (obrigatório para exposição fora da LAN)

O backend fala HTTP. Coloque Caddy ou Nginx na frente e aponte para `127.0.0.1:3001` (PM2) ou `control-id-monitor:3001` (Docker). Há um exemplo em `deploy/Caddyfile.example`.

Depois de ativar o proxy, defina `TRUST_PROXY=true` no ambiente do backend para que o rate limit use o IP real do cliente.

## 🎥 Vídeo RTSP no Linux

O binário incluído em `backend/bin/go2rtc.exe` é exclusivo do Windows. Para vídeo no Linux/Docker:

1. Baixe o binário Linux do go2rtc.
2. Salve como `backend/bin/go2rtc` e dê permissão de execução (`chmod +x`), **ou** defina `GO2RTC_BIN=/caminho/para/go2rtc`.
3. Sem esse binário, o restante do monitoramento funciona, mas o pop-up de vídeo/RTSP fica indisponível.
