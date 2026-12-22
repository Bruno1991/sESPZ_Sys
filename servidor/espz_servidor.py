#!/usr/bin/env python3
"""Servidor do ESPZ no PC: a mesma página do app (web/) no navegador, falando com o aparelho pela USB.

Em vez do WebSocket do próprio ESP (que exige Wi-Fi) ou do Bluetooth (que cai na captura do ESPZcrack), este
servidor abre a porta serial do ESP (CP2102, COM3), serve a página web/ e faz a ponte: cada mensagem do navegador
(WebSocket, uma por frame) vira uma linha JSON na serial, e cada linha JSON que o ESP manda vira um frame para o
navegador. O transporte serial do firmware (CANAL_SERIAL) fala o protocolo inteiro (docs/protocolo.md).

Guarda todo o tráfego e os erros de JavaScript da página num banco SQLite (espz_log.sqlite) para caçar bugs no app.
Veja os logs em http://127.0.0.1:8765/logs.

Dá suporte às ferramentas de PC do hub (só aparecem no servidor): o Gerador de wordlist (gera combinações de um
conjunto de caracteres e guarda em servidor/wordlists/) e o Crack (hashcat sobre um .hc22000 com a wordlist escolhida).
Só na própria rede, é estudo autorizado.

Só stdlib + pyserial (já no .venv do projeto). Uso:
    .venv/Scripts/python servidor/espz_servidor.py [--porta-com COM3] [--host 127.0.0.1] [--http 8765] [--baud 115200]
    .venv/Scripts/python servidor/espz_servidor.py --parar      # encerra o servidor e libera a COM (ex.: antes de gravar)

É instância única: subir de novo DERRUBA a anterior (libera a COM3); --nao-trocar recusa em vez de derrubar.
"""
import argparse
import base64
import glob
import hashlib
import html
import itertools
import json
import os
import re
import shutil
import sqlite3
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

try:
    import serial  # pyserial
except ImportError:
    sys.exit("pyserial não encontrado. Rode com o .venv do projeto: .venv/Scripts/python servidor/espz_servidor.py")

RAIZ = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.normpath(os.path.join(RAIZ, "..", "web"))
BANCO = os.path.join(RAIZ, "espz_log.sqlite")
WORDLISTS = os.path.join(RAIZ, "wordlists")
ROCKYOU = os.path.join(WORDLISTS, "rockyou.txt")
CHAVES = os.path.join(RAIZ, "chaves.json")  # Key DB: senhas recuperadas (fora do git e SEPARADO do log)
WL_CAP_LINHAS = 10_000_000       # teto de segurança do gerador: nº de senhas
WL_CAP_BYTES = 256 * 1024 * 1024  # e tamanho do arquivo gerado
CHAVES_MAX = 2000                # teto de entradas no Key DB
GUID_WS = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"  # RFC 6455
MAX_BODY = 262144
MAX_SERIAL_BUF = 65536
MAX_EVENTOS = 10000
HEARTBEAT_INTERVALO = 5.0

MIME = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json; charset=utf-8",
    ".png": "image/png", ".ico": "image/x-icon",
}

# Script injetado só pelo servidor do PC (web/ fica intacto): sinaliza servidor PC e manda erros de JS para o banco.
LOG_JS = b"""(function(){
  window.__ESPZ_PC__ = true;
  function manda(tipo, msg){
    try{ fetch('/log', {method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({tipo: tipo, msg: String(msg).slice(0, 4000)})}); }catch(e){}
  }
  window.addEventListener('error', function(e){
    manda('erro', (e.message||'') + ' @ ' + (e.filename||'') + ':' + (e.lineno||'')); });
  window.addEventListener('unhandledrejection', function(e){
    manda('promessa', (e.reason && (e.reason.stack||e.reason.message)) || e.reason); });
  var ce = console.error;
  console.error = function(){ manda('console', Array.prototype.join.call(arguments, ' ')); return ce.apply(console, arguments); };
})();
"""


def _mascarar_valor(obj):
    if isinstance(obj, dict):
        return {
            k: ("***" if k in ("pin", "senha") else _mascarar_valor(v))
            for k, v in obj.items()
        }
    if isinstance(obj, list):
        return [_mascarar_valor(v) for v in obj]
    return obj


def mascarar_bruto(bruto):
    """Redige PINs e senhas de payloads JSON ou comandos 'wifi {...}' antes de gravar no SQLite."""
    txt = str(bruto or "")
    limpo = txt.lstrip()
    if limpo.startswith("wifi") and limpo[4:].lstrip().startswith("{"):
        prefixo, resto = txt.split("{", 1)
        try:
            obj = json.loads("{" + resto)
            if isinstance(obj, (dict, list)):
                return prefixo + json.dumps(_mascarar_valor(obj), ensure_ascii=False)
        except Exception:
            return prefixo + "{***}"
    try:
        obj = json.loads(txt)
    except Exception:
        return txt
    if not isinstance(obj, (dict, list)):
        return txt
    obj = _mascarar_valor(obj)
    if isinstance(obj, dict) and obj.get("mod") == "sistema" and isinstance(obj.get("args"), list):
        fn = obj.get("fn")
        if fn == "wifi" and len(obj["args"]) >= 2:
            obj["args"][1] = "***"
        elif fn == "trocar_pin":
            obj["args"] = ["***" for _ in obj["args"]]
    return json.dumps(obj, ensure_ascii=False)


# ---------------------------------------------------------------- banco de log
class Log:
    def __init__(self, caminho):
        self.lock = threading.Lock()
        self.con = sqlite3.connect(caminho, check_same_thread=False)
        self.con.execute("PRAGMA journal_mode=WAL;")
        self.con.execute("PRAGMA synchronous=NORMAL;")
        self.con.execute(
            "CREATE TABLE IF NOT EXISTS eventos ("
            "id INTEGER PRIMARY KEY, ts TEXT, origem TEXT, direcao TEXT, tipo TEXT, bruto TEXT)")
        self.con.commit()

    def gravar(self, origem, direcao, tipo, bruto):
        ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
        seguro = mascarar_bruto(bruto)
        with self.lock:
            if not self.con:
                return
            self.con.execute("INSERT INTO eventos(ts,origem,direcao,tipo,bruto) VALUES(?,?,?,?,?)",
                             (ts, origem, direcao, tipo, seguro))
            if MAX_EVENTOS > 0:
                self.con.execute(
                    "DELETE FROM eventos WHERE id < "
                    "(SELECT id FROM eventos ORDER BY id DESC LIMIT 1 OFFSET ?)",
                    (MAX_EVENTOS - 1,),
                )
            self.con.commit()

    def recentes(self, n=300):
        with self.lock:
            if not self.con:
                return []
            cur = self.con.execute(
                "SELECT ts,origem,direcao,tipo,bruto FROM eventos ORDER BY id DESC LIMIT ?", (n,))
            return cur.fetchall()

    def fechar(self):
        with self.lock:
            if self.con:
                self.con.close()
                self.con = None


# ---------------------------------------------------------------- ponte serial <-> navegadores
class Ponte:
    def __init__(self, ser, log):
        self.ser = ser
        self.log = log
        self.clientes = set()           # sockets de WebSocket dos navegadores
        self.cli_locks = {}             # lock de envio por cliente WS
        self.lock = threading.Lock()    # protege clientes e cli_locks
        self.serial_lock = threading.Lock()  # uma escrita por vez na serial
        self._parar_evt = threading.Event()

    def para_esp(self, linha):
        """Manda uma linha JSON ao ESP pela serial."""
        if not self.ser:
            return
        with self.serial_lock:
            try:
                self.ser.write((linha + "\n").encode("utf-8"))
            except Exception as e:
                print("erro escrevendo na serial:", e)
        self.log.gravar("serial", "web->esp", _tipo(linha), linha)

    def entrar(self, cli):
        with self.lock:
            primeiro = not self.clientes
            self.clientes.add(cli)
            self.cli_locks[cli] = threading.Lock()
        if primeiro:
            self.para_esp('{"t":"sair"}')  # limpa sessão serial pendurada de um PC anterior

    def sair(self, cli):
        with self.lock:
            estava = cli in self.clientes
            self.clientes.discard(cli)
            self.cli_locks.pop(cli, None)
            vazio = not self.clientes
        if estava and vazio:
            self.para_esp('{"t":"sair"}')  # ninguém mais no PC: libera a sessão serial no ESP

    def lock_de(self, cli):
        with self.lock:
            return self.cli_locks.get(cli)

    def difundir(self, linha):
        """Manda uma linha do ESP para todos os navegadores."""
        with self.lock:
            pares = [(cli, self.cli_locks.get(cli)) for cli in self.clientes]
        dados = linha.encode("utf-8")
        mortos = []
        for cli, lock in pares:
            if lock is None or not ws_enviar(cli, dados, lock, opcode=0x1):
                mortos.append(cli)
        for cli in mortos:
            self.sair(cli)
            try:
                cli.close()
            except OSError:
                pass

    def heartbeat_serial(self):
        """Envia keepalive periódico na serial enquanto houver navegadores conectados."""
        while not self._parar_evt.wait(HEARTBEAT_INTERVALO):
            with self.lock:
                tem_clientes = bool(self.clientes)
            if not tem_clientes or not self.ser:
                continue
            with self.serial_lock:
                try:
                    self.ser.write(b'{"t":"ping"}\n')
                except Exception as e:
                    print("erro no heartbeat serial:", e)

    def parar(self):
        self._parar_evt.set()

    def ler_serial(self):
        """Loop da thread que lê a serial do ESP."""
        buf = b""
        while not self._parar_evt.is_set():
            try:
                dados = self.ser.read(1024)
            except Exception as e:
                if self._parar_evt.is_set():
                    break
                print("serial caiu:", e)
                time.sleep(1)
                continue
            if not dados:
                continue
            buf += dados
            while b"\n" in buf:
                cru, buf = buf.split(b"\n", 1)
                if len(cru) > MAX_SERIAL_BUF:
                    continue
                linha = cru.decode("utf-8", "replace").strip("\r\n ")
                if not linha:
                    continue
                if linha.startswith("{"):   # mensagem do protocolo
                    tipo = _tipo(linha)
                    if tipo == "pong":
                        continue
                    self.log.gravar("serial", "esp->web", tipo, linha)
                    self.difundir(linha)
                else:                        # log/boot humano do ESP: guarda para diagnóstico
                    self.log.gravar("serial", "esp-debug", "texto", linha)
                    print("esp:", linha)
            if len(buf) > MAX_SERIAL_BUF:
                buf = b""


def _tipo(linha):
    try:
        return json.loads(linha).get("t", "?")
    except Exception:
        return "?"


# ---------------------------------------------------------------- WebSocket (RFC 6455 mínimo)
def ws_enviar(sock, dados, lock, opcode=0x1):
    """Envia um frame WebSocket (sem máscara, servidor->cliente). Retorna False se o socket falhar."""
    n = len(dados)
    cab = bytearray([0x80 | (opcode & 0x0F)])
    if n < 126:
        cab.append(n)
    elif n < 65536:
        cab.append(126)
        cab += struct.pack(">H", n)
    else:
        cab.append(127)
        cab += struct.pack(">Q", n)
    try:
        with lock:
            sock.sendall(bytes(cab) + dados)
        return True
    except OSError:
        return False


def _recv_n(rfile, n):
    dados = rfile.read(n)
    if not dados or len(dados) < n:
        return None
    return dados


def ws_ler_frame(rfile):
    """Lê um frame do cliente. Retorna (opcode, bytes) ou None no fim."""
    cab = _recv_n(rfile, 2)
    if not cab:
        return None
    b0, b1 = cab[0], cab[1]
    opcode = b0 & 0x0F
    mascarado = b1 & 0x80
    n = b1 & 0x7F
    if n == 126:
        ext = _recv_n(rfile, 2)
        if not ext:
            return None
        n = struct.unpack(">H", ext)[0]
    elif n == 127:
        ext = _recv_n(rfile, 8)
        if not ext:
            return None
        n = struct.unpack(">Q", ext)[0]
    if n > 16 * 1024 * 1024:
        return None
    mask = _recv_n(rfile, 4) if mascarado else b"\0\0\0\0"
    if mascarado and not mask:
        return None
    carga = _recv_n(rfile, n) if n else b""
    if n and carga is None:
        return None
    if mascarado:
        carga = bytes(carga[i] ^ mask[i % 4] for i in range(len(carga)))
    return opcode, carga


# ---------------------------------------------------------------- wordlists: gerar e listar
def nome_wordlist_seguro(nome):
    """Devolve um nome de arquivo seguro (só em WORDLISTS) terminado em .txt, ou None. Não deixa sobrescrever rockyou."""
    base = os.path.basename(str(nome or "").strip())
    base = re.sub(r"[^\w.\- ]+", "", base).strip().replace(" ", "_")
    if not base:
        return None
    if not base.lower().endswith(".txt"):
        base += ".txt"
    if base.lower() == "rockyou.txt":
        return None
    return base


def listar_wordlists():
    """[{nome, bytes}] dos .txt em servidor/wordlists/, a rockyou primeiro e as demais por nome."""
    try:
        nomes = [n for n in os.listdir(WORDLISTS) if n.lower().endswith(".txt")]
    except OSError:
        nomes = []
    nomes.sort(key=lambda n: (n.lower() != "rockyou.txt", n.lower()))
    saida = []
    for n in nomes:
        try:
            saida.append({"nome": n, "bytes": os.path.getsize(os.path.join(WORDLISTS, n))})
        except OSError:
            pass
    return saida


def tokens_de(*campos):
    """Junta os tokens dos campos (strings separadas por vírgula), sem repetir e preservando a ordem."""
    vistos = []
    for campo in campos:
        for t in str(campo or "").split(","):
            t = t.strip()
            if t and t not in vistos:
                vistos.append(t)
    return vistos


def estimar_wordlist(tokens, mn, mx):
    """(linhas, bytes) exatos que o gerador produziria para estes tokens e comprimentos (cálculo, sem gerar).
    O cliente (web/app.js: atualizarEstimativa) espelha esta conta só para o preview; a validação de verdade é aqui."""
    linhas = 0
    custo = 0
    k = len(tokens)
    somaTok = sum(len(t) for t in tokens)
    for L in range(mn, mx + 1):
        comb = k ** L                      # nº de combinações de comprimento L
        linhas += comb
        # cada combinação tem L tokens + '\n'. Soma dos comprimentos = comb * L/k * somaTok (cada token aparece igual).
        custo += comb * L * (somaTok / k) + comb  # +1 byte do \n por linha
    return linhas, int(custo)


def gerar_wordlist(nome, tokens, mn, mx):
    """Gera todas as combinações (produto cartesiano, comprimentos mn..mx) dos tokens e grava em WORDLISTS/<nome>.
    Erros viram ValueError (400) ou MemoryError-like via RuntimeError (teto). Devolve {nome, linhas, bytes}."""
    alvo = nome_wordlist_seguro(nome)
    if not alvo:
        raise ValueError("nome inválido (ou tentou sobrescrever a rockyou.txt)")
    if not tokens:
        raise ValueError("informe ao menos um caractere/token (números, letras ou especiais)")
    mn = int(mn)
    mx = int(mx)
    if mn < 1 or mx < mn or mx > 32:
        raise ValueError("comprimento inválido (use 1 ≤ mínimo ≤ máximo ≤ 32)")
    linhas, custo = estimar_wordlist(tokens, mn, mx)
    if linhas > WL_CAP_LINHAS or custo > WL_CAP_BYTES:
        raise RuntimeError(
            f"a combinação daria {linhas:,} senhas (~{custo // (1024 * 1024)} MB), acima do teto "
            f"({WL_CAP_LINHAS:,} senhas / {WL_CAP_BYTES // (1024 * 1024)} MB). Reduza os caracteres ou o comprimento."
            .replace(",", "."))
    os.makedirs(WORDLISTS, exist_ok=True)
    tmp = os.path.join(WORDLISTS, alvo + ".parcial")
    escritas = 0
    try:
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            for L in range(mn, mx + 1):
                for combo in itertools.product(tokens, repeat=L):
                    f.write("".join(combo))
                    f.write("\n")
                    escritas += 1
        os.replace(tmp, os.path.join(WORDLISTS, alvo))
    except Exception:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise
    return {"nome": alvo, "linhas": escritas, "bytes": os.path.getsize(os.path.join(WORDLISTS, alvo))}


def apagar_wordlist(nome):
    """Apaga uma wordlist gerada (nunca a rockyou). True se apagou."""
    alvo = nome_wordlist_seguro(nome)
    if not alvo:
        return False
    caminho = os.path.join(WORDLISTS, alvo)
    if os.path.isfile(caminho):
        os.remove(caminho)
        return True
    return False


# ---------------------------------------------------------------- Key DB (senhas recuperadas)
# Banco próprio das senhas quebradas (SSID/BSSID → senha), em JSON. Fica FORA do git e SEPARADO do
# espz_log.sqlite — a regra "não logar senha/material de captura" vale para o log; este arquivo é
# uma base que o usuário pede e gerencia (adiciona, apaga, exporta). Só da própria rede, é estudo.
_chaves_lock = threading.Lock()


def _normalizar_bssid(bssid):
    """Deixa o BSSID em aa:bb:cc:dd:ee:ff minúsculo, ou devolve o texto limpo se não casar o formato."""
    s = str(bssid or "").strip().lower()
    hexs = re.findall(r"[0-9a-f]{2}", s)
    return ":".join(hexs[:6]) if len(hexs) >= 6 else s


def _chave_id(ssid, bssid):
    """Id estável de uma entrada: BSSID normalizado quando houver, senão o SSID (minúsculo)."""
    b = _normalizar_bssid(bssid)
    return b or str(ssid or "").strip().lower()


def ler_chaves():
    """Lista de {id, ssid, bssid, seguranca, senha, quando} do Key DB (vazia se o arquivo não existe/está corrompido)."""
    try:
        with open(CHAVES, encoding="utf-8") as f:
            dados = json.load(f)
        return dados if isinstance(dados, list) else []
    except (OSError, ValueError):
        return []


def _gravar_chaves(lista):
    tmp = CHAVES + ".parcial"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(lista, f, ensure_ascii=False, indent=2)
    os.replace(tmp, CHAVES)


def upsert_chave(ssid, bssid, senha, seguranca=""):
    """Adiciona ou atualiza (pelo id SSID/BSSID) uma chave. Devolve a lista toda. ValueError se faltar senha ou alvo."""
    senha = str(senha or "").strip()
    if not senha:
        raise ValueError("informe a senha")
    cid = _chave_id(ssid, bssid)
    if not cid:
        raise ValueError("informe o SSID ou o BSSID da rede")
    with _chaves_lock:
        lista = ler_chaves()
        entrada = {"id": cid, "ssid": str(ssid or "").strip(), "bssid": _normalizar_bssid(bssid),
                   "seguranca": str(seguranca or "").strip(), "senha": senha, "quando": int(time.time() * 1000)}
        for i, e in enumerate(lista):
            if e.get("id") == cid:
                lista[i] = entrada
                break
        else:
            if len(lista) >= CHAVES_MAX:
                raise ValueError(f"Key DB cheio (teto de {CHAVES_MAX} chaves)")
            lista.append(entrada)
        _gravar_chaves(lista)
    return lista


def apagar_chave(cid):
    """Apaga a chave de id cid. Devolve a lista restante."""
    cid = str(cid or "").strip().lower()
    with _chaves_lock:
        lista = [e for e in ler_chaves() if e.get("id") != cid]
        _gravar_chaves(lista)
    return lista


# ---------------------------------------------------------------- hashcat: testar os .hc22000
def achar_hashcat():
    """hashcat.exe: PATH, C:\\dev\\hashcat*, ou variável HASHCAT."""
    env = os.environ.get("HASHCAT")
    if env and os.path.isfile(env):
        return env
    no_path = shutil.which("hashcat") or shutil.which("hashcat.exe")
    if no_path:
        return no_path
    for p in sorted(glob.glob("C:/dev/hashcat*/hashcat.exe"), reverse=True):
        return p
    return None


_RE_PROGRESS = re.compile(r"Progress\.+:\s*\d+/\d+\s*\((\d+(?:\.\d+)?)%\)")
_RE_SPEED = re.compile(r"Speed\.#(?:\*|\d+)\.+:\s*([0-9.]+\s*[kMGT]?H/s)")
_RE_ETA = re.compile(r"Time\.Estimated\.+:\s*.*?\(([^)]+)\)")


def extrair_progresso_hashcat(linhas):
    """Extrai (progresso_pct, velocidade, restante) das linhas de status do hashcat."""
    progresso = None
    velocidade = ""
    restante = ""
    for ln in reversed(linhas):
        if progresso is None:
            m = _RE_PROGRESS.search(ln)
            if m:
                try:
                    progresso = float(m.group(1))
                except ValueError:
                    pass
        if not velocidade:
            m = _RE_SPEED.search(ln)
            if m:
                velocidade = m.group(1).strip()
        if not restante:
            m = _RE_ETA.search(ln)
            if m:
                restante = m.group(1).strip()
        if progresso is not None and velocidade and restante:
            break
    return progresso, velocidade, restante


# Teto do espaço de uma máscara (-a 3): segura máscaras gigantes que rodariam por tempo demais.
# ~7 h na GPU do dono (~400 kH/s). O cliente espelha este valor para a prévia; a validação é aqui.
MASK_CAP_KEYSPACE = 10_000_000_000
# Tamanho de cada placeholder de máscara do hashcat. ?? (literal '?') e literais contam como 1.
_MASK_CARGA = {"d": 10, "l": 26, "u": 26, "s": 33, "a": 95, "b": 256, "h": 16, "H": 16}


def validar_mascara(mascara):
    """Valida uma máscara do hashcat (-a 3) e devolve (keyspace, erro). Aceita só placeholders
    ?d ?l ?u ?s ?a ?b ?h ?H (e ?? = '?') mais literais imprimíveis; recusa charsets custom (-1),
    '-' inicial, espaços e keyspace acima do teto."""
    m = (mascara or "").strip()
    if not m:
        return 0, "máscara vazia"
    if len(m) > 128:
        return 0, "máscara longa demais (máx. 128)"
    if m[0] == "-":
        return 0, "máscara não pode começar com '-'"
    keyspace = 1
    posicoes = 0
    i = 0
    while i < len(m):
        ch = m[i]
        if ch == "?":
            if i + 1 >= len(m):
                return 0, "máscara termina em '?'"
            tipo = m[i + 1]
            if tipo != "?":
                if tipo not in _MASK_CARGA:
                    return 0, f"placeholder '?{tipo}' inválido (use ?d ?l ?u ?s ?a ?b ?h ?H)"
                keyspace *= _MASK_CARGA[tipo]
            i += 2
            posicoes += 1
            continue
        if not (32 < ord(ch) < 127):  # exclui espaço e controles
            return 0, "só placeholders (?d…) e caracteres imprimíveis, sem espaços"
        i += 1
        posicoes += 1
    if posicoes == 0:
        return 0, "máscara vazia"
    if keyspace > MASK_CAP_KEYSPACE:
        return 0, f"máscara gera {keyspace:,} candidatos — acima do teto de {MASK_CAP_KEYSPACE:,}".replace(",", ".")
    return keyspace, None


class Hashcat:
    """Roda um ataque sobre um .hc22000, um trabalho por vez (a GPU é uma só): dicionário
    (wordlist + best64 opcional, modo -a 0) ou máscara (-a 3)."""

    def __init__(self, exe, rockyou, rule):
        self.exe = exe
        self.rockyou = rockyou
        self.rule = rule
        self.lock = threading.Lock()
        self._op_lock = threading.Lock()
        self._seq = 0
        self.job = None  # dict do trabalho atual

    def disponivel(self):
        return bool(self.exe) and os.path.isfile(self.exe) and os.path.isfile(self.rockyou)

    def faltando(self):
        f = []
        if not self.exe or not os.path.isfile(self.exe or ""): f.append("hashcat.exe")
        if not os.path.isfile(self.rockyou): f.append("rockyou.txt")
        if self.rule and not os.path.isfile(self.rule): f.append("best64.rule")
        return f

    def rodar(self, hc_texto, wordlist=None, usar_regra=True, mascara=None):
        with self._op_lock:
            with self.lock:
                rodando = bool(self.job and self.job["estado"] == "rodando")
            if rodando:
                self._parar()
            d = tempfile.mkdtemp(prefix="espzcrack_")
            hcfile = os.path.join(d, "alvo.hc22000")
            out = os.path.join(d, "achado.txt")
            with open(hcfile, "w", encoding="utf-8") as f:
                f.write(hc_texto.strip() + "\n")
            self._seq += 1
            jid = f"{int(time.time() * 1000)}-{self._seq}"
            saida_comum = ["--potfile-disable", "--session", f"espz_{jid}",
                           "-o", out, "--outfile-format", "2", "-w", "3", "--status", "--status-timer", "3"]
            if mascara:  # ataque por máscara (-a 3): direto na GPU, sem wordlist nem regra
                cmd = [self.exe, "-m", "22000", "-a", "3", hcfile, mascara] + saida_comum
            else:  # ataque de dicionário (-a 0)
                wordlist = wordlist or self.rockyou
                cmd = [self.exe, "-m", "22000", hcfile, wordlist] + saida_comum
                if usar_regra and self.rule and os.path.isfile(self.rule):
                    cmd[5:5] = ["-r", self.rule]  # insere a regra logo após a wordlist
            job = {"id": jid, "estado": "rodando", "saida": [],
                   "achou": [], "dir": d, "out": out, "ini": time.time(), "proc": None}
            with self.lock:
                self.job = job
            threading.Thread(target=self._exec, args=(cmd, job), daemon=True).start()
            return job["id"]

    def _exec(self, cmd, job):
        flags = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW: sem janela de console
        try:
            with self.lock:
                if job["estado"] == "parado":
                    return
            # stdin=DEVNULL: sem isso o hashcat herda o stdin do servidor e, com wordlist/keyspace pequeno,
            # trava no prompt interativo ("[s]tatus [p]ause ... =>") esperando uma tecla — nunca sai, o job
            # fica preso em "rodando" e a senha achada não chega ao app. Com DEVNULL ele lê EOF e encerra sozinho.
            proc = subprocess.Popen(cmd, cwd=os.path.dirname(self.exe) or None, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1,
                                    creationflags=flags)
            with self.lock:
                cancelado = job["estado"] == "parado"
                if not cancelado:
                    job["proc"] = proc
            if cancelado:
                try:
                    proc.terminate()
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=3)
                except Exception:
                    pass
                return
            try:
                if proc.stdout:
                    for linha in proc.stdout:
                        linha = linha.rstrip()
                        if linha:
                            with self.lock:
                                job["saida"].append(linha)
                                if len(job["saida"]) > 300:
                                    del job["saida"][:-300]
            finally:
                if proc.stdout:
                    try:
                        proc.stdout.close()
                    except Exception:
                        pass
                rc = proc.wait()

            achou = []
            try:
                if os.path.isfile(job["out"]):
                    with open(job["out"], encoding="utf-8", errors="replace") as f:
                        for ln in f:
                            ln = ln.rstrip("\n")
                            if ln:
                                achou.append(ln)
            except Exception:
                pass
            with self.lock:
                job["achou"] = achou
                if achou:
                    job["estado"] = "achou"  # achar a senha vence até um "parado" por corrida com o Parar
                elif job["estado"] != "parado":
                    if rc not in (0, 1):
                        job["estado"] = "erro"
                    else:
                        job["estado"] = "nao"
        except Exception as e:
            with self.lock:
                job["saida"].append("erro ao rodar o hashcat: " + str(e))
                if job["estado"] != "parado":
                    job["estado"] = "erro"
        finally:
            shutil.rmtree(job["dir"], ignore_errors=True)

    def _parar(self):
        with self.lock:
            j = self.job
            if not j:
                return
            j["estado"] = "parado"
            proc = j.get("proc")
        if proc:
            try:
                proc.terminate()
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                try:
                    proc.kill()
                    proc.wait(timeout=3)
                except Exception:
                    pass
            except Exception:
                pass

    def parar(self):
        with self._op_lock:
            self._parar()

    def status(self, jid):
        with self.lock:
            j = self.job
            if not j or (jid and j["id"] != jid):
                return {"estado": "desconhecido"}
            saida = list(j["saida"][-30:])
            progresso, velocidade, restante = extrair_progresso_hashcat(j["saida"])
            if j["estado"] == "achou":
                progresso = 100.0
            return {
                "id": j["id"],
                "estado": j["estado"],
                "achou": list(j["achou"]),
                "saida": saida,
                "segundos": int(time.time() - j["ini"]),
                "progresso": progresso,
                "velocidade": velocidade,
                "restante": restante,
            }


# ---------------------------------------------------------------- servidor HTTP + WebSocket
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    ponte = None
    log = None
    hc = None
    bind_host = "127.0.0.1"
    http_porta = None

    def log_message(self, *a):
        pass  # silêncio: o tráfego útil vai para o banco

    def _origens_permitidas(self):
        porta = self.http_porta or self.server.server_port
        hosts = {"localhost", "127.0.0.1", "[::1]"}
        if self.bind_host and self.bind_host not in ("0.0.0.0", "::"):
            h = f"[{self.bind_host}]" if ":" in self.bind_host and not self.bind_host.startswith("[") else self.bind_host
            hosts.add(h)
        origens = set()
        for h in hosts:
            hl = h.lower()
            origens.add(f"http://{hl}:{porta}")
            origens.add(f"https://{hl}:{porta}")
            if porta == 80:
                origens.add(f"http://{hl}")
            if porta == 443:
                origens.add(f"https://{hl}")
        return origens

    def _origem_permitida(self, validar_referer=False):
        sfs = (self.headers.get("Sec-Fetch-Site") or "").strip().lower()
        if sfs == "cross-site":
            return False
        origens = self._origens_permitidas()
        origin = (self.headers.get("Origin") or "").strip().lower()
        if origin:
            return origin in origens
        if validar_referer:
            referer = (self.headers.get("Referer") or "").strip()
            if referer:
                try:
                    p = urllib.parse.urlsplit(referer)
                except ValueError:
                    return False
                return f"{p.scheme.lower()}://{p.netloc.lower()}" in origens
        return True

    def _ler_corpo(self, max_bytes=MAX_BODY):
        raw = self.headers.get("Content-Length")
        if raw is None:
            return b""
        try:
            n = int(raw)
        except ValueError:
            self.send_error(400)
            return None
        if n < 0:
            self.send_error(400)
            return None
        if n > max_bytes:
            self.send_error(413)
            return None
        return self.rfile.read(n) if n else b""

    def _enviar(self, corpo, tipo="text/html; charset=utf-8", codigo=200):
        self.send_response(codigo)
        self.send_header("Content-Type", tipo)
        self.send_header("Content-Length", str(len(corpo)))
        self.end_headers()
        self.wfile.write(corpo)

    def _json(self, obj, codigo=200):
        self._enviar(json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                     "application/json; charset=utf-8", codigo)

    def do_GET(self):
        partes = urllib.parse.urlsplit(self.path)
        caminho = partes.path
        if caminho == "/ws":
            return self._ws()
        if caminho == "/__espz_log.js":
            return self._enviar(LOG_JS, "text/javascript; charset=utf-8")
        if caminho == "/logs":
            return self._enviar(self._pagina_logs(), "text/html; charset=utf-8")
        if caminho == "/logs.json":
            dados = [{"ts": r[0], "origem": r[1], "direcao": r[2], "tipo": r[3], "bruto": r[4]}
                     for r in self.log.recentes(500)]
            return self._enviar(json.dumps(dados, ensure_ascii=False).encode("utf-8"),
                                "application/json; charset=utf-8")
        if caminho == "/crack/status":
            jid = urllib.parse.parse_qs(partes.query).get("id", [""])[0]
            return self._json(self.hc.status(jid))
        if caminho == "/crack/wordlists":
            return self._json({"wordlists": listar_wordlists(),
                               "rockyou": os.path.basename(self.hc.rockyou) if self.hc.rockyou else "rockyou.txt",
                               "temRegra": bool(self.hc.rule and os.path.isfile(self.hc.rule))})
        if caminho == "/crack/chaves":
            return self._json({"chaves": ler_chaves()})
        return self._arquivo(caminho)

    def do_POST(self):
        if not self._origem_permitida(validar_referer=True):
            return self.send_error(403)
        caminho = urllib.parse.urlsplit(self.path).path
        if caminho not in ("/log", "/crack/run", "/crack/parar",
                           "/crack/wordlist/gerar", "/crack/wordlist/apagar",
                           "/crack/chaves/salvar", "/crack/chaves/apagar"):
            return self.send_error(404)
        corpo = self._ler_corpo()
        if corpo is None:
            return
        if caminho == "/log":
            try:
                j = json.loads(corpo) if corpo else {}
                if isinstance(j, dict):
                    self.log.gravar("js", "js-erro", str(j.get("tipo", "erro")), str(j.get("msg", "")))
            except Exception:
                pass
            return self._enviar(b"ok", "text/plain")
        if caminho == "/crack/wordlist/gerar":
            try:
                j = json.loads(corpo) if corpo else {}
            except Exception:
                j = {}
            if not isinstance(j, dict):
                j = {}
            tokens = tokens_de(j.get("numeros", ""), j.get("letras", ""), j.get("especiais", ""), j.get("tokens", ""))
            try:
                r = gerar_wordlist(j.get("nome", ""), tokens, j.get("min", 8), j.get("max", 8))
            except ValueError as e:
                return self._json({"erro": str(e)}, 400)
            except RuntimeError as e:
                return self._json({"erro": str(e)}, 413)
            except OSError as e:
                return self._json({"erro": "erro ao gravar a wordlist: " + str(e)}, 500)
            return self._json(r)
        if caminho == "/crack/wordlist/apagar":
            try:
                j = json.loads(corpo) if corpo else {}
            except Exception:
                j = {}
            nome = j.get("nome", "") if isinstance(j, dict) else ""
            return self._json({"ok": apagar_wordlist(nome)})
        if caminho == "/crack/chaves/salvar":
            try:
                j = json.loads(corpo) if corpo else {}
            except Exception:
                j = {}
            if not isinstance(j, dict):
                j = {}
            try:
                lista = upsert_chave(j.get("ssid", ""), j.get("bssid", ""), j.get("senha", ""), j.get("seguranca", ""))
            except ValueError as e:
                return self._json({"erro": str(e)}, 400)
            except OSError as e:
                return self._json({"erro": "erro ao gravar o Key DB: " + str(e)}, 500)
            return self._json({"chaves": lista})
        if caminho == "/crack/chaves/apagar":
            try:
                j = json.loads(corpo) if corpo else {}
            except Exception:
                j = {}
            cid = j.get("id", "") if isinstance(j, dict) else ""
            try:
                return self._json({"chaves": apagar_chave(cid)})
            except OSError as e:
                return self._json({"erro": "erro ao gravar o Key DB: " + str(e)}, 500)
        if caminho == "/crack/run":
            if not (self.hc.exe and os.path.isfile(self.hc.exe)):
                return self._json({"erro": "hashcat.exe faltando — veja servidor/README.md"}, 503)
            try:
                j = json.loads(corpo) if corpo else {}
            except Exception:
                j = {}
            if not isinstance(j, dict):
                j = {}
            hc = j.get("hc", "")
            if "WPA*" not in hc:
                return self._json({"erro": "cole as linhas WPA*01/WPA*02 do .hc22000"}, 400)
            mascara = j.get("mascara", "")
            if isinstance(mascara, str) and mascara.strip():  # modo máscara (-a 3)
                _, err = validar_mascara(mascara)
                if err:
                    return self._json({"erro": err}, 400)
                return self._json({"id": self.hc.rodar(hc, mascara=mascara.strip())})
            wl = None
            if j.get("wordlist"):
                base = os.path.basename(str(j["wordlist"]))
                caminho_wl = os.path.join(WORDLISTS, base)
                if not os.path.isfile(caminho_wl):
                    return self._json({"erro": f"wordlist '{base}' não existe em servidor/wordlists/"}, 400)
                wl = caminho_wl
            elif not os.path.isfile(self.hc.rockyou or ""):
                return self._json({"erro": "sem wordlist: gere uma no Gerador ou coloque a rockyou.txt"}, 503)
            regra = j.get("regra", True) is not False
            return self._json({"id": self.hc.rodar(hc, wl, regra)})
        self.hc.parar()
        return self._json({"ok": True})

    def _arquivo(self, caminho):
        web_root = Path(WEB).resolve()
        rel = urllib.parse.unquote(caminho).lstrip("/") or "index.html"
        if "\x00" in rel:
            return self.send_error(404)
        try:
            destino = (web_root / rel).resolve()
            if not destino.is_relative_to(web_root) or not destino.is_file():
                return self.send_error(404)
        except (ValueError, OSError):
            return self.send_error(404)
        corpo = destino.read_bytes()
        ext = destino.suffix.lower()
        if rel == "index.html":  # injeta a captura de erros do PC sem tocar no arquivo do disco
            corpo = corpo.replace(b"</head>", b'<script src="/__espz_log.js"></script></head>', 1)
        self._enviar(corpo, MIME.get(ext, "application/octet-stream"))

    def _ws(self):
        if not self._origem_permitida(validar_referer=True):
            return self.send_error(403)
        chave = self.headers.get("Sec-WebSocket-Key")
        if not chave:
            return self.send_error(400)
        aceito = base64.b64encode(hashlib.sha1((chave + GUID_WS).encode()).digest()).decode()
        self.wfile.write(
            ("HTTP/1.1 101 Switching Protocols\r\n"
             "Upgrade: websocket\r\nConnection: Upgrade\r\n"
             f"Sec-WebSocket-Accept: {aceito}\r\n\r\n").encode())
        self.wfile.flush()
        sock = self.connection
        self.ponte.entrar(sock)
        lock = self.ponte.lock_de(sock)
        try:
            while True:
                frame = ws_ler_frame(self.rfile)
                if frame is None:
                    break
                opcode, carga = frame
                if opcode == 0x8:          # close
                    break
                if opcode == 0x9:          # ping -> pong (0x8A)
                    if lock is None or not ws_enviar(sock, carga, lock, opcode=0xA):
                        break
                    continue
                if opcode == 0x1 and carga:  # texto: repassa ao ESP
                    self.ponte.para_esp(carga.decode("utf-8", "replace"))
        except OSError:
            pass
        finally:
            self.ponte.sair(sock)

    def _pagina_logs(self):
        linhas = self.log.recentes(300)
        partes = [
            "<!doctype html><meta charset=utf-8><title>ESPZ — log</title>",
            "<style>body{font:13px monospace;background:#111;color:#ddd;margin:0;padding:8px}",
            "table{border-collapse:collapse;width:100%}td{padding:2px 8px;border-bottom:1px solid #333;vertical-align:top}",
            ".esp{color:#8f8}.web{color:#8cf}.js{color:#f88}.dbg{color:#999}",
            "h1{font-size:14px}a{color:#8cf}</style>",
            "<h1>ESPZ — últimas 300 mensagens · <a href='/logs'>atualizar</a> · <a href='/logs.json'>json</a></h1><table>",
        ]
        for ts, origem, direcao, tipo, bruto in linhas:
            cls = "js" if origem == "js" else ("esp" if "esp->" in str(direcao) else ("dbg" if "debug" in str(direcao) else "web"))
            seta = {"esp->web": "ESP→", "web->esp": "→ESP", "esp-debug": "esp", "js-erro": "JS"}.get(direcao, direcao)
            ts_e = html.escape(str(ts or ""), quote=True)
            seta_e = html.escape(str(seta or ""), quote=True)
            tipo_e = html.escape(str(tipo or ""), quote=True)
            bruto_e = html.escape(str(bruto or "")[:400], quote=True)
            partes.append(
                f"<tr><td class=dbg>{ts_e}</td><td class={cls}>{seta_e}</td>"
                f"<td class={cls}>{tipo_e}</td><td class={cls}>{bruto_e}</td></tr>"
            )
        partes.append("</table>")
        return "".join(partes).encode("utf-8")


# ---------------------------------------------------------------- instância única
# O servidor abre a COM3. Se duas instâncias sobem, uma segura a porta e trava a gravação do firmware. Para não
# acumular, cada instância registra o PID num arquivo (REGISTRO); ao subir, uma nova DERRUBA as anteriores (ou recusa
# com --nao-trocar), e --parar encerra todas sem subir servidor. Só processos python vivos são mexidos.
REGISTRO = os.path.join(RAIZ, "espz_servidor.pids")


def _proc_python(pid):
    """True se o PID existe e é um processo python (evita matar um PID reaproveitado por outro programa)."""
    if pid <= 0:
        return False
    if os.name != "nt":
        try:
            os.kill(pid, 0)  # POSIX: sinal 0 só checa a existência
            return True
        except OSError:
            return False
    try:
        r = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"],
                           capture_output=True, text=True, timeout=5)
        return r.stdout.strip().lower().startswith('"python')
    except Exception:
        return False


def _matar(pid):
    if os.name != "nt":
        try:
            os.kill(pid, 15)  # SIGTERM
        except OSError:
            pass
        return
    subprocess.run(["taskkill", "/PID", str(pid), "/F", "/T"], capture_output=True, timeout=10)


def _ler_registro():
    try:
        with open(REGISTRO) as f:
            return [int(x) for x in f.read().split() if x.strip().isdigit()]
    except Exception:
        return []


def _gravar_registro(pids):
    try:
        if pids:
            with open(REGISTRO, "w") as f:
                f.write("\n".join(str(p) for p in pids))
        elif os.path.exists(REGISTRO):
            os.remove(REGISTRO)
    except Exception:
        pass


def parar_servidores(exceto=None):
    """Derruba as instâncias registradas (menos 'exceto' e a própria). Devolve os PIDs mortos."""
    mortos = []
    for pid in _ler_registro():
        if pid == exceto or pid == os.getpid():
            continue
        if _proc_python(pid):
            _matar(pid)
            mortos.append(pid)
    _gravar_registro([exceto] if (exceto and _proc_python(exceto)) else [])
    return mortos


def registrar_pid():
    pids = [p for p in _ler_registro() if _proc_python(p)]
    if os.getpid() not in pids:
        pids.append(os.getpid())
    _gravar_registro(pids)


def desregistrar_pid():
    _gravar_registro([p for p in _ler_registro() if p != os.getpid() and _proc_python(p)])


def main():
    ap = argparse.ArgumentParser(description="Servidor do ESPZ no PC (USB serial).")
    ap.add_argument("--porta-com", default="COM3")
    ap.add_argument("--host", default="127.0.0.1", help="endereço de escuta HTTP/WS (padrão: 127.0.0.1)")
    ap.add_argument("--http", type=int, default=8765)
    ap.add_argument("--baud", type=int, default=115200)
    ap.add_argument("--hashcat", default=None, help="caminho do hashcat.exe (padrão: PATH ou C:\\dev\\hashcat*)")
    ap.add_argument("--rockyou", default=ROCKYOU)
    ap.add_argument("--rule", default=None, help="caminho do best64.rule (padrão: rules/best64.rule do hashcat)")
    ap.add_argument("--parar", action="store_true", help="encerra os servidores em execução e sai (libera a COM)")
    ap.add_argument("--nao-trocar", action="store_true",
                    help="se já houver servidor rodando, recusa em vez de derrubá-lo")
    args = ap.parse_args()

    if args.parar:
        mortos = parar_servidores()
        print("parei: " + (", ".join(map(str, mortos)) if mortos else "nenhum servidor rodando"))
        return

    # Instância única: derruba as anteriores (libera a COM) ou recusa com --nao-trocar.
    outros = [p for p in _ler_registro() if p != os.getpid() and _proc_python(p)]
    if outros:
        if args.nao_trocar:
            print(f"já há servidor rodando (PID {', '.join(map(str, outros))}). Use --parar ou --nao-trocar não.")
            return
        for p in outros:
            _matar(p)
        print(f"derrubei a instância anterior (PID {', '.join(map(str, outros))}) para liberar a {args.porta_com}")
        time.sleep(0.8)  # dá tempo de a COM ser liberada
    registrar_pid()

    ser = None
    try:
        # dtr/rts False: abrir a serial não reinicia o ESP (preserva a sessão/estado).
        ser = serial.Serial()
        ser.port = args.porta_com
        ser.baudrate = args.baud
        ser.dtr = False
        ser.rts = False
        ser.timeout = 0.2
        ser.open()
    except Exception as e:
        ser = None
        print(f"aviso: não abri {args.porta_com} ({e}). Sigo só com o hub/logs (sem o ESP).")

    log = Log(BANCO)
    ponte = Ponte(ser, log)
    if ser:
        threading.Thread(target=ponte.ler_serial, daemon=True).start()
        threading.Thread(target=ponte.heartbeat_serial, daemon=True).start()

    exe = args.hashcat or achar_hashcat()
    rule = args.rule or (os.path.join(os.path.dirname(exe), "rules", "best64.rule") if exe else None)
    hc = Hashcat(exe, args.rockyou, rule)

    Handler.ponte = ponte
    Handler.log = log
    Handler.hc = hc
    Handler.bind_host = args.host
    Handler.http_porta = args.http
    srv = ThreadingHTTPServer((args.host, args.http), Handler)
    host_url = "127.0.0.1" if args.host in ("0.0.0.0", "::") else args.host
    url = f"http://{host_url}:{args.http}"
    serial_txt = f"serial {args.porta_com}" if ser else "SEM serial"
    hc_txt = "hashcat ok" if hc.disponivel() else ("falta " + ", ".join(hc.faltando()))
    print(f"ESPZ no PC: {url}  ({serial_txt}, log em {url}/logs, crack/wordlist no hub — {hc_txt})")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nencerrando")
    finally:
        srv.shutdown()
        srv.server_close()
        ponte.parar()
        hc.parar()
        if ser:
            ser.close()
        log.fechar()
        desregistrar_pid()


if __name__ == "__main__":
    main()
