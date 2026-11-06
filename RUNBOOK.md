# Executar e publicar o servidor Caça Ouro

## Preparar e testar

Use Node.js 22 ou superior. Na raiz `C:\programadev\hardware\servidorBuscaTesouro`:

```powershell
npm.cmd ci
npm.cmd test
```

A suíte usa broker MQTT simulado em localhost, o MQTT.js real e clientes HTTP/Socket.IO.
Ela não se conecta ao broker da instalação e não aciona as ESP32 físicas.
Não substitua `.env` nem envie esse arquivo ao Git. As credenciais existentes permanecem válidas.

## Executar localmente

1. Confira no `.env` o mesmo `GAME_ID` das ESPs, as credenciais MQTT e `GAME_SEQUENCE`.
   Para testar uma placa: `GAME_SEQUENCE=[1]`. Para três: `GAME_SEQUENCE=[1,2,3]`.
2. Execute `npm.cmd start`.
3. Aguarde os logs `MQTT connected` e `MQTT subscription ready`.
4. Consulte `http://localhost:3000/health`. Devem aparecer `roomsVersion: 1` e `mqttConnected: true`.
   A saúde pública não expõe mais o estado da partida nem a lista de dispositivos.
5. No celular na mesma rede, use o IP LAN do computador no lugar de `localhost`.
   Se necessário, libere TCP 3000 nas redes privadas do Firewall do Windows.
6. Na raiz do projeto Flutter, execute o mesmo app para organizador e participante:

```powershell
flutter run --dart-define=API_URL=http://IP-DO-COMPUTADOR:3000
```

Substitua `IP-DO-COMPUTADOR` pelo IP real. O Socket.IO acompanha a API automaticamente.
Não inclua `ADMIN_TOKEN` no comando do aplicativo.

## Publicar no Render

1. Execute os testes e revise `git diff` e `git status` no repositório do servidor.
2. Inclua as alterações em `src/`, `test/`, `package.json`, `package-lock.json`,
   `.node-version`, `.env.example`, `README.md` e `RUNBOOK.md`. Não inclua `.env`, `node_modules` ou logs.
3. Faça commit e push para a branch vinculada ao serviço no Render.
4. Aguarde o deploy automático ou use **Manual Deploy > Deploy latest commit**.
5. Use **Build Command** `npm ci` e **Start Command** `npm start`. Verifique que um
   `NODE_VERSION` antigo no painel não esteja sobrescrevendo `.node-version`; use Node 22+.
6. Mantenha as variáveis atuais de MQTT, `GAME_ID` e `GAME_SEQUENCE`.
   `ADMIN_TOKEN` continua exclusivo da manutenção; não é necessário para criar salas no app.
7. Se a hospedagem usar proxy, ajuste `TRUST_PROXY` para a quantidade de proxies confiáveis.
   O padrão `0` atende acesso direto; a configuração deve corresponder à topologia da hospedagem.
8. Confira `https://SEU-SERVICO.onrender.com/health`: `roomsVersion: 1` e `mqttConnected: true`.
9. Use o APK Caça Ouro 1.1.0 ou posterior com a URL HTTPS correta.

Essas etapas de publicação são manuais: editar arquivos neste repositório local não altera o serviço no Render.
Execute uma única instância para este conjunto de pistas. As salas continuam em memória:
reiniciar ou redeployar encerra os acessos e exige criar outra sala.

## Validar a instalação física

1. No celular A, toque em **Criar jogo** e copie o código. Confira o papel **Organizador**.
2. No celular B, toque em **Entrar no jogo**, informe o código e confira **Participante**.
3. Confira que o tempo avança nos dois aparelhos e inclui o período com a tela bloqueada.
4. A primeira ESP deve ficar `ACTIVE`. Abra o radar e aproxime o celular dela.
5. Pressione o botão físico. Confira progresso nos dois celulares e ativação da próxima pista.
6. Na última pista, confira a conclusão e o tempo final, que deve permanecer estável com os heartbeats.
7. Saia pelo participante e entre de novo: a mesma sala mantém o progresso.
8. Encerre pelo organizador: os participantes recebem aviso e o código antigo deixa de funcionar.
9. Crie outra sala e confira o novo código e o tempo zerado.

## Diagnóstico

- `mqttConnected: false`: confira URL, TLS, credenciais e permissão de assinatura/publicação no broker.
- HTTP 409 na criação: já existe uma sala ou uma operação em andamento; o organizador deve encerrá-la.
- HTTP 503: o comando não foi confirmado a tempo pelo broker. A operação falha em vez de esperar indefinidamente.
  Aumente `MQTT_COMMAND_TIMEOUT_MS` apenas se a rede exigir; o padrão é 10 segundos por comando.
- O organizador perdeu os dados do app: use a manutenção `POST /api/game/end` com o cabeçalho
  `X-Admin-Token` configurado no servidor, ou reinicie a instância para liberar a sala em memória.
- Logs `broker disconnected` e `MQTT unavailable` durante `npm test` pertencem aos cenários de falha simulada;
  confira o total final de testes aprovados.
