# Hardware do ESPZ

Placa: **ESP32 DevKit V1** (ESP32-WROOM-32, 4 MB de flash, USB pelo CP2102). Sem display, encoder nem SD.

**Situação das ligações (20/12/2026):** só a placa está montada. Infravermelho, bateria e os módulos ainda não foram
ligados. Os pinos abaixo são a **proposta** do projeto e ainda não foram medidos na bancada. Ao ligar um módulo,
confirme o pino e atualize esta tabela e `PINOS` em `web/app.js`.

## Pinos

| GPIO | Uso | Situação |
|---|---|---|
| 2 | LED azul da placa; livre no módulo `pino` | confirmado (LED acende pelo app) |
| 4, 13, 14, 17 | livres no módulo `pino` (entrada, saída, PWM) | livres |
| 32, 33 | livres, com leitura analógica | livres |
| 36, 39 | livres, só entrada, com leitura analógica | livres |
| 25 | infravermelho: emissor | proposta |
| 35 | infravermelho: receptor | proposta |
| 34 | bateria: divisor de tensão | proposta |
| 18, 19, 23, 5 | CC1101 (sub-GHz): SCK, MISO, MOSI, CS (VSPI) | reservados |
| 27, 26 | CC1101: GDO0, GDO2 | reservados |
| 21, 22 | PN532 (NFC): I²C SDA, SCL | reservados |
| 16 | RDM6300 (RFID 125 kHz): RX da UART2 | reservado |
| 12 | em nível alto no boot põe a flash em 1,8 V e impede a partida | evitar |
| 15 | pino de boot (log do bootloader) | evitar |
| 0 | botão BOOT: segurar 5 s apaga PIN e Wi-Fi | sistema |
| 1, 3 | serial USB | sistema |
| 6 a 11 | flash interna | nunca tocar |

Cuidados com os pinos do ESP32:
- 34, 35, 36 e 39 são só entrada e não têm pull-up interno.
- O ADC2 (0, 2, 4, 12 a 15, 25 a 27) não lê com o Wi-Fi ligado; por isso a leitura em mV fica só no ADC1.
- 0, 2, 5, 12 e 15 definem o modo de boot.
- PWM: no máximo 4 pinos ao mesmo tempo, um timer para cada.

## Ligações

**Emissor de infravermelho (GPIO25).** O pino do ESP32 não aguenta a corrente de um LED IR: use um transistor.

```
GPIO25 ── 1 kΩ ── base  (NPN: 2N2222, BC337)
                  emissor ── GND
3V3 ou 5V ── 33 Ω ── LED IR (anodo → catodo) ── coletor
```

Com 5 V e 33 Ω passam cerca de 100 mA em pulsos, o bastante para alcançar alguns metros. Módulos prontos de emissor
IR (com transistor na placa) ligam direto: sinal no 25, VCC e GND.

**Receptor de infravermelho (GPIO35).** Use um módulo VS1838B ou TSOP38238 (38 kHz), alimentado em **3,3 V**.

```
OUT → GPIO35   VCC → 3V3   GND → GND
```

O módulo já tem pull-up na saída. Sem receptor ligado, o GPIO35 fica solto: o firmware descarta o ruído, mas
"Aprender" não acha nada.

**Bateria (GPIO34).** Divisor 100 kΩ / 100 kΩ entre a bateria (+) e o GND, com o ponto do meio no 34. O firmware
dobra a leitura. Abaixo de 2,5 V aparece "Sem bateria".

**Autoteste do infravermelho sem receptor.** Ligue um fio do GPIO25 ao GPIO35 e digite `autoteste ir` na serial
(115200). O aparelho manda um sinal sem portadora e confere os tempos lidos.

## Serial (USB, 115200)

| Comando | O que faz |
|---|---|
| `estado` | versão, Wi-Fi, Bluetooth, sessões, memória e bateria |
| `log` | histórico do aparelho |
| `wifi {json}` | usado por `ferramentas/wifi.py` (a senha não volta na serial) |
| `esquecer wifi` | esquece a rede |
| `apagar pin` | apaga só o PIN |
| `resetar` | apaga PIN e Wi-Fi (o mesmo que segurar BOOT 5 s) |
| `autoteste ir` | com o fio do 25 ao 35 |
| `reiniciar` | reinicia |

Para abrir a serial **sem reiniciar** o ESP32, deixe DTR e RTS desligados (`dtr=False; rts=False` no pyserial).
