"""Embute a página (web/) no firmware: cada arquivo em gzip, num vetor em firmware/src/web_embutida.h.

Roda sozinho antes de cada compilação (extra_scripts do platformio.ini) ou à mão:
  python ferramentas/embutir_web.py
"""
import gzip
from pathlib import Path

TIPOS = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml"}


def embutir(raiz: Path) -> None:
    web, saida = raiz / "web", raiz / "firmware" / "src" / "web_embutida.h"
    linhas = ["#pragma once", "// Gerado por ferramentas/embutir_web.py a partir de web/. Não edite.", "#include <Arduino.h>", "",
              "struct ArquivoWeb {", "  const char *caminho, *tipo;", "  const uint8_t *dados;", "  size_t tamanho;", "};", ""]
    tabela, total = [], 0
    for i, f in enumerate(sorted(p for p in web.iterdir() if p.is_file() and p.suffix in TIPOS)):
        dados = gzip.compress(f.read_bytes(), compresslevel=9, mtime=0)
        total += len(dados)
        corpo = ",".join(str(b) for b in dados)
        linhas.append(f"static const uint8_t WEB_{i}[] PROGMEM = {{{corpo}}};")
        caminho = "/" if f.name == "index.html" else "/" + f.name
        tabela.append(f'  {{"{caminho}", "{TIPOS[f.suffix]}", WEB_{i}, {len(dados)}}},')
    linhas += ["", "static const ArquivoWeb ARQUIVOS_WEB[] = {", *tabela, "};", ""]
    texto = "\n".join(linhas)
    if not saida.exists() or saida.read_text(encoding="utf-8") != texto:
        saida.write_text(texto, encoding="utf-8")
    print(f"página embutida: {len(tabela)} arquivos, {total} bytes em gzip")


try:
    Import("env")  # noqa: F821 (PlatformIO)
except NameError:
    if __name__ == "__main__":
        embutir(Path(__file__).resolve().parent.parent)
else:
    embutir(Path(env["PROJECT_DIR"]).parent)  # noqa: F821
