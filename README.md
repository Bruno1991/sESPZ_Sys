# ESPZ

O ESPZ transforma um **ESP32 DevKit V1** num aparelho de bolso estilo Flipper Zero, comandado pelo celular. O ESP32
guarda só o sistema: rede, Bluetooth, pinos, infravermelho e os motores das ferramentas. As ferramentas ficam no app.

- **App Android** (`ESPZ`): conecta por **Bluetooth**, não precisa de Wi-Fi.
- **Navegador**: na rede de casa, `http://espz.local` abre a mesma página, servida pelo próprio aparelho.
- **Tema**: o do Craft Panel (Windows XP).
- **Ferramentas**: carregadas do telefone para o ESP na hora — nada de ferramenta fica gravado no aparelho, só os
  motores. A primeira categoria é **Rede Wi-Fi**: varredura e teste de senha (dicionário) da própria rede. Tudo é
  para estudo e uso em redes e aparelhos seus.

Sem display, encoder nem cartão SD: os pinos ficam livres para os módulos. Pinos e ligações estão em
[docs/hardware.md](docs/hardware.md).

## Começar

1. **Gravar o firmware** (uma vez, pelo USB): baixe `espz-firmware-0.4.0.bin` da Release e use o comando de
   [Gravar o firmware](#gravar-o-firmware).
2. **Instalar o app** `espz-0.4.0.apk` no celular (Android 8 ou mais novo).
3. **Primeira conexão:**
   - Abra o app com o ESPZ ligado por perto; ele procura sozinho.
   - O aparelho novo pede para **criar um PIN** de 6 números. Ele é pedido em toda conexão, pelo Bluetooth ou pela rede.
4. **Rede de casa** (opcional):
   - Ensine a rede em **Aparelho › Buscar redes**.
   - Depois o ESPZ também abre no navegador, em `http://espz.local` ou pelo IP mostrado no app.

**Esqueceu o PIN?** Segure o botão **BOOT** da placa por 5 segundos: o PIN e o Wi-Fi são apagados, e o próximo a
conectar cria um PIN novo.

## O que o app faz

São três abas: **Ferramentas**, **Aparelho** e **Console**. As ferramentas ficam todas na primeira, separadas por categoria.

| Aba › categoria | O que tem |
|---|---|
| **Ferramentas › Rede Wi-Fi** | Varredura de redes e teste de senha (dicionário). Ver detalhes abaixo. |
| **Ferramentas › Infravermelho** | Aprender e enviar controles remotos; `.ir` do Flipper. Ver detalhes abaixo. |
| **Ferramentas › Pinos / GPIO** | Ligar, desligar e piscar o LED da placa. Nos pinos livres: modo (saída, entrada, pull-up/down, PWM), ler o nível e ler a tensão em mV (32, 33, 36 e 39). |
| **Aparelho** | Informações (firmware, Wi-Fi, memória, bateria), Wi-Fi (buscar, conectar, esquecer), trocar PIN, reiniciar e mapa de pinos. |
| **Console** | O histórico do aparelho, ao vivo. |

Na categoria **Infravermelho**:
- **Aprender:** aprende botões de controle remoto.
  - Reconhece NEC, NECext, Samsung32, RC5, RC5X e Sony (SIRC de 12, 15 e 20 bits).
  - O que não reconhece fica gravado bruto.
- **Controle remoto:** monta controles com os botões aprendidos e envia com um toque.
- **Arquivos `.ir`:** importa e exporta no formato do **Flipper Zero**. As bibliotecas de controles do Flipper servem
  direto; RC6, Kaseikyo e outros entram no arquivo, mas ainda não são enviados.

Os controles ficam guardados no celular (ou no navegador). Para levar para outro aparelho, exporte o `.ir`.

Na aba **Ferramentas** (categoria **Rede Wi-Fi**):
- **Varredura de redes:** lista as redes por perto com nome, BSSID, canal, sinal e tipo de segurança. Não conecta em nada.
- **Teste de senha (dicionário):** avalia a força da senha de **uma rede sua**. Você escolhe o alvo na varredura e a
  lista de senhas (a de exemplo, ou um `.txt` do telefone, uma senha por linha). O ESP tenta conectar com cada senha
  e mostra o andamento ao vivo; se alguma serve, a rede é vulnerável a essa lista. Como o ESP sai do Wi-Fi de casa
  durante o teste, **use pelo app (Bluetooth)**: pela rede a página cairia. **Teste só redes suas** — é estudo da
  própria rede. A lista de senhas vem do telefone; nada fica no aparelho.

## Gravar o firmware

Precisa do Python com o `esptool` (`pip install esptool`). Com o ESP32 no USB:

```bash
esptool.py --chip esp32 --port COM3 --baud 460800 write_flash 0x0 espz-firmware-0.4.0.bin
```

O `espz-firmware-0.4.0.bin` da Release já tem bootloader, partições e firmware juntos (gravar no endereço `0x0`).
**Ele apaga as configurações guardadas**: Wi-Fi e PIN voltam do zero. Use na primeira gravação.

Para **atualizar sem perder nada**, grave só o programa, `espz-app-0.4.0.bin`, no endereço `0x10000`:

```bash
esptool.py --chip esp32 --port COM3 --baud 460800 write_flash 0x10000 espz-app-0.4.0.bin
```

Para compilar a partir do código, veja [Desenvolvimento](#desenvolvimento).

Também dá para ensinar o Wi-Fi pelo USB, sem o app: `python ferramentas/wifi.py --porta COM3`. A senha não aparece
na tela e não fica em arquivo.

## Segurança

- **PIN:** criado pelo dono e pedido em toda conexão. Cinco erros bloqueiam a entrada por 1 minuto, e quem não entra em
  1 minuto é desconectado. Trocar ou apagar o PIN derruba quem entrou com o antigo.
- **Rede:** o ESP32 é só **cliente** da rede de casa, nunca ponto de acesso. A página recusa WebSocket aberto por outro site.
- **Sem criptografia:** o Bluetooth e o WebSocket não são cifrados. Alguém capturando o rádio no momento da conexão
  poderia ler o PIN. Use em casa; o pareamento BLE com criptografia está nos próximos passos.
- **Pinos:** o módulo `pino` só mexe nos pinos livres. Quando o último app desconecta, todos voltam a ser entrada, e o
  infravermelho para de ouvir.

Detalhes da última auditoria: [docs/AUDIT_REPORT.md](docs/AUDIT_REPORT.md).

## Desenvolvimento

| Pasta | O que é |
|---|---|
| `firmware/` | PlatformIO (Arduino 2.x), C++. A página `web/` entra no firmware em gzip na hora de compilar. |
| `web/` | A página: `app.js` (abas e conexão), `ir.js` (protocolos e `.ir`), `ferramentas.js` (catálogo e Wi-Fi), tema XP. |
| `android/` | App Kotlin: WebView com a página e a ponte Bluetooth. Veja [android/README.md](android/README.md). |
| `docs/` | [protocolo.md](docs/protocolo.md) (o contrato entre aparelho e apps), [hardware.md](docs/hardware.md) e a auditoria. |
| `testes/` | `ir.test.js` (protocolos de infravermelho, no node) e `protocolo.py` (contra o aparelho). |
| `ferramentas/` | `embutir_web.py` (página no firmware) e `wifi.py` (Wi-Fi pelo USB). |

```bash
.venv/Scripts/pio run -d firmware                                  # compilar
.venv/Scripts/pio run -d firmware -t upload --upload-port COM3     # gravar
node --test testes/ir.test.js                                      # infravermelho
ESPZ_PIN=... .venv/Scripts/python testes/protocolo.py <ip>         # protocolo no aparelho (mexe no LED e no IR)
cd android && ./gradlew testDebugUnitTest assembleRelease          # app (JAVA_HOME=/c/dev/jdk-17.0.2)
```

## Próximos passos

Módulos com pinos já reservados ([docs/hardware.md](docs/hardware.md)):

| Módulo | Função |
|---|---|
| CC1101 | sub-GHz: controles de portão, sensores |
| PN532 | NFC |
| RDM6300 | RFID 125 kHz |
| Bateria | Medida da carga (a leitura já existe no firmware) |

Também nos próximos passos: o pareamento BLE com criptografia.

## Licença e créditos

MIT ([LICENSE](LICENSE)). Os decodificadores de infravermelho foram escritos do zero; do Flipper Zero, o ESPZ usa só o
formato dos arquivos `.ir`. `web/xp.css` e os SVGs dos controles vêm do classic-stylesheets (MIT, aviso no arquivo).

Desenvolvimento: Elias Bruno Silva e Claude Code.
