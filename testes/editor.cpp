// Testes do editor de texto do encoder (src/editor.h). Compilar como o de movimento.
#include <cstdio>
#include <cstring>
#include <string>
#include "../firmware/src/editor.h"

static int falhas = 0, casos = 0;
#define CONFERE(c)                                                \
  do {                                                            \
    casos++;                                                      \
    if (!(c)) { falhas++; printf("FALHOU %s:%d %s\n", __FILE__, __LINE__, #c); } \
  } while (0)

static uint32_t t = 1000;
static void gira(Editor &e, int d) { t += 200; e.girar(d, t); }  // giro lento: de 1 em 1
static void escolhe(Editor &e, char c) {  // gira devagar até o caractere e aperta
  for (int i = 0; i < Editor::N_RODA && e.letra(e.sel) != c; i++) gira(e, 1);
  CONFERE(e.letra(e.sel) == c);
  CONFERE(!e.clique());
}

int main() {
  Editor e;
  e.limpar();

  // começa no "a"; para a esquerda vem OK, <x, Aa, esp
  CONFERE(e.letra(e.sel) == 'a');
  gira(e, -1); CONFERE(e.sel == Editor::OK);
  gira(e, -1); CONFERE(e.sel == Editor::APAGAR);
  gira(e, -1); CONFERE(e.sel == Editor::CAIXA);
  gira(e, -1); CONFERE(e.sel == Editor::ESPACO && e.letra(e.sel) == ' ');
  gira(e, 4); CONFERE(e.sel == 0);

  // todos os 95 caracteres imprimíveis estão na roda, uma vez só (com e sem maiúsculas)
  {
    int visto[128] = {0};
    for (int caixa = 0; caixa < 2; caixa++) {
      e.maiusculas = caixa;
      for (int i = 0; i < Editor::N_RODA; i++)
        if (char c = e.letra(i)) visto[(int)c]++;
    }
    e.maiusculas = false;
    for (int c = 32; c < 127; c++) {
      bool letra = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
      CONFERE(visto[c] == (letra ? 1 : 2));
    }
  }

  // aperta repetido: repete a letra
  escolhe(e, 's'); CONFERE(!e.clique());
  CONFERE(std::string(e.txt) == "ss" && e.n == 2 && e.cur == 2);

  // Aa troca e volta para a mesma letra, já maiúscula
  e.sel = Editor::CAIXA; CONFERE(!e.clique());
  CONFERE(e.maiusculas && e.letra(e.sel) == 'S');
  CONFERE(!e.clique());
  CONFERE(std::string(e.txt) == "ssS");

  // cursor: voltar e inserir no meio
  e.moverCursor(-2); CONFERE(e.cur == 1);
  e.sel = Editor::CAIXA; e.clique();  // minúsculas de novo
  escolhe(e, 'x');
  CONFERE(std::string(e.txt) == "sxsS" && e.cur == 2);
  // apagar tira a letra antes do cursor
  e.apagar(); CONFERE(std::string(e.txt) == "ssS" && e.cur == 1);
  e.apagar(); e.apagar(); CONFERE(std::string(e.txt) == "sS" && e.cur == 0 && e.n == 2);
  e.moverCursor(-5); CONFERE(e.cur == 0);
  e.moverCursor(99); CONFERE(e.cur == 2);
  // <x na roda faz o mesmo
  e.sel = Editor::APAGAR; CONFERE(!e.clique()); CONFERE(std::string(e.txt) == "s");
  // OK é o enter e não mexe no texto
  e.sel = Editor::OK; CONFERE(e.clique()); CONFERE(std::string(e.txt) == "s");

  // aceleração: giros rápidos andam de 3 em 3, lentos de 1 em 1
  e.limpar();
  e.girar(1, 5000); CONFERE(e.sel == 1);   // primeiro giro: 1
  e.girar(1, 5020); CONFERE(e.sel == 4);   // 20 ms depois: 3
  e.girar(1, 5300); CONFERE(e.sel == 5);   // devagar: 1
  e.girar(-1, 5310); CONFERE(e.sel == 2);  // rápido para trás: 3
  e.girar(-1, 5320); e.girar(-1, 5330); CONFERE(e.sel == Editor::N_RODA - 4);  // dá a volta

  // limite de 63 letras
  e.limpar();
  for (int i = 0; i < 80; i++) e.clique();
  CONFERE(e.n == Editor::MAX && (int)strlen(e.txt) == Editor::MAX && e.cur == Editor::MAX);

  // texto com espaço e símbolos
  e.limpar();
  for (char c : std::string("Oi, mundo! 42@x")) {
    bool mai = c >= 'A' && c <= 'Z';
    if (mai != e.maiusculas) { e.sel = Editor::CAIXA; e.clique(); }
    escolhe(e, c);
  }
  CONFERE(std::string(e.txt) == "Oi, mundo! 42@x");

  printf("%d casos, %d falhas\n", casos, falhas);
  return falhas != 0;
}
