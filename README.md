# ID Pulse — Monitoramento Control iD & VPNs

Sistema desktop (Windows) e web para monitoramento em tempo real de **faciais Control iD**, **centralizadoras**, **ramais SIP** e **túneis VPN** de condomínios, desenvolvido para operações de portaria remota e centrais de monitoramento.

---

## Principais Recursos

- **Monitoramento em Tempo Real (HTTP + SIP + ICMP Ping):**
  - **Faciais Control iD:** disponibilidade HTTP, latência e status de registro do ramal SIP no PABX (com diagnóstico SIP integrado).
  - **Centralizadoras (iDBox / Outros):** monitoramento HTTP e latência.
  - **VPNs / Links de Condomínios:** monitoramento via Ping ICMP com rechecagem anti-falso-alarme.
- **Destaque Inteligente para Quedas de VPN:**
  - Ordenação automática por gravidade (**VPN Offline → Aparelho Offline → SIP Offline → Online**).
  - Banner pulsante no topo do painel com quantidade de aparelhos impactados no condomínio.
  - Indicadores visuais na barra lateral por condomínio.
  - **Supressão inteligente:** silencia automaticamente o excesso de alarmes das faciais de um condomínio enquanto a VPN dele estiver caída.
  - Alerta sonoro exclusivo para VPN (diferente dos alarmes de facial e SIP) + piscar do aplicativo na barra de tarefas do Windows.
- **Alertas no Telegram (Celular / Grupo da Equipe):**
  - Envio automático de quedas e retornos com nome do condomínio, IP, impacto e **tempo total fora do ar**.
  - Configuração direta pela interface (*Alertas Telegram*), com botão de teste de envio.
- **Histórico de Eventos e Relatório Excel (`.xlsx`):**
  - Filtros por **Condomínio**, **Tipo (`VPN`, `HTTP`, `SIP`)** e **Período (`24h`, `7d`, `30d`)**.
  - Registro automático da **duração da queda** no histórico e na planilha Excel exportada.
- **Gestão de Condomínios e Equipe:**
  - Cadastro de condomínios com campo de **Observações / Provedor / Contatos**.
  - Controle de acesso com níveis **Admin** e **Viewer**, troca obrigatória da senha padrão e troca de senha pelo próprio usuário.
  - Atalho rápido nos cards para abrir a interface web (`http://IP:PORTA`) do equipamento.
- **Aplicativo Desktop Completo (Windows):**
  - Roda em segundo plano na **bandeja do sistema (System Tray)** com opção de **Iniciar com o Windows** e **Permitir acesso pela rede (LAN)**.
  - **Banco de dados SQLite local** (não precisa instalar PostgreSQL) com **backup automático** antes de cada atualização de versão.
  - **Atualização automática** via GitHub Releases (mantendo todos os condomínios, dispositivos e logs intactos).

---

## Como Instalar (Windows)

1. Acesse a aba **[Releases](https://github.com/MoisesBraca/idpulse/releases/latest)** aqui no GitHub.
2. Baixe o instalador mais recente (`ID-Pulse-Setup-X.X.X.exe`).
3. Execute o instalador e conclua a instalação.
4. Ao abrir o **ID Pulse**, faça login com as credenciais iniciais:
   - **Usuário:** `admin`
   - **Senha:** `admin123` *(o sistema solicitará a definição de uma nova senha segura no primeiro acesso)*.

---

## Atualizações Automáticas e Backup

- O **ID Pulse** verifica automaticamente se há novas versões ao iniciar e a cada 4 horas (ou manualmente clicando com o botão direito no ícone da bandeja → **Verificar atualizações**).
- Ao atualizar, **nenhum dado é perdido**: o banco SQLite (`idpulse.db`) fica salvo separadamente na pasta de dados do usuário e recebe um backup automático antes de cada nova versão.
- Para acessar a pasta de backup manualmente: clique com o botão direito no ícone do **ID Pulse** na bandeja → **Abrir pasta de dados (Banco SQLite)**.

---

## Acesso pela Rede Local (LAN)

Por segurança, novas instalações começam **acessíveis apenas neste computador** (`127.0.0.1`). Para liberar o painel para os demais computadores da rede, marque a opção **"Permitir acesso pela rede (LAN)"** no ícone da bandeja do sistema e reinicie.

Depois de liberar, o painel fica disponível em:

```text
http://IP-DO-SERVIDOR:3001
```

> ⚠️ O servidor embutido usa HTTP. Em rede compartilhada, coloque um proxy com HTTPS (Caddy/Nginx) na frente para não trafegar senhas e tokens em texto claro. Veja `SECURITY.md`.
