# ID Pulse Mobile — Guia de Conexão Tailscale, ACL e APK

## 1. Preparar o PC do ID Pulse na base (`DESKTOP-5N7U4G5`)

1. Instale o **Tailscale** no Windows do PC da base: https://tailscale.com/download/windows
2. Faça login na sua conta Tailscale e anote o IP atribuído (ex.: `100.84.12.5`).
3. Na bandeja do Windows (perto do relógio), clique com o botão direito no ícone do **ID Pulse** e ative **"Permitir acesso pela rede (LAN)"**.
   - Isso altera o backend de `127.0.0.1:3001` para `0.0.0.0:3001` (nenhuma porta é aberta no MikroTik/roteador — o acesso externo passa somente pelo túnel WireGuard do Tailscale).

## 2. Isolar futuros técnicos com ACL no Tailscale

No painel web do Tailscale (**Access Controls**), aplique uma política parecida com esta para que técnicos acessem **apenas a porta `3001` do servidor ID Pulse** e **nunca** enxerguem seu Proxmox de casa (`:4000`) nem o restante da sua rede:

```json
{
  "tagOwners": {
    "tag:idpulse-server": ["autogroup:admin"],
    "tag:tecnico": ["autogroup:admin"]
  },
  "acls": [
    {
      "action": "accept",
      "src": ["autogroup:admin"],
      "dst": ["*:*"]
    },
    {
      "action": "accept",
      "src": ["tag:tecnico"],
      "dst": ["tag:idpulse-server:3001"]
    }
  ]
}
```

- Atribua `tag:idpulse-server` à máquina `DESKTOP-5N7U4G5`.
- Quando um técnico novo entrar, atribua `tag:tecnico` ao celular dele.
- Se um técnico sair da empresa:
  1. Desative o usuário no **ID Pulse** (derruba sessão JWT e WebSockets na hora).
  2. Remova o dispositivo no painel do **Tailscale**.

## 3. Usar hoje mesmo no celular (PWA — sem instalar SDK)

1. Instale o app **Tailscale** no celular e conecte na mesma conta.
2. Abra no navegador do celular: `http://<IP-TAILSCALE-DA-BASE>:3001/mobile`
3. No Chrome/Safari, toque em **"Adicionar à tela inicial"** para abrir como app em tela cheia.
4. Dentro do app, em **Servidor / Pareamento**, você pode copiar o **Link de Pareamento** (`?pair=...`) para configurar o celular de um técnico em segundos.

## 4. Gerar o APK Android nativo (Capacitor)

Quando tiver o Android Studio + Android SDK instalados na máquina de build:

```powershell
cd d:\Projetos\Api_conect\mobile
npm run build
npx cap add android   # apenas na primeira vez
npm run cap:sync
npx cap open android  # Build -> Build Bundle(s) / APK(s) -> Build APK(s)
```

> `capacitor.config.json` já está configurado com `androidScheme: "http"` e `cleartext: true` para permitir comunicação direta com `http://100.x.y.z:3001` dentro do túnel criptografado do Tailscale.
