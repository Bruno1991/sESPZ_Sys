#!/usr/bin/env python3
"""Servidor do ESPZ no PC: a mesma página do app (web/) no navegador, falando com o aparelho pela USB.

Em vez do WebSocket do próprio ESP (que exige Wi-Fi) ou do Bluetooth (que cai na captura do ESPZcrack), este
servidor abre a porta serial do ESP (CP2102, COM3), serve a página web/ e faz a ponte: cada mensagem do navegador
(WebSocket, uma por frame) vira uma linha JSON na serial, e cada linha JSON que o ESP manda vira um frame para o
navegador. O transporte serial do firmware (CANAL_SERIAL) fala o protocolo inteiro (docs/protocolo.md).

Guarda todo o tráfego e os erros de JavaScript da página num banco SQLite (espz_log.sqlite) para caçar bugs no app.
Veja os logs em http://localhost:8765/logs.

Também tem uma ferramenta para testar os .hc22000 do ESPZcrack com hashcat (rockyou.txt + best64.rule) em
http://localhost:8765/crack — só na própria rede, é estudo autorizado.

Só stdlib + pyserial (já no .venv do projeto). Uso:
    .venv/Scripts/python servidor/espz_servidor.py [--porta-com COM3] [--http 8765] [--baud 115200]
"""
import argparse
import base64
import glob
import hashlib
import json
import os
import socket
import sqlite3
import struct
import subprocess
import sys
import tempfile
import threading
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

try:
    import serial  # pyserial
except ImportError:
    sys.exit("pyserial não encontrado. Rode com o .venv do projeto: .venv/Scripts/python servidor/espz_servidor.py")

RAIZ = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.normpath(os.path.join(RAIZ, "..", "web"))
BANCO = os.path.join(RAIZ, "espz_log.sqlite")
ROCKYOU = os.path.join(RAIZ, "wordlists", "rockyou.txt")
GUID_WS = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"  # RFC 6455

MIME = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json; charset=utf-8",
    ".png": "image/png", ".ico": "image/x-icon",
}

# Script injetado só pelo servidor do PC (web/ fica intacto): manda erros de JS do app para o banco.
LOG_JS = b"""(function(){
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


# ---------------------------------------------------------------- banco de log
class Log:
    def __init__(self, caminho):
        self.lock = threading.Lock()
        self.con = sqlite3.connect(caminho, check_same_thread=False)
        self.con.execute(
            "CREATE TABLE IF NOT EXISTS eventos ("
            "id INTEGER PRIMARY KEY, ts TEXT, origem TEXT, direcao TEXT, tipo TEXT, bruto TEXT)")
        self.con.commit()

    def gravar(self, origem, direcao, tipo, bruto):
        ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
        with self.lock:
            self.con.execute("INSERT INTO eventos(ts,origem,direcao,tipo,bruto) VALUES(?,?,?,?,?)",
                             (ts, origem, direcao, tipo, bruto))
            self.con.commit()

    def recentes(self, n=300):
        with self.lock:
            cur = self.con.execute(
                "SELECT ts,origem,direcao,tipo,bruto FROM eventos ORDER BY id DESC LIMIT ?", (n,))
            return cur.fetchall()


# ---------------------------------------------------------------- ponte serial <-> navegadores
class Ponte:
    def __init__(self, ser, log):
        self.ser = ser
        self.log = log
        self.clientes = set()           # sockets de WebSocket dos navegadores
        self.lock = threading.Lock()    # protege o conjunto de clientes
        self.serial_lock = threading.Lock()  # uma escrita por vez na serial

    def para_esp(self, linha):
        """Manda uma linha JSON ao ESP pela serial."""
        if not self.ser:
            return
        with self.serial_lock:
            try:
                self.ser.write((linha + "\n").encode("utf-8"))
            except Exception as e:
                print("erro escrevendo na serial:", e)
        tipo = _tipo(linha)
        self.log.gravar("serial", "web->esp", tipo, linha)

    def entrar(self, cli):
        with self.lock:
            primeiro = not self.clientes
            self.clientes.add(cli)
        if primeiro:
            self.para_esp('{"t":"sair"}')  # limpa sessão serial pendurada de um PC anterior

    def sair(self, cli):
        with self.lock:
            self.clientes.discard(cli)
            vazio = not self.clientes
        if vazio:
            self.para_esp('{"t":"sair"}')  # ninguém mais no PC: libera a sessão serial no ESP

    def difundir(self, linha):
        """Manda uma linha do ESP para todos os navegadores."""
        with self.lock:
            clientes = list(self.clientes)
        dados = linha.encode("utf-8")
        for cli in clientes:
            ws_enviar(cli, dados)

    def ler_serial(self):
        """Loop da thread que lê a serial do ESP."""
        buf = b""
        while True:
            try:
                dados = self.ser.read(1024)
            except Exception as e:
                print("serial caiu:", e)
                time.sleep(1)
                continue
            if not dados:
                continue
            buf += dados
            while b"\n" in buf:
                cru, buf = buf.split(b"\n", 1)
                linha = cru.decode("utf-8", "replace").strip("\r\n ")
                if not linha:
                    continue
                if linha.startswith("{"):   # mensagem do protocolo
                    self.log.gravar("serial", "esp->web", _tipo(linha), linha)
                    self.difundir(linha)
                else:                        # log/boot humano do ESP: guarda para diagnóstico
                    self.log.gravar("serial", "esp-debug", "texto", linha)
                    print("esp:", linha)


def _tipo(linha):
    try:
        return json.loads(linha).get("t", "?")
    except Exception:
        return "?"


# ---------------------------------------------------------------- WebSocket (RFC 6455 mínimo)
_env_lock = threading.Lock()


def ws_enviar(sock, dados):
    """Envia um frame de texto (sem máscara, servidor->cliente)."""
    n = len(dados)
    cab = bytearray([0x81])
    if n < 126:
        cab.append(n)
    elif n < 65536:
        cab.append(126)
        cab += struct.pack(">H", n)
    else:
        cab.append(127)
        cab += struct.pack(">Q", n)
    try:
        with _env_lock:
            sock.sendall(bytes(cab) + dados)
    except OSError:
        pass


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


# ---------------------------------------------------------------- hashcat: testar os .hc22000
def achar_hashcat():
    """hashcat.exe: PATH, C:\\dev\\hashcat*, ou variável HASHCAT."""
    import shutil
    env = os.environ.get("HASHCAT")
    if env and os.path.isfile(env):
        return env
    no_path = shutil.which("hashcat") or shutil.which("hashcat.exe")
    if no_path:
        return no_path
    for p in sorted(glob.glob("C:/dev/hashcat*/hashcat.exe"), reverse=True):
        return p
    return None


class Hashcat:
    """Roda um ataque de dicionário (rockyou + best64) sobre um .hc22000, um trabalho por vez (a GPU é uma só)."""

    def __init__(self, exe, rockyou, rule):
        self.exe = exe
        self.rockyou = rockyou
        self.rule = rule
        self.lock = threading.Lock()
        self.job = None  # dict do trabalho atual

    def disponivel(self):
        return bool(self.exe) and os.path.isfile(self.exe) and os.path.isfile(self.rockyou)

    def faltando(self):
        f = []
        if not self.exe or not os.path.isfile(self.exe or ""): f.append("hashcat.exe")
        if not os.path.isfile(self.rockyou): f.append("rockyou.txt")
        if self.rule and not os.path.isfile(self.rule): f.append("best64.rule")
        return f

    def rodar(self, hc_texto):
        with self.lock:
            if self.job and self.job["estado"] == "rodando":
                self._parar()
            d = tempfile.mkdtemp(prefix="espzcrack_")
            hcfile = os.path.join(d, "alvo.hc22000")
            out = os.path.join(d, "achado.txt")
            with open(hcfile, "w", encoding="utf-8") as f:
                f.write(hc_texto.strip() + "\n")
            cmd = [self.exe, "-m", "22000", hcfile, self.rockyou, "--potfile-disable",
                   "-o", out, "--outfile-format", "2", "-w", "3", "--status", "--status-timer", "3"]
            if self.rule and os.path.isfile(self.rule):
                cmd[4:4] = ["-r", self.rule]  # insere a regra logo após a wordlist
            job = {"id": str(int(time.time() * 1000)), "estado": "rodando", "saida": [],
                   "achou": [], "dir": d, "out": out, "ini": time.time(), "proc": None}
            self.job = job
            threading.Thread(target=self._exec, args=(cmd, job), daemon=True).start()
            return job["id"]

    def _exec(self, cmd, job):
        flags = 0x08000000 if os.name == "nt" else 0  # CREATE_NO_WINDOW: sem janela de console
        try:
            proc = subprocess.Popen(cmd, cwd=os.path.dirname(self.exe) or None, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, text=True, bufsize=1, creationflags=flags)
            job["proc"] = proc
            for linha in proc.stdout:
                linha = linha.rstrip()
                if linha:
                    job["saida"].append(linha)
                    if len(job["saida"]) > 300:
                        del job["saida"][:-300]
            proc.wait()
        except Exception as e:
            job["saida"].append("erro ao rodar o hashcat: " + str(e))
            job["estado"] = "erro"
            return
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
        job["achou"] = achou
        if job["estado"] != "parado":
            job["estado"] = "achou" if achou else "nao"

    def _parar(self):
        j = self.job
        if j and j.get("proc"):
            try: j["proc"].terminate()
            except Exception: pass
        if j:
            j["estado"] = "parado"

    def parar(self):
        with self.lock:
            self._parar()

    def status(self, jid):
        j = self.job
        if not j or j["id"] != jid:
            return {"estado": "desconhecido"}
        return {"id": j["id"], "estado": j["estado"], "achou": j["achou"],
                "saida": j["saida"][-22:], "segundos": int(time.time() - j["ini"])}


# ---------------------------------------------------------------- servidor HTTP + WebSocket
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    ponte = None
    log = None
    hc = None

    def log_message(self, *a):
        pass  # silêncio: o tráfego útil vai para o banco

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
        caminho = self.path.split("?", 1)[0]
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
        if caminho == "/crack":
            return self._enviar(self._pagina_crack(), "text/html; charset=utf-8")
        if caminho == "/crack/status":
            jid = (self.path.split("id=", 1)[1] if "id=" in self.path else "")
            return self._json(self.hc.status(jid))
        return self._arquivo(caminho)

    def do_POST(self):
        caminho = self.path.split("?", 1)[0]
        if caminho == "/log":
            n = int(self.headers.get("Content-Length") or 0)
            corpo = self.rfile.read(n) if n else b""
            try:
                j = json.loads(corpo)
                self.log.gravar("js", "js-erro", j.get("tipo", "erro"), str(j.get("msg", "")))
            except Exception:
                pass
            return self._enviar(b"ok", "text/plain")
        if caminho == "/crack/run":
            if not self.hc.disponivel():
                return self._json({"erro": "hashcat/rockyou faltando: " + ", ".join(self.hc.faltando())}, 503)
            n = int(self.headers.get("Content-Length") or 0)
            corpo = self.rfile.read(n) if n else b""
            try:
                hc = json.loads(corpo).get("hc", "")
            except Exception:
                hc = ""
            if "WPA*" not in hc:
                return self._json({"erro": "cole as linhas WPA*01/WPA*02 do .hc22000"}, 400)
            return self._json({"id": self.hc.rodar(hc)})
        if caminho == "/crack/parar":
            self.hc.parar()
            return self._json({"ok": True})
        self.send_error(404)

    def _arquivo(self, caminho):
        rel = caminho.lstrip("/") or "index.html"
        destino = os.path.normpath(os.path.join(WEB, rel))
        if not destino.startswith(WEB) or not os.path.isfile(destino):
            return self.send_error(404)
        with open(destino, "rb") as f:
            corpo = f.read()
        ext = os.path.splitext(destino)[1].lower()
        if rel == "index.html":  # injeta a captura de erros do PC sem tocar no arquivo do disco
            corpo = corpo.replace(b"</head>", b'<script src="/__espz_log.js"></script></head>', 1)
        self._enviar(corpo, MIME.get(ext, "application/octet-stream"))

    def _ws(self):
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
        try:
            while True:
                frame = ws_ler_frame(self.rfile)
                if frame is None:
                    break
                opcode, carga = frame
                if opcode == 0x8:          # close
                    break
                if opcode == 0x9:          # ping -> pong
                    ws_enviar(sock, carga)  # (reusa como pong aproximado; o app não usa ping)
                    continue
                if opcode == 0x1 and carga:  # texto: repassa ao ESP
                    self.ponte.para_esp(carga.decode("utf-8", "replace"))
        except OSError:
            pass
        finally:
            self.ponte.sair(sock)

    def _pagina_logs(self):
        linhas = self.log.recentes(300)
        html = ["<!doctype html><meta charset=utf-8><title>ESPZ — log</title>",
                "<style>body{font:13px monospace;background:#111;color:#ddd;margin:0;padding:8px}",
                "table{border-collapse:collapse;width:100%}td{padding:2px 8px;border-bottom:1px solid #333;vertical-align:top}",
                ".esp{color:#8f8}.web{color:#8cf}.js{color:#f88}.dbg{color:#999}",
                "h1{font-size:14px}a{color:#8cf}</style>",
                "<h1>ESPZ — últimas 300 mensagens · <a href='/logs'>atualizar</a> · <a href='/logs.json'>json</a></h1><table>"]
        for ts, origem, direcao, tipo, bruto in linhas:
            cls = "js" if origem == "js" else ("esp" if "esp->" in direcao else ("dbg" if "debug" in direcao else "web"))
            seta = {"esp->web": "ESP→", "web->esp": "→ESP", "esp-debug": "esp", "js-erro": "JS"}.get(direcao, direcao)
            bruto = (bruto or "").replace("&", "&amp;").replace("<", "&lt;")
            html.append(f"<tr><td class=dbg>{ts}</td><td class={cls}>{seta}</td>"
                        f"<td class={cls}>{tipo}</td><td class={cls}>{bruto[:400]}</td></tr>")
        html.append("</table>")
        return "".join(html).encode("utf-8")

    def _pagina_crack(self):
        aviso = ("" if self.hc.disponivel()
                 else "<p class=erro>Falta: " + ", ".join(self.hc.faltando()) + " — veja servidor/README.md.</p>")
        rock = os.path.basename(self.hc.rockyou) if self.hc.rockyou else "rockyou.txt"
        pag = r"""<!doctype html><html lang=pt-br><meta charset=utf-8>
<title>ESPZ — testar .hc22000</title>
<style>
 body{font:14px system-ui;background:#0f1115;color:#dde;margin:0;padding:16px;max-width:900px}
 h1{font-size:18px}a{color:#8cf}code{color:#9cf}
 textarea{width:100%;height:110px;background:#000;color:#8f8;border:1px solid #333;font:12px monospace;padding:8px;box-sizing:border-box}
 button{font:14px system-ui;padding:8px 16px;margin:8px 8px 8px 0;cursor:pointer}
 pre{background:#000;color:#bbb;padding:10px;border:1px solid #333;overflow:auto;white-space:pre-wrap;font:12px monospace;max-height:320px}
 .ok{color:#6f6;font-weight:bold;font-size:16px}.erro{color:#f77}.muted{color:#999}
 .senha{background:#102a10;border:1px solid #4a4;padding:10px;margin:4px 0;font:18px monospace;color:#9f9}
</style>
<h1>Testar .hc22000 — hashcat <span class=muted>(__ROCK__ + best64.rule)</span></h1>
<p class=muted><a href="/">app</a> · <a href="/logs">logs</a> · só na SUA rede (estudo autorizado)</p>
__AVISO__
<p>Cole as linhas <code>WPA*01*…</code> / <code>WPA*02*…</code> do .hc22000 do ESPZcrack:</p>
<textarea id=hc placeholder="WPA*02*..."></textarea>
<div><button id=go>Testar senha</button><button id=stop disabled>Parar</button><span id=est class=muted></span></div>
<div id=res></div>
<pre id=out class=muted>—</pre>
<script>
const $=id=>document.getElementById(id); let jid=null, timer=null;
async function run(){
  const hc=$('hc').value.trim();
  if(!hc){$('est').textContent='cole o hc22000';return;}
  $('res').innerHTML=''; $('out').textContent='iniciando…';
  const r=await fetch('/crack/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({hc})});
  const j=await r.json();
  if(j.erro){$('est').innerHTML='<span class=erro>'+j.erro+'</span>';return;}
  jid=j.id; $('go').disabled=true; $('stop').disabled=false;
  timer=setInterval(poll,2000); poll();
}
async function poll(){
  if(!jid)return;
  const j=await (await fetch('/crack/status?id='+jid)).json();
  $('est').textContent=j.estado+' · '+(j.segundos||0)+'s';
  if(j.saida)$('out').textContent=j.saida.join('\n');
  if(['achou','nao','erro','parado'].includes(j.estado)){
    clearInterval(timer); $('go').disabled=false; $('stop').disabled=true;
    if(j.estado==='achou')$('res').innerHTML='<p class=ok>Senha encontrada:</p>'+j.achou.map(s=>'<div class=senha>'+s.replace(/[&<]/g,c=>c=='&'?'&amp;':'&lt;')+'</div>').join('');
    else if(j.estado==='nao')$('res').innerHTML='<p class=erro>Não achou na rockyou+best64.</p>';
    else if(j.estado==='parado')$('res').innerHTML='<p class=muted>Parado.</p>';
  }
}
$('go').onclick=run;
$('stop').onclick=async()=>{await fetch('/crack/parar',{method:'POST'});};
</script></html>"""
        return pag.replace("__ROCK__", rock).replace("__AVISO__", aviso).encode("utf-8")


def main():
    ap = argparse.ArgumentParser(description="Servidor do ESPZ no PC (USB serial).")
    ap.add_argument("--porta-com", default="COM3")
    ap.add_argument("--http", type=int, default=8765)
    ap.add_argument("--baud", type=int, default=115200)
    ap.add_argument("--hashcat", default=None, help="caminho do hashcat.exe (padrão: PATH ou C:\\dev\\hashcat*)")
    ap.add_argument("--rockyou", default=ROCKYOU)
    ap.add_argument("--rule", default=None, help="caminho do best64.rule (padrão: rules/best64.rule do hashcat)")
    args = ap.parse_args()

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
        print(f"aviso: não abri {args.porta_com} ({e}). Sigo só com /crack e /logs (sem o ESP).")

    log = Log(BANCO)
    ponte = Ponte(ser, log)
    if ser:
        threading.Thread(target=ponte.ler_serial, daemon=True).start()

    exe = args.hashcat or achar_hashcat()
    rule = args.rule or (os.path.join(os.path.dirname(exe), "rules", "best64.rule") if exe else None)
    hc = Hashcat(exe, args.rockyou, rule)

    Handler.ponte = ponte
    Handler.log = log
    Handler.hc = hc
    srv = ThreadingHTTPServer(("0.0.0.0", args.http), Handler)
    url = f"http://localhost:{args.http}"
    serial_txt = f"serial {args.porta_com}" if ser else "SEM serial"
    hc_txt = "hashcat ok" if hc.disponivel() else ("falta " + ", ".join(hc.faltando()))
    print(f"ESPZ no PC: {url}  ({serial_txt}, log em {url}/logs, teste de senha em {url}/crack — {hc_txt})")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nencerrando")
    finally:
        srv.shutdown()
        ser.close()


if __name__ == "__main__":
    main()
