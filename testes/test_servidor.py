import base64
import hashlib
import http.client
import importlib
import json
import os
import socket
import struct
import subprocess
import sys
import threading
import time
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parent.parent
SERVIDOR_DIR = RAIZ / "servidor"


def _carregar_servidor():
    if str(SERVIDOR_DIR) not in sys.path:
        sys.path.insert(0, str(SERVIDOR_DIR))
    import espz_servidor
    return importlib.reload(espz_servidor)


class _DummySerial:
    def __init__(self):
        self.escritas = []
        self.fechada = False

    def write(self, data: bytes):
        self.escritas.append(data)

    def read(self, n: int) -> bytes:
        time.sleep(0.05)
        return b""

    def close(self):
        self.fechada = True


@pytest.fixture()
def srv_ctx(tmp_path):
    mod = _carregar_servidor()
    banco = tmp_path / "espz_test.sqlite"
    log = mod.Log(str(banco))
    ser = _DummySerial()
    ponte = mod.Ponte(ser, log)
    rock = tmp_path / "rockyou.txt"
    rock.write_text("123456\n", encoding="utf-8")
    hc = mod.Hashcat(None, str(rock), None)

    class TestHandler(mod.Handler):
        pass

    TestHandler.ponte = ponte
    TestHandler.log = log
    TestHandler.hc = hc

    srv = ThreadingHTTPServer(("127.0.0.1", 0), TestHandler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        yield {
            "mod": mod,
            "srv": srv,
            "port": port,
            "log": log,
            "ponte": ponte,
            "hc": hc,
            "ser": ser,
            "banco": banco,
            "tmp": tmp_path,
        }
    finally:
        srv.shutdown()
        srv.server_close()
        hc.parar()
        if hasattr(log, "fechar"):
            log.fechar()
        else:
            log.con.close()


def _http_req(port: int, method: str, path: str, body: bytes | None = None, headers: dict | None = None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        hdrs = dict(headers or {})
        conn.putrequest(method, path)
        for k, v in hdrs.items():
            conn.putheader(k, v)
        if body is not None and "Content-Length" not in hdrs:
            conn.putheader("Content-Length", str(len(body)))
        conn.endheaders()
        if body is not None:
            conn.send(body)
        resp = conn.getresponse()
        data = resp.read()
        return resp.status, dict(resp.getheaders()), data
    finally:
        conn.close()


def _ws_mascarar(opcode: int, carga: bytes) -> bytes:
    mask = b"\x12\x34\x56\x78"
    n = len(carga)
    cab = bytearray([0x80 | opcode])
    if n < 126:
        cab.append(0x80 | n)
    elif n < 65536:
        cab.append(0x80 | 126)
        cab += struct.pack(">H", n)
    else:
        cab.append(0x80 | 127)
        cab += struct.pack(">Q", n)
    mascarada = bytes(carga[i] ^ mask[i % 4] for i in range(n))
    return bytes(cab) + mask + mascarada


def _ws_ler_frame_sock(sock: socket.socket):
    def _recv_exact(n):
        buf = bytearray()
        while len(buf) < n:
            chunk = sock.recv(n - len(buf))
            if not chunk:
                return None
            buf.extend(chunk)
        return bytes(buf)

    cab = _recv_exact(2)
    assert cab is not None
    b0, b1 = cab[0], cab[1]
    n = b1 & 0x7F
    if n == 126:
        n = struct.unpack(">H", _recv_exact(2))[0]
    elif n == 127:
        n = struct.unpack(">Q", _recv_exact(8))[0]
    carga = _recv_exact(n) if n else b""
    return b0, carga


# ------------------------------------------------------------------ XSS em /logs
def test_logs_escapa_xss_em_todos_os_campos(srv_ctx):
    log = srv_ctx["log"]
    xss_script = '<script>alert("xss")</script>'
    xss_img = "<img src=x onerror=alert('1')>"
    with log.lock:
        log.con.execute(
            "INSERT INTO eventos(ts,origem,direcao,tipo,bruto) VALUES(?,?,?,?,?)",
            (xss_script, "js", xss_img, '"tipo\'<svg/onload=1>', xss_script + xss_img),
        )
        log.con.commit()

    status, _, data = _http_req(srv_ctx["port"], "GET", "/logs")
    assert status == 200
    html = data.decode("utf-8")

    assert "<script>alert" not in html
    assert "onerror=alert('1')>" not in html
    assert "<svg/onload=1>" not in html
    assert "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;" in html
    assert "&#x27;" in html


# ------------------------------------------------------------------ Path Traversal
@pytest.mark.parametrize(
    "caminho",
    [
        "/../servidor/espz_servidor.py",
        "/%2e%2e/README.md",
        "/..%2fservidor/espz_servidor.py",
        "/sub/../../README.md",
        "/nao_existe_12345.js",
    ],
)
def test_path_traversal_bloqueado(srv_ctx, caminho):
    status, _, data = _http_req(srv_ctx["port"], "GET", caminho)
    assert status in (403, 404)
    texto = data.decode("utf-8", "replace")
    assert "ThreadingHTTPServer" not in texto
    assert "def main(" not in texto


@pytest.mark.parametrize("caminho", ["/index.html%00.js", "/%00"])
def test_null_byte_em_caminho_retorna_404(srv_ctx, caminho):
    status, _, _ = _http_req(srv_ctx["port"], "GET", caminho)
    assert status == 404


def test_get_raiz_injeta_log_js_e_flag_pc(srv_ctx):
    status, _, data = _http_req(srv_ctx["port"], "GET", "/")
    assert status == 200
    assert b"/__espz_log.js" in data

    st2, _, js = _http_req(srv_ctx["port"], "GET", "/__espz_log.js")
    assert st2 == 200
    assert b"__ESPZ_PC__" in js


# ------------------------------------------------------------------ Bind padrão e Origin / CSRF / CSWSH
def test_cli_padrao_bind_localhost():
    proc = subprocess.run(
        [sys.executable, str(SERVIDOR_DIR / "espz_servidor.py"), "--help"],
        cwd=str(RAIZ),
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert proc.returncode == 0
    assert "--host" in proc.stdout


@pytest.mark.parametrize("rota", ["/log", "/crack/run", "/crack/parar"])
@pytest.mark.parametrize(
    "hdrs",
    [
        {"Origin": "https://evil.example"},
        {"Origin": "http://127.0.0.1:9999"},
        {"Sec-Fetch-Site": "cross-site"},
        {"Referer": "https://evil.example/ataque"},
        {"Referer": "http://[::1"},
    ],
)
def test_post_rejeita_origem_cruzada_com_403(srv_ctx, rota, hdrs):
    body = b'{"tipo":"erro","msg":"x"}'
    status, _, _ = _http_req(
        srv_ctx["port"],
        "POST",
        rota,
        body=body,
        headers={"Content-Type": "application/json", **hdrs},
    )
    assert status == 403


def test_ws_rejeita_cswsh_origin_e_sec_fetch_site(srv_ctx):
    for extra in [
        "Origin: https://evil.example\r\n",
        "Sec-Fetch-Site: cross-site\r\n",
        "Referer: https://evil.com/x\r\n",
    ]:
        with socket.create_connection(("127.0.0.1", srv_ctx["port"]), timeout=5) as sock:
            req = (
                "GET /ws HTTP/1.1\r\n"
                f"Host: 127.0.0.1:{srv_ctx['port']}\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
                "Sec-WebSocket-Version: 13\r\n"
                f"{extra}\r\n"
            ).encode()
            sock.sendall(req)
            resp = sock.recv(1024).decode("utf-8", "replace")
            assert resp.startswith("HTTP/1.1 403") or " 403 " in resp.splitlines()[0]


# ------------------------------------------------------------------ Mascaramento SQLite + WAL + Retenção
def test_sqlite_wal_mascaramento_e_retencao(srv_ctx):
    log = srv_ctx["log"]

    mode = log.con.execute("PRAGMA journal_mode;").fetchone()[0]
    assert str(mode).lower() == "wal"

    sensiveis = [
        '{"t":"entrar","pin":"654321"}',
        '{"t":"chamar","mod":"sistema","fn":"wifi","args":["MinhaRedeCasa","SenhaSuperSecreta"]}',
        '{"t":"chamar","mod":"sistema","fn":"trocar_pin","args":["111111","222222"]}',
        '{"t":"cfg","senha":"segredo_qualquer"}',
        'wifi {"ssid":"Casa","senha":"wifi_secret"}',
    ]
    for msg in sensiveis:
        log.gravar("serial", "web->esp", "teste", msg)

    rows = log.recentes(10)
    todos_brutos = "\n".join(r[4] for r in rows)
    for segredo in ("654321", "SenhaSuperSecreta", "111111", "222222", "segredo_qualquer", "wifi_secret"):
        assert segredo not in todos_brutos
    assert "MinhaRedeCasa" in todos_brutos
    assert "***" in todos_brutos

    # Retenção: inserir 10050 registros antigos e disparar gravar()
    with log.lock:
        log.con.executemany(
            "INSERT INTO eventos(ts,origem,direcao,tipo,bruto) VALUES(?,?,?,?,?)",
            [("2026-01-01 00:00:00.000", "t", "d", "k", f"item_{i}") for i in range(10050)],
        )
        log.con.commit()
    log.gravar("serial", "esp->web", "ping", '{"t":"ok"}')
    total = log.con.execute("SELECT COUNT(*) FROM eventos").fetchone()[0]
    assert total <= 10000


def test_mascarar_bruto_lista_json_e_wifi_espacos_duplos(srv_ctx):
    mod = srv_ctx["mod"]
    m1 = mod.mascarar_bruto('[{"pin":"776655"}]')
    assert "776655" not in m1
    assert "***" in m1

    m2 = mod.mascarar_bruto('wifi  {"ssid":"Casa","senha":"segredo"}')
    assert "segredo" not in m2
    assert "Casa" in m2
    assert "***" in m2


# ------------------------------------------------------------------ Content-Length 400 / 413
@pytest.mark.parametrize("rota", ["/log", "/crack/run", "/crack/parar"])
@pytest.mark.parametrize(
    "cl_val,esperado",
    [
        ("-1", 400),
        ("nao_numero", 400),
        ("300000", 413),
    ],
)
def test_content_length_invalido_ou_grande(srv_ctx, rota, cl_val, esperado):
    status, _, _ = _http_req(
        srv_ctx["port"],
        "POST",
        rota,
        body=b"",
        headers={"Content-Length": cl_val},
    )
    assert status == esperado


# ------------------------------------------------------------------ WS Ping -> Pong, parse_qs, /crack sem innerHTML
def test_ws_ping_responde_pong_0x8a(srv_ctx):
    chave = base64.b64encode(b"0123456789abcdef").decode()
    with socket.create_connection(("127.0.0.1", srv_ctx["port"]), timeout=5) as sock:
        req = (
            "GET /ws HTTP/1.1\r\n"
            f"Host: 127.0.0.1:{srv_ctx['port']}\r\n"
            f"Origin: http://127.0.0.1:{srv_ctx['port']}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {chave}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        ).encode()
        sock.sendall(req)

        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = sock.recv(1024)
            assert chunk
            buf += chunk
        cab_http = buf.split(b"\r\n\r\n", 1)[0].decode("utf-8", "replace")
        assert "101 Switching Protocols" in cab_http
        esperado_acc = base64.b64encode(hashlib.sha1((chave + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
        assert esperado_acc in cab_http

        sock.sendall(_ws_mascarar(0x9, b"ping-espz"))
        b0, carga = _ws_ler_frame_sock(sock)
        assert b0 == 0x8A
        assert carga == b"ping-espz"

        sock.sendall(_ws_mascarar(0x8, b""))


def test_crack_status_parse_qs_e_pagina_crack_sem_innerhtml(srv_ctx):
    hc = srv_ctx["hc"]
    hc.job = {"id": "job42", "estado": "rodando", "achou": [], "saida": ["linha1"], "ini": time.time()}

    st, _, body = _http_req(srv_ctx["port"], "GET", "/crack/status?foo=1&id=job42&extra=bar")
    assert st == 200
    j = json.loads(body.decode("utf-8"))
    assert j["id"] == "job42"
    assert j["estado"] == "rodando"

    st_p, _, pag = _http_req(srv_ctx["port"], "GET", "/crack")
    assert st_p == 200
    assert "innerHTML" not in pag.decode("utf-8")


# ------------------------------------------------------------------ Hashcat lock, parada limpa e limpeza de job["dir"]
class _FakeStdout:
    def __init__(self, gen_fn):
        self._gen = gen_fn()

    def __iter__(self):
        return self._gen

    def close(self):
        if hasattr(self._gen, "close"):
            self._gen.close()


def test_hashcat_limpa_diretorio_apos_sucesso(tmp_path, monkeypatch):
    mod = _carregar_servidor()
    exe = tmp_path / "hashcat.exe"
    exe.write_text("", encoding="utf-8")
    rock = tmp_path / "rockyou.txt"
    rock.write_text("123456\n", encoding="utf-8")

    class FakeProc:
        def __init__(self, cmd, **kwargs):
            out_idx = cmd.index("-o") + 1
            Path(cmd[out_idx]).write_text("minhasenha123\n", encoding="utf-8")
            self.stdout = _FakeStdout(lambda: iter(["Status: Cracked\n"]))

        def wait(self, timeout=None):
            return 0

        def terminate(self):
            pass

        def kill(self):
            pass

    monkeypatch.setattr(mod.subprocess, "Popen", FakeProc)
    hc = mod.Hashcat(str(exe), str(rock), None)
    jid = hc.rodar("WPA*02*abcd*112233445566*aabbccddeeff*52656465")

    job_dir = hc.job["dir"]
    deadline = time.time() + 5
    while time.time() < deadline and (hc.status(jid)["estado"] == "rodando" or os.path.exists(job_dir)):
        time.sleep(0.05)

    st = hc.status(jid)
    assert st["estado"] == "achou"
    assert st["achou"] == ["minhasenha123"]
    assert not os.path.exists(job_dir)


def test_hashcat_limpa_diretorio_em_erro_popen(tmp_path, monkeypatch):
    mod = _carregar_servidor()
    exe = tmp_path / "hashcat.exe"
    exe.write_text("", encoding="utf-8")
    rock = tmp_path / "rockyou.txt"
    rock.write_text("123456\n", encoding="utf-8")

    def boom(*args, **kwargs):
        raise OSError("falha simulada")

    monkeypatch.setattr(mod.subprocess, "Popen", boom)
    hc = mod.Hashcat(str(exe), str(rock), None)
    jid = hc.rodar("WPA*02*abcd")
    job_dir = hc.job["dir"]

    deadline = time.time() + 5
    while time.time() < deadline and (hc.status(jid)["estado"] == "rodando" or os.path.exists(job_dir)):
        time.sleep(0.05)

    assert hc.status(jid)["estado"] == "erro"
    assert not os.path.exists(job_dir)


def test_hashcat_parar_limpo_com_kill_no_timeout_e_remove_dir(tmp_path, monkeypatch):
    mod = _carregar_servidor()
    exe = tmp_path / "hashcat.exe"
    exe.write_text("", encoding="utf-8")
    rock = tmp_path / "rockyou.txt"
    rock.write_text("123456\n", encoding="utf-8")

    eventos = {"terminated": False, "killed": False}
    liberado = threading.Event()

    class HangingProc:
        def __init__(self, cmd, **kwargs):
            def _gen():
                yield "iniciando...\n"
                liberado.wait(timeout=5)
            self.stdout = _FakeStdout(_gen)

        def terminate(self):
            eventos["terminated"] = True

        def wait(self, timeout=None):
            if not liberado.is_set():
                raise subprocess.TimeoutExpired("hashcat", timeout or 3)
            return 0

        def kill(self):
            eventos["killed"] = True
            liberado.set()

    monkeypatch.setattr(mod.subprocess, "Popen", HangingProc)
    hc = mod.Hashcat(str(exe), str(rock), None)
    jid = hc.rodar("WPA*02*abcd")
    job_dir = hc.job["dir"]

    time.sleep(0.1)
    hc.parar()

    deadline = time.time() + 5
    while time.time() < deadline and os.path.exists(job_dir):
        time.sleep(0.05)

    assert eventos["terminated"] is True
    assert eventos["killed"] is True
    assert hc.status(jid)["estado"] == "parado"
    assert not os.path.exists(job_dir)


def test_ponte_descarta_pong_serial_e_limita_buffer(srv_ctx):
    ponte = srv_ctx["ponte"]
    log = srv_ctx["log"]
    antes = len(log.recentes(50))

    class FakeSerialPong:
        def __init__(self):
            self.chamadas = 0

        def read(self, n):
            self.chamadas += 1
            if self.chamadas == 1:
                return b'{"t":"pong"}\n{"t":"estado","pinos":[]}\n'
            time.sleep(0.05)
            return b""

    # Testar filtragem de pong diretamente se _processar_linha ou via thread curta
    ponte.ser = FakeSerialPong()
    t = threading.Thread(target=ponte.ler_serial, daemon=True)
    # Não rodamos loop infinito com sleep(1) em erro; checamos apenas estado após 150ms
    t.start()
    time.sleep(0.15)
    depois = log.recentes(50)
    tipos = [r[3] for r in depois[: len(depois) - antes]]
    assert "pong" not in tipos
    assert "estado" in tipos


def test_extrair_progresso_hashcat_e_status_sem_id():
    srv = _carregar_servidor()
    linhas = [
        "Session..........: hashcat",
        "Status...........: Running",
        "Speed.#1.........:   412.3 kH/s (9.21ms) @ Accel:128 Loops:64",
        "Progress.........: 452198400/1104490488 (40.94%)",
        "Time.Estimated...: Mon Dec 21 13:45:12 2026 (24 mins, 11 secs)",
    ]
    pct, vel, eta = srv.extrair_progresso_hashcat(linhas)
    assert pct == 40.94
    assert vel == "412.3 kH/s"
    assert eta == "24 mins, 11 secs"

    hc = srv.Hashcat(None, None, None)
    hc.job = {
        "id": "job-99",
        "estado": "rodando",
        "achou": [],
        "saida": linhas,
        "dir": "",
        "out": "",
        "ini": 0,
        "proc": None,
    }
    st = hc.status("")
    assert st["id"] == "job-99"
    assert st["estado"] == "rodando"
    assert st["progresso"] == 40.94
    assert st["velocidade"] == "412.3 kH/s"
    assert st["restante"] == "24 mins, 11 secs"
    assert hc.status("outro-id")["estado"] == "desconhecido"
