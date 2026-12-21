# Servidor do ESPZ no PC

A mesma página do app (`web/`) no navegador do PC, falando com o aparelho pela **USB** em vez do Wi-Fi ou do
Bluetooth. Serve para usar o ESPZ no computador e, principalmente, para não perder a conexão na captura do
**ESPZcrack** — o Bluetooth é desligado durante a captura, mas a USB continua.

## Como funciona

- Abre a porta serial do ESP (CP2102, geralmente **COM3**) a 115200 sem reiniciar o aparelho (`dtr/rts` em `False`).
- Serve a página `web/` em `http://localhost:8765`.
- Faz a ponte: cada mensagem do navegador (WebSocket em `/ws`) vira uma **linha JSON** na serial, e cada linha JSON
  que o ESP manda vira um quadro WebSocket para o navegador. É o transporte `CANAL_SERIAL` do firmware, que fala o
  protocolo inteiro (ver [`docs/protocolo.md`](../docs/protocolo.md)).
- Guarda **todo o tráfego** (ida e volta) e os **erros de JavaScript** da página num banco SQLite
  (`servidor/espz_log.sqlite`, fora do git), para caçar bugs no app. Veja em `http://localhost:8765/logs`.

Só usa a biblioteca padrão do Python + `pyserial` (já instalado no `.venv` do projeto). O WebSocket é implementado
à mão (RFC 6455 mínimo) para reaproveitar a página `web/` sem alterá-la — a captura de erros de JS é injetada só
pelo servidor (`/__espz_log.js`), o arquivo do disco não muda.

## Uso

```bash
.venv/Scripts/python servidor/espz_servidor.py                 # COM3, http 8765
.venv/Scripts/python servidor/espz_servidor.py --porta-com COM4 --http 9000 --baud 115200
```

Abra `http://localhost:8765` no navegador, crie/entre com o PIN como no app. O log fica em
`http://localhost:8765/logs` (ou `/logs.json`).

> A COM3 tem que ser o CP2102 (`VID_10C4`) — o celular Samsung também cria uma porta COM. Confira com
> `.venv/Scripts/python -m serial.tools.list_ports -v`. Pare o servidor (Ctrl+C) antes de gravar o firmware: ele
> segura a porta.
