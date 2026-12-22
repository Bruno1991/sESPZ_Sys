#pragma once
// O que as partes do firmware compartilham. Contrato com os apps: docs/protocolo.md.
//
// Tudo que mexe em hardware, NVS ou sessões roda na tarefa do loop(). Os retornos da rede (tarefa async_tcp) e do
// Bluetooth (tarefa do NimBLE) só põem mensagens na fila (`chegou`, `abriu`, `fechou`).
#include <Arduino.h>
#include <ArduinoJson.h>

#include <functional>

#include "config.h"

// ---- main.cpp: histórico
void registrar(const char *fmt, ...);  // serial e console dos apps. Nunca registre PIN nem senha.
void enviarHistorico(std::function<void(const char *)> f);

// ---- sessao.cpp: conexões, PIN, chamadas e eventos
// Canal: id do cliente WebSocket, CANAL_BLE para o Bluetooth, ou CANAL_SERIAL para a USB (servidor do PC / OTG).
constexpr uint32_t CANAL_BLE = 0x80000001;
constexpr uint32_t CANAL_SERIAL = 0x80000002;
void iniciarSessoes();
void chegou(uint32_t canal, const char *txt, size_t n);  // qualquer tarefa
void abriu(uint32_t canal);                               // qualquer tarefa
void fechou(uint32_t canal);                              // qualquer tarefa
void cuidarSessoes();
void evento(const char *mod, const char *nome, JsonVariantConst dados);  // para todos os que entraram
void eventoCanal(uint32_t canal, const char *mod, const char *nome, JsonVariantConst dados);  // só para um canal
void estadoMudou();      // manda o estado no próximo loop
void apagarPin();        // botão BOOT ou serial "resetar"
bool temPin();
int conectados();        // sessões que entraram
void enviarLogSessoes(const char *linha);

// ---- rede.cpp: Wi-Fi (só cliente), página embutida e WebSocket
void iniciarRede();
void cuidarRede();
void testarRede(const String &ssid, const String &senha);
void esquecerRede();
bool buscarRedes();      // resultado no evento sistema/redes; false durante o teste de uma rede nova
void redePausar(bool p); // enquanto pausada, o Wi-Fi é só da ferramenta (ESPZcrack)
bool redePausada();
bool redeConectada();
String ipTexto();
String nomeRede();
int rssiRede();
void wsEnviar(uint32_t id, const String &s);
void wsFechar(uint32_t id);
bool wsExiste(uint32_t id);

// ---- ble.cpp: Nordic UART
void iniciarBle();
void cuidarBle();
void bleEnviar(const String &s);
void bleFechar();
bool bleConectado();
void blePausar();   // desliga o BT na captura (libera a antena para o Wi-Fi)
void bleRetomar();  // religa o BT ao fim da captura

// ---- modulos: cada um responde "chamar" (ok = true e valor, ou false e erro)
using Args = JsonArrayConst;
bool chamarPino(const char *fn, Args a, JsonVariant valor, String &erro);
void soltarPinos();      // a última sessão saiu: tudo volta a entrada

// Suíte (suite.cpp): tabela única de registro das ferramentas. O catálogo (sistema.catalogo), o despacho de `chamar`,
// o passo do loop() e a lista de módulos do estado saem todos daqui — nada de lista repetida.
void catalogoFerramentas(JsonVariant v);                 // categorias + ferramentas que o app lê
bool chamarFerramenta(const char *mod, const char *fn, Args a, JsonVariant valor, String &erro, bool &achou);
void cuidarFerramentas();                                // passo de cada ferramenta no loop()
void listarModulos(JsonArray m);                         // nomes dos módulos de ferramenta (sem o "sistema")

// ESPZcrack (Rede Wi-Fi): varredura de redes e captura de PMKID/handshake da própria rede do dono. Roda nativo no
// ESP (modo monitor); o telefone guarda o hc22000 e faz a quebra (hashcat no PC/A23).
void iniciarCrack();
bool chamarCrack(const char *fn, Args a, JsonVariant valor, String &erro);
void cuidarCrack();
void pararCrack();           // interrompe a varredura/captura
bool crackOcupado();
bool crackCapturando();      // captura em andamento (segue mesmo sem ninguém conectado)
void crackReenviar(uint32_t canal);  // reentrega o último resultado ao canal que acabou de entrar

int bateriaMv();         // -1 sem bateria

inline void bytesParaHex(const uint8_t *in, size_t nBytes, char *fora) {
  static constexpr char HEX_DIG[] = "0123456789abcdef";
  for (size_t i = 0; i < nBytes; i++) {
    fora[i * 2] = HEX_DIG[in[i] >> 4];
    fora[i * 2 + 1] = HEX_DIG[in[i] & 0x0F];
  }
  fora[nBytes * 2] = 0;
}
