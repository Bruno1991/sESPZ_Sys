#pragma once
// Editor de texto pelo encoder, sem Arduino (testado no PC em testes/editor.cpp).
// Roda circular: letras, números, símbolos e depois esp, Aa, <x, OK; do "a", girar para a esquerda cai no OK.
// O texto tem cursor: a letra escolhida entra no lugar dele e "apagar" tira a letra antes dele.
#include <stdint.h>
#include <string.h>

struct Editor {
  static constexpr int MAX = 63;
  // Símbolos mais usados em senha primeiro.
  static constexpr const char *SIMBOLOS = "@.-_!#$%&*?+=/\\:;,'\"()[]{}<>^`|~";
  enum : int { N_LETRAS = 26, N_DIGITOS = 10, N_SIMBOLOS = 32,
               ESPACO = N_LETRAS + N_DIGITOS + N_SIMBOLOS, CAIXA, APAGAR, OK, N_RODA };
  static constexpr uint32_t RAPIDO_MS = 60;  // giros mais próximos que isso andam de 3 em 3

  char txt[MAX + 1] = "";
  int n = 0, cur = 0, sel = 0, ultimaLetra = 0;
  bool maiusculas = false;
  uint32_t ultimoGiro = 0;

  void limpar() {
    txt[0] = 0;
    n = cur = sel = ultimaLetra = 0;
    maiusculas = false;
    ultimoGiro = 0;
  }

  // Caractere do item da roda, ou 0 para os comandos (Aa, <x, OK).
  char letra(int i) const {
    if (i < N_LETRAS) return (maiusculas ? 'A' : 'a') + i;
    if (i < N_LETRAS + N_DIGITOS) return '0' + (i - N_LETRAS);
    if (i < ESPACO) return SIMBOLOS[i - N_LETRAS - N_DIGITOS];
    return i == ESPACO ? ' ' : 0;
  }

  // Como o item aparece na tela.
  const char *rotulo(int i, char buf[2]) const {
    if (i == ESPACO) return "esp";
    if (i == CAIXA) return maiusculas ? "aA" : "Aa";
    if (i == APAGAR) return "<x";
    if (i == OK) return "OK";
    buf[0] = letra(i);
    buf[1] = 0;
    return buf;
  }

  void girar(int d, uint32_t agora) {
    int passo = ultimoGiro && agora - ultimoGiro < RAPIDO_MS ? 3 : 1;
    ultimoGiro = agora | 1;
    sel = ((sel + d * passo) % N_RODA + N_RODA) % N_RODA;
  }

  void moverCursor(int d) {
    cur += d;
    if (cur < 0) cur = 0;
    if (cur > n) cur = n;
  }

  void inserir(char c) {
    if (n >= MAX) return;
    memmove(txt + cur + 1, txt + cur, n - cur + 1);
    txt[cur++] = c;
    n++;
  }

  void apagar() {
    if (!cur) return;
    memmove(txt + cur - 1, txt + cur, n - cur + 1);
    cur--;
    n--;
  }

  // Aperto curto. Devolve true quando é o OK (enter).
  bool clique() {
    if (sel == OK) return true;
    if (sel == APAGAR) apagar();
    else if (sel == CAIXA) {
      maiusculas = !maiusculas;
      sel = ultimaLetra;  // volta para a letra em que estava, já trocada
    } else {
      inserir(letra(sel));
      ultimaLetra = sel;
    }
    return false;
  }
};
