# Servidor da Caça ao Tesouro

Servidor Node.js/Express, MQTT e Socket.IO. Ele é a fonte autoritativa do jogo: valida a sequência, deduplica `deviceId:seq`, envia ACK/ACTIVATE em QoS 1, monitora heartbeats e grava eventos em `data/events.csv`.

## Preparação

1. Instale e inicie o Mosquitto local (porta 1883). Para desenvolvimento, a configuração deve permitir clientes da rede local.
2. Copie `.env.example` para `.env` e informe `MQTT_URL`, `GAME_ID` e um `ADMIN_TOKEN` forte. Para HiveMQ Cloud, use `mqtts://<host>:8883` e preencha `MQTT_USERNAME` e `MQTT_PASSWORD`.
3. Execute `npm install`, `npm test` e `npm start`.

O servidor abre em `http://localhost:3000`. O IP LAN dessa máquina deve ser usado em `TREASURE_MQTT_HOST` de todas as ESPs.

## Contrato com o app Flutter

- Estado inicial e mudanças: Socket.IO evento `game:state`, carga `{ type: "GAME_STATE", game }`.
- Consulta HTTP: `GET /api/game`.
- Início administrativo: `POST /api/game/start` com cabeçalho `X-Admin-Token`.
- Fim administrativo: `POST /api/game/end` com o mesmo cabeçalho.

O campo `game` inclui `status`, `activeCheckpointId`, `clue`, `currentStep`, `completedCount`, `total` e `devices`. O app deve exibir somente esse estado; ele não pode confirmar capturas.

## Salas do Caça Ouro (app 1.1.0)

O mesmo app cria e entra em salas, sem incluir `ADMIN_TOKEN` no APK.
Quem usa `POST /api/rooms` inicia o jogo e recebe `{roomCode, role: "organizer", accessToken, game}`.
Participantes usam `POST /api/rooms/join` com `{code}` e recebem papel `participant`
e outra credencial. O código é gerado pelo servidor e tem 6 caracteres.

- `GET /api/rooms/:code`: consulta autenticada por `Authorization: Bearer <accessToken>`.
- `POST /api/rooms/:code/end`: somente a credencial do organizador encerra a sala.
- Socket.IO: envie `auth: {code, token}`. `game:state` é enviado somente à sala autenticada.
- `room:closed` avisa todos os clientes quando o organizador encerra. O acesso antigo deixa de funcionar.
- `GET /health` inclui `roomsVersion: 1`, sem expor o estado da partida.

Uma sala fica ativa por conjunto de ESP32; outra criação recebe HTTP 409 enquanto ela existir.
O firmware mantém o mesmo `GAME_ID` e os tópicos MQTT. O código da sala é separado da identidade física.
Progresso e tempo são compartilhados. `finishedAt` registra a conclusão para estabilizar o tempo final.

As salas e credenciais ficam em memória. Reiniciar ou redeployar o servidor encerra o acesso;
crie uma nova sala após o reinício. Execute uma única instância para este conjunto de pistas.
Quem perder o acesso do organizador pode encerrar a sala pela rota administrativa de manutenção.
As rotas antigas `/api/game` exigem `X-Admin-Token`; o início legado é bloqueado enquanto existir sala ativa.

Os testes novos de HTTP e Socket.IO requerem Node.js 22+ e são executados com `npm test`.
Eles usam MQTT simulado e não iniciam partidas no broker real.
Publique estes arquivos no repositório usado pelo Render e faça deploy antes de distribuir o novo app.
Não altere as credenciais MQTT ou `GAME_ID` para esta atualização.

## Segurança e operação

`.env`, `node_modules` e os logs são ignorados pelo Git. A autenticação por token protege os comandos administrativos; MQTT/TLS e credenciais devem ser habilitados se a rede deixar de ser controlada. `timestampLocalMs` é uptime da ESP e não é comparável diretamente ao relógio UTC do servidor; para latência rigorosa, registre marcos locais e sincronize relógios antes do cálculo.

## Recuperação e validações do servidor 1.1.0

- Início, fim e capturas são processados em ordem. Capturas enfileiradas de uma rodada anterior não alteram a seguinte.
- Capturas repetidas recebem ACK sem duplicar progresso. A repetição recupera ACTIVATE perdido somente se a próxima pista ainda estiver ativa.
- A captura final continua recebendo ACK após a conclusão, mantendo `finishedAt` estável.
- Comandos MQTT têm confirmação QoS 1 e prazo `MQTT_COMMAND_TIMEOUT_MS` (padrão: 10000 ms). Comando expirado é removido da retransmissão pendente.
- `/health` só indica `mqttConnected: true` após a assinatura dos tópicos ser confirmada pelo broker. Isso não substitui verificar as ESP32 físicas.
- O servidor valida tópico, jogo, identidade da pista e sequência; captura MQTT retida não é tratada como novo botão pressionado.
- Falha ao criar sala libera a reserva. Falha ao encerrar preserva o acesso do organizador para tentar novamente.
- JSON inválido retorna 400, corpo excessivo retorna 413 e tentativas excessivas de código retornam 429 com `Retry-After`. O limite de entrada não bloqueia o encerramento autenticado.
- Escritas de eventos CSV são ordenadas para evitar cabeçalhos duplicados e linhas fora de ordem na inicialização.

Use Node.js 22 ou superior; `.node-version` seleciona a linha 22 na hospedagem.
Não foram adicionadas dependências para essas correções.
O `.env` local existente não precisa ser substituído. As variáveis novas são opcionais:

```dotenv
MQTT_COMMAND_TIMEOUT_MS=10000
TRUST_PROXY=0
```

`TRUST_PROXY=0` é apropriado para acesso direto. Atrás de um proxy confiável,
configure o número de saltos da sua hospedagem (por exemplo, `1` para um único proxy).
Isso permite limitar tentativas pelo IP correto. Não configure confiança irrestrita em cabeçalhos recebidos do público.
Veja a [documentação de proxies do Express](https://expressjs.com/en/guide/behind-proxies/)
e a [seleção de Node.js no Render](https://render.com/docs/node-version).

Consulte [RUNBOOK.md](RUNBOOK.md) para executar localmente, publicar no Render e testar com dois celulares.
