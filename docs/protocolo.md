# Protocolo ESPZ

O ESPZ é uma suíte de ferramentas que **rodam nativas no ESP32**. O app (Android por Bluetooth ou USB, ou a página
web pela rede de casa ou pelo servidor do PC) é só o display e o armazenamento: desenha o que o aparelho manda,
reenvia os toques como `chamar` e guarda os dados. O catálogo das ferramentas vem do firmware (`sistema.catalogo`).
Os transportes falam com o aparelho pelas **mesmas mensagens JSON**, só muda o meio.

## Transportes

| Transporte | Como | Quem usa |
|---|---|---|
| WebSocket | `ws://<ip>/ws` (ou `ws://espz.local/ws`), uma mensagem JSON por quadro de texto | página web servida pelo próprio ESP32 em `http://espz.local`, ou pelo servidor do PC (`servidor/`) |
| Bluetooth LE | serviço Nordic UART: `6e400001-b5a3-f393-e0a9-e50e24dcca9e`; o app escreve no RX `6e400002-…` (escrita sem resposta) e recebe notificações do TX `6e400003-…`. Nome anunciado: `ESPZ` | app Android |
| USB serial | porta UART do ESP (CP2102) a 115200; **uma mensagem JSON por linha** (terminada em `\n`). Linhas que não começam com `{` são comandos de serviço da serial (`estado`, `log`, `apagar pin`…), não protocolo | servidor do PC (`servidor/`) e, no Android, cabo OTG |

**USB serial**: é o transporte que não cai na captura do ESPZcrack (o Bluetooth é desligado durante a captura). O
servidor do PC (`servidor/espz_servidor.py`) abre a COM, serve a página `web/` e faz a ponte WebSocket↔serial; no
Android, o cabo OTG faz o mesmo papel do Bluetooth. Como a USB não avisa quando o cabo sai, o cliente manda
`{"t":"sair"}` ao desconectar para o ESP liberar a sessão e envia `{"t":"ping"}` periodicamente (a cada 5 s) enquanto
há sessão ativa; se o aparelho ficar **20 s** sem receber nenhuma mensagem pela serial (`SERIAL_TIMEOUT_MS`), encerra
a sessão automaticamente.

**Pedaços no Bluetooth**: cada pacote BLE começa com 1 byte de controle; o resto é um pedaço do texto UTF-8 da
mensagem. Bit 0 do controle = 1: "continua no próximo pacote"; = 0: "último pedaço" (a mensagem está completa). O
tamanho do pedaço é `MTU − 3 − 1`; o app pede MTU 247. Mensagem máxima: 8192 bytes (em todos os transportes). Pacotes de uma mensagem chegam em
ordem e não se misturam com os de outra (um remetente manda uma mensagem por vez). Se o aparelho não consegue
terminar uma mensagem, manda um pacote vazio com o bit 0 em 0: o app descarta o que juntou (vira JSON inválido).

## Entrada

Toda conexão começa com a entrada. Antes dela, só `entrar` e `criar_pin` são aceitos; o resto é ignorado.

```json
→ {"t":"entrar","pin":"123456"}
← {"t":"entrou","ok":true}
← {"t":"entrou","ok":false,"erro":"pin"}         PIN errado
← {"t":"entrou","ok":false,"erro":"bloqueado"}   5 erros: espere 1 minuto
← {"t":"entrou","ok":false,"erro":"cheio"}       já há 4 conexões
← {"t":"entrou","ok":false,"erro":"sem_pin"}     aparelho novo: crie o PIN
→ {"t":"criar_pin","pin":"123456"}              só vale enquanto o aparelho não tem PIN
← {"t":"entrou","ok":true}
```

Regras da entrada:
- PIN vazio ou fora do formato é recusado com `pin` sem contar como tentativa: o app sem PIN guardado manda
  `"pin":""` só para saber se o aparelho já tem dono.
- Quem conecta e não entra em **60 s** é desconectado. A vaga do Bluetooth é só dele e a da USB é só dela; com a
  rede cheia, sai a conexão que está há mais tempo sem entrar. Na USB, após entrar, a sessão também expira por
  inatividade após **20 s** sem tráfego (mantida viva via `{"t":"ping"}` → `{"t":"pong"}`) ou ao receber
  `{"t":"sair"}`.
- Trocar ou apagar o PIN derruba todas as outras sessões.
- No WebSocket, um `Origin` diferente de `http://espz.local` e `http://<ip do aparelho>` é recusado no handshake.
- Nada é cifrado (nem o Bluetooth nem o `ws://`): use em casa.

O PIN tem 6 números e fica na memória do ESP32. Sem PIN (aparelho novo ou depois de segurar o botão **BOOT** da placa
por 5 s, que apaga PIN e Wi-Fi), o primeiro que criar vira o dono. Logo depois de entrar, o aparelho manda o `estado` e
o histórico agregado (`{"t":"historico","linhas":[...]}` — dividido em lotes para respeitar o limite de 8192 bytes;
novas linhas em tempo real chegam via `{"t":"log","linha":...}`).

## Keepalive / Heartbeat (`CANAL_SERIAL`)

```json
→ {"t":"ping"}
← {"t":"pong"}
```

Qualquer mensagem recebida na serial renova o temporizador de atividade da sessão (`20 s`). O servidor PC e o cliente
Android OTG enviam `{"t":"ping"}` a cada `5 s` enquanto a sessão está aberta; mensagens `{"t":"pong"}` são apenas de
observabilidade e podem ser ignoradas silenciosamente pelo cliente.

## Chamadas

```json
→ {"t":"chamar","id":7,"mod":"pino","fn":"escrever","args":[2,1]}
← {"t":"resposta","id":7,"ok":true,"valor":null}
← {"t":"resposta","id":7,"ok":false,"erro":"GPIO6 não está livre"}
```

`id` é um número escolhido por quem chama, devolvido na resposta.

| Módulo | Função | Argumentos | Devolve |
|---|---|---|---|
| `sistema` | `info` | — | `{versao, ip, rede, rssi, memoria, memoriaMin, ligado, modulos}` |
| | `catalogo` | — | `{categorias:[{nome, icone, ferramentas:[{id, titulo, icone, descricao}]}]}` (o app monta o menu a partir disto) |
| | `redes` | — | nada na hora; depois o evento `sistema/redes` (erro enquanto uma rede nova está em teste) |
| | `wifi` | `ssid, senha` | nada na hora; depois o evento `sistema/wifi` |
| | `esquecer_wifi` | — | `null` |
| | `trocar_pin` | `atual, novo` | `null` |
| | `reiniciar` | — | `null` (reinicia meio segundo depois) |
| `pino` | `livres` | — | `{saida:[...], entrada:[...]}` |
| | `modo` | `n, "saida"/"entrada"/"pullup"/"pulldown"` | `null` |
| | `escrever` | `n, 0/1` | `null` |
| | `ler` | `n` | `0` ou `1` |
| | `analogico` | `n` | milivolts |
| | `pwm` | `n, freq, 0-255` | `null` (no máximo 4 pinos com PWM, um timer cada) |
| `crack` | `scan` | — | `{ok:true}`; a lista chega no evento `crack/redes` |
| | `capturar` | `ssid, bssid, canal, deauth?` | `{ok:true}`; começa a captura no modo monitor (`deauth` liga/desliga a injeção; padrão `true`) |
| | `parar` | — | `{ok:true}` |

Pinos: só os livres (ver [hardware.md](hardware.md)). Quando a última conexão cai, os pinos mexidos voltam a ser
entrada e a captura do ESPZcrack para.

## Eventos (do aparelho para todos os conectados)

```json
← {"t":"evento","mod":"sistema","nome":"redes","dados":{"redes":[{"ssid":"Casa","rssi":-60,"aberta":false}]}}
← {"t":"evento","mod":"sistema","nome":"redes","dados":{"redes":[],"erro":"A busca não começou; tente de novo"}}
← {"t":"evento","mod":"sistema","nome":"wifi","dados":{"ok":true,"ip":"10.9.21.14"}}
← {"t":"evento","mod":"crack","nome":"redes","dados":{"redes":[{"ssid":"Casa","bssid":"AA:BB:...","canal":6,"rssi":-52,"seguranca":"WPA2","oculta":false}]}}
← {"t":"evento","mod":"crack","nome":"capturando","dados":{"ssid":"Casa","canal":6,"segundos":60,"deauth":true,"metodo":"monitor"}}   o BT vai cair já já
← {"t":"evento","mod":"crack","nome":"progresso","dados":{"pacotes":312,"doAlvo":40,"eapol":2,"deauth":36,"estacoes":2,"segundos":18,"rodando":true}}
← {"t":"evento","mod":"crack","nome":"resultado","dados":{"capturou":true,"tipo":"handshake","hc22000":"WPA*02*...","pcap":"<base64>","rede":"Casa","segundos":18,"pacotes":420,"doAlvo":420,"eapol":2}}
← {"t":"estado", ...como sistema.info..., "ble":true, "wifi":true}   ao mudar, ou a cada 5 s
← {"t":"historico","linhas":["12s ESPZ 0.4.0 pronto","..."]}        enviado ao autenticar
← {"t":"log","linha":"12s Wi-Fi conectado: http://10.9.21.14"}
← {"t":"pong"}                                                      resposta a {"t":"ping"}
```

## Ferramentas

As ferramentas rodam nativas no ESP; o catálogo (`sistema.catalogo`) diz quais existem. O alvo vem do app em tempo
real, nada de material de captura fica gravado no aparelho. Categorias atuais: **Rede Wi-Fi** (ESPZcrack) e
**Pinos/GPIO**.

- **ESPZcrack** (`crack`): captura de handshake da própria rede para estudo.
  - `scan`: lista as redes por perto (nome, BSSID, canal, sinal, segurança, oculta) no evento `crack/redes`. Reaproveita
    a varredura para escolher o alvo.
  - `capturar` (`ssid, bssid, canal, deauth?, metodo?`): entra em modo monitor (promíscuo) no canal do alvo e captura o
    handshake dos quadros EAPOL. Pega os dois materiais que servem ao hashcat, conforme vêm: o **PMKID** (M1, `WPA*01`;
    PMKID zerado é ignorado) e o **handshake completo** (M1 ANonce + M2 SNonce/MIC, `WPA*02`). Com `deauth` ligado
    (padrão), o ESP **injeta quadros de deauth** nas estações do alvo (broadcast + dirigido às estações vistas, motivo
    0x07) a cada `CRACK_DEAUTH_INTERVALO_MS`: elas caem e reconectam, e o handshake passa pelo monitor sem ninguém
    reconectar à mão. É injeção 802.11 crua (`ieee80211_raw_frame_sanity_check` desligado + `esp_wifi_80211_tx`), só na
    própria rede. `deauth:false` volta à captura passiva (espera uma (re)conexão natural). O arg `metodo` escolhe entre
    `"monitor"` (padrão) e `"clone"` (**Evil Twin**): no clone o ESP sobe um SoftAP CLONADO do alvo (mesmo MAC/SSID/canal,
    WPA2 com senha fictícia) junto do monitor, e o deauth passa a sair pela interface de AP (origem = BSSID real) para
    empurrar a estação a reassociar na rede REAL — o handshake WPA*02 é pego pelo monitor como sempre (não se captura o
    clone, então não há problema de self-TX). O clone **não vence PMF/802.11w**. Vai avisando
    `crack/progresso` (pacotes, doAlvo, eapol, deauth enviados, estações, segundos) e, ao pegar, manda `crack/resultado` com `tipo`
    (`pmkid`, `handshake` ou `pmkid+handshake`) e o `hc22000` (uma ou duas linhas) para quebrar no PC
    (`hashcat -m 22000`) ou no A23. O resultado também traz `pcap`: um `.pcap` (base64, LINKTYPE_IEEE802_11) com os
    quadros EAPOL vistos (até `CRACK_PCAP_QUADROS`), para abrir no Wireshark e diagnosticar uma captura que não fechou;
    vem mesmo quando `capturou:false`, se algum EAPOL apareceu. **Desliga o Bluetooth durante a captura:** com Wi-Fi e BT juntos o SDK obriga o modem sleep e o RX fica
    quase morto (~1 pacote/s), perdendo o handshake; sem BT o Wi-Fi fica em RX contínuo e pega o handshake. Por isso a
    captura avisa antes (`crack/capturando`), roda **sozinha** por até `CRACK_CAPTURA_MAX_S` mesmo com o app caído, e
    guarda o resultado; o BT volta ao terminar e o resultado é reenviado a quem reconectar. O handshake só aparece
    quando um aparelho **(re)conecta** na rede durante a captura.
  - `parar`: encerra a captura e devolve a rede.
  - O material de captura (PMKID/hc22000) vai só nos eventos, **nunca no log**. Use só em redes suas — é estudo da
    própria rede.

## Ponte do app Android

A WebView do Android não tem Web Bluetooth. O app carrega a mesma página (`web/`, embutida no APK) e põe na página o
objeto `EspzNativo`; a página usa ele no lugar do WebSocket quando ele existe.

| Página → app | O que faz |
|---|---|
| `EspzNativo.conectar()` | pede as permissões, procura o aparelho `ESPZ` (serviço Nordic UART) e conecta; lembra o último endereço |
| `EspzNativo.desconectar()` | desconecta |
| `EspzNativo.enviar(json)` | manda uma mensagem inteira; o app divide em pedaços |
| `EspzNativo.versao()` | versão do app |
| `EspzNativo.salvar(nome, texto)` | grava um arquivo de texto em Downloads/ESPZ (a WebView não baixa `blob:`) |
| `EspzNativo.salvarBase64(nome, base64)` | grava um arquivo binário (base64) em Downloads/ESPZ, ex.: o `.pcap` |

| App → página | Quando |
|---|---|
| `window.espzNativo.receber(json)` | chegou uma mensagem inteira (já remontada dos pedaços) |
| `window.espzNativo.status(s)` | `procurando`, `conectando`, `conectado`, `desconectado` ou `erro:<texto>` |

Arquivos (ex.: o `.hc22000` que o ESPZcrack produz) saem por `EspzNativo.salvar`; no navegador, por download comum.
Dados de entrada (wordlists) entram pelo seletor de arquivos da WebView (`<input type=file>`).
