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
- Dá suporte às **ferramentas de PC do hub** (só aparecem quando a página é servida por aqui): o **Gerador de
  wordlist** (gera combinações de um conjunto de caracteres e grava em `servidor/wordlists/`) e o **Crack**
  (roda o **hashcat** sobre o `.hc22000` de uma captura, por wordlist ou por máscara) e o **Key DB** (banco das senhas
  recuperadas). As rotas são `/crack/wordlists`, `/crack/wordlist/gerar`, `/crack/wordlist/apagar`, `/crack/run`,
  `/crack/status`, `/crack/parar`, `/crack/chaves`, `/crack/chaves/salvar` e `/crack/chaves/apagar`. **Não há mais a
  página `/crack`** — tudo é no hub.

Só usa a biblioteca padrão do Python + `pyserial` (já instalado no `.venv` do projeto). O WebSocket é implementado
à mão (RFC 6455 mínimo) para reaproveitar a página `web/` sem alterá-la — a captura de erros de JS é injetada só
pelo servidor (`/__espz_log.js`), o arquivo do disco não muda.

## Uso

```bash
.venv/Scripts/python servidor/espz_servidor.py                 # COM3, http 8765
.venv/Scripts/python servidor/espz_servidor.py --porta-com COM4 --http 9000 --baud 115200
.venv/Scripts/python servidor/espz_servidor.py --parar         # encerra o servidor e libera a COM
```

Abra `http://localhost:8765` no navegador, crie/entre com o PIN como no app. O log fica em
`http://localhost:8765/logs` (ou `/logs.json`).

**Instância única:** o servidor abre a COM3 e, se outra instância já a tem, antes acumulavam processos que
travavam a gravação do firmware. Agora, ao subir, o servidor **derruba a instância anterior** (libera a COM) e
assume; use `--nao-trocar` para, em vez disso, recusar se já houver um rodando. Para gravar o firmware sem Ctrl+C,
rode `--parar` antes — ele encerra o servidor em execução e devolve a porta. O registro de PIDs fica em
`servidor/espz_servidor.pids` (fora do git); só processos python vivos são encerrados.

> A COM3 tem que ser o CP2102 (`VID_10C4`) — o celular Samsung também cria uma porta COM. Confira com
> `.venv/Scripts/python -m serial.tools.list_ports -v`. Sem o ESP plugado o servidor sobe mesmo assim (só o
> hub/`/logs`).

## Crack e Gerador de wordlist (hashcat)

As ferramentas **Crack** e **Gerador de wordlist** ficam no hub (aba Ferramentas → categoria **Ferramentas do PC**,
só quando a página é servida pelo PC). O Gerador combina os caracteres que você informar (números, letras e
especiais, separados por vírgula) por produto cartesiano, nos comprimentos escolhidos, e grava em
`servidor/wordlists/` (teto de segurança: 10 milhões de senhas / 256 MB por arquivo). O Crack escolhe uma captura
(`.hc22000`) e roda o hashcat em um de dois modos:

- **Wordlist** (`-a 0`): usa a lista escolhida, com a regra **best64** opcional (×77 — acha mais, mais lento).
- **Máscara** (`-a 3`): o hashcat gera os candidatos direto na GPU, sem lista. Placeholders: `?d` número, `?l`
  minúscula, `?u` maiúscula, `?s` símbolo, `?a` tudo. Ex.: `?d?d?d?d?d?d?d?d` = 8 dígitos (10⁸). Ideal quando você
  sabe o formato da senha (ex. só números) — bem mais rápido que uma lista do mesmo tamanho. O servidor valida a
  máscara e **barra** espaços acima do teto (`MASK_CAP_KEYSPACE`, 10 bilhões de candidatos, ~7 h na GPU do dono); a
  ferramenta mostra a estimativa de candidatos e tempo antes de rodar.

O Crack precisa do **hashcat** (os dois modos) e, só no modo Wordlist, da **rockyou.txt** e da **best64.rule** (esta
vem com o hashcat). O
servidor acha o `hashcat.exe` pelo `PATH`, por `C:\dev\hashcat*\hashcat.exe` ou pela variável `HASHCAT`, e procura a
rockyou em `servidor/wordlists/rockyou.txt` (fora do git). Para montar:

```bash
# hashcat (portátil): baixe de https://hashcat.net/files/hashcat-6.2.6.7z e extraia em C:\dev
#   o bsdtar do Windows abre .7z:  C:/Windows/System32/tar.exe -xf hashcat-6.2.6.7z -C C:/dev
# rockyou.txt:
mkdir -p servidor/wordlists
curl -L -o servidor/wordlists/rockyou.txt \
  https://github.com/brannondorsey/naive-hashcat/releases/download/data/rockyou.txt
```

Caminhos podem ser passados à mão: `--hashcat C:/dev/hashcat-6.2.6/hashcat.exe --rockyou ... --rule ...`. Um
trabalho por vez (a GPU é uma só); o botão **Parar** interrompe. O material (hc22000/senha) **não** vai para o banco
de log. A quebra WPA2 é lenta (PBKDF2): rockyou sozinha leva segundos na RTX 3060, com best64 (×77) pode levar
dezenas de minutos. **Só em redes suas** — é estudo autorizado.

## Key DB (senhas recuperadas)

A ferramenta **Key DB** no hub é o banco das senhas que você quebrou: `SSID` / `BSSID` → senha. Fica em
`servidor/chaves.json` (fora do git e **separado** do `espz_log.sqlite` — a regra de não logar senha vale para o
log; o Key DB é uma base que você pede e gerencia). Quando o **Crack** acha a senha, ela é guardada **sozinha** no
Key DB (com o SSID/BSSID da captura); você também pode adicionar/apagar à mão e **exportar tudo** num `.txt`. As
entradas são identificadas pelo BSSID (ou pelo SSID quando não houver BSSID), então recapturar/requebrar a mesma rede
atualiza a entrada em vez de duplicar. Teto de `CHAVES_MAX` (2000) entradas. **Só das suas redes** — é estudo.
