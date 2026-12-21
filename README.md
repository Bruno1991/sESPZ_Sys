# ESPZ

Sistema para ESP32 que roda **programinhas guardados no cartão SD**. Cada programa funciona no display do aparelho
(girando e apertando o encoder) e no navegador do celular ou do PC, pela rede de casa. O painel web tem o mesmo tema
do Craft Panel (Windows XP).

Hardware: ESP32 DevKit V1 + display RepRapDiscount Full Graphic Smart Controller (tela 128×64, encoder, SD e buzzer).
Módulos que vão chegar (sub-GHz, NFC, RFID 125 kHz, infravermelho e bateria) já têm pinos reservados: veja
`CLAUDE.md`, seção Pinos.

## Usar

**No aparelho**
- Girar escolhe, apertar abre, **segurar 1,2 s** volta (ou fecha o programa aberto); uma barra no pé da tela mostra o tempo.
- Em **Configurações**: Wi-Fi, endereço e PIN (com QR code para o celular), sistema, recarregar programas e reiniciar.
- Quando um programa pede texto (ou a senha do Wi-Fi): girar troca a letra, apertar insere, apertar e girar move o
  cursor, segurar 1 s e soltar apaga, **segurar 3 s confirma**. À esquerda do "a" ficam `OK`, `<x`, `Aa` e `esp`.

**No navegador**: `http://espz.local` (ou o IP que aparece no display), com o PIN de 6 números.
- **Aparelho**: o display ao vivo, com os botões do encoder (no teclado: setas giram, Enter aperta, Esc segura).
- **Página do programa**: aparece quando o programa aberto tem página própria.
- **Arquivos**: enviar e apagar arquivos de `/www` e `/apps`. "Enviar programa…" sobe uma pasta inteira.
- **Console**: o que o aparelho faz e o `print()` dos programas. **Sistema**: rede, memória e mapa de pinos.

**Do PC, pelo USB**: `ferramentas/enviar_sd.py --porta COM3` copia a pasta `sd/` para o cartão;
`ferramentas/wifi.py --porta COM3` ensina a rede de casa (a senha não aparece nem fica em arquivo).

## Programas que vêm junto

| Programa | O que mostra |
|---|---|
| LED da placa | pinos de saída; página web com botões |
| Cobrinha | jogo no encoder; recorde gravado no cartão |
| Notas | texto digitado no display ou na página; dados no cartão |
| Relógio | hora de Rondônia acertada pela internet |
| Pinos livres | leitura dos pinos para testar módulos novos; página web |

## Escrever um programa

Uma pasta em `sd/apps/<id>/` (id com letras minúsculas, números, `-` e `_`):

```
sd/apps/meuapp/
  main.lua     obrigatório
  app.json     { "nome": "Meu app", "descricao": "...", "versao": "1.0" }
  web.html     opcional: a página do programa (pode ter web.js, web.css...)
```

O `main.lua` define as funções que quiser; o sistema chama cada uma na hora certa:

```lua
function iniciar() end            -- ao abrir
function quadro() end             -- para desenhar, no ritmo de sistema.fps (padrão 10 por segundo)
function tecla(ev, n) end         -- ev = "gira" (n = cliques, + para a direita) ou "clique"
function mensagem(t) end          -- tabela vinda da página do programa
function parar() end              -- ao fechar
```

Segurar o botão por 1,2 s fecha o programa: esse gesto é do sistema. Uma chamada não pode passar de 300 ms nem o programa
de 72 KB de memória; se passar, ou se der erro, ele fecha e a mensagem aparece no display e no Console. Os números
inteiros têm 32 bits.

| Módulo | Funções |
|---|---|
| `tela` | `limpar()`, `texto(x, y, s)`, `centro(y, s)`, `largura(s)`, `fonte(nome)` (`"pequena"`, `"normal"`, `"grande"`, `"enorme"`, `"numeros"`), `ponto(x, y)`, `linha(x1, y1, x2, y2)`, `caixa(x, y, l, a, cheia)`, `circulo(x, y, r, cheio)`, `cor(c)` (1 acende, 0 apaga, 2 inverte). Tela de 128×64; `y` é o topo do texto. Coordenadas inteiras. |
| `entrada` | `texto(titulo, inicial, function(txt) end)`: abre o editor; `txt` é `nil` se cancelar. |
| `web` | `enviar(tabela)`: manda para a página do programa (até 4 KB em JSON). |
| `dados` | `ler(nome)`, `gravar(nome, texto)`, `apagar(nome)`, `lista()`: arquivos em `/apps/<id>/dados/` (até 16 KB cada). |
| `pino` | `modo(n, "saida" / "entrada" / "pullup" / "pulldown")`, `escrever(n, 0/1)`, `ler(n)`, `analogico(n)` (mV, só 34, 35, 36, 39), `pwm(n, freq, 0-255)`. Só os pinos livres: saída 2, 4, 5, 12, 15, 16, 17; entrada também 34, 35, 36, 39. Voltam a entrada quando o programa fecha. |
| `som` | `bip(ms)` |
| `tempo` | `ms()`, `data()` → `{ano, mes, dia, hora, min, seg, semana}` ou `nil` sem internet |
| `sistema` | `sair()`, `fps(n)` (1 a 20), `info()` → `{versao, ip, memoria, memoriaPrograma, sd, app}` |

Também valem `string`, `table`, `math`, `utf8`, `coroutine` e `print`. Não há `io`, `os`, `require`, `load` nem
`dofile`.

A página (`web.html`) abre dentro do painel e conversa com o programa por `/ponte.js`:

```html
<link rel="stylesheet" href="/xp.css"><link rel="stylesheet" href="/programa.css">
<script src="/ponte.js"></script>
<script src="web.js"></script>
```

```js
espz.receber((t) => { /* o que o main.lua mandou com web.enviar */ });
espz.enviar({ acao: 'ligar' });   // chega em mensagem(t) no main.lua
```

Antes de mandar para o cartão, rode `testes/apps.lua` no PC (ver `CLAUDE.md`): ele abre cada programa com módulos de
mentira que conferem os argumentos como o aparelho.

## Perto do Flipper Zero?

| Recurso | ESPZ hoje | Com os módulos | Flipper Zero |
|---|---|---|---|
| Processador | 2 núcleos a 240 MHz, 520 KB de RAM | igual | 64 MHz, 256 KB |
| Wi-Fi | sim (rede de casa) | igual | só com placa extra |
| Programas no SD | sim, em Lua, no display e no navegador | igual | sim (`.fap`, em C) |
| Sub-GHz | não | CC1101: mesmo rádio e mesmas faixas do Flipper | CC1101 |
| NFC 13,56 MHz | não | PN532: lê e grava bem; emular cartão é limitado | ST25R3916: lê, grava e emula |
| RFID 125 kHz | não | RDM6300: só lê (gravar e emular pede outro módulo) | lê, grava e emula |
| Infravermelho | não | LED + receptor: equivalente | sim |
| Bateria | não | LiPo + carregador TP4056 + divisor no GPIO34 | 2000 mAh |
| Tamanho | display de impressora 3D | igual | de bolso |

Em processamento, memória e rede o ESPZ já passa o Flipper. Com os módulos, chega perto em sub-GHz e infravermelho,
fica atrás em NFC e RFID (emulação) e no tamanho. Cada módulo vai virar um módulo Lua (`subghz`, `nfc`, `rfid`, `ir`,
`bateria`) quando chegar e for testado na bancada. Use esses rádios só com aparelhos e cartões seus.

## Créditos e licenças

Desenvolvimento: Elias Bruno Silva e Claude Code.
Lua 5.4.7 (lua.org, MIT, `firmware/lib/lua/LICENSE.txt`); tema XP do classic-stylesheets (MIT, aviso no topo de
`sd/www/xp.css`); U8g2, ESPAsyncWebServer, AsyncTCP, ArduinoJson e QRCode pelo PlatformIO.
