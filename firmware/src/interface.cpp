// O que aparece no display e o que o encoder faz.
// Gestos: girar escolhe; apertar confirma; segurar 1 s volta (ou fecha o programa).
// No texto: apertar insere, apertar e girar move o cursor, segurar 1 s e soltar apaga, segurar 3 s é o enter.
#include <WiFi.h>
#include <qrcode.h>
#include <time.h>

#include "editor.h"
#include "sistema.h"

extern bool pausarReconexao;

enum Tela : uint8_t { INICIO, CONFIG, REDES, CONECTANDO, RESULTADO, QR, SISTEMA };
static Tela atual = INICIO;
static int cursor = 0;
static bool mudou = true;

void telaMudou() { mudou = true; }

// ---- sobreposições: texto e aviso ficam por cima de tudo, inclusive do programa aberto

static struct {
  bool ativo = false;
  String titulo;
  Editor ed;
  std::function<void(bool, const char *)> fim;
} texto;

static struct {
  bool ativo = false;
  String titulo, corpo;
} avisoAtual;

void pedirTexto(const char *titulo, const char *inicial, std::function<void(bool, const char *)> fim) {
  texto.ativo = true;
  texto.titulo = titulo;
  texto.ed.limpar();
  for (const char *c = inicial; *c; c++) texto.ed.inserir(*c);
  texto.fim = fim;
  mudou = true;
}

static void terminarTexto(bool ok) {
  if (!texto.ativo) return;
  texto.ativo = false;
  auto fim = texto.fim;
  texto.fim = nullptr;
  String valor = texto.ed.txt;
  texto.ed.limpar();  // a senha não fica na memória da tela
  mudou = true;
  if (fim) fim(ok, valor.c_str());
}

bool textoAberto(String *titulo, String *valor) {
  if (!texto.ativo) return false;
  *titulo = texto.titulo;
  // Senha de Wi-Fi não vai para a página: ela só vê o tamanho.
  *valor = texto.titulo.startsWith("Senha") ? String(texto.ed.n) + " letras" : String(texto.ed.txt);
  return true;
}

void responderTexto(const char *valor) {
  if (!texto.ativo) return;
  texto.ed.limpar();
  for (const char *c = valor; *c; c++) texto.ed.inserir(*c);
  terminarTexto(true);
}

void aviso(const char *titulo, const char *corpo) {
  avisoAtual.ativo = true;
  avisoAtual.titulo = titulo;
  avisoAtual.corpo = corpo;
  mudou = true;
}

// ---- Wi-Fi

struct Rede {
  String ssid;
  int32_t rssi;
  bool aberta;
};
static Rede redes[20];
static int nRedes = 0;
static bool procurando = false;
static String redeEscolhida;

void abrirRedes() {
  atual = REDES;
  cursor = 0;
  mudou = true;
  pausarReconexao = true;
  if (!redeConectada()) WiFi.disconnect();  // a busca não funciona no meio de uma tentativa
  nRedes = 0;
  WiFi.scanDelete();
  procurando = true;
  WiFi.scanNetworks(true);
}

static void irPara(Tela t) {
  if (t != REDES && t != CONECTANDO) pausarReconexao = false;
  atual = t;
  cursor = 0;
  mudou = true;
}

static void conectar(const String &ssid, const String &senha) {
  redeEscolhida = ssid;
  pausarReconexao = false;
  testarRede(ssid, senha);
  irPara(CONECTANDO);
}

static void cuidarTelas() {
  if (atual == REDES && procurando) {
    int n = WiFi.scanComplete();
    if (n == WIFI_SCAN_RUNNING) return;
    for (int i = 0; i < n && nRedes < 20; i++) {  // já vêm da mais forte para a mais fraca
      String s = WiFi.SSID(i);
      bool repetida = !s.length();
      for (int k = 0; k < nRedes; k++) repetida |= redes[k].ssid == s;
      if (!repetida) redes[nRedes++] = {s, WiFi.RSSI(i), WiFi.encryptionType(i) == WIFI_AUTH_OPEN};
    }
    WiFi.scanDelete();
    procurando = false;
    mudou = true;
  } else if (atual == CONECTANDO && resultadoRede()) {
    if (resultadoRede() > 0) irPara(RESULTADO);
    else {
      abrirRedes();
      aviso("Wi-Fi", ("Não conectou em " + redeEscolhida + ". Confira a senha.").c_str());
    }
  }
}

// ---- listas

static const char *const CONFIG_TXT[] = {"Wi-Fi", "Endereço e PIN", "Sistema", "Recarregar programas", "Reiniciar",
                                         "Voltar"};
static const int N_CONFIG = sizeof CONFIG_TXT / sizeof *CONFIG_TXT;

static int totalItens() {
  switch (atual) {
    case INICIO: return nApps + 1;
    case CONFIG: return N_CONFIG;
    case REDES: return procurando ? 0 : nRedes + 2;
    default: return 0;
  }
}

static void clique() {
  mudou = true;
  switch (atual) {
    case INICIO:
      if (cursor < nApps) abrirApp(apps[cursor].id);
      else irPara(CONFIG);
      break;
    case CONFIG:
      switch (cursor) {
        case 0: abrirRedes(); break;
        case 1: irPara(QR); break;
        case 2: irPara(SISTEMA); break;
        case 3:
          listarApps();
          irPara(INICIO);
          break;
        case 4:
          registrar("reiniciando pelo display");
          delay(200);
          ESP.restart();
          break;
        default: irPara(INICIO);
      }
      break;
    case REDES:
      if (procurando) break;
      if (cursor < nRedes) {
        Rede r = redes[cursor];
        if (r.aberta) conectar(r.ssid, "");
        else
          pedirTexto(("Senha " + r.ssid).c_str(), "", [r](bool ok, const char *s) {
            if (ok && *s) conectar(r.ssid, s);
          });
      } else if (cursor == nRedes) abrirRedes();
      else irPara(CONFIG);
      break;
    case CONECTANDO: break;
    default: irPara(atual == RESULTADO ? INICIO : CONFIG);
  }
}

static void segurar() {
  if (atual == INICIO) {
    listarApps();
    bip(30);
  } else if (atual == CONFIG || atual == RESULTADO) irPara(INICIO);
  else if (atual != CONECTANDO) irPara(CONFIG);
  mudou = true;
}

// ---- entrada

void tecla(Tecla t, int n) {
  mudou = true;
  if (texto.ativo) {
    switch (t) {
      case Tecla::GIRA: texto.ed.girar(n, millis()); break;
      case Tecla::CURSOR: texto.ed.moverCursor(n); break;
      case Tecla::APAGA: texto.ed.apagar(); break;
      case Tecla::ENTER: terminarTexto(true); break;
      case Tecla::SEGURA: terminarTexto(false); break;  // só da página ou da serial: cancela
      case Tecla::CLIQUE:
        if (texto.ed.clique()) terminarTexto(true);
        break;
    }
    return;
  }
  if (avisoAtual.ativo) {
    if (t == Tecla::CLIQUE || t == Tecla::SEGURA || t == Tecla::ENTER) avisoAtual.ativo = false;
    return;
  }
  if (appAberto()) {
    if (t == Tecla::SEGURA) fecharApp();
    else if (t == Tecla::GIRA || t == Tecla::CLIQUE) teclaApp(t, n);
    return;
  }
  if (t == Tecla::GIRA) {
    int total = totalItens();
    if (total) cursor = constrain(cursor + n, 0, total - 1);
  } else if (t == Tecla::CLIQUE || t == Tecla::ENTER) {
    clique();
  } else if (t == Tecla::SEGURA) {
    segurar();
  }
}

// Empurrar o eixo quase sempre gira o encoder um pouco: esse giro não pode mudar o item nem cancelar o clique.
static uint32_t botaoDesde = 0, ignorados = 0;

uint32_t girosIgnorados() { return ignorados; }

void cuidarBotao() {
  static uint32_t soltouEm = 0, giroEm = 0;
  static int32_t pendente = 0;  // giro esperando para ver se não era o começo de um aperto
  static bool longo = false, girou = false;
  int32_t g = lerGiro();
  uint32_t agora = millis();
  if (botaoNoFundo()) {
    if (!botaoDesde) {
      botaoDesde = agora | 1;
      ignorados += abs(pendente);
      pendente = 0;
    }
    uint32_t t = agora - botaoDesde;
    if (g) {
      if (texto.ativo && t >= GIRO_APERTADO_MS) {
        girou = true;
        tecla(Tecla::CURSOR, g);
      } else {
        ignorados += abs(g);
      }
    }
    if (!longo && !girou && t >= (texto.ativo ? SEGURAR_ENTER_MS : SEGURAR_MS)) {
      longo = true;
      tecla(texto.ativo ? Tecla::ENTER : Tecla::SEGURA);
    }
    if (t >= BARRA_APOS_MS) mudou = true;  // barra de tempo
  } else {
    if (botaoDesde) {
      if (!longo && !girou) {
        bool apaga = texto.ativo && agora - botaoDesde >= SEGURAR_APAGAR_MS;
        tecla(apaga ? Tecla::APAGA : Tecla::CLIQUE);
      }
      soltouEm = agora;
      mudou = true;
    }
    botaoDesde = 0;
    longo = girou = false;
    if (g) {
      if (agora - soltouEm < GIRO_APOS_SOLTAR_MS) {
        ignorados += abs(g);
      } else {
        if (!pendente) giroEm = agora;
        pendente += g;
      }
    }
    if (pendente && agora - giroEm >= GIRO_ESPERA_MS) {
      tecla(Tecla::GIRA, pendente);
      pendente = 0;
    }
  }
}

// Barra no pé da tela enquanto o botão está segurado: mostra quando vai voltar (ou fechar o programa).
static void barraSegurando() {
  if (!botaoDesde || texto.ativo) return;
  uint32_t t = millis() - botaoDesde;
  if (t < BARRA_APOS_MS) return;
  int w = min<uint32_t>(128, (t - BARRA_APOS_MS) * 128 / (SEGURAR_MS - BARRA_APOS_MS));
  tela.setDrawColor(2);
  tela.drawBox(0, 61, w, 3);
  tela.setDrawColor(1);
}

// ---------------------------------------------------------------- desenho

static void linhaLista(int y, const char *txt, bool sel) {
  if (sel) tela.drawBox(0, y - 9, 128, 11);
  tela.setDrawColor(!sel);
  tela.drawUTF8(2, y, txt);
  tela.setDrawColor(1);
}

static void lista(int y0, int linhas, int total, std::function<String(int)> nome) {
  int topo = constrain(cursor - linhas / 2, 0, max(0, total - linhas));
  for (int i = topo; i < total && i < topo + linhas; i++) linhaLista(y0 + (i - topo) * 12, nome(i).c_str(), i == cursor);
  if (total > linhas) {  // barra de rolagem
    int h = max(4, 48 * linhas / total);
    tela.drawBox(126, 13 + (48 - h) * topo / max(1, total - linhas), 2, h);
  }
}

static void desenharQr(const char *txt) {
  static uint8_t modulos[128];  // versão 3: 29x29
  QRCode qr;
  qrcode_initText(&qr, modulos, 3, ECC_LOW, txt);
  tela.drawBox(0, 0, 64, 64);
  tela.setDrawColor(0);
  for (uint8_t y = 0; y < qr.size; y++)
    for (uint8_t x = 0; x < qr.size; x++)
      if (qrcode_getModule(&qr, x, y)) tela.drawBox(3 + x * 2, 3 + y * 2, 2, 2);
  tela.setDrawColor(1);
}

static void cabecalho(const char *titulo) {
  char l[24] = "";
  time_t agora = time(nullptr);
  struct tm d;
  localtime_r(&agora, &d);
  if (d.tm_year >= 124) strftime(l, sizeof l, "%H:%M", &d);
  else if (!sdOk) strcpy(l, "SEM SD");
  else if (!redeConectada()) strcpy(l, "sem Wi-Fi");
  tela.drawUTF8(2, 9, titulo);
  tela.drawStr(126 - tela.getStrWidth(l), 9, l);
  if (redeConectada()) {  // barras do sinal
    int b = constrain((WiFi.RSSI() + 95) / 10, 1, 4);
    int x = 126 - tela.getStrWidth(l) - 16;
    for (int i = 0; i < b; i++) tela.drawBox(x + i * 3, 8 - i * 2, 2, 1 + i * 2);
  }
  tela.drawHLine(0, 11, 128);
}

static void quebrarTexto(const String &s, int y, int maxLinhas) {
  int i = 0, linha = 0;
  while (i < (int)s.length() && linha < maxLinhas) {
    int fim = min((int)s.length(), i + 21);
    if (fim < (int)s.length()) {
      int espaco = s.lastIndexOf(' ', fim);
      if (espaco > i) fim = espaco;
    }
    tela.drawUTF8(0, y + linha * 11, s.substring(i, fim).c_str());
    i = fim;
    while (i < (int)s.length() && s[i] == ' ') i++;
    linha++;
  }
}

static void desenharTexto() {
  char l[80];
  Editor &e = texto.ed;
  snprintf(l, sizeof l, "%d", e.n);
  int wn = tela.getStrWidth(l);
  tela.drawStr(128 - wn, 8, l);
  snprintf(l, sizeof l, "%.*s", (128 - wn - 4) / 6, texto.titulo.c_str());
  tela.drawUTF8(0, 8, l);
  tela.drawHLine(0, 11, 128);
  // Como num terminal: o texto e, no lugar do cursor, o item que o encoder escolhe (em destaque).
  char um[2];
  const char *cand = e.rotulo(e.sel, um);
  const int W = 18;
  int cw = strlen(cand), depois = e.n - e.cur;
  int ini = max(0, e.cur - (W - cw - min(depois, 3)));
  tela.setFont(u8g2_font_7x14_tf);
  snprintf(l, sizeof l, "%.*s", e.cur - ini, e.txt + ini);
  tela.drawStr(0, 32, l);
  int x = 7 * (e.cur - ini);
  tela.drawBox(x, 20, 7 * cw + 1, 15);
  tela.setDrawColor(0);
  tela.drawStr(x + 1, 32, cand);
  tela.setDrawColor(1);
  snprintf(l, sizeof l, "%.*s", max(0, W - (e.cur - ini) - cw), e.txt + e.cur);
  tela.drawStr(x + 7 * cw + 1, 32, l);
  if (ini) tela.drawHLine(0, 36, 4);
  tela.setFont(u8g2_font_6x10_tf);
  // Só o botão do aparelho tem as fases do tempo; a barra mostra até o enter.
  static uint32_t desde = 0;
  if (botaoNoFundo()) {
    if (!desde) desde = millis();
    uint32_t t = millis() - desde;
    tela.drawBox(0, 52, min<uint32_t>(128, t * 128 / SEGURAR_ENTER_MS), 2);
    tela.drawStr(0, 48, t >= SEGURAR_APAGAR_MS ? "solte: apagar" : "segure: apagar/enter");
  } else {
    desde = 0;
    tela.drawUTF8(0, 48, e.sel == Editor::OK       ? "aperte: confirmar"
                         : e.sel == Editor::APAGAR ? "aperte: apagar"
                         : e.sel == Editor::CAIXA  ? "aperte: maiúsc/minúsc"
                                                   : "aperte: inserir");
  }
  tela.drawStr(0, 63, "1s apaga  3s confirma");
}

static void desenharSistema() {
  char l[64];
  switch (atual) {
    case INICIO:
      cabecalho("ESPZ");
      lista(22, 4, nApps + 1, [](int i) { return i < nApps ? apps[i].nome : String("Configurações"); });
      if (!nApps) tela.drawUTF8(2, 62, sdOk ? "sem programas no SD" : "cartão SD não lido");
      break;
    case CONFIG:
      cabecalho("Configurações");
      lista(22, 4, N_CONFIG, [](int i) { return String(CONFIG_TXT[i]); });
      break;
    case REDES:
      cabecalho("Wi-Fi");
      if (procurando) {
        tela.drawStr(2, 36, "Procurando redes...");
        break;
      }
      lista(22, 4, nRedes + 2, [](int i) -> String {
        if (i == nRedes) return String("> Procurar de novo");
        if (i > nRedes) return String("> Voltar");
        return redes[i].ssid.substring(0, 17) + (redes[i].aberta ? " *" : "");
      });
      break;
    case CONECTANDO:
      cabecalho("Wi-Fi");
      tela.drawStr(2, 30, "Conectando em");
      tela.drawUTF8(2, 44, redeEscolhida.substring(0, 21).c_str());
      break;
    case RESULTADO:
      tela.drawStr(2, 12, "Conectado! Abra:");
      snprintf(l, sizeof l, "http://%s.local", NOME_REDE);
      tela.drawStr(2, 30, l);
      tela.drawStr(2, 46, ipTexto().c_str());
      tela.drawStr(2, 62, "aperte para sair");
      break;
    case QR: {
      bool on = redeConectada();
      if (on) {
        snprintf(l, sizeof l, "http://%s/#%s", ipTexto().c_str(), pin);
        desenharQr(l);
      }
      int x = on ? 68 : 2;
      tela.drawStr(x, 10, on ? "Abrir no" : "Sem Wi-Fi");
      if (on) tela.drawStr(x, 21, "celular");
      tela.drawStr(x, 38, "PIN:");
      tela.drawStr(x, 50, pin);
      break;
    }
    case SISTEMA:
      cabecalho("Sistema");
      snprintf(l, sizeof l, "ESPZ %s", VERSAO);
      tela.drawStr(2, 23, l);
      tela.drawStr(2, 34, redeConectada() ? ipTexto().c_str() : "sem Wi-Fi");
      snprintf(l, sizeof l, "memória %lu KB", (unsigned long)(ESP.getFreeHeap() / 1024));
      tela.drawUTF8(2, 45, l);
      snprintf(l, sizeof l, "SD %s  %d programas", sdOk ? "ok" : "não", nApps);
      tela.drawStr(2, 56, l);
      break;
  }
}

void desenharSeMudou() {
  static uint32_t quando = 0;
  cuidarTelas();
  bool sobre = texto.ativo || avisoAtual.ativo;
  if (appAberto() && !sobre) {
    if (quadroApp()) {
      barraSegurando();
      tela.sendBuffer();
      enviarTelaWeb();
    }
    return;
  }
  if (!mudou && millis() - quando < 250) return;
  mudou = false;
  quando = millis();
  tela.clearBuffer();
  tela.setDrawColor(1);
  tela.setFont(u8g2_font_6x10_tf);
  tela.setFontPosBaseline();
  if (texto.ativo) desenharTexto();
  else if (avisoAtual.ativo) {
    tela.setFont(u8g2_font_7x14B_tf);
    tela.drawUTF8(0, 12, avisoAtual.titulo.substring(0, 18).c_str());
    tela.setFont(u8g2_font_6x10_tf);
    tela.drawHLine(0, 15, 128);
    quebrarTexto(avisoAtual.corpo, 26, 3);
    tela.drawStr(0, 63, "aperte para fechar");
  } else desenharSistema();
  barraSegurando();
  tela.sendBuffer();
  enviarTelaWeb();
  // O programa espera o padrão dele: fonte normal, posição pelo topo, cor 1.
  tela.setFontPosTop();
}

void iniciarInterface() {
  tela.setFont(u8g2_font_6x10_tf);
  listarApps();
}
