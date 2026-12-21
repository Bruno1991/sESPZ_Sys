# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

ESPZ: sistema para ESP32 que roda **programinhas do cartão SD** (Lua) no display com encoder e no navegador, pela rede de
casa. Textos, comentários, mensagens da serial e commits em português do Brasil. Uso e como escrever um programa:
`README.md`.

O `s_ESPINO_Sys` foi estudo e mapeamento (motor, shield CNC, G-code); nada dele é dependência daqui. Daqui vieram o
mapa de pinos, o filtro do encoder, o editor de texto e o código de Wi-Fi/PIN/envio de arquivos, já testados lá.

## Comandos

Rodar na raiz (Git Bash). PlatformIO, esptool e ziglang ficam no `.venv`; as toolchains, em `.platformio/`.

```bash
.venv/Scripts/pio run -d firmware                                     # compilar
.venv/Scripts/pio run -d firmware -t upload --upload-port COM3        # gravar
.venv/Scripts/pio device monitor -d firmware -p COM3                  # serial, 115200 (digite "ajuda" para os comandos)
.venv/Scripts/python ferramentas/enviar_sd.py --porta COM3            # sd/ inteiro para o cartão (ou: ... apps/cobrinha)
.venv/Scripts/python ferramentas/enviar_sd.py --ip 10.9.21.14         # pela rede, PIN em ESPZ_PIN
.venv/Scripts/python ferramentas/wifi.py --porta COM3                 # o usuário digita rede e senha
.venv/Scripts/python -m ziglang c++ -std=c++17 -O1 testes/editor.cpp -o ed.exe && ./ed.exe   # editor de texto
node --check sd/www/app.js                                            # sintaxe do painel
```

Teste dos programas no PC (`testes/apps.lua`): precisa de um `lua` 5.4 compilado com **este** `luaconf.h` (inteiros de
32 bits, como no ESP32). Compile com o zig num diretório à parte, com o `lua.c` do pacote oficial copiado para uma pasta
vazia (senão ele pega o `luaconf.h` original, ao lado dele):

```bash
.venv/Scripts/python -m ziglang cc -O1 -std=gnu99 -Ifirmware/lib/lua/src -o lua32.exe firmware/lib/lua/src/*.c <pasta>/lua.c
./lua32.exe testes/apps.lua sd/apps
```

Antes de gravar, confirme que a COM3 é o CP2102 (`VID_10C4`): o celular Samsung (`VID_04E8`) também cria porta COM aqui.
Serial sem reiniciar o ESP32: `dtr=False; rts=False`. Reset pelo EN: `rts=True`, 0,1 s, `rts=False`.

## Arquitetura

- `firmware/` (PlatformIO, Arduino 2.x, partição `huge_app`): o ESP32 guarda só o firmware. Páginas ficam em `/www` e
  programas em `/apps/<id>/` no cartão. Sem página reserva no firmware (decisão do usuário).
- Tudo roda na tarefa do `loop()`. A rede (ESPAsyncWebServer, tarefa `async_tcp`) não mexe em tela, Lua nem SD de
  programa: põe pedidos na fila (`pedir`, `cuidarPedidos`) e lê cópias prontas (`estadoJson`, com mutex).
- `hw.cpp`: timer de 200 µs lê encoder e botão com o filtro de 4 amostras (0,8 ms); histórico (`registrar`, que também
  vai para o console da página). `interface.cpp`: telas do sistema, sobreposições (texto e aviso) e gestos do botão.
  `apps.cpp`: Lua. `rede.cpp`: Wi-Fi, PIN, API, WebSocket. `editor.h`: editor de texto do encoder, sem Arduino.
- Programa = `main.lua` (+ `app.json`, `web.html`). Contrato: `iniciar()`, `quadro()` (no ritmo de `sistema.fps`),
  `tecla(ev, n)`, `mensagem(t)`, `parar()`. Módulos: `tela`, `entrada`, `web`, `dados`, `pino`, `som`, `tempo`,
  `sistema` (lista completa no README). Só um aberto por vez.
- Proteções do Lua: teto de memória (`LUA_MEMORIA`, alocador próprio), 300 ms por chamada (gancho de contagem), só
  código-fonte (`load`, `dofile`, `loadfile` e `string.dump` removidos: bytecode derruba a VM), sem `io`/`os`/`package`.
  Erro fecha o programa e aparece no display e no console.
- `lib/lua`: Lua 5.4.7 de lua.org; **única alteração** `LUA_32BITS 1` no `luaconf.h` (inteiros de 32 bits e float, a FPU
  do ESP32 é de precisão simples). `math.maxinteger` = 2147483647; `tempo.ms()` dá a volta em ~24 dias.
- Página (`sd/www`): mesma moldura e componentes do Craft Panel (`s_Craft_Panel/craftpanel/static`). `xp.css` e os SVGs de
  controles são cópia sem alterações do classic-stylesheets (MIT, aviso no topo do arquivo); ajustes em `style.css`, que
  segue o do Craft até os balões. Texto entra por `textContent`. A aba Aparelho desenha o buffer do display (1024 bytes
  por quadro binário no WebSocket, 16 bytes por linha, bit 7 à esquerda) e manda giros e cliques.
- Página de programa: `/apps/<id>/web.html` num iframe do painel; fala com o `main.lua` por `ponte.js`
  (`espz.enviar` → `mensagem(t)`; `web.enviar(t)` → `espz.receber`). O PIN fica só no painel.

## Regras que não são óbvias

- O ESP32 é só cliente da rede de casa, nunca ponto de acesso (decisão do usuário). Rede e senha: menu do display
  (Configurações › Wi-Fi), `wifi.py` ou, na primeira partida, a que o ESPINO deixou na NVS (`controle`). Namespace `espz`.
- PIN de 6 números sorteado no 1º boot (NVS), pedido em toda a API e no WebSocket; 5 erros bloqueiam 1 min. Na serial,
  `pin` mostra o PIN: não o copie para a conversa nem para arquivos. A página nunca recebe senha de Wi-Fi (só o tamanho).
- O firmware só grava em `/www` e `/apps` (`caminhoGravavel`). Programa grava só em `/apps/<id>/dados/`.
- `pino` só aceita os GPIO livres (`PINOS_SAIDA`, `PINOS_ENTRADA` em `config.h`); ao fechar, `soltarPinos` volta cada um
  a entrada. **A máscara é de 64 bits e o laço confere a lista**: em 21/12/2026 uma máscara de 32 bits fez `1 << 39`
  virar o bit 7, e soltar o GPIO7 (flash) travou o chip em "invalid header" até um reset pelo EN.
- Botão do encoder: o filtro de 0,8 ms serve para o giro, não para o botão. Com ele, o repique da mola virava um segundo
  clique (entrava e voltava). O botão espera 20 ms estável. Empurrar o eixo também gira o encoder: giro com o botão
  apertado é ignorado fora do texto, e giro logo antes do aperto (30 ms) ou depois de soltar (80 ms) é descartado.
  `estado` na serial mostra `repiques` e `giros ignorados` para diagnosticar.
- Gestos do botão: girar escolhe; apertar confirma; segurar 1,2 s volta ou fecha o programa (reservado ao sistema, com
  barra no pé da tela). No
  texto: apertar insere, apertar e girar move o cursor, segurar 1 s e soltar apaga, segurar 3 s confirma. A página e a
  serial mandam os mesmos eventos (`gira <n>`, `clique`, `segura`, `cursor <n>`, `apaga`, `enter`).
- POST de arquivo precisa de `Content-Type` que não seja formulário (`application/octet-stream`): com
  `x-www-form-urlencoded` o servidor lê o corpo como campos e recusa (403).
- O Chrome sem janela não desenha abaixo de 512 px de largura: print "de celular" com 400 px corta a página.

## Pinos (ESP32 DevKit V1 + RepRapDiscount Full Graphic Smart Controller)

Medidos na bancada no ESPINO (20/12/2026), salvo onde diz o contrário. Ao confirmar um pino, registre aqui **e** em
`PINOS` (`sd/www/app.js`). Não anote pinagem suposta como se fosse medida.

| GPIO | Uso | Situação |
|---|---|---|
| 18, 19, 21 | Tela ST7920: E, R/W, RS (U8g2 por software) | ocupado, confirmado |
| 25, 32, 26, 33 | SD: SCK, MISO, MOSI, CS (SDHC de 32 GB a 10 MHz) | ocupado, confirmado |
| 14, 13 | Encoder A, B (20 cliques por volta, 4 transições por clique) | ocupado, confirmado |
| 22 | Botão do encoder | ocupado, confirmado |
| 27 | Segundo botão do display | ocupado, lido do firmware original, não confirmado |
| 23 | Buzzer ativo: soa em nível alto; parado fica em pull-down | ocupado, confirmado |
| 2 | LED azul da placa (programa LED) | livre; reservado: emissor infravermelho |
| 4 | — | livre; reservado: CC1101 GDO0 |
| 5 | — (pino de boot) | livre; reservado: CC1101 CS |
| 16, 17 | — | livres; reservados: I²C SDA, SCL (PN532) |
| 12 | em nível alto no boot põe a flash em 1,8 V e impede a partida | livre com cuidado |
| 15 | pino de boot (log do bootloader) | livre com cuidado |
| 34, 35, 36, 39 | só entrada, sem pull-up interno, ADC1 | livres; reservados: bateria, CC1101 GDO2, receptor IR, RDM6300 |
| 0 | botão BOOT | não usar |
| 1, 3 | serial USB | não usar |
| 6 a 11 | flash interna | nunca tocar |

Reservas para os módulos que o usuário vai comprar (proposta, nada ligado ainda): CC1101 no mesmo barramento SPI do SD
(SCK 25, MISO 32, MOSI 26) com CS 5, GDO0 4, GDO2 35; PN532 em I²C (16, 17); RDM6300 pela UART2, RX no 39;
infravermelho com emissor no 2 (transistor) e receptor no 36; bateria com divisor de tensão no 34. O SD foi lido a
10 MHz mas falhou a 400 kHz no começo do ESPINO (mau contato): compartilhar o barramento exige testar o SD de novo.

## Cuidados com pinos do ESP32

- 34, 35, 36 e 39 são só entrada e não têm pull-up interno; ADC2 (0, 2, 4, 12-15, 25-27) não funciona com Wi-Fi ligado.
- 0, 2, 5, 12 e 15 definem o modo de boot; 12 em nível alto no reset pode impedir a partida.
