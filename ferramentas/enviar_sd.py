"""Copia sd/ (páginas em /www e programas em /apps) para o cartão do ESPZ, pela serial ou pela rede.

  python ferramentas/enviar_sd.py --porta COM3
  python ferramentas/enviar_sd.py --porta COM3 apps/cobrinha     (só uma pasta ou arquivo de sd/)
  python ferramentas/enviar_sd.py --ip 192.168.0.50              (PIN na variável ESPZ_PIN)
"""
import argparse, base64, os, sys, time, urllib.parse, urllib.request
from pathlib import Path

SD = Path(__file__).resolve().parent.parent / "sd"


def pela_serial(porta, arquivos):
    import serial
    s = serial.Serial()
    s.port, s.baudrate, s.timeout = porta, 115200, 5
    s.dtr = s.rts = False  # não reinicia o ESP32
    s.open()
    s.reset_input_buffer()

    def pedir(linha, aceitos):
        s.write(linha.encode() + b"\n")
        fim = time.time() + 10
        while time.time() < fim:
            r = s.readline().decode("utf-8", "replace").strip()
            if r == "erro":
                sys.exit("o ESP32 recusou a gravação (cartão, caminho ou nome inválido)")
            if r.split(" ")[0] in aceitos:
                return r
        sys.exit("sem resposta do ESP32")

    for destino, dados in arquivos:
        pedir(f"gravar {destino} {len(dados)}", ["ok"])
        for i in range(0, len(dados), 480):
            r = pedir(base64.b64encode(dados[i:i + 480]).decode(), ["ok", "gravado"])
        print(destino, len(dados), "bytes:", r)
    s.write(b"apps\n")  # o display relê a lista de programas


def pela_rede(ip, arquivos):
    for destino, dados in arquivos:
        url = f"http://{ip}/api/arquivo?caminho=" + urllib.parse.quote(destino)
        req = urllib.request.Request(url, dados, {"X-Pin": os.environ["ESPZ_PIN"],
                                                  "Content-Type": "application/octet-stream"})
        urllib.request.urlopen(req, timeout=30).read()
        print(destino, len(dados), "bytes: ok")


p = argparse.ArgumentParser()
g = p.add_mutually_exclusive_group(required=True)
g.add_argument("--porta")
g.add_argument("--ip")
p.add_argument("parte", nargs="?", default="", help="pasta ou arquivo dentro de sd/ (padrão: tudo)")
a = p.parse_args()
raiz = SD / a.parte
fontes = [raiz] if raiz.is_file() else sorted(f for f in raiz.rglob("*") if f.is_file())
lista = [("/" + f.relative_to(SD).as_posix(), f.read_bytes()) for f in fontes]
if not lista:
    sys.exit(f"nada em {raiz}")
pela_serial(a.porta, lista) if a.porta else pela_rede(a.ip, lista)
