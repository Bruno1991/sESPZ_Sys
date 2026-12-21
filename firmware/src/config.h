#pragma once
// Pinagem e limites do ESPZ. A tabela completa, com o que foi medido na bancada e o que é só reserva, está no CLAUDE.md.
#include <stdint.h>

static const char VERSAO[] = "0.1.1";
static const char NOME_REDE[] = "espz";  // http://espz.local

// Display RepRapDiscount Full Graphic Smart Controller (confirmados na bancada)
static const uint8_t TELA_E = 18, TELA_RW = 19, TELA_RS = 21;
static const uint8_t SD_SCK = 25, SD_MISO = 32, SD_MOSI = 26, SD_CS = 33;
static const uint8_t ENC_A = 14, ENC_B = 13, ENC_BOTAO = 22;
static const uint8_t BOTAO_2 = 27;  // lido do firmware original, não confirmado
static const uint8_t BUZZER = 23;   // ativo: soa em nível alto; parado fica em pull-down
static const uint8_t LED_PLACA = 2; // LED azul do DevKit

// Pinos que os programas podem usar pelo módulo `pino` (os demais são do sistema ou da flash).
// Saída: 2, 4, 5, 12, 15, 16, 17. Só entrada: 34, 35, 36, 39 (sem pull-up interno).
static const uint8_t PINOS_SAIDA[] = {2, 4, 5, 12, 15, 16, 17};
static const uint8_t PINOS_ENTRADA[] = {34, 35, 36, 39};

// Programas (Lua)
static const size_t LUA_MEMORIA = 72 * 1024;      // teto de memória de um programa
static const uint32_t LUA_TEMPO_MS = 300;         // uma chamada do programa não pode passar disso
static const size_t DADOS_MAX = 16 * 1024;        // tamanho máximo de um arquivo gravado por um programa
static const int MAX_APPS = 24;

// Botão do encoder
static const uint32_t SEGURAR_MS = 1200;          // segurar: voltar / sair do programa
static const uint32_t BARRA_APOS_MS = 300;        // a barra de "segurando" aparece depois disso
static const uint32_t GIRO_APERTADO_MS = 150;     // no texto, apertar e girar só move o cursor depois disso
static const uint32_t GIRO_ESPERA_MS = 30;        // giro só vale se o botão não for apertado logo em seguida
static const uint32_t GIRO_APOS_SOLTAR_MS = 80;   // giro logo depois de soltar é o dedo saindo do eixo
static const uint32_t SEGURAR_APAGAR_MS = 1000;   // no texto: segurar parado e soltar apaga
static const uint32_t SEGURAR_ENTER_MS = 3000;    // no texto: segurar é o enter
