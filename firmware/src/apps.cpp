// Programas do SD: /apps/<id>/main.lua (obrigatório), app.json (nome, descrição, versão) e web.html (opcional).
// Rodam em Lua 5.4 com teto de memória e de tempo por chamada; só um aberto por vez.
// Contrato do programa (todas opcionais): iniciar(), quadro(), tecla(ev, n), mensagem(t), parar().
#include <SD.h>

#include "lua.hpp"
#include "sistema.h"

InfoApp apps[MAX_APPS];
int nApps = 0;
uint32_t versaoApps = 0;

static lua_State *L = nullptr;
static String idAberto;
static uint32_t geracao = 0;  // muda a cada programa aberto: callback de um programa fechado é ignorado
static size_t usado = 0;
static uint32_t inicioChamada = 0;
static uint32_t quadroMs = 100, ultimoQuadro = 0;
static bool sairPedido = false;
static String motivoErro;
static uint64_t pinosUsados = 0;  // bit por GPIO (até o 39: precisa de 64 bits) mexido pelo programa, para soltar no fim

static bool idValido(const String &id) {
  if (!id.length() || id.length() > 24) return false;
  for (char c : id)
    if (!islower((uint8_t)c) && !isdigit((uint8_t)c) && c != '-' && c != '_') return false;
  return true;
}

// ---------------------------------------------------------------- lista

void listarApps() {
  nApps = 0;
  versaoApps++;
  if (!sdOk) return;
  File d = SD.open("/apps");
  if (!d || !d.isDirectory()) return;
  for (File f = d.openNextFile(); f && nApps < MAX_APPS; f = d.openNextFile()) {
    String id = f.name();
    if (!f.isDirectory() || !idValido(id)) continue;
    String base = "/apps/" + id;
    if (!SD.exists(base + "/main.lua")) continue;
    InfoApp &a = apps[nApps++];
    a = {id, id, "", "", SD.exists(base + "/web.html")};
    File j = SD.open(base + "/app.json");
    if (j && j.size() < 2048) {
      JsonDocument doc;
      if (!deserializeJson(doc, j)) {
        a.nome = doc["nome"] | id.c_str();
        a.descricao = doc["descricao"] | "";
        a.versao = doc["versao"] | "";
      }
    }
  }
  std::sort(apps, apps + nApps, [](const InfoApp &x, const InfoApp &y) { return x.nome < y.nome; });
}

// ---------------------------------------------------------------- memória e tempo

static void *alocar(void *, void *ptr, size_t antes, size_t depois) {
  if (!ptr) antes = 0;
  if (!depois) {
    free(ptr);
    usado -= antes;
    return nullptr;
  }
  if (usado - antes + depois > LUA_MEMORIA) return nullptr;
  void *p = realloc(ptr, depois);
  if (p) usado = usado - antes + depois;
  return p;
}

static void gancho(lua_State *l, lua_Debug *) {
  if (millis() - inicioChamada > LUA_TEMPO_MS) luaL_error(l, "passou de %d ms sem devolver o controle", (int)LUA_TEMPO_MS);
}

static int comRastro(lua_State *l) {
  luaL_traceback(l, l, lua_tostring(l, 1), 1);
  return 1;
}

// Chama a função global `nome` com os `nargs` valores já empilhados. Erro fecha o programa.
static void chamar(const char *nome, int nargs) {
  if (!L) return;
  if (lua_getglobal(L, nome) != LUA_TFUNCTION) {
    lua_pop(L, 1 + nargs);
    return;
  }
  lua_insert(L, -1 - nargs);
  lua_pushcfunction(L, comRastro);
  lua_insert(L, -2 - nargs);
  int base = lua_gettop(L) - nargs - 1;
  inicioChamada = millis();
  if (lua_pcall(L, nargs, 0, base) != LUA_OK) {
    String msg = lua_tostring(L, -1) ? lua_tostring(L, -1) : "erro";
    lua_settop(L, base - 1);
    if (!motivoErro.length()) motivoErro = String(nome) + "(): " + msg;
    sairPedido = true;
    return;
  }
  lua_settop(L, base - 1);
}

// ---------------------------------------------------------------- JSON <-> Lua

static void jsonParaLua(lua_State *l, JsonVariantConst v, int nivel = 0) {
  if (nivel > 8 || v.isNull()) lua_pushnil(l);
  else if (v.is<bool>()) lua_pushboolean(l, v.as<bool>());
  else if (v.is<long long>()) lua_pushinteger(l, v.as<long long>());
  else if (v.is<double>()) lua_pushnumber(l, v.as<double>());
  else if (v.is<const char *>()) lua_pushstring(l, v.as<const char *>());
  else if (v.is<JsonArrayConst>()) {
    JsonArrayConst a = v.as<JsonArrayConst>();
    lua_createtable(l, a.size(), 0);
    int i = 1;
    for (JsonVariantConst x : a) {
      jsonParaLua(l, x, nivel + 1);
      lua_rawseti(l, -2, i++);
    }
  } else if (v.is<JsonObjectConst>()) {
    lua_newtable(l);
    for (JsonPairConst p : v.as<JsonObjectConst>()) {
      jsonParaLua(l, p.value(), nivel + 1);
      lua_setfield(l, -2, p.key().c_str());
    }
  } else lua_pushnil(l);
}

static void luaParaJson(lua_State *l, int i, JsonVariant v, int nivel = 0) {
  i = lua_absindex(l, i);
  switch (lua_type(l, i)) {
    case LUA_TBOOLEAN: v.set((bool)lua_toboolean(l, i)); break;
    case LUA_TNUMBER:
      if (lua_isinteger(l, i)) v.set((long long)lua_tointeger(l, i));
      else v.set(lua_tonumber(l, i));
      break;
    case LUA_TSTRING: v.set(lua_tostring(l, i)); break;
    case LUA_TTABLE: {
      if (nivel > 8) break;
      lua_Unsigned n = lua_rawlen(l, i);
      if (n) {  // sequência vira lista
        JsonArray a = v.to<JsonArray>();
        for (lua_Unsigned k = 1; k <= n && k <= 256; k++) {
          lua_rawgeti(l, i, k);
          luaParaJson(l, -1, a.add<JsonVariant>(), nivel + 1);
          lua_pop(l, 1);
        }
      } else {
        JsonObject o = v.to<JsonObject>();
        lua_pushnil(l);
        while (lua_next(l, i)) {
          if (lua_type(l, -2) == LUA_TSTRING) luaParaJson(l, -1, o[lua_tostring(l, -2)].to<JsonVariant>(), nivel + 1);
          lua_pop(l, 1);
        }
      }
      break;
    }
    default: break;
  }
}

// ---------------------------------------------------------------- módulo tela

static int t_limpar(lua_State *) { tela.clearBuffer(); return 0; }
static int t_cor(lua_State *l) { tela.setDrawColor(luaL_checkinteger(l, 1) & 3); return 0; }

static int t_fonte(lua_State *l) {
  const char *f = luaL_optstring(l, 1, "normal");
  if (!strcmp(f, "pequena")) tela.setFont(u8g2_font_5x7_tf);
  else if (!strcmp(f, "grande")) tela.setFont(u8g2_font_7x14B_tf);
  else if (!strcmp(f, "enorme")) tela.setFont(u8g2_font_logisoso24_tf);
  else if (!strcmp(f, "numeros")) tela.setFont(u8g2_font_logisoso32_tn);
  else tela.setFont(u8g2_font_6x10_tf);
  tela.setFontPosTop();
  return 0;
}

static int t_texto(lua_State *l) {
  int x = luaL_checkinteger(l, 1), y = luaL_checkinteger(l, 2);
  tela.drawUTF8(x, y, luaL_tolstring(l, 3, nullptr));
  return 0;
}

static int t_largura(lua_State *l) {
  lua_pushinteger(l, tela.getUTF8Width(luaL_checkstring(l, 1)));
  return 1;
}

static int t_centro(lua_State *l) {
  int y = luaL_checkinteger(l, 1);
  const char *s = luaL_tolstring(l, 2, nullptr);
  tela.drawUTF8((128 - tela.getUTF8Width(s)) / 2, y, s);
  return 0;
}

static int t_ponto(lua_State *l) { tela.drawPixel(luaL_checkinteger(l, 1), luaL_checkinteger(l, 2)); return 0; }

static int t_linha(lua_State *l) {
  tela.drawLine(luaL_checkinteger(l, 1), luaL_checkinteger(l, 2), luaL_checkinteger(l, 3), luaL_checkinteger(l, 4));
  return 0;
}

static int t_caixa(lua_State *l) {
  int x = luaL_checkinteger(l, 1), y = luaL_checkinteger(l, 2), w = luaL_checkinteger(l, 3), h = luaL_checkinteger(l, 4);
  if (w <= 0 || h <= 0) return 0;
  lua_toboolean(l, 5) ? tela.drawBox(x, y, w, h) : tela.drawFrame(x, y, w, h);
  return 0;
}

static int t_circulo(lua_State *l) {
  int x = luaL_checkinteger(l, 1), y = luaL_checkinteger(l, 2), r = luaL_checkinteger(l, 3);
  if (r <= 0) return 0;
  lua_toboolean(l, 4) ? tela.drawDisc(x, y, r) : tela.drawCircle(x, y, r);
  return 0;
}

// ---------------------------------------------------------------- módulo entrada

static int e_texto(lua_State *l) {
  const char *titulo = luaL_checkstring(l, 1);
  const char *inicial = luaL_optstring(l, 2, "");
  luaL_checktype(l, 3, LUA_TFUNCTION);
  lua_pushvalue(l, 3);
  int ref = luaL_ref(l, LUA_REGISTRYINDEX);
  uint32_t g = geracao;
  pedirTexto(titulo, inicial, [ref, g](bool ok, const char *txt) {
    if (!L || g != geracao) return;
    lua_rawgeti(L, LUA_REGISTRYINDEX, ref);
    luaL_unref(L, LUA_REGISTRYINDEX, ref);
    lua_setglobal(L, "__resposta_texto");
    if (ok) lua_pushstring(L, txt);
    else lua_pushnil(L);
    chamar("__resposta_texto", 1);
  });
  return 0;
}

// ---------------------------------------------------------------- módulo web

static int w_enviar(lua_State *l) {
  JsonDocument j;
  luaParaJson(l, 1, j.to<JsonVariant>());
  String s;
  serializeJson(j, s);
  if (s.length() > 4096) return luaL_error(l, "mensagem maior que 4 KB");
  enviarAppWeb(idAberto.c_str(), s);
  return 0;
}

// ---------------------------------------------------------------- módulo dados (arquivos do programa)

static String caminhoDado(lua_State *l, int i) {
  String n = luaL_checkstring(l, i);
  bool ok = n.length() && n.length() <= 32 && n.indexOf("..") < 0;
  for (char c : n) ok &= isalnum((uint8_t)c) || strchr("._-", c);
  if (!ok) luaL_error(l, "nome de arquivo inválido: use letras, números, . _ -");
  return "/apps/" + idAberto + "/dados/" + n;
}

static int d_ler(lua_State *l) {
  String c = caminhoDado(l, 1);
  File f = SD.open(c);
  if (!f || f.isDirectory() || f.size() > DADOS_MAX) {
    lua_pushnil(l);
    return 1;
  }
  luaL_Buffer b;
  char *p = luaL_buffinitsize(l, &b, f.size());
  size_t n = f.read((uint8_t *)p, f.size());
  luaL_pushresultsize(&b, n);
  return 1;
}

static int d_gravar(lua_State *l) {
  String c = caminhoDado(l, 1);
  size_t n;
  const char *s = luaL_checklstring(l, 2, &n);
  if (n > DADOS_MAX) return luaL_error(l, "arquivo maior que %d KB", (int)(DADOS_MAX / 1024));
  criarPastas(c);
  File f = SD.open(c + ".tmp", FILE_WRITE);
  bool ok = f && f.write((const uint8_t *)s, n) == n;
  f.close();
  lua_pushboolean(l, ok && trocarTmp(c));
  return 1;
}

static int d_apagar(lua_State *l) {
  lua_pushboolean(l, SD.remove(caminhoDado(l, 1)));
  return 1;
}

static int d_lista(lua_State *l) {
  lua_newtable(l);
  File d = SD.open("/apps/" + idAberto + "/dados");
  int i = 1;
  if (d && d.isDirectory())
    for (File f = d.openNextFile(); f && i <= 100; f = d.openNextFile())
      if (!f.isDirectory() && !String(f.name()).endsWith(".tmp")) {
        lua_pushstring(l, f.name());
        lua_rawseti(l, -2, i++);
      }
  return 1;
}

// ---------------------------------------------------------------- módulo pino

static int pinoChecado(lua_State *l, bool saida) {
  int p = luaL_checkinteger(l, 1);
  if (!pinoPermitido(p, saida))
    luaL_error(l, "GPIO%d não está livre para %s (veja a tabela de pinos)", p, saida ? "saída" : "entrada");
  pinosUsados |= 1ULL << p;
  return p;
}

static int p_modo(lua_State *l) {
  const char *m = luaL_checkstring(l, 2);
  bool saida = !strcmp(m, "saida");
  int p = pinoChecado(l, saida);
  if (p >= 34 && strcmp(m, "entrada")) return luaL_error(l, "GPIO%d só aceita \"entrada\" (sem pull-up interno)", p);
  pinMode(p, saida ? OUTPUT : !strcmp(m, "pullup") ? INPUT_PULLUP : !strcmp(m, "pulldown") ? INPUT_PULLDOWN : INPUT);
  return 0;
}

static int p_escrever(lua_State *l) {
  int p = pinoChecado(l, true);
  digitalWrite(p, lua_toboolean(l, 2) && lua_tointeger(l, 2) != 0 ? HIGH : LOW);
  return 0;
}

static int p_ler(lua_State *l) {
  lua_pushinteger(l, digitalRead(pinoChecado(l, false)));
  return 1;
}

static int p_analogico(lua_State *l) {
  int p = pinoChecado(l, false);
  if (p < 32) return luaL_error(l, "leitura analógica só nos GPIO 34, 35, 36 e 39 (ADC1; o ADC2 não funciona com Wi-Fi)");
  lua_pushinteger(l, analogReadMilliVolts(p));
  return 1;
}

static int p_pwm(lua_State *l) {
  int p = pinoChecado(l, true);
  int freq = constrain((int)luaL_checkinteger(l, 2), 1, 40000);
  int duty = constrain((int)luaL_checkinteger(l, 3), 0, 255);
  int canal = 0;
  while (canal < (int)sizeof PINOS_SAIDA && PINOS_SAIDA[canal] != p) canal++;
  ledcSetup(canal, freq, 8);
  ledcAttachPin(p, canal);
  ledcWrite(canal, duty);
  return 0;
}

static void soltarPinos() {
  // Nunca mexer fora da lista: um GPIO de 6 a 11 derruba a flash e trava o chip até um reset pelo EN.
  for (int p = 0; p < 40; p++)
    if ((pinosUsados >> p & 1) && pinoPermitido(p, false)) {
      ledcDetachPin(p);
      pinMode(p, INPUT);
    }
  pinosUsados = 0;
}

// ---------------------------------------------------------------- som, tempo e sistema

static int s_bip(lua_State *l) { bip(constrain((int)luaL_optinteger(l, 1, 60), 1, 1000)); return 0; }
static int tm_ms(lua_State *l) { lua_pushinteger(l, millis()); return 1; }

static int tm_data(lua_State *l) {
  time_t t = time(nullptr);
  struct tm d;
  localtime_r(&t, &d);
  if (d.tm_year < 124) {  // relógio ainda não acertado pela internet
    lua_pushnil(l);
    return 1;
  }
  lua_createtable(l, 0, 7);
  auto campo = [l](const char *k, int v) {
    lua_pushinteger(l, v);
    lua_setfield(l, -2, k);
  };
  campo("ano", d.tm_year + 1900);
  campo("mes", d.tm_mon + 1);
  campo("dia", d.tm_mday);
  campo("hora", d.tm_hour);
  campo("min", d.tm_min);
  campo("seg", d.tm_sec);
  campo("semana", d.tm_wday);  // 0 = domingo
  return 1;
}

static int sis_sair(lua_State *) { sairPedido = true; return 0; }

static int sis_fps(lua_State *l) {
  quadroMs = 1000 / constrain((int)luaL_checkinteger(l, 1), 1, 20);
  return 0;
}

static int sis_info(lua_State *l) {
  lua_createtable(l, 0, 6);
  lua_pushstring(l, VERSAO);
  lua_setfield(l, -2, "versao");
  lua_pushstring(l, ipTexto().c_str());
  lua_setfield(l, -2, "ip");
  lua_pushinteger(l, ESP.getFreeHeap());
  lua_setfield(l, -2, "memoria");
  lua_pushinteger(l, usado);
  lua_setfield(l, -2, "memoriaPrograma");
  lua_pushboolean(l, sdOk);
  lua_setfield(l, -2, "sd");
  lua_pushstring(l, idAberto.c_str());
  lua_setfield(l, -2, "app");
  return 1;
}

static int l_print(lua_State *l) {
  String s;
  for (int i = 1, n = lua_gettop(l); i <= n; i++) {
    if (i > 1) s += ' ';
    s += luaL_tolstring(l, i, nullptr);
    lua_pop(l, 1);
  }
  registrar("[%s] %s", idAberto.c_str(), s.c_str());
  return 0;
}

#define MODULO(nome, ...)                                   \
  do {                                                      \
    static const luaL_Reg f[] = {__VA_ARGS__, {nullptr, nullptr}}; \
    lua_createtable(L, 0, sizeof f / sizeof *f - 1);        \
    luaL_setfuncs(L, f, 0);                                 \
    lua_setglobal(L, nome);                                 \
  } while (0)

static void abrirBibliotecas() {
  static const luaL_Reg libs[] = {{LUA_GNAME, luaopen_base},       {LUA_STRLIBNAME, luaopen_string},
                                  {LUA_TABLIBNAME, luaopen_table},  {LUA_MATHLIBNAME, luaopen_math},
                                  {LUA_UTF8LIBNAME, luaopen_utf8},  {LUA_COLIBNAME, luaopen_coroutine}};
  for (const luaL_Reg &b : libs) {
    luaL_requiref(L, b.name, b.func, 1);
    lua_pop(L, 1);
  }
  // Sem acesso a arquivos fora de `dados` e sem bytecode (que pode derrubar a máquina virtual).
  for (const char *n : {"dofile", "loadfile", "load"}) {
    lua_pushnil(L);
    lua_setglobal(L, n);
  }
  lua_getglobal(L, "string");
  lua_pushnil(L);
  lua_setfield(L, -2, "dump");
  lua_pop(L, 1);
  lua_register(L, "print", l_print);

  MODULO("tela", {"limpar", t_limpar}, {"cor", t_cor}, {"fonte", t_fonte}, {"texto", t_texto}, {"largura", t_largura},
         {"centro", t_centro}, {"ponto", t_ponto}, {"linha", t_linha}, {"caixa", t_caixa}, {"circulo", t_circulo});
  MODULO("entrada", {"texto", e_texto});
  MODULO("web", {"enviar", w_enviar});
  MODULO("dados", {"ler", d_ler}, {"gravar", d_gravar}, {"apagar", d_apagar}, {"lista", d_lista});
  MODULO("pino", {"modo", p_modo}, {"escrever", p_escrever}, {"ler", p_ler}, {"analogico", p_analogico},
         {"pwm", p_pwm});
  MODULO("som", {"bip", s_bip});
  MODULO("tempo", {"ms", tm_ms}, {"data", tm_data});
  MODULO("sistema", {"sair", sis_sair}, {"fps", sis_fps}, {"info", sis_info});
}

// ---------------------------------------------------------------- abrir e fechar

const char *appAberto() { return L ? idAberto.c_str() : nullptr; }

bool abrirApp(const String &id) {
  if (L) fecharApp();
  if (!idValido(id) || !sdOk) return false;
  String c = "/apps/" + id + "/main.lua";
  File f = SD.open(c);
  if (!f || f.size() > 48 * 1024) {
    aviso("Programa", f ? "main.lua maior que 48 KB" : "main.lua não encontrado");
    return false;
  }
  size_t n = f.size();
  char *codigo = (char *)malloc(n + 1);
  if (!codigo || f.read((uint8_t *)codigo, n) != n) {
    free(codigo);
    aviso("Programa", "Não consegui ler o main.lua");
    return false;
  }
  f.close();
  usado = 0;
  L = lua_newstate(alocar, nullptr);
  if (!L) {
    free(codigo);
    aviso("Programa", "Sem memória para abrir");
    return false;
  }
  idAberto = id;
  geracao++;
  quadroMs = 100;
  ultimoQuadro = 0;
  sairPedido = false;
  motivoErro = "";
  lua_sethook(L, gancho, LUA_MASKCOUNT, 1000);
  abrirBibliotecas();
  tela.setDrawColor(1);
  tela.setFont(u8g2_font_6x10_tf);
  tela.setFontPosTop();
  tela.clearBuffer();
  registrar("abrindo %s", id.c_str());
  lua_pushcfunction(L, comRastro);
  inicioChamada = millis();
  int r = luaL_loadbufferx(L, codigo, n, "@main.lua", "t");
  free(codigo);
  if (r == LUA_OK) r = lua_pcall(L, 0, 0, 1);
  if (r != LUA_OK) {
    motivoErro = lua_tostring(L, -1) ? lua_tostring(L, -1) : "erro ao carregar";
    sairPedido = true;
  } else {
    lua_settop(L, 0);
    chamar("iniciar", 0);
  }
  telaMudou();
  cuidarApps();  // erro já no início fecha na hora
  return L != nullptr;
}

void fecharApp(const char *motivo) {
  if (!L) return;
  if (!motivoErro.length()) chamar("parar", 0);  // se falhar, o erro aparece e o programa fecha do mesmo jeito
  lua_close(L);
  L = nullptr;
  soltarPinos();
  geracao++;
  String erro = motivoErro;
  motivoErro = "";
  registrar("%s fechado%s%s", idAberto.c_str(), motivo ? ": " : "", motivo ? motivo : "");
  if (erro.length()) {
    registrar("erro em %s: %s", idAberto.c_str(), erro.c_str());
    aviso(("Erro em " + idAberto).c_str(), erro.c_str());
  }
  idAberto = "";
  telaMudou();
}

void teclaApp(Tecla t, int n) {
  if (!L) return;
  if (t == Tecla::GIRA) {
    lua_pushstring(L, "gira");
    lua_pushinteger(L, n);
  } else {
    lua_pushstring(L, "clique");
    lua_pushinteger(L, 1);
  }
  chamar("tecla", 2);
  ultimoQuadro = 0;  // responde na hora
}

bool quadroApp() {
  if (!L || millis() - ultimoQuadro < quadroMs) return false;
  ultimoQuadro = millis();
  chamar("quadro", 0);
  return L != nullptr;
}

void mensagemApp(const char *json) {
  if (!L) return;
  JsonDocument j;
  if (deserializeJson(j, json)) return;
  jsonParaLua(L, j.as<JsonVariantConst>());
  chamar("mensagem", 1);
}

void cuidarApps() {
  if (L && sairPedido) fecharApp(motivoErro.length() ? "erro" : nullptr);
}
