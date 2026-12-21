# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

ESPZ: ESP32 DevKit V1 sem display que guarda só o sistema (rede, Bluetooth, pinos, infravermelho e os motores das
ferramentas). As ferramentas (hoje Rede Wi-Fi: varredura e teste de senha por dicionário da própria rede) são
programas moram no app: a mesma página `web/` roda no navegador (servida pelo próprio aparelho, WebSocket) e no app
Android (WebView + ponte Bluetooth). Textos, comentários, serial e commits em português do Brasil. Uso: `README.md`;
contrato aparelho ↔ apps: `docs/protocolo.md`; pinos e ligações: `docs/hardware.md`.

Repositório privado `Bruno1991/sESPZ_Sys`, licença MIT. Até a 0.1.x o ESPZ tinha display RepRap, encoder, SD e
programas em Lua: tudo isso saiu na 0.2.0 (encoder dava cliques falsos, o display prendia pinos). O pet creeper saiu
na 0.3.0: o foco agora são ferramentas carregadas do telefone (nada fixo no firmware). O detalhe do encoder prendia
pinos). O `s_ESPINO_Sys` foi só estudo e mapeamento.

## Comandos

Rodar na raiz (Git Bash). PlatformIO e esptool ficam no `.venv`; toolchains em `.platformio/`.

```bash
.venv/Scripts/pio run -d firmware                                   # compilar (gera firmware/src/web_embutida.h)
.venv/Scripts/pio run -d firmware -t upload --upload-port COM3      # gravar
node --test testes/ir.test.js                                       # protocolos de IR e .ir do Flipper
ESPZ_PIN=<pin> .venv/Scripts/python testes/protocolo.py <ip>        # protocolo contra o aparelho (LED, IR)
cd android && JAVA_HOME=/c/dev/jdk-17.0.2 ./gradlew testDebugUnitTest assembleRelease lintRelease
```

Antes de gravar, confirme que a COM3 é o CP2102 (`VID_10C4`): o celular Samsung também cria porta COM. Serial sem
reiniciar o ESP32: `dtr=False; rts=False`; reset pelo EN: `rts=True`, 0,1 s, `rts=False`. Se a COM3 der "dispositivo
não está funcionando", só tirar e pôr o cabo resolve (reiniciar o driver pede administrador).

O PIN do aparelho é do dono: não o mostre nem grave em arquivo do projeto. Para testar, use a serial `apagar pin`,
crie um PIN de teste pelo `testes/protocolo.py` e, no fim, `apagar pin` de novo para o dono criar o dele.
**`resetar` também apaga o Wi-Fi**, e a senha não está em lugar nenhum do PC.
O `.bin` único da Release (`merge_bin`, endereço `0x0`) também apaga a NVS (Wi-Fi, PIN): o `merge_bin` preenche
os vãos com 0xFF. Para atualizar o aparelho do dono, grave só o programa em `0x10000` (ou `pio run -t upload`).

## Arquitetura

- **Firmware** (`firmware/src`, Arduino 2.x, partição `huge_app`):
  - `sessao.cpp`: sessões, PIN, despacho de `chamar` e eventos. Tudo roda na tarefa do `loop()`.
  - `rede.cpp`: Wi-Fi, só cliente. As tarefas `async_tcp` (WebSocket) e NimBLE (`ble.cpp`) só chamam
    `chegou`/`abriu`/`fechou`, que põem itens em filas.
  - Módulos: `pinos.cpp`, `ir.cpp` (RMT: TX canal 0, RX canal 2 com 6 blocos), `ferramentas.cpp` e `sistema`
    (em `sessao.cpp`). `ferramentas.cpp`: motores comandados/abastecidos pelo app; o teste de senha Wi-Fi pausa a
    rede (`redePausar`) e tenta conectar com cada senha que o telefone manda em lotes.
- **Página** (`web/`):
  - Mesma moldura e componentes do Craft Panel; `xp.css` e os SVGs são cópia sem alteração do classic-stylesheets.
  - Texto entra só por `textContent`.
  - `app.js` escolhe o transporte: `window.EspzNativo` existe → Bluetooth do app; senão, WebSocket em `location.host`.
  - `ir.js` roda no navegador e no node (testes); `ferramentas.js` tem o catálogo por categoria, a lista de exemplo
    e o fluxo do teste de senha (manda a lista em lotes e acompanha progresso/resultado por eventos).
  - `ferramentas/embutir_web.py` (extra_script do PlatformIO) gzipa `web/` para `web_embutida.h`, fora do git.
- **Android** (`android/`, `br.saile.espz`):
  - Uma Activity com WebView (`WebViewAssetLoader`, `https://appassets.androidplatform.net/web/`) e `PonteJs` (`EspzNativo`).
  - `Ble.kt`: último endereço primeiro, depois procura; MTU 247, fila de escrita.
  - `Pedacos.kt`: 1 byte de controle por pacote, até 8192 bytes.
  - Assinatura por `ESPZ_KEYSTORE_*` no `C:\dev\.env`; chave em `C:\dev\.secrets\espz-release.jks`.

## Regras que não são óbvias

- **Contrato e limites:** mudou o contrato? Atualize `docs/protocolo.md`, o firmware, `web/app.js` e, se mexer nos
  pedaços, `Pedacos.kt`. `MAX_MENSAGEM` (8192) é o mesmo nos três.
- **Infravermelho:** o aparelho só capta e envia tempos brutos; decodificar fica em `web/ir.js`. Os decodificadores
  são escritos do zero, sem código do Flipper; do Flipper só o formato `.ir` (endereço e comando em 4 bytes, pouco
  significativo primeiro).
- **Pinos:** `pino` só aceita `PINOS_SAIDA`/`PINOS_ENTRADA` (`config.h`).
  - A máscara de pinos usados é de 64 bits: em 21/12/2026 uma de 32 bits fez `1 << 39` virar o bit 7 e mexer no
    GPIO7 (flash), travando o chip.
  - PWM só em canais LEDC pares, porque o par 2k/2k+1 divide o timer.
- **Sessões:**
  - `sessoes[0]` é reservada ao Bluetooth.
  - Quem não entra em `ENTRAR_MS` (60 s) cai; com a rede cheia, sai quem está há mais tempo sem entrar.
  - Trocar ou apagar o PIN derruba as outras sessões.
  - PIN vazio ou fora do formato não conta como tentativa errada.
- **WebSocket:** só aceita `Origin` igual a `http://espz.local` ou `http://<ip>`, para barrar DNS rebinding. Sem
  `Origin` (app, ferramentas) passa. Envio sempre por `ws.text(id, ...)`: o cliente pode sumir na outra tarefa.
- **Filas:** as tarefas de rede e NimBLE têm watchdog. Nada de esperar sem limite nas filas; `conferirConexoes`
  limpa sessões cujo "fechou" se perdeu.
- **Wi-Fi:** na primeira partida da 0.2.0 o firmware copia uma vez (`migrado`) a rede que o ESPINO deixou na NVS
  `controle`; `esquecerRede` apaga as duas.
- **Ferramentas:** nada de ferramenta fixa no firmware — só motores genéricos (`ferramentas.cpp`); o alvo e os dados
  (lista de senhas) vêm do app. O teste de senha Wi-Fi chama `redePausar(true)` (a rede para de mexer no Wi-Fi),
  tenta conectar com cada senha e, no fim, `redePausar(false)`. Por isso use pelo BLE: pela rede a página cai. A
  senha em teste vai só no evento `progresso`, **nunca em `registrar()`** (regra: não logar senha). Catálogo e lista
  de exemplo ficam em `web/ferramentas.js`.
- **Prints:** o Chrome sem janela não desenha abaixo de 512 px de largura. Para prints de celular use CDP com
  `Emulation.setDeviceMetricsOverride`.
- **Bluetooth do PC:** o adaptador CSR8510 (`VID_0A12`) não conecta como central BLE no Windows ("Unreachable").
  Teste o Bluetooth com o Galaxy A23.
