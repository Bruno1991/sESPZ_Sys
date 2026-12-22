# Plano de Refatoração — Suíte de Ferramentas Nativas
Data: 2026-12-21 | Padrão: [STANDARDS.md](STANDARDS.md)

---

# Refatoração de consistência do firmware (21/12/2026)
Escopo: `firmware/` (C++/PlatformIO). Linha de base: `pio run -d firmware` SUCCESS (Flash 37,7%, RAM 19,1%),
`git status` limpo. **Firmware sem testes unitários** — validação por `pio run` + bancada (Regra 9: lotes acima do 2 =
risco elevado). Diagnóstico: o firmware segue bem o STANDARDS.md; achados são poucos e pequenos.

## Lote A — Alinhar STANDARDS.md ao código (só doc, não toca código) [Baixo] — FEITO (commit da 22/12)
- [x] §"A suíte no firmware": hoje descreve uma **tabela única `FerramentaDef`** + "views declaradas" + "a suíte roteia
  pela id" que **não existem**. A realidade: `suite.cpp` só monta o catálogo (`catalogoFerramentas`); o despacho é
  explícito em `sessao.cpp` (`chamarSistema/chamarPino/chamarCrack`) e o ciclo em `main.cpp` (`loop()`). Reescrever a
  seção para descrever o padrão real, deixando a tabela única como **alvo futuro** (ver Lote D), não como fato. [F2]
- [x] §Nomenclatura: trocar "cada ferramenta responde por `chamar(...)`" por `chamar<Modulo>(...)` (são funções globais,
  por isso o sufixo). [F3]

## Lote B — Formatação mecânica [Baixo] — FEITO (nada a fazer)
- [x] **Nada a fazer.** Sem formatador (decisão registrada); o código já é 2 espaços / LF / ≤120 col consistente.

## Lote C — Nomes internos [Baixo, mas sem testes → validar na bancada] — FEITO (commit da 22/12)
- [x] Renomear `bleCuidar` → `cuidarBle` em `sistema.h`, `ble.cpp` e a chamada no `loop()` de `main.cpp`. Padroniza
  com `cuidarSessoes/Rede/Crack/Boot/Serial`. Símbolo interno (não aparece no `protocolo.md`). [F1]
- **Porta:** `pio run` **byte a byte igual à base** (Flash 1.199.969, RAM 64560) → comportamento idêntico; bancada A23/BLE recomendada antes de Release.

## Lote D — Padrões: números mágicos → constantes nomeadas [Médio, sem testes] — FEITO (commit da 22/12)
- [x] Histórico: `40` (nº de linhas) e `120` (largura) viram `HISTORICO_N`/`HISTORICO_COL` (`static const int` em `main.cpp`).
- [x] `sessao.cpp`: `7500` (limite do pedaço de histórico → `HISTORICO_PEDACO`, atrelado a `MAX_MENSAGEM`) e o `+3` de
  `sessoes[MAX_CONEXOES + 3]` → `SESSOES_RESERVADAS` (BLE + serial + folga), com comentário.
- **Risco:** Médio só porque não há teste automatizado; `pio run` byte a byte igual à base confirma comportamento idêntico.

## Lote D-arq (revisão manual) — tabela de registro da suíte [Alto, sem testes] — FEITO e aprovado (22/12)
- [x] Implementada `FerramentaDef` (mod, identidade do catálogo + ponteiros `chamar`/`cuidar`) numa tabela única
  `FERRAMENTAS` em `suite.cpp`. As **3 listas de módulos repetidas** [F4] agora saem dela: `catalogoFerramentas`
  (catálogo, agrupado por categoria), `chamarFerramenta` (despacho por `mod`, em `sessao.cpp`), `cuidarFerramentas`
  (passo do `loop()`, em `main.cpp`) e `listarModulos` (os `modulos` do estado). O módulo `sistema` (embutido) segue à
  parte em `sessao.cpp`. **Validação:** `pio run` SUCCESS (Flash +92 bytes pela tabela, RAM igual); o catálogo foi
  provado **byte a byte idêntico** ao antigo por um teste de host com o próprio ArduinoJson; despacho e `modulos`
  equivalentes por inspeção (`modulos` só é testado por pertinência). Bancada A23/BLE recomendada antes de Release.

## Fora de escopo (registrar, não corrigir)
- Varredura renderizada em dois lugares (`rede.cpp` × `espzcrack.cpp`): formatos distintos e fronteiras isoladas
  (Regra 4) — duplicação intencional.
- `#define` × `constexpr`: padrão majoritário (`#define`) vence; não mexer.
- [A-05] BLE/ws sem cifra e [A-06] bloqueio de PIN global: achados de auditoria, não de padronização.

## Ordem e portões
A (doc) → C (nome) → D (constantes). B vazio. D-arq só com aprovação à parte. Cada lote: `git status` limpo antes,
um commit próprio, `pio run` comparado com a base; nunca `push` dentro do refactor.

---


## Status (21/12/2026)
- **Lotes 1, 2 e 3: FEITOS e validados no A23** (versão 0.4.0). Base, reorg do firmware em `src/ferramentas/`, e
  catálogo vindo do firmware (`sistema.catalogo`). O menu do app monta a partir do catálogo do ESP.
- **Lote 4 (decode de IR → firmware): NÃO FAZER.** Mataria os 9 testes de `testes/ir.test.js` sem ganho funcional.
  O decode fica em `web/ir.js` (decisão registrada no CLAUDE.md).
- **Lote 5 (renderizador genérico): adiado/reduzido.** IR e Pinos ficam como estão (já não têm lógica de hardware no
  telefone, só desenham e chamam). O renderizador genérico vale a pena para a família Wi-Fi/ESPZcrack, quando ela
  crescer — não para reescrever UIs que já funcionam.
- **Lote 6 (ESPZcrack): próximo, é feature de bancada.** Firmware novo (modo monitor + captura de PMKID) que só fica
  "pronto" testado no aparelho com rede alvo. Fazer com o Bruno na bancada.


Linha de base (21/12/2026, tudo verde):
- `node --test testes/ir.test.js`: 9/9
- `pio run -d firmware`: SUCCESS — Flash 37,9% (1,19/3,14 MB), RAM 19,9%
- Android: `testDebugUnitTest` ok, `lintRelease` sem avisos
- `git status`: limpo

**Decisão (21/12):** virar a arquitetura para **suíte de ferramentas nativas no ESP; app só display + armazenamento**
(opção "lógica no ESP, UI genérica no telefone"). Isto **não** é refatoração neutra: muda comportamento e o contrato
público (`docs/protocolo.md`). Por isso os lotes que tocam o contrato são **revisão manual, aprovados item a item**, e
cada um entra com atualização do `protocolo.md`, do firmware, do `web/` e do teste. Primeira ferramenta nova da suíte:
**ESPZcrack**.

> Os planos antigos (0.2.0) estavam vencidos (citavam o `pet`, já removido). Este arquivo os substitui.

## Lote 1 — Base (baixo risco, sem tocar contrato)
- [ ] Refazer `STANDARDS.md` para a arquitetura-alvo. **(feito nesta passada; confirmar na aprovação)**
- [ ] Atualizar `CLAUDE.md` do projeto: trocar o princípio "nada fixo no firmware" pelo novo (lógica nativa; app
  display+armazenamento; suíte em `firmware/src/ferramentas/`).
- [ ] Arquivar os docs vencidos (`LEGACY_AUDIT.md`, `AUDIT_REPORT.md` da 0.2.0) com nota de data; manter como histórico.
- [ ] `.editorconfig` e `.gitattributes`: já corretos, nada a mudar.

## Lote 2 — Reorganização de arquivos do firmware (comportamento idêntico, contrato intacto)
Mover os módulos para a forma de suíte **sem mudar o contrato** (os nomes de `mod` em `protocolo.md` seguem iguais
nesta etapa). Só reorganiza arquivos e cria o registro interno.
- [ ] Criar `firmware/src/ferramentas/` e mover com `git mv`: `ir.cpp`→`ferramentas/ir.cpp`,
  `pinos.cpp`→`ferramentas/pinos.cpp`, `ferramentas.cpp`→`ferramentas/wifi.cpp`.
- [ ] Criar `suite.cpp`: tabela de registro (`FerramentaDef`) e despacho interno; `sessao.cpp` passa a chamar a suíte.
- [ ] `platformio.ini`/includes conferidos; `pio run` igual à linha de base.
- **Risco:** Médio (mexe no build do firmware). **Contrato:** não.

## Lote 3 — Catálogo vindo do firmware (contrato: adição — revisão manual)
- [ ] Novo `chamar ferramentas.catalogo` → categorias + ferramentas (`id, titulo, icone, descricao`). Adição
  compatível (o `motores` atual continua até o app migrar).
- [ ] `web/ferramentas.js`: remover a constante `CATEGORIAS` fixa; ler o catálogo do aparelho.
- [ ] Atualizar `protocolo.md` e `testes/protocolo.py`.
- **Risco:** Médio. **Contrato:** sim (adição).

## Lote 4 — Decodificação de IR para o firmware (contrato: mudança — revisão manual)
- [ ] Mover NEC/Flipper de `web/ir.js` para `ferramentas/ir.cpp`; o firmware passa a devolver o sinal **decodificado**
  (hoje devolve bruto e o JS decodifica).
- [ ] `ir.js` fica fino (ou só o parser de arquivo `.ir`, que é armazenamento no telefone).
- [ ] Mover os casos de `testes/ir.test.js` para um teste de firmware/novo contrato equivalente.
- **Risco:** Alto (mexe no contrato de IR e nos testes que são a nossa rede de segurança do IR). **Contrato:** sim.

## Lote 5 — Renderizador genérico no telefone (contrato: views declaradas — revisão manual)
- [ ] `web/`: trocar as funções `draw<Ferramenta>` específicas por componentes genéricos (lista, formulário,
  progresso, resultado) guiados pelo catálogo e pelos eventos. Sem lógica de ferramenta no JS.
- [ ] `app.js`: abas e moldura permanecem; o painel vira o renderizador genérico.
- **Risco:** Alto (reescreve a camada de UI). **Contrato:** sim (formato das views).

## Lote 6 — Nova ferramenta: ESPZcrack (desenvolvimento novo, não é refatoração)
Construída já na estrutura nova. Fora do escopo de "refatorar", entra como feature após a base pronta.
- [ ] **ESPZmon** (modo monitor) + **ESPZdump** (captura de PMKID/handshake, valida o handshake antes de exportar) —
  nativos no ESP; exportam o `.pcap`/hash para o telefone (armazenamento).
- [ ] **ESPZcrack** (etapa de quebra) — roda no telefone/PC, orquestrada pelo app; mostra `KEY FOUND`.
- [ ] **ESPZplay** (deauth) — avaliar depois: precisa de `libnet80211` modificada; decisão à parte.
- [ ] Atualizar `protocolo.md`, `hardware.md`, testes e README.
- **Risco:** Alto. **Contrato:** sim. **Licença:** escrever do zero (MIT), sem copiar código GPLv3 do Marauder.

## Fora de escopo (registrar, não corrigir aqui)
- Achados abertos da auditoria 0.2.0 ainda válidos: [A-05] sem cifra no BLE/ws (documentado), [A-06] bloqueio de PIN
  global. Reavaliar quando a suíte estabilizar.
- `web/app.js` grande (~650 linhas) mistura conexão e abas: a proposta de separar `conexao.js` cabe no Lote 5.

## Ordem e portões
1 → 2 → 3 → 4 → 5 → 6. Cada lote: `git status` limpo antes, um commit próprio, testes/build comparados com a base,
e **aprovação sua** antes dos lotes 3 em diante (tocam contrato). `/clear-legacy` roda junto do lote que remove o
código antigo; `/code-review` e `/simplify` a cada lote; `/debug` se algum teste quebrar.
