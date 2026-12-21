"""Teste do protocolo do ESPZ contra o aparelho, pela rede (docs/protocolo.md).

  ESPZ_PIN=<pin> .venv/Scripts/python testes/protocolo.py 10.9.21.14

Num aparelho sem dono, cria o PIN com ESPZ_PIN. Mexe no LED (GPIO2) e varre redes Wi-Fi (ESPZcrack).
Precisa do pacote websockets (pip install websockets).
"""
import asyncio
import json
import os
import sys
import time
import urllib.error
import urllib.request

import websockets

IP = sys.argv[1]
PIN = os.environ.get("ESPZ_PIN", "")
if len(PIN) != 6 or not PIN.isdigit():
    sys.exit("Defina ESPZ_PIN com o PIN de 6 números do aparelho (ou o que vai ser criado).")
ok = falhas = 0


def conf(nome, cond, extra=""):
    global ok, falhas
    if cond:
        ok += 1
        print("ok  ", nome)
    else:
        falhas += 1
        print("FALHA", nome, extra)


async def ler(ws, cond, t=5):
    fim = time.time() + t
    while time.time() < fim:
        try:
            m = json.loads(await asyncio.wait_for(ws.recv(), max(0.01, fim - time.time())))
        except asyncio.TimeoutError:
            break
        if cond(m):
            return m
    return None


class Cli:
    def __init__(self, ws):
        self.ws, self.id = ws, 0

    async def chamar(self, mod, fn, *args, t=5):
        self.id += 1
        i = self.id
        await self.ws.send(json.dumps({"t": "chamar", "id": i, "mod": mod, "fn": fn, "args": list(args)}))
        return await ler(self.ws, lambda m: m.get("t") == "resposta" and m.get("id") == i, t)


async def main():
    # página embutida
    for c, tipo in [("/", "text/html"), ("/app.js", "javascript"), ("/ferramentas.js", "javascript"), ("/icons.svg", "svg")]:
        r = urllib.request.urlopen(urllib.request.Request(f"http://{IP}{c}", headers={"Accept-Encoding": "gzip"}), timeout=5)
        conf(f"GET {c}", r.status == 200 and tipo in r.headers["Content-Type"] and r.headers.get("Content-Encoding") == "gzip")
    try:
        urllib.request.urlopen(f"http://{IP}/api/estado", timeout=5)
        conf("API antiga removida", False)
    except urllib.error.HTTPError as e:
        conf("API antiga removida (404)", e.code == 404)

    url = f"ws://{IP}/ws"
    # Página de outro site não abre o WebSocket do aparelho
    try:
        async with websockets.connect(url, origin="http://exemplo.invalido"):
            conf("origem de fora recusada", False)
    except (OSError, websockets.WebSocketException, asyncio.TimeoutError):
        conf("origem de fora recusada", True)
    async with websockets.connect(url, origin=f"http://{IP}"):
        conf("origem do próprio aparelho aceita", True)
    # Enxurrada antes do PIN: o aparelho descarta e continua de pé
    async with websockets.connect(url) as w:
        for _ in range(12):
            await w.send(json.dumps({"t": "lixo", "dados": "x" * 8000}))
        await w.send(json.dumps({"t": "entrar", "pin": "12345"}))  # formato errado: não conta como tentativa
    async with websockets.connect(url, max_size=None) as ws:
        c = Cli(ws)
        r = await c.chamar("sistema", "info")
        conf("chamar antes de entrar é ignorado", r is None)
        await ws.send(json.dumps({"t": "entrar", "pin": ""}))
        m = await ler(ws, lambda m: m.get("t") == "entrou")
        conf("PIN vazio só pergunta", m and m.get("erro") in ("sem_pin", "pin"), m)
        if m and m.get("erro") == "sem_pin":
            await ws.send(json.dumps({"t": "criar_pin", "pin": "12a456"}))
            m = await ler(ws, lambda m: m.get("t") == "entrou")
            conf("PIN inválido recusado", m and not m["ok"], m)
            await ws.send(json.dumps({"t": "criar_pin", "pin": PIN}))
        else:
            await ws.send(json.dumps({"t": "entrar", "pin": PIN}))
        m = await ler(ws, lambda m: m.get("t") == "entrou")
        conf("entra (ou cria o PIN e entra)", m and m["ok"], m)
        m = await ler(ws, lambda m: m.get("t") == "estado")
        conf("estado depois de entrar", m and m["versao"] == "0.4.0" and "crack" in m.get("modulos", []) and m["wifi"], m)

        r = await c.chamar("sistema", "info"); conf("sistema.info", r and r["ok"] and r["valor"]["versao"] == "0.4.0", r)
        r = await c.chamar("sistema", "catalogo"); cats = (r or {}).get("valor", {}).get("categorias", [])
        conf("sistema.catalogo (categorias e ferramentas)", r and r["ok"] and len(cats) >= 2 and cats[0]["ferramentas"][0]["id"] == "espzcrack", r)
        r = await c.chamar("pino", "livres"); conf("pino.livres", r and r["valor"]["saida"] == [2, 4, 13, 14, 17, 32, 33], r)
        r = await c.chamar("pino", "escrever", 2, 1); conf("pino.escrever 2 1 (LED)", r and r["ok"], r)
        await asyncio.sleep(0.4)
        r = await c.chamar("pino", "escrever", 2, 0); conf("pino.escrever 2 0", r and r["ok"], r)
        for p in (6, 7, 0, 1, 25, 35, 34, 39, 40, -1):
            r = await c.chamar("pino", "escrever", p, 1); conf(f"pino.escrever {p} recusado", r and not r["ok"], r)
        r = await c.chamar("pino", "ler", 39); conf("pino.ler 39 (só entrada)", r and r["ok"] and r["valor"] in (0, 1), r)
        r = await c.chamar("pino", "analogico", 36); conf("pino.analogico 36", r and r["ok"] and isinstance(r["valor"], int), r)
        r = await c.chamar("pino", "analogico", 4); conf("pino.analogico 4 (ADC2) recusado", r and not r["ok"], r)
        r = await c.chamar("pino", "modo", 36, "pullup"); conf("pullup no 36 recusado", r and not r["ok"], r)
        r = await c.chamar("pino", "pwm", 2, 1000, 30); conf("pino.pwm 2", r and r["ok"], r)
        r = await c.chamar("pino", "escrever", 2, 0); conf("escrever depois do pwm", r and r["ok"], r)
        # canais LEDC em par dividem o timer: cada pino ganha um timer só dele, então no máximo 4 com PWM
        for p in (4, 13, 14, 17):
            r = await c.chamar("pino", "pwm", p, 1000 + p, 10); conf(f"pino.pwm {p}", r and r["ok"], r)
        r = await c.chamar("pino", "pwm", 32, 500, 10); conf("quinto PWM recusado", r and not r["ok"], r)
        for p in (4, 13, 14, 17):
            await c.chamar("pino", "modo", p, "entrada")
        r = await c.chamar("pino", "pwm", 32, 500, 10); conf("PWM volta a ter vaga depois de soltar", r and r["ok"], r)
        await c.chamar("pino", "modo", 32, "entrada")
        r = await c.chamar("xyz", "a"); conf("módulo inexistente", r and not r["ok"] and "xyz" in r["erro"], r)
        r = await c.chamar("pino", "voar", 2); conf("função inexistente", r and not r["ok"], r)

        # ESPZcrack: varredura (a captura sai do Wi-Fi e derrubaria esta conexão de rede, por isso não testamos aqui)
        r = await c.chamar("crack", "parar"); conf("crack.parar sem captura recusado", r and not r["ok"], r)
        r = await c.chamar("crack", "capturar", "", "", 0); conf("crack.capturar rede inválida recusado", r and not r["ok"], r)
        r = await c.chamar("crack", "scan"); conf("crack.scan", r and r["ok"], r)
        m = await ler(ws, lambda m: m.get("t") == "evento" and m.get("mod") == "crack" and m["nome"] == "redes", 15)
        conf(f"evento crack/redes ({len(m['dados']['redes']) if m else 0} redes)", m and len(m["dados"]["redes"]) > 0 and "bssid" in m["dados"]["redes"][0])

        r = await c.chamar("sistema", "trocar_pin", "000000" if PIN != "000000" else "111111", "123456"); conf("trocar_pin com PIN errado", r and not r["ok"], r)
        r = await c.chamar("sistema", "redes"); conf("sistema.redes", r and r["ok"], r)
        m = await ler(ws, lambda m: m.get("t") == "evento" and m["nome"] == "redes", 15)
        conf(f"evento redes ({len(m['dados']['redes']) if m else 0} redes)", m and len(m["dados"]["redes"]) > 0)
        await asyncio.sleep(3)
        r = await c.chamar("sistema", "info"); conf("Wi-Fi continua depois da busca", r and r["valor"]["wifi"], r)

        # segunda conexão: PIN errado, depois certo; quatro sessões; a quinta é recusada
        async with websockets.connect(url) as w2:
            await w2.send(json.dumps({"t": "entrar", "pin": "999999" if PIN != "999999" else "888888"}))
            m = await ler(w2, lambda m: m.get("t") == "entrou"); conf("PIN errado recusado", m and m.get("erro") == "pin", m)
            await w2.send(json.dumps({"t": "criar_pin", "pin": "123456"}))
            m = await ler(w2, lambda m: m.get("t") == "entrou"); conf("criar_pin com dono recusado", m and not m["ok"], m)
            extras = []
            try:
                for k in range(3):
                    w = await websockets.connect(url)
                    extras.append(w)
                    await w.send(json.dumps({"t": "entrar", "pin": PIN}))
                    m = await ler(w, lambda m: m.get("t") == "entrou")
                    conf(f"sessão {k+2} entra", m and m["ok"], m)
                await w2.send(json.dumps({"t": "entrar", "pin": PIN}))
                m = await ler(w2, lambda m: m.get("t") == "entrou")
                conf("quinta sessão recusada (cheio)", m and m.get("erro") == "cheio", m)
                # drena histórico/logs iniciais de extras[0] antes de acionar novo evento registrar()
                while await ler(extras[0], lambda m: True, 0.3) is not None:
                    pass
                await extras[-1].close()
                l = await ler(extras[0], lambda m: m.get("t") == "log", 3)
                conf("log chega para as outras sessões", l is not None, l)
                w_re = await websockets.connect(url)
                extras[-1] = w_re
                await w_re.send(json.dumps({"t": "entrar", "pin": PIN}))
                await ler(w_re, lambda m: m.get("t") == "entrou")
                # trocar o PIN derruba quem entrou com o antigo
                r = await c.chamar("sistema", "trocar_pin", PIN, PIN)
                conf("trocar_pin", r and r["ok"], r)
                await asyncio.sleep(1.5)
                conf("as outras sessões caem ao trocar o PIN", all(w.close_code is not None for w in extras))
                r = await c.chamar("sistema", "info")
                conf("quem trocou continua dentro", r and r["ok"], r)
            finally:
                for w in extras:
                    await w.close()
    await asyncio.sleep(1.5)
    async with websockets.connect(url) as ws:
        await ws.send(json.dumps({"t": "entrar", "pin": PIN}))
        m = await ler(ws, lambda m: m.get("t") == "entrou")
        conf("entra de novo depois de todos saírem", m and m["ok"], m)
    print(f"\n{ok} ok, {falhas} falhas")
    sys.exit(1 if falhas else 0)


if __name__ == "__main__":
    asyncio.run(main())
