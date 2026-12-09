# Colocar o CRM no ar (acesso por qualquer navegador)

Depois destes passos você terá um endereço como `https://dream-crm.up.railway.app`
para abrir no computador ou no celular, sem instalar nada. O mesmo endereço já
serve de webhook HTTPS para a API oficial do WhatsApp.

Por que precisa de um servidor: a conexão por QR Code e o recebimento de mensagens
da API oficial precisam de um programa ligado 24h. O navegador é só a tela de acesso.

## Opção recomendada: Railway (≈ US$ 5/mês)

1. **Suba o código no GitHub**
   - Crie uma conta em https://github.com e um repositório novo (pode ser privado).
   - Clique em *uploading an existing file* e arraste o conteúdo da pasta `dream-crm`
     (não envie a pasta `node_modules`, `data` nem o arquivo `.env`).

2. **Crie o projeto na Railway**
   - Entre em https://railway.com com sua conta do GitHub.
   - *New Project → Deploy from GitHub repo →* escolha o repositório.
   - A Railway detecta o `Dockerfile` e faz o build sozinha.

3. **Adicione um volume (guarda banco e sessões do QR)**
   - No serviço: *Settings → Volumes → New Volume*, caminho de montagem: `/app/data`.
   - Sem isso, a cada atualização você perde os contatos e precisa ler o QR de novo.

4. **Configure as variáveis** (*Variables*):
   ```
   PANEL_USER=admin
   PANEL_PASS=uma-senha-forte
   WHATSAPP_VERIFY_TOKEN=invente-um-token
   WHATSAPP_APP_SECRET=      (App Secret da Meta, se usar a API oficial)
   ```

5. **Gere o endereço público**
   - *Settings → Networking → Generate Domain*. Pronto: abra o link no navegador.
   - Se tiver domínio próprio (ex: `crm.suaempresa.com.br`), adicione em *Custom Domain*.

6. **Conecte o WhatsApp** em **Conexões** no painel:
   - QR Code: leia com o celular.
   - API oficial: no painel da Meta, use `https://SEU-ENDERECO/webhook/whatsapp` como URL de callback.

## Alternativas
- **Render** (https://render.com): *New → Web Service → Docker*. Precisa do plano pago para ter disco
  persistente (*Disks*, montado em `/app/data`); no plano grátis o serviço dorme e perde os dados.
- **VPS** (Hostinger, DigitalOcean, Contabo etc.): instale Docker e rode
  ```bash
  docker build -t dream-crm .
  docker run -d --restart=always -p 3000:3000 -v $(pwd)/data:/app/data --env-file .env dream-crm
  ```
  e coloque um proxy com HTTPS na frente (Caddy é o mais simples:
  `crm.seudominio.com.br { reverse_proxy localhost:3000 }`).

## Segurança
- Troque a senha padrão (`PANEL_PASS`) antes de publicar.
- Mantenha só **1 instância** rodando: duas cópias da mesma sessão QR derrubam uma à outra.
