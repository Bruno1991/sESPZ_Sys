# Relatório de Auditoria

> **HISTÓRICO (0.2.0).** Este documento é de 20/12/2026, da arquitetura anterior (motores + lógica no telefone). A
> partir da 0.4.0 o ESPZ é uma suíte de ferramentas nativas (ver [STANDARDS.md](STANDARDS.md) e [REFACTOR_PLAN.md](REFACTOR_PLAN.md)).
> Mantido só como registro.
Data: 2026-12-20 | Escopo: firmware/, web/, android/ (arquitetura 0.2.0, sem display) | Foco: tudo | Commit: d697432 + alterações não commitadas da 0.2.0

## Resumo
| Severidade | Quantidade |
|---|---|
| Crítica | 0 |
| Alta | 0 |
| Média | 4 |
| Baixa | 5 |

Verificações automáticas:
- **Testes:** `node --test testes/ir.test.js` 9/9; Android `testDebugUnitTest` 6/6.
- **Fora do repositório (scratchpad):** teste de protocolo no aparelho por WebSocket, 57/57.
- **Lint:** Android `lintRelease` sem avisos; `node --check` ok em todo o `web/`.
- **Dependências:** não há ferramenta de auditoria no projeto (PlatformIO e Gradle sem verificação de CVE configurada).
- **Segredos:** nenhum no código nem no histórico do git. A assinatura do APK lê o `.env` pelo nome das variáveis; `.jks` e `local.properties` estão fora do git.

## Mapa do sistema
- **Pontos de entrada do firmware:**
  - HTTP estático embutido, sem PIN, em `rede.cpp`.
  - WebSocket `/ws`: `eventoWs` → `chegou` → fila.
  - BLE Nordic UART: `Escrita::onWrite` → `chegou` → fila.
  - Serial (`main.cpp: executar`).
  - Botão BOOT.
- **Sessões e chamadas:**
  - `sessao.cpp: cuidarSessoes` roda no `loop()`: entrada com PIN e despacho de `chamar` para os módulos sistema, pino, ir e pet.
  - Eventos e estado vão para todas as sessões que já entraram.
- **Fronteiras de confiança:** qualquer um na rede local (HTTP e WebSocket), qualquer um no alcance do Bluetooth, arquivos `.ir` importados, links abertos no navegador.
- **Dados sensíveis:** PIN e senha do Wi-Fi, na NVS e em trânsito; PIN guardado no `localStorage` da página.
- **Concorrência:**
  - As tarefas `async_tcp` e NimBLE só enfileiram mensagens.
  - Tudo o mais roda na tarefa do `loop()`.
  - Exceção: o envio de respostas (`wsEnviar`, `bleEnviar`) roda no `loop()` e mexe em objetos das outras tarefas.
- **App Android:** WebView com a mesma página dos assets e a ponte `EspzNativo` (BLE, salvar arquivo).

## Achados

### [A-01] Link com `?esp=` manda o PIN guardado para outro servidor — Média | Confirmado
- **Onde:** `web/app.js` (`conectarWs` e `conexao.aoAbrir`)
- **Categoria:** segurança
- **Cenário de falha:**
  1. O dono abre um link `http://espz.local/?esp=<host de terceiro>` (ou o IP do ESPZ com esse parâmetro).
  2. A página abre o WebSocket no host do parâmetro.
  3. `aoAbrir` manda `{"t":"entrar","pin":<PIN do localStorage>}` para esse host.
- **Impacto:** o PIN guardado vaza para quem montou o link. Usar o PIN ainda exige estar na rede ou no alcance do Bluetooth.
- **Correção sugerida:** tirar o parâmetro `?esp=` (os testes usam a página servida pelo aparelho), ou só usar o PIN guardado quando o alvo for o `location.host`.
- **Status:** [x] corrigido (parâmetro removido)

### [A-02] Conexões que não entram ocupam as vagas para sempre — Média | Confirmado
- **Onde:** `firmware/src/sessao.cpp` (`sessoes[MAX_CONEXOES + 2]`, tratamento de `ABRIU`) e `ble.cpp` (uma conexão BLE)
- **Categoria:** segurança / confiabilidade
- **Cenário de falha:**
  1. Alguém na rede abre 6 WebSockets e não manda `entrar`.
  2. Toda conexão nova cai em `ABRIU` sem vaga e é fechada, inclusive a do dono pelo Bluetooth.
  3. No BLE é igual: quem conecta e não entra segura a única conexão.
- **Impacto:** o dono fica sem acesso até alguém reiniciar o aparelho.
- **Correção sugerida:** derrubar a sessão que não entrar a tempo.
- **Status:** [x] corrigido (prazo de 60 s para entrar: `ENTRAR_MS`; a página reconecta sem apagar o PIN sendo digitado)

### [A-03] Mensagens de quem não entrou podem esgotar a memória — Média | Provável
- **Onde:** `firmware/src/sessao.cpp` (`chegou`: `malloc` de até 8 KB por mensagem, fila de 24 itens)
- **Categoria:** confiabilidade / segurança
- **Cenário de falha:**
  1. Clientes sem PIN mandam mensagens de 8 KB em sequência; elas são aceitas antes de qualquer PIN.
  2. A fila pode reter até 192 KB, contra cerca de 100 KB livres.
  3. Os `malloc` de AsyncTCP, NimBLE e lwIP começam a falhar.
  4. Com a fila cheia, um `FECHOU` também pode se perder (espera de só 50 ms). A sessão fica marcada como dentro, e os pinos não são soltos.
- **Impacto:** reinício ou travamento; vaga de sessão perdida.
- **Correção sugerida:**
  - Orçamento total de bytes na fila (16 KB).
  - `ABRIU` e `FECHOU` com espera bloqueante: eles vêm das tarefas de rede, que podem esperar.
- **Status:** [x] corrigido (teto de 16 KB na fila; abrir e fechar não se perdem)

### [A-04] `wsEnviar` usa o cliente fora da trava da biblioteca — Média | Provável
- **Onde:** `firmware/src/rede.cpp` (`wsEnviar`, `wsFechar`)
- **Categoria:** bug (concorrência)
- **Cenário de falha:**
  1. `ws.client(id)` devolve o ponteiro e solta a trava `_ws_clients_lock`.
  2. Se o cliente desconecta nesse intervalo, a tarefa `async_tcp` apaga o objeto (`_handleDisconnect`, `_clients.erase`).
  3. O `loop()` chama `c->text()` num objeto já destruído.
- **Impacto:** reinício por acesso inválido, mais provável com quedas de Wi-Fi ou abas sendo fechadas.
- **Evidência:** `AsyncWebSocket.cpp:978` (a trava vale só durante a busca) e `:942` (`erase`). `ws.text(id, s)` faz busca e envio sob a mesma trava (`:1042`).
- **Correção sugerida:** usar `ws.text(id, s)` e `ws.close(id)`.
- **Status:** [x] corrigido

### [A-05] PIN e comandos passam sem criptografia no Bluetooth e no WebSocket — Baixa | Confirmado
- **Onde:** `ble.cpp` (sem pareamento) e `rede.cpp` (`ws://`)
- **Categoria:** segurança
- **Cenário de falha:** alguém captura o rádio BLE ou o tráfego da rede no momento em que o app entra e lê o PIN.
- **Impacto:** quem captura e está por perto ganha acesso ao aparelho (pinos e infravermelho, nada de dados pessoais).
- **Correção sugerida:** documentar. Mais tarde, pareamento BLE com PIN (LE Secure Connections) e características `*_ENC`.
- **Status:** [ ] aberto (documentado em docs/protocolo.md)

### [A-06] 5 PINs errados de um estranho bloqueiam o dono por 1 minuto — Baixa | Confirmado
- **Onde:** `firmware/src/sessao.cpp` (`errosPin` é global)
- **Categoria:** segurança (disponibilidade)
- **Cenário de falha:** alguém na rede tenta 5 PINs por minuto, sem parar, e o dono não entra.
- **Impacto:** negação de serviço local. A força bruta continua inviável: 5 tentativas por minuto contra 10⁶ PINs.
- **Correção sugerida:** aceitar por agora; mais tarde, contar os erros por canal.
- **Status:** [ ] aberto

### [A-07] WebSocket não confere a origem — Baixa | Confirmado
- **Onde:** `firmware/src/rede.cpp` (`eventoWs`)
- **Categoria:** segurança
- **Cenário de falha:** um site qualquer aberto no PC do dono, na mesma rede, abre `ws://espz.local/ws`.
- **Impacto:** sem o PIN, ele só consegue gastar tentativas (A-06) ou, num aparelho sem dono, criar o PIN antes do dono.
- **Correção sugerida:** recusar o upgrade quando o `Origin` existir e não for o próprio host.
- **Status:** [x] corrigido (handshake recusa origem de fora)

### [A-08] Envio BLE desiste no meio de uma mensagem — Baixa | Confirmado
- **Onde:** `firmware/src/ble.cpp` (`bleEnviar`: 40 tentativas por pedaço e segue)
- **Categoria:** confiabilidade
- **Cenário de falha:**
  1. O celular para de ler, mas a conexão continua.
  2. Um pedaço do meio é descartado, e o resto da mensagem segue.
  3. O app junta a mensagem seguinte a uma incompleta.
  4. As duas viram JSON inválido e são ignoradas.
- **Impacto:** perda de duas mensagens; a chamada que esperava resposta expira em 15 s. Sem travamento.
- **Correção sugerida:** ao desistir de um pedaço, desistir da mensagem e mandar um pacote vazio com o bit "último" para zerar o remontador.
- **Status:** [x] corrigido

### [A-09] Protocolo sem teste automático no repositório — Baixa | Confirmado
- **Onde:** os testes de protocolo (WebSocket e BLE) ficaram só no scratchpad.
- **Categoria:** testes
- **Cenário de falha:** uma regressão em PIN, sessões ou limites de pino passa sem aviso na próxima versão.
- **Correção sugerida:** levar o teste para `testes/protocolo.py`, rodando contra o aparelho com o PIN em variável de ambiente.
- **Status:** [x] corrigido (testes/protocolo.py)

## Recomendações de ferramentas
- Android: plugin OWASP Dependency-Check ou `./gradlew dependencyUpdates`, para conferir AndroidX e webkit.
- PlatformIO: `pio pkg outdated` antes de cada release (NimBLE, AsyncTCP, ESPAsyncWebServer, ArduinoJson).

## Fora de escopo
- Senha do Wi-Fi gravada sem criptografia na NVS: exige acesso físico à placa; NVS cifrada pede partição de chaves e eFuse.
- Duplicações pequenas em `ir.cpp` (`lerCaptura` e o autoteste) e o texto de status do app repetido em JS e Kotlin: assunto do /deep-refactor.

## Revisão de código (/code-review, d697432..210964c)

Nove problemas a mais, todos corrigidos no commit seguinte ao 210964c:

| # | Problema | Correção |
|---|---|---|
| R-01 | Buscar redes durante o teste de uma rede nova gravava a rede sem testar | `sistema.redes` recusa enquanto a rede nova está em teste |
| R-02 | Canais LEDC 2k e 2k+1 dividem o timer: PWM num pino mudava a frequência de outro | só canais pares, até 4 pinos com PWM |
| R-03 | O `Origin` era comparado com o próprio `Host`, contornável por DNS rebinding | lista fixa: `http://espz.local` e `http://<ip>` |
| R-04 | Ainda dava para segurar todas as vagas reconectando sem parar | vaga do Bluetooth reservada; com a rede cheia, sai quem está há mais tempo sem entrar |
| R-05 | Falha no último pacote BLE não zerava o remontador do app | sempre manda o pacote vazio "último"; se nem ele passa, derruba a conexão |
| R-06 | `ir.enviar` alocava o vetor do RMT antes de conferir os 3 s (até ~60 KB) | confere duração e tamanho antes de alocar |
| R-07 | Busca de redes que não começava deixava o app em "Buscando…" | evento `sistema/redes` com lista vazia e erro |
| R-08 | `abriu`/`fechou` esperavam para sempre na fila, dentro de tarefas com watchdog | fila própria com espera de 200 ms, e `conferirConexoes` libera sessões que sumiram |
| R-09 | Trocar ou apagar o PIN não derrubava quem tinha entrado com o antigo | `derrubarTodos` no `apagarPin` e no `trocar_pin` |
