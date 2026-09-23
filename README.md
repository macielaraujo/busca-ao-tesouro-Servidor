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

## Segurança e operação

`.env`, `node_modules` e os logs são ignorados pelo Git. A autenticação por token protege os comandos administrativos; MQTT/TLS e credenciais devem ser habilitados se a rede deixar de ser controlada. `timestampLocalMs` é uptime da ESP e não é comparável diretamente ao relógio UTC do servidor; para latência rigorosa, registre marcos locais e sincronize relógios antes do cálculo.
