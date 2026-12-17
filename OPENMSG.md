# OpenMsg

O OpenMsg é um fork do [OpenWA](https://github.com/rmyndharis/OpenWA), um gateway de API para WhatsApp de código
aberto (licença MIT). O fork mantém o gateway do projeto original e acrescenta quatro coisas: uma marca própria, o
login no painel por e-mail e senha, com gestão de usuários, as campanhas de disparo espaçado para uma lista de
números e as respostas automáticas com IA, geradas por uma conta ChatGPT.

Este documento explica o que muda em relação ao OpenWA, como funcionam usuários, senhas e campanhas, como o OpenMsg
está implantado e como trazer as atualizações do projeto original.

## O que muda em relação ao OpenWA

| Área                | No OpenWA                               | No OpenMsg                                                                           |
| ------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ |
| Marca do painel     | Logo, nome e verde do OpenWA            | Logo OpenMsg (anel índigo), nome OpenMsg, paleta índigo                              |
| Login do painel     | Cola-se uma API key                     | E-mail e senha; a API key não abre mais o painel                                     |
| Pessoas             | Não existe o conceito de usuário        | Página **Usuários** (só admin) e página **Minha conta** (todos)                      |
| Senhas              | Não se aplica                           | Senha provisória obrigatória de trocar, troca da própria senha, recuperação          |
| API e integração    | API keys com papel (admin/operador/...) | Iguais: as API keys continuam sendo a credencial do n8n, do Hermes e de scripts      |
| Disparo em massa    | Lote de até 100 números, tudo na hora   | Página **Campanhas**: até 5 000 números, no ritmo do anti-banimento, por dias        |
| Webhook             | `message.received` traz a mensagem      | Igual, e a primeira resposta a uma campanha traz também `campaign: { id, name }`     |
| Resposta automática | Regras só pela API, com texto fixo      | Página **Respostas automáticas**: texto fixo ou resposta da IA, com texto de reserva |
| Agentes de IA (MCP) | 58 ferramentas em `/mcp`                | Mais 8: campanhas, resumo de conversa e sugestão de resposta pela IA                 |

A API, os motores (Baileys e whatsapp-web.js), os plugins e o resto do gateway não mudam; dos webhooks, só o
`message.received` ganha um campo opcional.

## Papéis

Cada usuário tem um papel. O papel vale para tudo o que a pessoa faz no painel, porque cada login gera uma chave
com esse papel e o backend confere o papel em cada rota.

| Pode...                                                                                                            | Visualizador | Operador | Admin |
| ------------------------------------------------------------------------------------------------------------------ | :----------: | :------: | :---: |
| Ver sessões, conversas, contatos, grupos, mensagens e campanhas                                                    |      ✓       |    ✓     |   ✓   |
| Enviar mensagens, criar e parear sessões, mexer em grupos, etiquetas, status e modelos; criar e cancelar campanhas |              |    ✓     |   ✓   |
| Configurar webhooks da sessão e regras de automação                                                                |              |    ✓     |   ✓   |
| Chaves API, Usuários, Infraestrutura, Plugins, Registros, configurações e estatísticas                             |              |          |   ✓   |
| Trocar a própria senha em **Minha conta**                                                                          |      ✓       |    ✓     |   ✓   |

Não é preciso criar uma API key para cada pessoa: o login cria a chave sozinho. A página **Chaves API** fica para
as integrações, cada uma com o menor papel de que precisa.

## Usuários e senhas

### Cadastro de um usuário

1. Um admin abre **Usuários → Adicionar usuário** e informa nome, e-mail, papel e uma **senha provisória** (mínimo
   de 10 caracteres).
2. O admin passa a senha provisória para a pessoa por um canal à parte. O OpenMsg não envia e-mail.
3. No primeiro acesso, o painel pede que a pessoa defina a própria senha. Enquanto ela não fizer isso, o servidor
   não gera chave nenhuma, então a senha provisória não dá acesso a nada além dessa troca.

Na lista de usuários, quem ainda não trocou a senha aparece com o selo **senha provisória**.

### Esqueci a senha

- **Um usuário comum:** um admin edita o usuário e digita uma senha nova. Ela volta a ser provisória, e as sessões
  abertas da pessoa caem na hora.
- **Um admin, com outro admin disponível:** o mesmo procedimento, feito pelo outro admin.
- **Nenhum admin consegue entrar:** a recuperação é pela VM, com `ADMIN_PASSWORD_RESET`. O passo a passo está em
  [Runbook: Dashboard Password Recovery](docs/11-operational-runbooks.md#runbook-dashboard-password-recovery).

### Minha conta

Qualquer usuário troca a própria senha em **Minha conta**, informando a senha atual. A troca encerra as outras
sessões da pessoa e mantém a atual. Cinco tentativas erradas da senha atual bloqueiam a troca por 15 minutos.

### Regras de segurança

- As senhas são guardadas como hash scrypt, nunca em texto puro.
- A sessão do painel acaba ao fechar a aba. No servidor, a chave do login expira em até 7 dias.
- Cinco tentativas erradas por e-mail, ou 20 por IP, bloqueiam o login por 15 minutos.
- Mudar o papel de alguém, desativar, redefinir a senha ou excluir encerra as sessões abertas dessa pessoa.
- Ninguém consegue remover o próprio acesso de admin, e sempre sobra pelo menos um admin ativo.

Os detalhes técnicos estão em [docs/04 §4.2, Dashboard Sign-in](docs/04-security-design.md#dashboard-sign-in), e as
rotas (`/api/auth/login`, `/api/auth/logout`, `/api/auth/me/password`, `/api/users`) em
[docs/06](docs/06-api-specification.md).

## Campanhas

Uma campanha manda o mesmo texto para uma lista de números por uma sessão, uma mensagem por número. Serve para falar
com muitos clientes sem que o WhatsApp restrinja ou derrube o número.

### Criar uma campanha

1. Abra **Campanhas**, escolha a sessão e clique **Nova campanha** (operador ou admin).
2. Dê um nome, cole os números ou carregue uma planilha (`.xlsx`, `.csv` ou `.txt`, até 2 MB), e escreva a
   mensagem. Vale um número por linha ou separados por vírgula, ponto e vírgula ou tab; espaços, parênteses,
   hífens e o `+` são ignorados. Grupos e números repetidos ficam de fora. O limite é de 5 000 números por
   campanha.
   - **Planilha com várias colunas:** o painel mostra as primeiras linhas e pede a coluna do telefone. Ele já
     sugere a coluna cujo cabeçalho fala em telefone, celular ou WhatsApp, ou a que tem mais células com cara de
     telefone. Só essa coluna entra; CPF, CEP e outros códigos ficam de fora. No `.xlsx` vale a primeira aba.
     Arquivos `.xls` antigos não são lidos: salve como `.xlsx` ou `.csv`.
   - **Código do país:** com a opção **Adicionar 55 (Brasil)** marcada (o padrão), um número brasileiro sem o 55
     (DDD + 8 dígitos, ou DDD + 9 dígitos começando com 9) recebe o 55, e o painel mostra quantos foram ajustados.
     Um número escrito com `+` nunca é alterado. A API (`POST .../campaigns`) não faz esse ajuste: quem a chama
     manda o número completo.
3. Clique **Iniciar** e confirme no diálogo, que mostra a sessão e o total de números.

Cada sessão tem no máximo uma campanha em andamento.

### Como o envio acontece

- Uma mensagem por vez, com 3 a 5 segundos entre uma e outra.
- O envio respeita a cota diária do anti-banimento da sessão (`SEND_PACING_*`). Quando a cota do dia acaba, a
  campanha espera a próxima tentativa sozinha e continua no dia seguinte (a cota vira às 00:00 UTC, 21:00 em
  Brasília).
- Se o WhatsApp põe uma restrição na conta, ou se a sessão desconecta, a campanha para de enviar e retoma quando a
  sessão volta a ficar pronta.
- Um reinício do gateway não perde a campanha: ela continua do próximo número. O número que estava sendo enviado
  na hora da queda fica como falha (`SEND_INTERRUPTED`) e não é reenviado, porque o WhatsApp pode já ter recebido.
- Um número que o WhatsApp recusa, ou que um plugin bloqueia, vira falha (`SEND_FAILED` ou `SEND_BLOCKED`) e a
  campanha segue para o próximo.

### Métricas

A lista de campanhas e a tela de cada campanha mostram, sobre as mensagens que saíram:

- **Entregues** e **Lidas**: vêm das confirmações do WhatsApp para cada mensagem. Uma resposta conta como entregue
  e lida. A leitura fica abaixo da real, porque quem desligou a confirmação de leitura nunca aparece como lido.
- **Responderam**: a primeira mensagem que chega do número depois do envio.
- **Tempo até a resposta**: a mediana entre o envio e a resposta, só de quem respondeu.

Na tabela de números, a coluna **Entrega** mostra até onde cada mensagem chegou (enviada, entregue ou lida). Uma
campanha enviada antes desta versão tem os números ligados às mensagens pelo texto e pelo chat; o que não casar
conta só como enviado.

A tela de cada campanha (clique no nome dela na lista) mostra os contadores por status, a lista de destinatários
com filtro e paginação, e o motivo de uma campanha em andamento não estar enviando. Ela se atualiza sozinha a cada
5 segundos. O botão **Cancelar** pede confirmação; os números que ainda não receberam não recebem mais.

### A resposta do cliente

Quando um destinatário responde, ele passa a **Respondeu** e o webhook `message.received` daquela primeira resposta
traz `campaign: { "id": "...", "name": "..." }`. É por esse campo que o Hermes ou o n8n sabem que a conversa veio de
uma campanha e assumem o atendimento. As mensagens seguintes do mesmo cliente chegam sem o campo.

Para isso funcionar, a sessão precisa de um webhook assinando `message.received` que aponte para o fluxo do Hermes
ou do n8n. As rotas da API estão em [docs/06 §6.4.18](docs/06-api-specification.md#6418-campaigns-openmsg).

Para ligar o n8n (ou o Hermes) a uma sessão:

1. No fluxo, crie um nó **Webhook** (método `POST`) e copie a URL de produção dele.
2. No OpenMsg, em **Webhooks**, crie um webhook na sessão com essa URL e o evento `message.received`. Um segredo
   é opcional; com ele, o OpenMsg assina cada entrega (cabeçalho `X-OpenWA-Signature`) e o fluxo pode conferir.
3. No fluxo, trate a resposta de campanha pelo campo `campaign` do corpo: se ele existe, a mensagem é a primeira
   resposta daquele cliente à campanha `campaign.name`.
4. Se o fluxo for responder pelo OpenMsg, crie em **Chaves API** uma chave só para ele, com papel **operador**, e
   use-a no cabeçalho `X-API-Key` das chamadas de envio.

Use a URL pública do n8n. Um endereço interno da VM (`http://n8n:5678/...`) só funciona se o `openwa-api`
estiver na mesma rede Docker que o n8n e o host estiver em `SSRF_ALLOWED_HOSTS`; sem isso o gateway recusa endereços
privados como destino de webhook.

### Atendimento de campanhas no n8n

O fluxo escolhido recebe a primeira resposta a uma campanha e continua apenas as conversas iniciadas por ela.
O atendimento será de cobrança de inadimplência com IA no n8n, usando modelos de mensagem do OpenMsg para
responder. As regras de cobrança serão definidas depois; o Hermes não participa deste fluxo.

Em **08/10/2026**, o workflow **OpenMsg - respostas de campanhas - rascunho** está salvo no n8n, mas inativo.
As credenciais `OpenMsg n8n operator` e `OpenMsg webhook HMAC` estão cadastradas: a primeira passou em uma
consulta de sessões e modelos, e a segunda rejeitou uma assinatura inválida em teste. A sessão `douglas-teste`
estava `ready` nessa consulta, mas não tinha modelos de mensagem cadastrados.

O rascunho tem recepção com HMAC, filtros, vínculo persistente da conversa com a campanha e registro da mensagem
antes do ACK. Os testes de entrada usam dados fictícios; ainda faltam deduplicação atômica de entregas
simultâneas, retomada dos envios pendentes, modelos de mensagem e regras de atendimento. Nenhum webhook foi
cadastrado na sessão e nenhum envio foi feito por esse fluxo.

O [guia de respostas de campanhas no n8n](docs/examples/openmsg-campaign-replies.md) explica onde configurar
as credenciais, quais nós mudar e o que verificar antes de ativar. Uma atualização apenas desta documentação
não exige rebuild dos containers nem publicação do workflow.

## Sessões da API oficial da Meta (Cloud API)

As fases F1, F2 e F3 (o painel) do [docs/32](docs/32-meta-cloud-api.md) estão no `main` (PRs #6 e #7) e na VM,
com o motor ligado desde 12/10/2026. Uma sessão Cloud usa um número registrado na Meta, sem QR code, ao lado das
sessões de QR do mesmo gateway: envia e recebe pelas mesmas rotas e webhooks.

Na VM, o `.env` já tem `META_CLOUD_ENABLED=true`, a `META_CLOUD_ENCRYPTION_KEY` e o `META_WEBHOOK_VERIFY_TOKEN`
(gerados com `openssl`). Falta o `META_APP_SECRET`, que só existe depois de criar o app da Meta: até lá, todo
`POST /api/meta-webhook` responde 503 e o log avisa uma vez por processo.

As variáveis, todas no `.env`, valendo depois de `docker compose up -d`:

| Variável                    | Para quê                                                                                  |
| --------------------------- | ----------------------------------------------------------------------------------------- |
| `META_CLOUD_ENABLED=true`   | Liga o motor `meta-cloud` e a rota `/api/meta-webhook`                                    |
| `META_CLOUD_ENCRYPTION_KEY` | Base64 de 32 bytes (`openssl rand -base64 32`) que cifra os tokens no banco               |
| `META_APP_SECRET`           | App Secret do app da Meta; confere a assinatura de cada webhook recebido                  |
| `META_WEBHOOK_VERIFY_TOKEN` | Texto escolhido por você, colado também no painel da Meta ao verificar o webhook          |
| `META_GRAPH_API_VERSION`    | Opcional; padrão `v26.0`. `META_CLOUD_MAX_RPS` e `META_CLOUD_TIMEOUT_MS` também opcionais |

### Ligar um número na Meta

Feito uma vez por app da Meta, no [Meta for Developers](https://developers.facebook.com/apps) e no Business Manager
da empresa:

1. **Criar o app:** tipo "Business", ligado ao portfólio (Business Manager) da empresa, com o produto
   **WhatsApp**. A Meta cria uma WABA de teste com um número de teste gratuito, que manda mensagens para até cinco
   destinatários cadastrados em **WhatsApp → API Setup**; serve para o primeiro teste antes de um número real.
2. **App Secret:** em **App settings → Basic**, copie o App Secret e, na VM, acrescente ao `~/openmsg/.env` a
   variável `META_APP_SECRET` com esse valor entre aspas simples; depois rode `docker compose up -d`. Cole direto
   no terminal da VM, nunca no chat nem no Git.
3. **Webhook:** em **WhatsApp → Configuration**, Callback URL `https://openmsg.devsrun.com/api/meta-webhook` e
   Verify token igual ao `META_WEBHOOK_VERIFY_TOKEN` (leia na VM com `grep META_WEBHOOK_VERIFY_TOKEN ~/openmsg/.env`).
   Clique em **Verify and save** e assine o campo `messages`.
4. **Token permanente:** o token de **API Setup** vence em 24 horas. Para produção, em **Business Settings →
   Users → System users**, crie um usuário de sistema admin, atribua a ele o app e a WABA, e gere um token sem
   validade com `whatsapp_business_messaging` e `whatsapp_business_management`.
5. **Sessão:** no painel do OpenMsg, **Sessões → Nova sessão → API oficial da Meta**, com o Phone Number ID e o
   WABA ID mostrados em **API Setup** e o token do passo 4; depois **Iniciar**. Ao iniciar, o gateway inscreve o
   app na WABA (`subscribed_apps`), sem passo manual.
6. **Modelo:** para falar com quem não escreveu nas últimas 24 horas, crie e aprove um modelo no WhatsApp
   Manager; o número de teste já vem com `hello_world`.

Para um número real, a Meta pede também o nome de exibição aprovado, um método de pagamento na WABA e, para passar
de 250 conversas por dia, a verificação da empresa (ver os riscos no [docs/32](docs/32-meta-cloud-api.md)). O
número não pode estar ligado ao mesmo tempo numa sessão de QR.

Uma integração também cria a sessão pela API, com uma API key sem restrição de conversas:

```bash
curl -X POST https://openmsg.devsrun.com/api/sessions -H "X-API-Key: $KEY" -H 'Content-Type: application/json'   -d '{"name":"meta-1","engine":"meta-cloud","metaCloud":{"phoneNumberId":"<id>","wabaId":"<waba>","accessToken":"<token>"}}'
curl -X POST https://openmsg.devsrun.com/api/sessions/<sessionId>/start -H "X-API-Key: $KEY"
```

`GET /api/sessions/<sessionId>/meta/account` mostra a URL do webhook e os dados do número.

### Limites de uma sessão Cloud

- Campanhas são recusadas numa sessão Cloud (400 `CAMPAIGN_ENGINE_UNSUPPORTED`) até a F4 trazer os modelos da Meta.
  Grupos, etiquetas, canais, status e o que mais a coluna Cloud API do [docs/29](docs/29-engine-capability-matrix.md)
  marca com ❌ respondem 501.
- O backup de `/infra` leva a conta Cloud de cada sessão (número, WABA, dados do perfil), mas nunca o token: depois
  de restaurar, a conta volta sem token e a sessão não inicia. Informe o token de novo com
  `PUT /api/sessions/<sessionId>/meta/account` e inicie a sessão; faça o mesmo depois de trocar a
  `META_CLOUD_ENCRYPTION_KEY`. A mesma rota troca um token vencido.
- Enquanto uma sessão Cloud com conta salva não está pronta neste processo (durante um reinício, ou antes de ser
  iniciada), o `POST /api/meta-webhook` com mensagens para o número dela responde 503 e não processa nada do corpo;
  a Meta reenvia mais tarde e a mensagem chega quando a sessão estiver pronta. Uma sessão parada de propósito faz a
  Meta reenviar até desistir; a Meta não documenta por quanto tempo tenta, então mensagens que chegarem com a sessão
  parada por muito tempo podem se perder.

### Operar uma sessão Cloud pelo painel

Com o app da Meta pronto, o operador faz tudo pelo painel, sem chamar a API:

- **Criar:** em **Sessões → Nova sessão**, escolha "API oficial da Meta" no lugar de "Dispositivo vinculado (QR)" e
  preencha Phone Number ID, WABA ID e token de acesso, copiados do app no Meta for Developers. O botão Criar só
  libera com os três preenchidos, e o token nunca mais é exibido. Se o gateway não tiver `META_CLOUD_ENABLED=true`
  ou a `META_CLOUD_ENCRYPTION_KEY`, ou se o número já for de outra sessão, o aviso diz o que corrigir. Depois é só
  **Iniciar**: não há QR, e o cartão mostra o selo "API oficial".
- **Trocar o token:** o detalhe da sessão mostra o número, o nome verificado, a qualidade, a faixa de limite, o
  token como `••••` e os 4 últimos caracteres, e a URL do webhook com um botão **Copiar**. O verify token não
  aparece no painel: ele fica só em `META_WEBHOOK_VERIFY_TOKEN`, no `.env`. Cole o token novo em "Novo token de
  acesso" e clique em **Trocar token**. Quando a Meta recusa o token, o cartão fica em "ação necessária" com essa
  dica; depois da troca, pare e inicie a sessão.
- **Janela de 24 horas:** ao abrir uma conversa, o painel consulta quando o cliente escreveu por último. Passadas
  24 horas, o compositor mostra o aviso de janela fechada com o botão **Enviar modelo**. O texto livre continua
  liberado, porque quem decide é a Meta: se ela recusar, o erro aparece traduzido.
- **Enviar modelo:** o botão também fica na área de ações do compositor com a janela aberta. A lista traz só os
  modelos aprovados no WhatsApp Manager da Meta (nome, idioma e categoria), guardada por 5 minutos; **Atualizar**
  busca de novo. Escolhido o modelo, preencha um campo por variável do corpo (`{{1}}`, `{{2}}` ou
  `{{nome}}`) e confira a pré-visualização; a mensagem enviada aparece na conversa com o texto preenchido. Modelos
  com variável ou mídia no cabeçalho, ou botões com parâmetros, aparecem como não enviáveis pelo painel (ficam para a
  F4).
- **O que some numa sessão Cloud:** **Mostrar QR** e **Desvincular** no cartão, a opção de rejeitar chamadas no
  detalhe, as abas Status e Canais em **Conversas**, **Apagar** nas mensagens (os botões de mensagens recebidas
  aparecem como texto, sem clique) e **Nova campanha** em **Campanhas**, que mostra uma nota sobre a F4.

## Respostas automáticas com IA

A página **Respostas automáticas** (menu Mensagens) lista as regras de resposta automática de uma sessão. Cada regra
responde com um **texto fixo** ou com uma **resposta da IA**. A primeira regra ativa que casar com a mensagem é a que
responde; mensagens enviadas pelo próprio número, com mais de 5 minutos ou de canais e status nunca disparam regra.

Numa regra com IA, o operador escreve as **instruções** (quem o assistente é, o que pode responder, como encaminhar
um pedido) e um **texto de reserva**. A cada mensagem recebida, o OpenMsg manda para o modelo as instruções e as
últimas 20 mensagens da conversa, e envia a resposta gerada. O texto de reserva sai no lugar quando a IA não está
configurada, a conta não está conectada, a cota acabou ou a geração passa de 90 segundos. O modelo recebe a ordem de
tratar as mensagens do cliente como dados, e não como instruções.

O formulário também tem:

- **Responder também em grupos**: desligado por padrão, a regra só responde conversas individuais;
- **Só mensagens que contenham**: uma palavra opcional que a mensagem precisa ter;
- **Intervalo por conversa**: quanto tempo a regra espera para responder a mesma conversa de novo. Uma regra com IA
  começa em 0 (responde todas as mensagens, como numa conversa); uma de texto fixo, em 60 segundos.

Mensagens que chegam enquanto a IA ainda está escrevendo viram uma só resposta, que considera todas elas. Uma regra
criada pela API com outras condições (remetente, tipo de mensagem...) aparece no painel com o aviso de condições
avançadas, e salvar pelo painel as mantém.

### A conta de IA

As respostas vêm do **gateway de IA** (`codex-gateway/`, contêiner `openwa-codex-gateway`), que roda o Codex CLI
logado numa conta ChatGPT. Ele veio do gateway do Trilho DT; o [README](codex-gateway/README.md) explica como ele
funciona e como se protege. A conta fica no cartão **Conta de IA** da página **Infraestrutura** (menu Administração),
que mostra a conta conectada, o plano, o modelo e a última falha. Como a página, o cartão é só de admin: ali se conecta,
troca o modelo ou desconecta. Em **Respostas automáticas**, um aviso no alto avisa quando as regras com IA não podem
responder (sem gateway, gateway fora do ar ou nenhuma conta conectada) e, para um admin, leva à Infraestrutura:

1. **Conectar conta ChatGPT** mostra um link de `auth.openai.com` e um código que vale 15 minutos.
2. A pessoa abre o link, entra com a conta ChatGPT e digita o código. A senha nunca passa pelo OpenMsg.
3. O painel percebe o login sozinho em alguns segundos.

Uma assinatura ChatGPT tem cota de uso pensada para uma pessoa, não para um serviço. Num volume alto de mensagens a
cota acaba e as regras passam a mandar o texto de reserva até ela renovar.

## Agentes de IA (MCP)

O OpenMsg expõe suas funções a agentes de IA (Claude Code e outros clientes MCP) pelo servidor MCP do OpenWA, em
`POST /mcp`, na mesma porta da API. O servidor vem desligado. O [docs/24](docs/24-mcp-integration.md) descreve o
desenho, a segurança e as 58 ferramentas do OpenWA (sessões, mensagens, contatos, grupos, etiquetas, regras e
modelos). O OpenMsg acrescenta oito:

| Ferramenta               | O que faz                                                                           | Tipo    | Papel mínimo |
| ------------------------ | ----------------------------------------------------------------------------------- | ------- | ------------ |
| `CampaignFindAll`        | Lista as campanhas da sessão, com contadores e métricas                             | leitura | visualizador |
| `CampaignFindOne`        | Mostra uma campanha, com o texto e o motivo de estar esperando                      | leitura | visualizador |
| `CampaignListRecipients` | Lista os números de uma campanha, com status, entrega e erro, filtrados e paginados | leitura | visualizador |
| `CampaignCreate`         | Cria e inicia uma campanha                                                          | escrita | operador     |
| `CampaignCancel`         | Cancela uma campanha em andamento                                                   | escrita | operador     |
| `AiStatus`               | Mostra se o motor de IA está configurado e conectado, o modelo e a última falha     | leitura | operador     |
| `AiSummarizeChat`        | Resume uma conversa: o que o cliente quer, o que foi combinado, o que falta         | leitura | operador     |
| `AiDraftReply`           | Sugere a próxima mensagem da empresa num chat                                       | leitura | operador     |

Uma chave restrita a conversas (`allowedChats`) não usa as ferramentas de campanha nem a `AiStatus`, como na API.
Nas de resumo e sugestão, ela só alcança os chats da sua lista.

### As ferramentas de IA

`AiSummarizeChat` e `AiDraftReply` usam o mesmo motor das [respostas automáticas](#respostas-automáticas-com-ia): o
gateway de IA e a conta ChatGPT conectada em **Infraestrutura**. Elas leem as mensagens guardadas do chat e devolvem
texto. Nada é enviado: para mandar a sugestão, o agente usa `MessageSendText`, que só existe com as ferramentas de
escrita ligadas.

- O resumo lê as últimas 60 mensagens do chat (até 200, com `messages`) e aceita um foco, por exemplo "promessas de
  pagamento e datas".
- A sugestão segue as instruções de IA de uma regra da sessão (`ruleId`), as instruções do pedido (`instructions`),
  ou as duas juntas. Ela vê o histórico e as regras de segurança de uma resposta automática.
- As duas dividem com as respostas automáticas o limite de 4 gerações ao mesmo tempo e gastam a mesma cota da conta
  ChatGPT. Uma chamada leva até 2 minutos.
- Não há texto de reserva. Uma falha volta ao agente como erro com código: `LLM_NOT_CONFIGURED` (sem gateway),
  `LLM_NOT_CONNECTED` (sem conta conectada ou com a cota esgotada), `LLM_TIMEOUT`, `LLM_GATEWAY_UNAVAILABLE`, e
  `AI_CHAT_EMPTY` para um chat sem mensagens guardadas.
- O resumo e a sugestão nascem do que o cliente escreveu, então chegam ao agente marcados como conteúdo não
  confiável, como as próprias mensagens.

### Ligar o MCP e conectar o Claude Code

1. No `.env` da VM, ponha `MCP_ENABLED=true` e rode `docker compose up -d`. O servidor monta só as ferramentas de
   leitura, as de IA inclusive. Com `MCP_READONLY=false` ele monta também as de escrita: envios, campanhas, modelos
   e grupos.
2. Em **Chaves API**, crie uma chave só para o agente: papel **operador** (ou **visualizador**, se ele só consulta
   e não usa IA), restrita às sessões que ele usa, sem lista de IPs e sem capacidades bloqueadas, porque o `/mcp`
   recusa essas duas.
3. Registre o servidor no Claude Code com a chave. Use `--scope user` para ele valer em qualquer pasta; sem isso,
   o registro fica só na pasta onde o comando rodou:

   ```bash
   claude mcp add --scope user --transport http openmsg https://openmsg.devsrun.com/mcp --header "Authorization: Bearer SUA_CHAVE"
   ```

   Ou crie um `.mcp.json` fora do Git, com `"type": "http"`, a mesma URL e o cabeçalho `Authorization`, como no
   [docs/24 §24.6](docs/24-mcp-integration.md#246-enabling--client-setup).

4. Peça ao agente a lista de sessões (`SessionFindAll`) e o status da IA (`AiStatus`) para conferir a chave e o
   motor.

O `/mcp` só aceita API key, e a instância é pública pelo túnel: quem tiver a chave usa o MCP de qualquer lugar.
Por isso a chave é dedicada e revogável em **Chaves API**. Com as ferramentas de escrita ligadas, configure o
cliente para pedir confirmação a cada chamada de escrita: `CampaignCreate` manda mensagem para até 5 000 números, e
o que saiu não volta.

## Implantação

O OpenMsg roda com o `docker-compose.yml` do projeto numa VM Oracle Cloud Always Free (Ampere A1, ARM64), publicado
na internet por um **Cloudflare Tunnel** próprio. A VM não tem nenhuma porta nova aberta: o túnel sai da VM para a
Cloudflare, que cuida do HTTPS. A instância atual responde em `https://openmsg.devsrun.com`.

### Arquivos na VM

O código fica em `~/openmsg`. Além do repositório, há dois arquivos locais, que não vão para o Git:

**`docker-compose.override.yml`**: desliga o proxy do Docker (o painel não orquestra containers) e acrescenta o
túnel.

```yaml
services:
  docker-proxy:
    profiles: ['disabled']
  cloudflared:
    image: cloudflare/cloudflared:latest
    container_name: openmsg-tunnel
    command: tunnel --no-autoupdate run
    environment:
      - TUNNEL_TOKEN=${TUNNEL_TOKEN:?TUNNEL_TOKEN ausente no .env}
    restart: unless-stopped
    networks:
      - openwa-network
    depends_on:
      - openwa-api
```

**`.env`** (permissão 600): as chaves abaixo, com valores que nunca devem ir para o chat nem para o Git.

| Variável                                    | Para quê                                                                                                   |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `NODE_ENV=production`, `TZ`                 | Modo de produção e fuso horário dos logs                                                                   |
| `ENGINE_TYPE=baileys`                       | Motor sem Chrome, mais leve                                                                                |
| `DATABASE_TYPE=sqlite`                      | Banco local, no volume `openwa-data`                                                                       |
| `BASE_URL`, `DASHBOARD_URL`, `CORS_ORIGINS` | O endereço público (`https://openmsg.devsrun.com`)                                                         |
| `API_MASTER_KEY`, `API_KEY_PEPPER`          | Chave de admin da API (integrações) e o "sal" do hash das chaves                                           |
| `TRUSTED_PROXIES`                           | Sub-rede da `openwa-network`, para o OpenMsg ver o IP real de quem acessa                                  |
| `TUNNEL_TOKEN`                              | Token do túnel `openmsg` na Cloudflare (Zero Trust → Networks → Tunnels)                                   |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`             | Cria o primeiro admin. Apague `ADMIN_PASSWORD` depois do primeiro acesso.                                  |
| `SEND_PACING_ENABLED=true`                  | Liga o anti-banimento (cotas diárias e disjuntor), com as cotas padrão                                     |
| `META_CLOUD_ENABLED`, `META_*`              | API oficial da Meta (ver [Sessões da API oficial](#sessões-da-api-oficial-da-meta-cloud-api))              |
| `COMPOSE_PROFILES=ai`, `CODEX_*`            | Sobe o gateway de IA (ver [Respostas automáticas com IA](#respostas-automáticas-com-ia))                   |
| `MCP_ENABLED`, `MCP_READONLY`               | Liga o servidor MCP e diz se ele monta as ferramentas de escrita (ver [Agentes de IA](#agentes-de-ia-mcp)) |

No Compose, ponha a senha entre aspas simples (`ADMIN_PASSWORD='...'`). Sem aspas, um `$` ou um ` #` na senha
cortam o valor sem aviso.

Na Cloudflare, o túnel tem um único Public Hostname: `openmsg.devsrun.com` → `HTTP` → `openwa-api:2785`.

### Atualizar a VM

```bash
ssh servidor
cd ~/openmsg && git pull && docker compose up -d --build
docker ps --filter name=openwa-api        # aguardar "healthy"
```

Para mudar só o `.env`, basta `docker compose up -d` (sem `--build`).

## Trazer atualizações do OpenWA

O OpenWA recebe correções com frequência, inclusive quando o WhatsApp muda algo. Ficar muito tempo sem sincronizar
derruba sessões.

O remoto `upstream` aponta para o projeto original, e o `origin` para este fork:

```bash
git fetch upstream
git checkout main
git merge upstream/main
```

O fork foi feito para gerar poucos conflitos: quase tudo o que é dele está em arquivos próprios.

| Arquivos só do OpenMsg (sem conflito)                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------- |
| `dashboard/src/brand.ts`, `brand.css`, `components/BrandLogo.tsx`                                                                       |
| `dashboard/src/pages/Users.*`, `pages/Account.*`, `services/users.ts`, `hooks/useUsers.ts`                                              |
| `dashboard/src/pages/Campaigns.*`, `services/campaigns.ts`, `hooks/useCampaigns.ts`, `utils/{campaignRecipients,recipientTable,xlsx}.*` |
| `dashboard/src/pages/Automations.*`, `components/AiAccountCard.*`, `services/automations.ts`, `hooks/useAutomations.ts`                 |
| `src/modules/llm/` (inteiro), `codex-gateway/` (inteiro), `src/database/migrations/1791500000000-AddAutomationRuleAiPrompt.ts`          |
| `src/modules/auth/users.*`, `auth-login.controller.*`, `password-hash.ts`, `entities/user*.entity.ts`, `dto/user.dto.ts`                |
| `src/modules/campaign/` (inteiro)                                                                                                       |
| `src/database/migrations-main/1791000000000-CreateUserTables.ts`                                                                        |
| `src/database/migrations/1791100000000-AddCampaigns.ts`                                                                                 |
| `src/database/migrations/1791200000000-AddCampaignRecipientWaMessageId.ts`                                                              |

Os conflitos, quando aparecerem, devem cair em arquivos do projeto original que o fork alterou pontualmente:
`Login.tsx`, `App.tsx`, `Layout.tsx`, `Infrastructure.tsx` (o cartão da conta de IA), `auth.module.ts`, `app.module.ts`, `src/database/data-source.ts` e os
specs de migração que listam as entidades, o enum de auditoria, os catálogos de tradução, as folhas de
estilo em que o verde virou `var(--primary)`, a documentação e o `openapi.json`. Depois de resolver um merge:

```bash
npm run openapi:export                  # regenerar o openapi.json
cd dashboard && npm run i18n:check      # todas as chaves nos 15 idiomas
npm run typecheck && npm run lint && npm test && npm run build
```

Nunca renomeie nem apague um arquivo de `src/database/migrations-main/` ou de `src/database/migrations/`: o banco
registra cada migration pelo nome. Uma tabela que já foi para produção só muda por uma migration nova.

## Pendências conhecidas

- A API oficial da Meta (WhatsApp Cloud API) tem as fases F1 a F3 do [docs/32](docs/32-meta-cloud-api.md) na VM,
  com o motor ligado, mas ainda sem app da Meta: faltam o `META_APP_SECRET` e o teste com um número real (ver
  [Ligar um número na Meta](#ligar-um-número-na-meta)). Campanhas por modelo e mensagens interativas (F4) e perfil,
  bloqueio e métricas (F5) continuam pendentes.
- Campanhas não entram no backup de `/infra` (`GET /infra/export-data`): restaurar um backup deixa as sessões
  sem campanhas.

- Os 13 idiomas além de português e inglês mostram em inglês os textos novos do OpenMsg.
- O anti-banimento está ligado na VM desde 08/10/2026 (`SEND_PACING_ENABLED=true`, cotas padrão). Ele vale para todo
  envio da sessão, inclusive as respostas do Hermes e do n8n: quem passa da cota recebe HTTP 429 com
  `code: SEND_PACING_LIMITED`.
- Dois pontos do anti-banimento são menos cautelosos que as cotas. A campanha manda uma mensagem a cada 3 a 5
  segundos, então a cota do dia sai em rajada. E a cota vira às 00:00 UTC (21:00 em Brasília), não numa janela de
  24 horas: uma campanha que gasta a cota às 20:50 recomeça às 21:00, e manda duas cotas em poucos minutos. Para
  contatos que nunca falaram com o número, vale baixar `SEND_PACING_COLD_DAILY_CAP` no `.env`.
- As métricas de campanha (entregues, lidas, respostas e tempo até a resposta) estão na VM desde 11/10/2026. Até
  essa data nenhuma campanha tinha sido criada em produção, então todas as campanhas da VM têm as métricas
  completas.
- A sessão da VM ainda não tem webhook: nenhuma mensagem recebida chega ao Hermes ou ao n8n, e a resposta a uma
  campanha aparece só em **Conversas**. O rascunho do n8n está inativo; as credenciais foram validadas, mas
  faltam modelos de mensagem, regras de cobrança e os requisitos de ativação do
  [guia da integração](docs/examples/openmsg-campaign-replies.md#antes-de-ativar).
- Não há como excluir uma campanha: a lista de números fica guardada até a sessão ser excluída.
- Não há recuperação de senha por e-mail; o caminho é sempre um admin ou o `.env` da VM.
- O gateway de IA está ligado na VM desde 15/12/2026 (`COMPOSE_PROFILES=ai` e as variáveis `CODEX_*` no `.env`),
  com a conta ChatGPT conectada, modelo `gpt-5.6-luna` e esforço baixo. A cota é a de uma assinatura pessoal: as
  respostas automáticas e as ferramentas de IA do MCP gastam a mesma.
- O MCP está ligado na VM desde 16/12/2026, com as ferramentas de escrita (`MCP_ENABLED=true`,
  `MCP_READONLY=false`): um agente com chave de operador cria e cancela campanhas e envia mensagens. O cliente
  MCP deve pedir confirmação antes de cada chamada de escrita.
- Algumas falhas de teste no Windows (permissões de arquivo, quebras de linha) acontecem também no OpenWA original
  e não têm relação com o fork; o CI roda em Linux.
