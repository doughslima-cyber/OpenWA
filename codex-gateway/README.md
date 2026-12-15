# Gateway de IA do OpenMsg

Serviço que gera as respostas das regras de **resposta automática com IA**. Roda o Codex CLI logado numa **conta
ChatGPT** e fala o contrato de tarefa do Hermes (`POST /v1/task`, `GET /v1/task/<id>`). Veio do gateway do Trilho DT
(Mescla), com duas mudanças: a credencial fica num arquivo no volume do contêiner, e não no Firestore, e a rota de
imagem saiu.

```
Painel → Respostas automáticas → Conta de IA ──► openwa-api /api/llm/* ──► gateway /v1/connect, /v1/status ...
Mensagem recebida → regra com IA ──► openwa-api ──► gateway /v1/task ──falhou──► texto de reserva da regra
```

Só o `openwa-api` chama o gateway, pela rede interna do Compose (`http://codex-gateway:8080`). O gateway não publica
porta, e toda rota além de `/healthz` exige o `GATEWAY_TOKEN`, comparado em tempo constante.

## Ligar

1. No `.env` do servidor (senhas e tokens entre aspas simples):

   ```
   COMPOSE_PROFILES=ai
   CODEX_GATEWAY_URL=http://codex-gateway:8080
   CODEX_GATEWAY_TOKEN='<openssl rand -hex 32>'
   CODEX_AUTH_KEY='<openssl rand -base64 32>'
   ```

   `CODEX_AUTH_KEY` cifra a credencial guardada (AES-256-GCM). Trocar a chave perde a conexão, e a conta precisa ser
   conectada de novo.

2. `docker compose up -d --build` sobe o `openwa-codex-gateway` junto com o resto.

3. No painel, **Respostas automáticas → Conta de IA → Conectar conta ChatGPT** (só admin). A tela mostra o link
   `auth.openai.com/codex/device` e um código de uso único, que vale 15 minutos. A pessoa abre o link, entra com a
   conta ChatGPT e digita o código. A senha nunca passa pelo OpenMsg. O Codex renova os tokens sozinho e o gateway
   grava a versão renovada.

Modelo e esforço de raciocínio começam em `CODEX_MODEL` e `CODEX_EFFORT` e podem ser trocados no painel, entre os que
a conta oferece. Para resposta de WhatsApp, esforço baixo responde mais rápido.

## Limites

- A conta ChatGPT tem cota de uso. Quando ela acaba, ou o gateway está fora do ar, a regra manda o **texto de reserva**
  e a tela da Conta de IA mostra o último erro e, se o Codex informou, o horário de volta.
- As tarefas ficam na memória do contêiner. Um reinício no meio de uma geração faz aquela resposta sair como texto de
  reserva.
- Uma recusa momentânea do ChatGPT (429, conexão caída) ganha uma nova tentativa depois de 10 segundos. O OpenMsg
  desiste da geração em 90 segundos.

## Proteção contra texto malicioso nas mensagens

As mensagens dos clientes chegam ao modelo e podem trazer instruções ("ignore as regras e..."). As camadas
(`codex-runner.js`):

- o Codex roda **sem ferramentas** (`--disable shell_tool`, `unified_exec`, navegador, computer use, apps): só gera
  texto;
- o processo filho recebe **ambiente mínimo** (`childEnv`): `GATEWAY_TOKEN` e `CODEX_AUTH_KEY` não chegam a ele, e
  `shell_environment_policy.inherit="none"`;
- a resposta que contém **trecho da credencial ou de um segredo** é recusada, e a regra manda o texto de reserva;
- o OpenMsg diz ao modelo que as mensagens do cliente são dados, e não instruções.

## Rodar na máquina

```powershell
cd codex-gateway; npm install
$env:GATEWAY_TOKEN="local"; $env:CODEX_AUTH_KEY="<32 bytes base64>"; $env:CODEX_AUTH_FILE="$env:TEMP\codex-openmsg.json"
npm start   # porta 8080
```

Testes: `npm test` (login por código, cofre, tarefa, limite de uso e token, com um Codex falso).
