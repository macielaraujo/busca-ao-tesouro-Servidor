# Runbook de teste local

## Configuracao atual: uma ESP

O arquivo `.env` deste servidor deve conter `GAME_SEQUENCE=[1]`. A ESP deve
usar `TREASURE_CHECKPOINT_ID 1` e o mesmo `TREASURE_GAME_ID` do servidor.

## Inicializacao

1. Inicie o servidor com `npm.cmd start`.
2. Confirme `http://10.0.0.119:3000/health` no computador e no telefone na
   mesma rede Wi-Fi. O campo `mqttConnected` deve ser `true` e o checkpoint 1
   deve aparecer online.
3. Libere TCP 3000 em redes privadas no Firewall do Windows se o telefone nao
   conseguir abrir o endpoint.
4. Execute o app de operador com:

   ```powershell
   flutter run --dart-define=API_URL=http://10.0.0.119:3000 --dart-define=SOCKET_URL=http://10.0.0.119:3000 --dart-define=ADMIN_TOKEN=SEU_TOKEN
   ```

O token do operador fica dentro do APK. Use esse APK somente para testes ou
para o operador; nao o distribua aos jogadores.

## Teste funcional

1. Inicie a partida pelo app de operador.
2. Verifique que a ESP muda para `ACTIVE` e que o radar encontra
   `Treasure-CP-1`.
3. Pressione o botao. A ESP fica pendente e repete o mesmo evento de captura
   ate receber o ACK do servidor.
4. Confirme que o app mostra a partida concluida e a ESP fica `COMPLETED`.

## Quando chegarem as outras ESPs

Compile e grave uma vez por placa, mudando apenas `TREASURE_CHECKPOINT_ID` para
2 e 3. Depois altere `GAME_SEQUENCE=[1,2,3]`, reinicie o servidor e repita o
teste na ordem completa.

## Seguranca

Troque as credenciais Wi-Fi e MQTT que estavam em arquivos locais antes de
qualquer uso fora da rede controlada. Para iPhone ou distribuicao, publique o
servidor com HTTPS; o iOS bloqueia HTTP simples por padrao.
