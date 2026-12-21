# Padrões do ESPZ

Convenções que o código já segue (decididas em 20/12/2026 a partir da maioria do código). Mudou algo aqui? Atualize
também o `CLAUDE.md`.

## Estrutura

| Pasta | Responsabilidade | Pode depender de |
|---|---|---|
| `firmware/src` | sistema do ESP32: sessões, rede, BLE e módulos (`pino`, `ir`, `pet`, `sistema`) | bibliotecas do `platformio.ini`; `web/` só pelo `web_embutida.h` gerado |
| `web/` | a página única (navegador e app); `xp.css` e SVGs de controles são cópia sem alteração do classic-stylesheets | nada fora de `web/` |
| `android/` | casca Android: WebView, ponte e BLE | `../web` (copiado na compilação) |
| `docs/` | contrato (`protocolo.md`), hardware, auditorias e este arquivo | — |
| `testes/` | `*.test.js` (node, sem dependências) e `*.py` contra o aparelho | `web/` (JS) e o aparelho |
| `ferramentas/` | scripts de suporte (embutir a página, Wi-Fi pela serial) | — |

Fronteira principal: **o aparelho e os apps só conversam pelo contrato de `docs/protocolo.md`**. O firmware não conhece
a página (só a serve), e a página não conhece detalhes do hardware além do que o contrato expõe. A tabela `PINOS`
de `web/app.js` é cópia de leitura do `docs/hardware.md`, mantida à mão.

## Nomenclatura

- **Idioma:** tudo em português do Brasil, com uma exceção. Os componentes e a moldura herdados do Craft Panel em
  `web/app.js` mantêm os nomes em inglês (`el`, `icon`, `button`, `dropdown`, `openBox`, `ask`, `balloon`,
  `drawFrame`, `drawPanel`, `go`, `state.tab`), para quem conhece o Craft reconhecer as peças. Código novo do
  domínio do ESPZ é em português: `conexao`, `chamar`, `controles`, `enviarIr`. Abas seguem `draw<Aba>`, como no Craft.
- **C++:**
  - Funções e variáveis em `camelCase` (`cuidarSessoes`, `petUsou`).
  - Tipos em `PascalCase` (`Sessao`, `Item`).
  - Macros e constantes de configuração em `MAIUSCULAS` no `config.h`.
  - Funções que o `loop()` chama a cada volta: `cuidar<Parte>()`. Na partida: `iniciar<Parte>()`.
  - Módulos respondem por `bool chamar<Modulo>(fn, args, valor, erro)`.
- **JavaScript:** funções e variáveis em `camelCase`; constantes de tabela em `MAIUSCULAS` (`TABS`, `PINOS`,
  `PROTOCOLOS`). Módulos de navegador são IIFE que publicam um objeto (`window.IR`, `window.Pet`); `ir.js` também
  exporta para o node.
- **Kotlin:** convenção do Kotlin (classes `PascalCase`, funções `camelCase`, constantes `MAIUSCULAS` no
  `companion object`), com nomes em português.
- **Testes:** `testes/<assunto>.test.js` para node e `testes/<assunto>.py` para o aparelho. Nomes de caso descrevem o
  comportamento em português.

## Padrões de código

- **Erros no firmware:** os módulos devolvem `false` com a mensagem em `erro` (`return erro = "…", false;`), e
  `sessao.cpp` transforma isso em `{"ok":false,"erro":…}`. A mensagem é para a pessoa: português, curta, com o limite.
- **Erros na página:** as promessas de `chamar` rejeitam com `Error`. A interface mostra com `showError` (janela) ou
  `balloon` (aviso). Não engula erro sem motivo; quando engolir de propósito, comente o porquê.
- **Logging no firmware:** `registrar()` só na tarefa do `loop()`, porque vai para a serial e para os apps. Nas
  tarefas do NimBLE e do `async_tcp`, só `Serial.printf` para diagnóstico. Nunca registre PIN nem senha.
- **Concorrência:** quem não é o `loop()` só enfileira (`chegou`, `abriu`, `fechou`). Nada de espera sem limite em
  tarefa com watchdog.
- **Configuração:** pinos, limites e tempos que valem para o sistema ficam no `config.h`. Ritmos internos de um
  módulo (o minuto do pet, por exemplo) podem ficar no módulo, com comentário.
- **Texto na página:** sempre por `textContent`, via `el()`. Nunca `innerHTML` com dado de fora.

## Formatação

- **Arquivos:** UTF-8, finais de linha LF (`.gitattributes`), indentação de 2 espaços. Exceções: Kotlin e
  `.gradle.kts` usam 4; Python segue a PEP 8 com 4. Linhas de até 120 colunas.
- **Editor:** `.editorconfig` na raiz guarda essas regras.
- **Formatador:** não há formatador automático no projeto (clang-format e prettier não estão instalados). A forma
  atual é a de referência. Se um for adicionado, a primeira passada vai num commit só dela, registrado em
  `.git-blame-ignore-revs`.

## Verificação antes de comitar

```bash
node --test testes/ir.test.js
.venv/Scripts/pio run -d firmware
cd android && JAVA_HOME=/c/dev/jdk-17.0.2 ./gradlew testDebugUnitTest lintRelease
ESPZ_PIN=… .venv/Scripts/python testes/protocolo.py <ip>   # quando mexer no firmware e o aparelho estiver à mão
```
