import gzip
import importlib
import re
import subprocess
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
FERRAMENTAS = RAIZ / "ferramentas"


def _carregar_embutir_web():
    if str(FERRAMENTAS) not in sys.path:
        sys.path.insert(0, str(FERRAMENTAS))
    import embutir_web
    return importlib.reload(embutir_web)


def _criar_arvore(tmp_path: Path, arquivos: dict[str, bytes]) -> Path:
    web = tmp_path / "web"
    web.mkdir()
    (tmp_path / "firmware" / "src").mkdir(parents=True)
    for nome, conteudo in arquivos.items():
        destino = web / nome
        destino.parent.mkdir(parents=True, exist_ok=True)
        destino.write_bytes(conteudo)
    return tmp_path


def test_importar_nao_executa_embutir():
    proc = subprocess.run(
        [sys.executable, "-c", "import sys; sys.path.insert(0, 'ferramentas'); import embutir_web"],
        cwd=str(RAIZ),
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert proc.returncode == 0, proc.stderr
    assert proc.stdout.strip() == ""


def test_embutir_gera_header_gzip_e_mapeia_rotas(tmp_path):
    embutir_web = _carregar_embutir_web()
    originais = {
        "index.html": b"<!doctype html><html><body>ESPZ</body></html>",
        "app.js": b"console.log('espz');",
        "style.css": b"body { color: #000; }",
        "icons.svg": b"<svg><symbol id='wifi'/></svg>",
        "ignorado.txt": b"nao deve ser embutido",
    }
    raiz = _criar_arvore(tmp_path, originais)

    embutir_web.embutir(raiz)

    header = (raiz / "firmware" / "src" / "web_embutida.h").read_text(encoding="utf-8")
    assert "#pragma once" in header
    assert "struct ArquivoWeb" in header
    assert "static const ArquivoWeb ARQUIVOS_WEB[]" in header

    arrays = {}
    for idx, corpo in re.findall(r"static const uint8_t WEB_(\d+)\[\] PROGMEM = \{([^}]*)\};", header):
        raw = bytes(int(x) for x in corpo.split(",") if x.strip())
        arrays[f"WEB_{idx}"] = gzip.decompress(raw)

    entradas = re.findall(
        r'\{"([^"]+)",\s*"([^"]+)",\s*(WEB_\d+),\s*(\d+)\}',
        header,
    )
    rotas = {rota: (mime, sym, int(tam)) for rota, mime, sym, tam in entradas}

    assert "/" in rotas
    assert "/index.html" not in rotas
    assert "/app.js" in rotas
    assert "/style.css" in rotas
    assert "/icons.svg" in rotas
    assert "/ignorado.txt" not in rotas
    assert len(rotas) == 4

    esperado = {
        "/": ("text/html; charset=utf-8", originais["index.html"]),
        "/app.js": ("text/javascript; charset=utf-8", originais["app.js"]),
        "/style.css": ("text/css; charset=utf-8", originais["style.css"]),
        "/icons.svg": ("image/svg+xml", originais["icons.svg"]),
    }
    for rota, (mime_esp, conteudo_esp) in esperado.items():
        mime, sym, tam = rotas[rota]
        assert mime == mime_esp
        assert arrays[sym] == conteudo_esp
        assert tam > 0


def test_embutir_ignora_subdiretorios_com_extensao_valida(tmp_path):
    embutir_web = _carregar_embutir_web()
    raiz = _criar_arvore(
        tmp_path,
        {
            "index.html": b"<html>ok</html>",
            "app.js": b"var a=1;",
        },
    )
    # Diretórios cujo nome termina com extensão suportada devem ser ignorados (p.is_file())
    (raiz / "web" / "falso.css").mkdir()
    (raiz / "web" / "subpasta.html").mkdir()
    (raiz / "web" / "subpasta.html" / "interno.js").write_text("var x=1;", encoding="utf-8")

    embutir_web.embutir(raiz)

    header = (raiz / "firmware" / "src" / "web_embutida.h").read_text(encoding="utf-8")
    assert '"/falso.css"' not in header
    assert '"/subpasta.html"' not in header
    assert '"/interno.js"' not in header
    assert '"/"' in header
    assert '"/app.js"' in header


def test_embutir_idempotente_quando_conteudo_igual(tmp_path):
    embutir_web = _carregar_embutir_web()
    raiz = _criar_arvore(tmp_path, {"index.html": b"<html>1</html>"})
    saida = raiz / "firmware" / "src" / "web_embutida.h"

    embutir_web.embutir(raiz)
    primeiro = saida.read_text(encoding="utf-8")
    embutir_web.embutir(raiz)
    segundo = saida.read_text(encoding="utf-8")

    assert primeiro == segundo
