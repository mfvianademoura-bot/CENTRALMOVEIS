# Dream Messenger CRM

CRM com inbox de WhatsApp e funil de vendas. Cada número pode ser conectado de dois jeitos:

| | **API oficial (Cloud API da Meta)** | **QR Code (WhatsApp Web / Baileys)** |
|---|---|---|
| Como conecta | Phone Number ID + Access Token | Escaneia o QR com o celular |
| Risco de bloqueio | Nenhum (oficial) | Existe — evite disparo em massa |
| Custo | Cobrança por conversa da Meta | Grátis |
| Janela de 24h | Fora dela, só template aprovado | Não se aplica |
| Precisa de URL pública | Sim (webhook HTTPS) | Não |

Você pode ter várias conexões ao mesmo tempo, misturando os dois tipos, e escolher por qual número responder em cada conversa.

## Funcionalidades
- **Conversas**: inbox em tempo real (Socket.io), status ✓ / ✓✓ / lido, marca como lida no WhatsApp.
- **Funil (kanban)**: arrastar e soltar leads entre etapas, valor por oportunidade e total por coluna; etapas personalizáveis.
- **Contatos**: cadastro automático ao receber mensagem, nome, e-mail, tags, anotações e valor; cadastro manual para iniciar conversa.
- **Conexões**: criar, pausar, reconectar, desconectar aparelho, trocar token; QR Code aparece direto no painel.
- **Templates**: envio de template aprovado quando a conversa na API oficial está fora da janela de 24h.
- **Login** do painel e validação de assinatura (`X-Hub-Signature-256`) no webhook.

## Como rodar
Requer **Node.js 20.12+**.

```bash
cd dream-crm
npm install
cp .env.example .env      # edite usuário/senha e tokens
npm start
```
Abra http://localhost:3000 e entre com `PANEL_USER` / `PANEL_PASS`.

### Conectar por QR Code
1. Em **Conexões**, escolha **📱 QR Code**, dê um nome e clique em *Criar conexão*.
2. No celular: WhatsApp → **Aparelhos conectados** → **Conectar um aparelho** → leia o QR.
3. A sessão fica salva em `data/auth/<id>`; ao reiniciar o servidor, reconecta sozinha.

### Conectar pela API oficial
1. Em https://developers.facebook.com crie um app do tipo **Business** e adicione o produto **WhatsApp**.
2. Pegue o **Phone Number ID** e gere um **token permanente** (Business Settings → Usuários do sistema → Gerar token com as permissões `whatsapp_business_messaging` e `whatsapp_business_management`).
3. No CRM: **Conexões → ✅ API oficial**, cole os dados e crie.
4. Exponha o servidor em HTTPS (teste: `npx ngrok http 3000` ou `cloudflared tunnel --url http://localhost:3000`).
5. No painel da Meta → WhatsApp → Configuração → **Webhook**:
   - URL de callback: `https://SEU-DOMINIO/webhook/whatsapp`
   - Verify token: o valor de `WHATSAPP_VERIFY_TOKEN`
   - Assine o campo **messages**.
6. Coloque o **App Secret** do app em `WHATSAPP_APP_SECRET` para validar as assinaturas.

## Estrutura
```
src/
  server.js            API REST, login, webhook e Socket.io
  db.js                banco em arquivo JSON (data/db.json)
  channels/
    manager.js         liga cada conexão ao provedor certo e salva mensagens
    cloudApi.js        provedor da API oficial + parser do webhook
    qrBaileys.js       provedor QR Code (Baileys)
public/index.html      painel (Conversas, Funil, Contatos, Conexões)
```

Os dois provedores expõem a mesma interface (`start`, `stop`, `logout`, `sendText`, `sendTemplate`, `markRead`), então para adicionar **Instagram Direct** ou **Messenger** basta criar um novo provedor em `src/channels/` com essa interface e registrá-lo no `manager.js`.

## Produção
- O banco JSON atende bem até alguns milhares de conversas. Para mais volume, troque `db.js` por Postgres mantendo as mesmas funções.
- Rode atrás de um proxy com HTTPS (Nginx/Caddy) e com `pm2` ou Docker.
- Faça backup da pasta `data/` (contém o banco e as sessões do QR).
- A conexão por QR usa uma biblioteca não oficial; o WhatsApp pode banir números que enviam spam. Para disparos e operação crítica, use a API oficial.

## Acesso pelo navegador (online)
Para usar de qualquer computador ou celular, sem instalar nada, siga o guia **COLOCAR-NO-AR.md** (Railway, Render ou VPS com Docker). O painel é responsivo e funciona no navegador do celular.
