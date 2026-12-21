#pragma once
// O que as partes do firmware compartilham. Tudo roda na tarefa do loop(), menos os retornos da rede
// (tarefa async_tcp), que só põem pedidos na fila (`pedir`) e leem cópias prontas.
#include <Arduino.h>
#include <ArduinoJson.h>
#include <U8g2lib.h>

#include <functional>

#include "config.h"

// ---- hw.cpp: tela, encoder, buzzer, SD e histórico
extern U8G2_ST7920_128X64_F_SW_SPI tela;
extern volatile bool sdOk;
void iniciarHw();
void montarSd();
int32_t lerGiro();          // cliques do encoder desde a última leitura (+ direita)
bool botaoNoFundo();        // botão do encoder apertado (nível já filtrado)
uint32_t repiquesBotao();   // diagnóstico: repiques do botão descartados pelo filtro
void bip(uint16_t ms);
void cuidarBip();
void registrar(const char *fmt, ...);  // histórico, serial e console da página. Nunca registre PIN nem senha.
void enviarHistorico(std::function<void(const char *)> f);
bool pinoPermitido(int p, bool saida);
bool caminhoGravavel(const String &c);  // dentro de /www ou /apps, nome simples
void criarPastas(const String &c);
bool trocarTmp(const String &c);         // c.tmp vira c
bool apagarPasta(const String &c);

// ---- interface.cpp: o que aparece no display e o que o botão faz
enum class Tecla : uint8_t { GIRA, CLIQUE, SEGURA, CURSOR, APAGA, ENTER };
void tecla(Tecla t, int n = 0);     // do encoder, da página ou da serial
void cuidarBotao();
uint32_t girosIgnorados();  // diagnóstico: giros descartados por virem junto com o aperto
void desenharSeMudou();
void telaMudou();
void pedirTexto(const char *titulo, const char *inicial, std::function<void(bool ok, const char *txt)> fim);
bool textoAberto(String *titulo, String *valor);
void responderTexto(const char *valor);  // a página mandou o texto pronto
void aviso(const char *titulo, const char *texto);
void abrirRedes();
void iniciarInterface();

// ---- apps.cpp: programas do SD (/apps/<id>/main.lua)
struct InfoApp {
  String id, nome, descricao, versao;
  bool web;  // tem web.html
};
extern InfoApp apps[MAX_APPS];
extern int nApps;
extern uint32_t versaoApps;  // muda quando a lista muda
void listarApps();
bool abrirApp(const String &id);
void fecharApp(const char *motivo = nullptr);
const char *appAberto();  // id ou nullptr
void teclaApp(Tecla t, int n);
bool quadroApp();          // desenha o programa; false se não há programa aberto
void mensagemApp(const char *json);
void cuidarApps();

// ---- rede.cpp: Wi-Fi, PIN, API e WebSocket
extern char pin[7];
void iniciarRede();
void cuidarRede();
void testarRede(const String &ssid, const String &senha);
int8_t resultadoRede();  // 0 tentando, 1 conectou, -1 falhou
void esquecerRede();
bool redeConectada();
String ipTexto();
void enviarTelaWeb();               // quadro novo do display para as páginas
void enviarLogWeb(const char *linha);
void enviarAppWeb(const char *id, const String &json);
void enviarEstadoWeb();
// Pedido que veio da rede e será feito no loop(): {"t":"tecla"|"abrir"|"fechar"|"texto"|"app"|"reiniciar"|"apps", ...}
void pedir(const String &json);
void cuidarPedidos();
