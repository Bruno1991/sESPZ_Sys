# Plano de Refatoração
Data: 2026-12-20 | Padrão: [STANDARDS.md](STANDARDS.md) | Linha de base:
- `node --test testes/ir.test.js` 9/9
- Android: testes 6/6 e lint sem avisos
- `pio run`: ok

## Lote 1: Tooling
- [x] `.editorconfig` na raiz: UTF-8, LF e 2 espaços; Kotlin, `.kts` e Python com 4; `max_line_length = 120`.

## Lote 2: Formatação mecânica
- [x] Nada a fazer: não há formatador instalado, e o código já segue o `.editorconfig`. Nenhuma linha com TAB nem com
  CRLF no repositório (o `.gitattributes` normaliza).

## Lote 3: Nomes internos
- [x] Nada a renomear. Os nomes em inglês de `web/app.js` são a moldura do Craft e ficam assim por decisão do
  `STANDARDS.md`.

## Lote 4: Padrões de código
- [x] `firmware/src/sessao.cpp`: os números do bloqueio de PIN (5 erros, 60000 ms) passam para o `config.h` como
  `PIN_ERROS_MAX` e `PIN_BLOQUEIO_MS`.
- [x] `firmware/src/rede.cpp`: os tempos do Wi-Fi (25000 ms para desistir de uma rede nova, 30000 ms entre
  reconexões) passam para o `config.h` como `WIFI_TESTE_MS` e `WIFI_RECONECTAR_MS`.
- [ ] `firmware/src/pet.cpp`: o minuto (60000 ms) é o ritmo interno do pet. Ação: **manter** no módulo, conforme o
  `STANDARDS.md`.

## Lote 5: Estrutura de arquivos
- [x] Nada a mover. A estrutura já é a do `STANDARDS.md`.

## Lote 6: Arquitetura e contratos públicos (revisão manual, não executado)
- [ ] `web/app.js` (~620 linhas): mistura a conexão (transporte, `chamar`, eventos) com as abas. Proposta: separar
  `web/conexao.js`, entrando no `index.html` antes do `app.js`. Não muda contrato, mas mexe no arquivo central da
  página; fica para quando a página crescer (próximo módulo: CC1101).
- [ ] `PINOS` em `web/app.js` × `docs/hardware.md`: a tabela vive em dois lugares, à mão. Proposta: o firmware mandar
  o mapa em `pino.livres` (muda o contrato). Fica para quando os módulos forem ligados e os pinos confirmados.

## Fora de escopo (bugs e pendências encontrados)
- Nenhum bug novo encontrado nesta passada. Os da auditoria e da revisão estão em
  [AUDIT_REPORT.md](AUDIT_REPORT.md).
