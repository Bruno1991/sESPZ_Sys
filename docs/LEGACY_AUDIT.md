# Auditoria de Código Legado

> **HISTÓRICO (0.2.0).** Este documento é de 20/12/2026, da arquitetura anterior (motores + lógica no telefone). A
> partir da 0.4.0 o ESPZ é uma suíte de ferramentas nativas (ver [STANDARDS.md](STANDARDS.md) e [REFACTOR_PLAN.md](REFACTOR_PLAN.md)).
> Mantido só como registro.
Data: 2026-12-20 | Escopo: projeto inteiro (sobras da 0.1.x: display, encoder, SD, Lua) | Linha de base dos testes:
- `node --test testes/ir.test.js`: 9/9.
- Android: `testDebugUnitTest` 6/6 e `lintRelease` sem avisos.
- `pio run`: ok.

**Contexto:** linguagens C++ (firmware), JavaScript (web) e Kotlin (android). O commit 5f30895 já apagou o grosso da
0.1.x: `lib/lua`, `sd/`, display, encoder e `enviar_sd.py`. Busca por display, encoder, SD, cartão, Lua, `/apps`,
`/www`, U8g2 e QRCode: zero ocorrências em código ativo; só as frases "sem display" na documentação.

## Lote 1 (Risco Baixo)
- [x] `.gitignore:4`: `*.exe` (lua32.exe e ed.exe dos testes da 0.1.x). Ação: remover. Evidência: nenhum `.exe` é
  gerado pelo projeto atual.

## Lote 2 (Risco Baixo/Médio)
- [x] `web/style.css`: classes herdadas do Craft Panel sem uso na página nova. Ação: remover.
  - `.apply` e `.fields`
  - `.lamp` com `.running`, `.starting`, `.stopping`, `.crashed` e `.orphan`
  - `.drop` e `.over`
  - `.probs`
  - `dialog.box .rules`
  - `.net > .wide` e a sua media query
  - `.balloon .progress-bar`

  Evidência: busca por `className`/`class=` em `app.js`, `pet.js` e `index.html`, nenhuma classe montada por string.
- [x] `web/icons.svg`: símbolos `server`, `box`, `users`, `home`, `chart` e `programa`, sem uso. Ação: remover.
  Evidência: nenhum `icon('…')` nem `#…` com esses nomes. O svg entra no firmware: menos bytes.
- [x] `firmware/src/sistema.h`: `pinosLivres()` é público, mas só `pinos.cpp` usa. Ação: tornar `static` e tirar do
  cabeçalho. Evidência: 3 ocorrências, todas em `pinos.cpp` e `sistema.h`.
- [x] `firmware/.pio/libdeps`: U8g2 e QRCode baixados para a 0.1.x. Ação: remover (cache local, fora do git;
  o `pio run` baixa só o que o `platformio.ini` pede).

## Lote 3 (Risco Médio)
Nada a consolidar. Uma duplicação foi classificada como `manter`:
- `firmware/src/ir.cpp`: a leitura de itens do RMT em `lerCaptura` e no `autotesteIr` difere de propósito. O receptor
  inverte o nível (marca = baixo); o fio do autoteste não inverte (marca = alto). Juntar as duas exigiria um
  parâmetro só para o teste.

## Lote 4 (Revisão manual)
- [ ] `firmware/src/rede.cpp:47,215`: migração única da rede da NVS `controle`, deixada pelo ESPINO. Ação: **manter**.
  Ela é documentada no CLAUDE.md, e foi ela que devolveu o Wi-Fi ao aparelho em 20/12. Pode sair quando nenhum
  aparelho tiver mais a NVS antiga.
- [ ] `firmware/src/ble.cpp`: `Serial.printf` de conectou, desconectou e MTU. Ação: **manter**. É diagnóstico
  intencional da serial (o adaptador BLE do PC falha sem deixar rastro); não vai para os apps.
- [ ] `firmware/src/sessao.cpp:iniciarSessoes`: remove o PIN sorteado da 0.1.x (`pinDono`). Ação: **manter**. É
  a migração de quem atualiza da 0.1.x.

---

# Auditoria 2026-12-22 — separação Captura/Crack/Gerador de wordlist

Escopo: a mudança que separou o ESPZcrack em 3 ferramentas (Captura de handshake, Crack, Gerador de wordlist),
adicionou a geração de wordlist no servidor, a barra de sinal na varredura e **removeu a página `/crack`**.
Linha de base: Android `testDebugUnitTest` verde; `web/`/`servidor/` sem suíte automatizada (maior cautela).

**Resultado: nada a remover — a refatoração não deixou código morto.**
- Órfãos: nenhum. Toda função nova/alterada de `web/app.js` e do servidor tem uso (`grep -c "\bfn\b"` ≥ 2).
- Página `/crack` (`_pagina_crack`) e rota GET `/crack` removidas por inteiro; 0 referências sobraram. `import html`
  segue vivo (página `/logs`). O corpo antigo de `abrirNoCrack(e)` foi apagado, não deixado para trás.
- 0 `TODO/FIXME/XXX`, 0 `console.log`/`debug` em `web/`, nenhum `print` de debug novo no servidor.
- Duplicação estimativa/tokens JS×Python: `manter` (preview no cliente × validação no servidor), com comentário de
  referência cruzada nos dois lados; teto do preview = `WL_TETO_LINHAS` (JS), com nota para casar com `WL_CAP_LINHAS`.
- Sem novas dependências; `itertools` (novo import) em uso.

Nada a executar. Uma varredura legada do repositório inteiro (fora do escopo desta feature) pode ser feita noutro
momento, se desejado.
