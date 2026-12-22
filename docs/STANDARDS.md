# Padrões do ESPZ

Convenções que o projeto segue. Decidido em 20/12/2026 e **revisado em 21/12/2026** para a arquitetura de
**suíte de ferramentas nativas** (ver "Arquitetura-alvo"). Mudou algo aqui? Atualize também o `CLAUDE.md`.

## Arquitetura-alvo (decisão de 21/12/2026)

O ESPZ é uma **suíte de ferramentas que rodam nativas no ESP32**, perto do metal. O aparelho de celular/navegador é
**só o display e o armazenamento** — não tem lógica de ferramenta.

Divisão de responsabilidade (a regra que decide onde cada coisa mora):

| Fica no **ESP32** (firmware, C++) | Fica no **telefone** (app/navegador) |
|---|---|
| A lógica de cada ferramenta, perto do hardware | Renderizar a tela a partir dos dados que o ESP manda |
| A captura e o trabalho de rádio/pino/IR | Reenviar os toques do usuário como `chamar` |
| O **catálogo** da suíte (categorias, ferramentas, descrições) — fonte da verdade | Guardar arquivos (dados): `.ir`, wordlists, `.pcap` |
| Decodificação de sinais (ex.: IR NEC/Flipper) | A **quebra pesada** que o ESP não aguenta (ex.: hashcat na GPU) |

Princípio (substitui o antigo "nada fixo no firmware"): **a lógica fica nativa no ESP; o telefone só exibe e
guarda dados.** Catálogo, decodificação e motores são do firmware; a UI do telefone é um **renderizador genérico**
(listas, formulários, progresso, resultado) sem nenhuma regra de ferramenta.

O que o ESP ainda não tem hardware para fazer (Sub-GHz, NFC, RFID) fica para quando o módulo for ligado; a suíte já
nasce pronta para receber essas categorias.

## Estrutura

| Pasta | Responsabilidade | Pode depender de |
|---|---|---|
| `firmware/src` | sistema do ESP32: sessões, rede, BLE, e a **suíte** (`suite.cpp` + `ferramentas/`) | bibliotecas do `platformio.ini`; `web/` só pelo `web_embutida.h` gerado |
| `firmware/src/ferramentas/` | uma ferramenta/categoria por arquivo (`wifi.cpp`, `ir.cpp`, `pinos.cpp`, …); cada uma registra-se na suíte | `sistema.h`, bibliotecas |
| `web/` | a página única (navegador e app): **renderizador genérico** + transporte; `xp.css` e SVGs são cópia do classic-stylesheets | nada fora de `web/` |
| `android/` | casca Android: WebView, ponte e BLE; e **armazenamento** de arquivos | `../web` (copiado na compilação) |
| `docs/` | contrato (`protocolo.md`), hardware, padrões, auditorias | — |
| `testes/` | `*.test.js` (node) e `*.py` contra o aparelho | `web/` (JS) e o aparelho |
| `ferramentas/` | scripts de suporte do build (embutir a página, Wi-Fi pela serial) — **não confundir com a suíte do firmware** | — |

Fronteira principal: **aparelho e apps só conversam pelo contrato de `docs/protocolo.md`**. O firmware é dono do
catálogo; a página não conhece ferramenta nenhuma por nome — desenha o que o catálogo e os eventos descreverem.

### A suíte no firmware

Cada ferramenta é um módulo em `firmware/src/ferramentas/` (`espzcrack.cpp`, `pinos.cpp`) com:
`suite.cpp` tem a **tabela única de registro** `FerramentaDef[] FERRAMENTAS`: uma linha por ferramenta, com
- **identidade no catálogo:** `categoria`/`catIcone`, `id`, `titulo`, `icone`, `descricao` (o que o app lê por
  `sistema.catalogo` e usa para montar o menu);
- **módulo e chamada:** `mod` (nome no protocolo) e o ponteiro `chamar<Modulo>(fn, args, valor, erro)` do módulo
  (`chamarPino`, `chamarCrack`);
- **ciclo:** o ponteiro `cuidar()` opcional (`nullptr` quando a ferramenta não precisa de passo no `loop()`).

A tabela é a fonte única: `catalogoFerramentas` monta o catálogo a partir dela (agrupando por categoria),
`chamarFerramenta` despacha por `mod`, `cuidarFerramentas` dá o passo de cada uma no `loop()` e `listarModulos`
preenche os `modulos` do estado. `sessao.cpp` só trata o módulo `sistema` à parte (é o embutido, não uma ferramenta);
`main.cpp` chama `cuidarFerramentas()` no `loop()`. Acrescentar uma ferramenta = um módulo em
`firmware/src/ferramentas/` (com `chamar<Modulo>`/`cuidar` se tiver) + **uma linha** na tabela. A partida de cada
parte do sistema usa `iniciar<Parte>()`; o `loop()` chama `cuidar<Parte>()`.

## Nomenclatura

- **Idioma:** tudo em português do Brasil, com uma exceção. Os componentes e a moldura herdados do Craft Panel em
  `web/app.js` mantêm os nomes em inglês (`el`, `icon`, `button`, `dropdown`, `openBox`, `ask`, `balloon`,
  `drawFrame`, `drawPanel`, `go`, `state.tab`), para quem conhece o Craft reconhecer as peças. Código novo do
  domínio do ESPZ é em português: `conexao`, `chamar`, `controles`, `catalogo`.
- **C++:**
  - Funções e variáveis em `camelCase` (`cuidarSessoes`, `mandarVarredura`).
  - Tipos em `PascalCase` (`Sessao`, `Fase`, `FerramentaDef`).
  - Macros e constantes de configuração em `MAIUSCULAS` no `config.h`.
  - Funções que o `loop()` chama a cada volta: `cuidar<Parte>()`. Na partida: `iniciar<Parte>()`.
  - Cada módulo de ferramenta expõe uma função global `bool chamar<Modulo>(fn, args, valor, erro)` (o sufixo porque
    são funções globais, não métodos): `chamarPino`, `chamarCrack`.
- **JavaScript:** funções e variáveis em `camelCase`; constantes de tabela em `MAIUSCULAS`. Módulos de navegador são
  IIFE que publicam um objeto (`window.Ferramentas`).
- **Kotlin:** convenção do Kotlin, com nomes em português.
- **Testes:** `testes/<assunto>.test.js` (node) e `testes/<assunto>.py` (aparelho). Casos descrevem o comportamento
  em português.

## Padrões de código

- **Erros no firmware:** os módulos devolvem `false` com a mensagem em `erro` (`return erro = "…", false;`), e
  `sessao.cpp` transforma em `{"ok":false,"erro":…}`. Mensagem para a pessoa: português, curta.
- **Erros na página:** as promessas de `chamar` rejeitam com `Error`; a interface mostra com `showError` ou `balloon`.
- **Logging no firmware:** `registrar()` só na tarefa do `loop()`. Nas tarefas do NimBLE e do `async_tcp`, só
  `Serial.printf`. **Nunca registre PIN nem senha** (nem senha em teste, nem material de captura).
- **Concorrência:** quem não é o `loop()` só enfileira (`chegou`, `abriu`, `fechou`). Nada de espera sem limite em
  tarefa com watchdog.
- **Configuração:** pinos, limites e tempos do sistema ficam no `config.h`. Ritmo interno de um módulo pode ficar no
  módulo, com comentário.
- **Texto na página:** sempre por `textContent`, via `el()`. Nunca `innerHTML` com dado de fora.
- **UI genérica:** a página não desenha nada específico de uma ferramenta. Desenha a partir do catálogo e dos eventos,
  com componentes genéricos (lista, formulário, progresso, resultado). Toque do usuário vira `chamar`.

## Formatação

- **Arquivos:** UTF-8, finais de linha LF (`.gitattributes`), indentação de 2 espaços. Exceções: Kotlin e
  `.gradle.kts` usam 4; Python segue a PEP 8 com 4. Linhas de até 120 colunas.
- **Editor:** `.editorconfig` na raiz.
- **Formatador:** não há formatador automático (clang-format e prettier não instalados). A forma atual é a referência;
  se um for adicionado, a primeira passada vai num commit só dela, em `.git-blame-ignore-revs`.

## Verificação antes de comitar

```bash
.venv/Scripts/pio run -d firmware
cd android && JAVA_HOME=/c/dev/jdk-17.0.2 ./gradlew testDebugUnitTest lintRelease
ESPZ_PIN=… .venv/Scripts/python testes/protocolo.py <ip>   # quando mexer no firmware e o aparelho estiver à mão
```
