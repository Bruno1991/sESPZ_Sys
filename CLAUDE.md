# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

ESPZ: ESP32 DevKit V1 sem display, uma **suíte de ferramentas que rodam nativas no ESP32** (hoje Rede Wi-Fi:
Captura de handshake/PMKID da própria rede para estudo; Pinos/GPIO) mais ferramentas de PC no hub (Gerador de
wordlist e Crack/hashcat, só pelo servidor). O app (a mesma página `web/`
no navegador por WebSocket, ou no Android por Bluetooth) é **só o display e o armazenamento**: desenha o que o ESP
manda, reenvia os toques como `chamar` e guarda os dados (wordlists, `.hc22000`). O **catálogo** das ferramentas é do
firmware (`sistema.catalogo`). Textos, comentários, serial e commits em português do Brasil. Uso: `README.md`;
contrato aparelho ↔ apps: `docs/protocolo.md`; pinos e ligações: `docs/hardware.md`; arquitetura-alvo:
`docs/STANDARDS.md`.

Repositório privado `Bruno1991/sESPZ_Sys`, licença MIT. Até a 0.1.x o ESPZ tinha display RepRap, encoder, SD e
programas em Lua: tudo isso saiu na 0.2.0 (encoder dava cliques falsos, o display prendia pinos). O pet creeper saiu
na 0.3.0. Na **0.4.0** a arquitetura virou suíte de ferramentas nativas: a lógica fica no ESP, o telefone só exibe e
guarda dados (antes as ferramentas eram carregadas do telefone). Também saíram nesta versão o Infravermelho e o
teste de senha por dicionário, substituídos pela primeira ferramenta nativa, o **ESPZcrack**. O `s_ESPINO_Sys` foi
só estudo e mapeamento.

## Comandos

Rodar na raiz (Git Bash). PlatformIO e esptool ficam no `.venv`; toolchains em `.platformio/`.

```bash
.venv/Scripts/pio run -d firmware                                   # compilar (gera firmware/src/web_embutida.h)
.venv/Scripts/pio run -d firmware -t upload --upload-port COM3      # gravar
ESPZ_PIN=<pin> .venv/Scripts/python testes/protocolo.py <ip>        # protocolo contra o aparelho (LED, crack)
.venv/Scripts/python servidor/espz_servidor.py                      # app no PC pela USB (http://localhost:8765)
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
  - Suíte em `firmware/src/ferramentas/`: `espzcrack.cpp` (Rede Wi-Fi: varredura + captura de handshake em modo
    promíscuo), `pinos.cpp`, e `suite.cpp` (a **tabela única de registro** `FERRAMENTAS`: uma linha por ferramenta com
    identidade do catálogo + `mod` + ponteiros `chamar`/`cuidar`; dela saem `catalogoFerramentas`, `chamarFerramenta`,
    `cuidarFerramentas` e `listarModulos` — sem lista de módulos repetida). `sessao.cpp` só trata o módulo `sistema`
    (embutido) à parte; `main.cpp` chama `cuidarFerramentas()` no `loop()`. Ferramenta nova = módulo + **uma linha** na
    tabela. `build_flags` tem `-Isrc` para os módulos da subpasta acharem `sistema.h`/`config.h`. O
    ESPZcrack pausa a rede (`redePausar`), põe o Wi-Fi em modo monitor no canal do alvo e captura os quadros EAPOL:
    PMKID do M1 (`WPA*01`, PMKID zerado é ignorado) e handshake completo M1+M2 (`WPA*02`). Com `deauth` (arg de
    `capturar`, padrão ligado) o ESP injeta quadros de deauth nas estações do alvo (`ieee80211_raw_frame_sanity_check`
    desligado + `esp_wifi_80211_tx`) para forçar a reconexão; `deauth:false` é passivo. O arg `metodo` (`"monitor"`
    padrão ou `"clone"`) liga o **Evil Twin**: sobe um SoftAP clonado do alvo (mesmo MAC/SSID/canal) junto do monitor e
    manda o deauth pela interface de AP; captura o handshake da rede REAL (não do clone), não vence PMF. Código do zero
    (MIT), sem Marauder/ESP32-Deauther (GPLv3). O resultado traz também um `.pcap` (base64) dos quadros EAPOL vistos.
- **Página** (`web/`):
  - Mesma moldura e componentes do Craft Panel; `xp.css` e os SVGs são cópia sem alteração do classic-stylesheets.
  - Texto entra só por `textContent`.
  - `app.js` escolhe o transporte: `window.EspzNativo` existe → ponte nativa do app; senão, WebSocket em `location.host`.
  - `ferramentas.js` monta o menu a partir do catálogo que o firmware manda (`sistema.catalogo`) mais duas fontes
    que **não** dependem do ESP: **Dados** (sempre presente: a ferramenta **Key DB**) e **Ferramentas do PC**
    (**Crack (hashcat)** e **Gerador de wordlist**, só quando `window.__ESPZ_PC__`, servidas pelo servidor; falam com
    as rotas `/crack/*`, não com o firmware). O menu mostra Key DB e as de PC mesmo sem o catálogo carregado. Estilo
    aircrack, cada função é uma ferramenta: **Captura de handshake** (varredura + captura + `.hc22000`/`.pcap`),
    **Gerador de wordlist** (combina caracteres num arquivo em `servidor/wordlists/`), **Crack** (escolhe a captura e
    roda o hashcat) e **Key DB**. A **Captura de handshake** não tem campo "rede alvo": a varredura lista as redes
    (nome, MAC, cripto, canal, sinal RSSI como barra) em **lista ou grade**, e o botão ▶ em cada rede WPA já inicia a
    captura; as opções **deauth** e **Evil Twin** ficam no topo da ferramenta. O Crack tem dois modos: **Wordlist**
    (`-a 0`: lista escolhida + regra best64 opcional) e **Máscara** (`-a 3`: gera os candidatos direto na GPU, sem
    lista — ex. `?d?d?d?d?d?d?d?d` = 8 dígitos); o servidor valida a máscara (`validar_mascara`: só placeholders
    `?d ?l ?u ?s ?a ?b ?h ?H`, sem charset custom) e barra keyspace acima de `MASK_CAP_KEYSPACE` (o cliente espelha o
    valor na prévia). O **Key DB** é uma **galeria por rede** (absorveu a antiga aba Capturas): junta, por BSSID
    (senão SSID), a captura `.hc22000`/`.pcap` (localStorage, aparece no celular e no PC) e, no PC, a senha recuperada
    pelo Crack, que grava sozinho ao achar (o cliente POSTa em `/crack/chaves/salvar` com os metadados da captura,
    guardado em `servidor/chaves.json`, fora do git e SEPARADO do log). Tem alternador **Galeria/Lista**: a **Galeria**
    (padrão) mostra cada rede num cartão com seus arquivos (`.txt` = SSID + senha, `.hc22000`, `.pcap`) como **ícones
    de bloco de notas** (símbolo `notepad`) clicáveis para baixar, ao lado do SSID; a **Lista** abre a ficha completa
    (detalhe, senha e hc22000 visíveis). Dá para importar `.hc22000`, salvar/exportar e apagar (não há adição manual). **Não existe mais a aba Capturas** nem a página `/crack` do servidor.
  - `ferramentas/embutir_web.py` (extra_script do PlatformIO) gzipa `web/` para `web_embutida.h`, fora do git.
- **Servidor PC** (`servidor/espz_servidor.py`, só stdlib + pyserial): abre a COM (CP2102), serve `web/` em
  `http://localhost:8765` e faz a ponte WebSocket↔serial — o terceiro transporte do firmware (`CANAL_SERIAL`, uma
  mensagem JSON por linha). É o transporte que não cai na captura do ESPZcrack. Guarda todo o tráfego e os erros de
  JS do app num SQLite (`espz_log.sqlite`, fora do git) visível em `/logs`. É **instância única**: subir de novo
  derruba a anterior (libera a COM) e `--parar` encerra o servidor sem subir outro — use antes de gravar o firmware,
  que precisa da COM (PIDs em `servidor/espz_servidor.pids`, fora do git). WebSocket feito à mão (RFC 6455) para
  reaproveitar a página sem alterá-la.
- **Android** (`android/`, `br.saile.espz`):
  - Uma Activity com WebView (`WebViewAssetLoader`, `https://appassets.androidplatform.net/web/`) e `PonteJs` (`EspzNativo`).
  - `Ble.kt`: último endereço primeiro, depois procura; MTU 247, fila de escrita.
  - `Pedacos.kt`: 1 byte de controle por pacote, até 8192 bytes.
  - Assinatura por `ESPZ_KEYSTORE_*` no `C:\dev\.env`; chave em `C:\dev\.secrets\espz-release.jks`.

## Regras que não são óbvias

- **Contrato e limites:** mudou o contrato? Atualize `docs/protocolo.md`, o firmware, `web/app.js` e, se mexer nos
  pedaços, `Pedacos.kt`. `MAX_MENSAGEM` (8192) é o mesmo nos três.
- **Pinos:** `pino` só aceita `PINOS_SAIDA`/`PINOS_ENTRADA` (`config.h`).
  - A máscara de pinos usados é de 64 bits: em 21/12/2026 uma de 32 bits fez `1 << 39` virar o bit 7 e mexer no
    GPIO7 (flash), travando o chip.
  - PWM só em canais LEDC pares, porque o par 2k/2k+1 divide o timer.
- **Sessões:**
  - `sessoes[0]` é reservada ao Bluetooth e `sessoes[1]` à USB (serial); a rede usa de `[2]` em diante. A sessão
    da USB se registra sozinha na primeira mensagem (não tem `abriu`) e só sai no `{"t":"sair"}` (a USB não avisa
    queda, e `conferirConexoes` não a derruba pelo prazo).
  - Quem não entra em `ENTRAR_MS` (60 s) cai; com a rede cheia, sai quem está há mais tempo sem entrar.
  - Trocar ou apagar o PIN derruba as outras sessões.
  - PIN vazio ou fora do formato não conta como tentativa errada.
- **WebSocket:** só aceita `Origin` igual a `http://espz.local` ou `http://<ip>`, para barrar DNS rebinding. Sem
  `Origin` (app, ferramentas) passa. Envio sempre por `ws.text(id, ...)`: o cliente pode sumir na outra tarefa.
- **Filas:** as tarefas de rede e NimBLE têm watchdog. Nada de esperar sem limite nas filas; `conferirConexoes`
  limpa sessões cujo "fechou" se perdeu.
- **Wi-Fi:** na primeira partida da 0.2.0 o firmware copia uma vez (`migrado`) a rede que o ESPINO deixou na NVS
  `controle`; `esquecerRede` apaga as duas.
- **Ferramentas (suíte):** a lógica roda nativa no ESP; o telefone só exibe e guarda dados. O catálogo é do firmware
  (`suite.cpp`, lido por `sistema.catalogo`) — o app não tem lista de ferramentas fixa. Ferramenta nova: um módulo em
  `firmware/src/ferramentas/` + entrada no catálogo + a tela no `web/`. O ESPZcrack chama `redePausar(true)` (a rede
  para de mexer no Wi-Fi), põe o Wi-Fi em promíscuo e captura; no fim, `redePausar(false)`. O material de captura
  (PMKID/hc22000) vai só nos eventos `crack/*`, **nunca em `registrar()`** (regra: não logar senha nem material de
  captura). Essa regra vale para o **log** (`espz_log.sqlite`); o **Key DB** (`servidor/chaves.json`) é a exceção
  pedida pelo usuário — um banco próprio das senhas recuperadas, separado do log e fora do git. A quebra pesada
  (hashcat) é no PC/A23; a wordlist (dado) fica no telefone. Só na própria rede — é estudo autorizado; código do zero
  (MIT), sem Marauder.
- **hashcat precisa de `stdin=DEVNULL` (descoberto em 22/12):** o `Hashcat._exec` roda o hashcat com
  `stdin=subprocess.DEVNULL`. Sem isso, com wordlist/keyspace pequeno o hashcat chega ao "final keyspace", abre o
  prompt interativo (`[s]tatus [p]ause … =>`) e **fica esperando uma tecla** — nunca encerra, o job trava em
  `rodando` e a senha achada (já no outfile) não chega ao app; ao Parar vira `parado` com a senha perdida. Além disso,
  no servidor **achar a senha vence o `parado`** (o `_exec` marca `achou` quando o outfile tem conteúdo) e o cliente
  trata `achou` não-vazio como sucesso (salva no Key DB e mostra a senha) mesmo se o estado veio `parado`.
- **Captura Wi-Fi exige o BT desligado (descoberto na 0.4.0):** com Wi-Fi e Bluetooth ligados juntos o SDK do ESP32
  **obriga o modem sleep** (antena única) e o RX do modo monitor fica quase morto (~1 pacote/s) — não pega o handshake.
  Forçar `esp_wifi_set_ps(WIFI_PS_NONE)` com o BT ligado dá `abort()`/reset (panic). Por isso o ESPZcrack **desliga o
  BT** na captura (`blePausar` = `NimBLEDevice::deinit(true)`, libera o controlador do rádio), roda em RX contínuo
  (`WIFI_PS_NONE`), e religa (`bleRetomar` = `iniciarBle()`) no fim. O controle (BLE) cai durante a captura: ela é
  **resiliente** — `ninguemMais()` não aborta uma captura em andamento (só a varredura), ela segue sozinha, guarda o
  resultado e o reenvia (`crackReenviar`) quando o app reconecta. O início do monitor é adiado ~1,5 s (o `ok` e o
  evento `crack/capturando` chegam ao app antes do BT cair). O handshake/PMKID só surge quando um aparelho
  **(re)conecta** na rede durante a captura. Para reproduzir/testar sem app: forçar a reassociação do A23 por
  `adb -s RX8TA06NC3W shell svc wifi disable/enable` com a captura rodando.
- **Prints:** o Chrome sem janela não desenha abaixo de 512 px de largura. Para prints de celular use CDP com
  `Emulation.setDeviceMetricsOverride`.
- **Bluetooth do PC:** o adaptador CSR8510 (`VID_0A12`) não conecta como central BLE no Windows ("Unreachable").
  Teste o Bluetooth com o Galaxy A23.
