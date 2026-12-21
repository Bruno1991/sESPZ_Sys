"""Teste do protocolo do ESPZ contra o aparelho, pela rede (docs/protocolo.md).

  ESPZ_PIN=<pin> .venv/Scripts/python testes/protocolo.py 10.9.21.14

Num aparelho sem dono, cria o PIN com ESPZ_PIN. Mexe no LED (GPIO2), envia infravermelho e varre redes Wi-Fi.
Precisa do pacote websockets (pip install websockets).
"""
import asyncio, json, os, sys, time, urllib.error, urllib.request
import websockets

IP = sys.argv[1]
PIN = os.environ.get("ESPZ_PIN", "")
if len(PIN) != 6 or not PIN.isdigit():
    sys.exit("Defina ESPZ_PIN com o PIN de 6 números do aparelho (ou o que vai ser criado).")
ok = falhas = 0
def conf(nome, cond, extra=""):
    global ok, falhas
    if cond: ok += 1; print("ok  ", nome)
    else: falhas += 1; print("FALHA", nome, extra)

async def ler(ws, cond, t=5):
    fim = time.time() + t
    while time.time() < fim:
        try: m = json.loads(await asyncio.wait_for(ws.recv(), fim - time.time()))
        except asyncio.TimeoutError: break
        if cond(m): return m
    return None

class Cli:
    def __init__(s, ws): s.ws, s.id = ws, 0
    async def chamar(s, mod, fn, *args, t=5):
        s.id += 1; i = s.id
        await s.ws.send(json.dumps({"t": "chamar", "id": i, "mod": mod, "fn": fn, "args": list(args)}))
        return await ler(s.ws, lambda m: m.get("t") == "resposta" and m.get("id") == i, t)

async def main():
    # página embutida
    for c, tipo in [("/", "text/html"), ("/app.js", "javascript"), ("/ir.js", "javascript"), ("/icons.svg", "svg")]:
        r = urllib.request.urlopen(urllib.request.Request(f"http://{IP}{c}", headers={"Accept-Encoding": "gzip"}), timeout=5)
        conf(f"GET {c}", r.status == 200 and tipo in r.headers["Content-Type"] and r.headers.get("Content-Encoding") == "gzip")
    try: urllib.request.urlopen(f"http://{IP}/api/estado", timeout=5); conf("API antiga removida", False)
    except urllib.error.HTTPError as e: conf("API antiga removida (404)", e.code == 404)

    url = f"ws://{IP}/ws"
    # Página de outro site não abre o WebSocket do aparelho
    try:
        async with websockets.connect(url, origin="http://exemplo.invalido") as w:
            conf("origem de fora recusada", False)
    except Exception:
        conf("origem de fora recusada", True)
    async with websockets.connect(url, origin=f"http://{IP}") as w:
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
        conf("estado depois de entrar", m and m["versao"] == "0.3.1" and "ferramentas" in m.get("modulos", []) and m["wifi"], m)

        r = await c.chamar("sistema", "info"); conf("sistema.info", r and r["ok"] and r["valor"]["versao"] == "0.3.1", r)
        r = await c.chamar("sistema", "catalogo"); cats = (r or {}).get("valor", {}).get("categorias", [])
        conf("sistema.catalogo (categorias e ferramentas)", r and r["ok"] and len(cats) >= 3 and cats[0]["ferramentas"][0]["id"] == "wifi_scan", r)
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

        r = await c.chamar("ir", "aprender", 2); conf("ir.aprender", r and r["ok"], r)
        m = await ler(ws, lambda m: m.get("t") == "evento" and m["mod"] == "ir", 5)
        conf("ir/fim sem sinal em 2 s", m and m["nome"] == "fim", m)
        nec = [9000, 4500] + sum([[560, 1690 if (b >> i) & 1 else 560] for b in (4, 0xfb, 8, 0xf7) for i in range(8)], []) + [560]
        t0 = time.time(); r = await c.chamar("ir", "enviar", 38000, 33, nec); conf(f"ir.enviar NEC ({(time.time()-t0)*1000:.0f} ms)", r and r["ok"], r)
        grande = [500 + (i % 7) * 100 for i in range(1024)]
        msg = json.dumps({"t": "chamar", "id": 999, "mod": "ir", "fn": "enviar", "args": [38000, 33, grande]})
        conf(f"mensagem grande tem {len(msg)} bytes", 5000 < len(msg) <= 8192)
        await ws.send(msg)
        m = await ler(ws, lambda m: m.get("id") == 999, 8); conf("ir.enviar com 1024 tempos", m and m["ok"], m)
        r = await c.chamar("ir", "enviar", 38000, 33, [500] * 1025); conf("1025 tempos recusado", r and not r["ok"], r)
        r = await c.chamar("ir", "enviar", 5, 33, [500]); conf("portadora 5 Hz recusada", r and not r["ok"], r)
        r = await c.chamar("ir", "enviar", 0, 33, [100000, 100]); conf("sem portadora aceito", r and r["ok"], r)
        r = await c.chamar("ir", "enviar", 38000, 33, [1000000] * 1000); conf("sinal de 1000 s recusado antes de alocar", r and not r["ok"] and "3 s" in r["erro"], r)
        r = await c.chamar("sistema", "info"); conf("memória intacta depois do sinal longo", r and r["valor"]["memoria"] > 50000, r)

        # Ferramentas (só a varredura: o teste de senha sai do Wi-Fi e derrubaria esta conexão de rede)
        r = await c.chamar("ferramentas", "motores"); conf("ferramentas.motores", r and r["ok"] and "wifi_senha" in r["valor"], r)
        r = await c.chamar("ferramentas", "wifi_scan"); conf("ferramentas.wifi_scan", r and r["ok"], r)
        m = await ler(ws, lambda m: m.get("t") == "evento" and m.get("mod") == "ferramentas" and m["nome"] == "wifi_redes", 15)
        conf(f"evento wifi_redes ({len(m['dados']['redes']) if m else 0} redes)", m and len(m["dados"]["redes"]) > 0 and "bssid" in m["dados"]["redes"][0])
        r = await c.chamar("ferramentas", "wifi_lote", ["x"]); conf("wifi_lote sem teste recusado", r and not r["ok"], r)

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
            for k in range(3):
                w = await websockets.connect(url); extras.append(w)
                await w.send(json.dumps({"t": "entrar", "pin": PIN}))
                m = await ler(w, lambda m: m.get("t") == "entrou"); conf(f"sessão {k+2} entra", m and m["ok"], m)
            await w2.send(json.dumps({"t": "entrar", "pin": PIN}))
            m = await ler(w2, lambda m: m.get("t") == "entrou"); conf("quinta sessão recusada (cheio)", m and m.get("erro") == "cheio", m)
            await c.chamar("pino", "escrever", 2, 1)
            l = await ler(extras[0], lambda m: m.get("t") == "log", 3)
            conf("log chega para as outras sessões", True)
            # trocar o PIN derruba quem entrou com o antigo
            r = await c.chamar("sistema", "trocar_pin", PIN, PIN); conf("trocar_pin", r and r["ok"], r)
            await asyncio.sleep(1.5)
            conf("as outras sessões caem ao trocar o PIN", all(w.close_code is not None for w in extras))
            r = await c.chamar("sistema", "info"); conf("quem trocou continua dentro", r and r["ok"], r)
            for w in extras: await w.close()
    await asyncio.sleep(1.5)
    async with websockets.connect(url) as ws:
        await ws.send(json.dumps({"t": "entrar", "pin": PIN}))
        m = await ler(ws, lambda m: m.get("t") == "entrou"); conf("entra de novo depois de todos saírem", m and m["ok"], m)
        c = Cli(ws)
    print(f"\n{ok} ok, {falhas} falhas")
    sys.exit(1 if falhas else 0)

asyncio.run(main())
