# Protocolo ESPZ

O ESP32 guarda só o sistema: hardware, rede, Bluetooth e o pet. Os programas moram no app (Android, por Bluetooth) e
na página web (navegador, pela rede de casa). Os dois falam com o aparelho pelas **mesmas mensagens JSON**, só muda o
transporte.

## Transportes

| Transporte | Como | Quem usa |
|---|---|---|
| WebSocket | `ws://<ip>/ws` (ou `ws://espz.local/ws`), uma mensagem JSON por quadro de texto | página web servida pelo próprio ESP32 em `http://espz.local` |
| Bluetooth LE | serviço Nordic UART: `6e400001-b5a3-f393-e0a9-e50e24dcca9e`; o app escreve no RX `6e400002-…` (escrita sem resposta) e recebe notificações do TX `6e400003-…`. Nome anunciado: `ESPZ` | app Android |

**Pedaços no Bluetooth**: cada pacote BLE começa com 1 byte de controle; o resto é um pedaço do texto UTF-8 da
mensagem. Bit 0 do controle = 1: "continua no próximo pacote"; = 0: "último pedaço" (a mensagem está completa). O
tamanho do pedaço é `MTU − 3 − 1`; o app pede MTU 247. Mensagem máxima: 8192 bytes (nos dois transportes). Pacotes de uma mensagem chegam em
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
- Quem conecta e não entra em **60 s** é desconectado. A vaga do Bluetooth é só dele; com a rede cheia, sai a
  conexão que está há mais tempo sem entrar.
- Trocar ou apagar o PIN derruba todas as outras sessões.
- No WebSocket, um `Origin` diferente de `http://espz.local` e `http://<ip do aparelho>` é recusado no handshake.
- Nada é cifrado (nem o Bluetooth nem o `ws://`): use em casa.

O PIN tem 6 números e fica na memória do ESP32. Sem PIN (aparelho novo ou depois de segurar o botão **BOOT** da placa
por 5 s, que apaga PIN e Wi-Fi), o primeiro que criar vira o dono. Logo depois de entrar, o aparelho manda o `estado` e
o histórico (`log`).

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
| `ir` | `enviar` | `freq, duty, tempos` | `null` (tempos em µs: marca, espaço, marca, …; até 1024) |
| | `aprender` | `segundos` | `null`; o sinal chega no evento `ir/sinal` |
| | `parar` | — | `null` |
| `pet` | `ver` | — | `{nome, nivel, xp, xpProximo, humor, idadeDias}` |
| | `carinho` | — | o pet atualizado |
| | `nome` | `novo` | o pet atualizado |

Pinos: só os livres (ver [hardware.md](hardware.md)). O infravermelho confere o sinal inteiro antes de alocar:
no máximo 1024 tempos de até 1 s e 3 s no total. Quando a última conexão cai, os pinos mexidos voltam a ser entrada e o
infravermelho para de ouvir.

## Eventos (do aparelho para todos os conectados)

```json
← {"t":"evento","mod":"ir","nome":"sinal","dados":{"tempos":[9000,4500,560,560,...]}}
← {"t":"evento","mod":"ir","nome":"fim","dados":{}}                    aprender acabou sem sinal
← {"t":"evento","mod":"sistema","nome":"redes","dados":{"redes":[{"ssid":"Casa","rssi":-60,"aberta":false}]}}
← {"t":"evento","mod":"sistema","nome":"redes","dados":{"redes":[],"erro":"A busca não começou; tente de novo"}}
← {"t":"evento","mod":"sistema","nome":"wifi","dados":{"ok":true,"ip":"10.9.21.14"}}
← {"t":"evento","mod":"pet","nome":"mudou","dados":{...pet...}}
← {"t":"estado", ...como sistema.info..., "pet":{...}, "ble":true, "wifi":true}   ao mudar, ou a cada 5 s
← {"t":"log","linha":"12s Wi-Fi conectado: http://10.9.21.14"}
```

## Pet

O creeper vive no ESP32 (memória interna). Ganha experiência quando o aparelho é usado (infravermelho, pinos) e com
carinho; o humor cai devagar sem uso e sobe com uso e carinho. O app só desenha o que o aparelho manda.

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

| App → página | Quando |
|---|---|
| `window.espzNativo.receber(json)` | chegou uma mensagem inteira (já remontada dos pedaços) |
| `window.espzNativo.status(s)` | `procurando`, `conectando`, `conectado`, `desconectado` ou `erro:<texto>` |

Arquivos (`.ir` do Flipper) entram pelo seletor de arquivos da WebView (`<input type=file>`) e saem por
`EspzNativo.salvar`; no navegador, por download comum.
