-- Roda cada programa de sd/apps no PC, com módulos falsos que conferem os argumentos como o firmware (apps.cpp).
-- Uso (Lua 5.4 compilado com LUA_32BITS, como no ESP32; ver CLAUDE.md):  lua32 testes/apps.lua sd/apps
local pasta = arg[1] or "sd/apps"
local falhas, casos = 0, 0

local function conferir(ok, msg)
  casos = casos + 1
  if not ok then
    falhas = falhas + 1
    print("FALHOU " .. msg)
  end
end

-- Como luaL_checkinteger: aceita 3 e 3.0, recusa 2.5 e texto.
local function inteiro(v, nome)
  if math.type(v) == "integer" then return v end
  if math.type(v) == "float" and math.tointeger(v) then return math.tointeger(v) end
  error(("%s: esperava inteiro, veio %s (%s)"):format(nome, tostring(v), type(v)), 3)
end

local SAIDA = { [2] = true, [4] = true, [5] = true, [12] = true, [15] = true, [16] = true, [17] = true }
local ENTRADA = { [34] = true, [35] = true, [36] = true, [39] = true }
local LARGURA = { pequena = 5, normal = 6, grande = 7, enorme = 14, numeros = 20 }

local function rodar(id)
  local arquivo = io.open(pasta .. "/" .. id .. "/main.lua", "rb")
  if not arquivo then return end
  local codigo = arquivo:read("a")
  arquivo:close()

  local relogio, fonte, enviados, pendente, sairPedido, dados = 0, "normal", 0, nil, false, {}
  local comHora = true
  local env = {}
  for _, n in ipairs({ "assert", "error", "getmetatable", "ipairs", "next", "pairs", "pcall", "rawequal", "rawget",
    "rawlen", "rawset", "select", "setmetatable", "tonumber", "tostring", "type", "xpcall", "_VERSION",
    "collectgarbage" }) do env[n] = _G[n] end
  env.string = setmetatable({ dump = nil }, { __index = string })
  env.table, env.math, env.utf8, env.coroutine = table, math, utf8, coroutine
  env._G = env
  env.print = function() end

  env.tela = {
    limpar = function() end,
    cor = function(c) inteiro(c, "tela.cor") end,
    fonte = function(f) fonte = LARGURA[f or "normal"] and (f or "normal") or "normal" end,
    texto = function(x, y, s) inteiro(x, "tela.texto x"); inteiro(y, "tela.texto y"); tostring(s) end,
    largura = function(s)
      assert(type(s) == "string" or type(s) == "number", "tela.largura: esperava texto")
      return utf8.len(tostring(s)) * LARGURA[fonte]
    end,
    centro = function(y, s) inteiro(y, "tela.centro y"); tostring(s) end,
    ponto = function(x, y) inteiro(x, "tela.ponto"); inteiro(y, "tela.ponto") end,
    linha = function(a, b, c, d) for _, v in ipairs({ a, b, c, d }) do inteiro(v, "tela.linha") end end,
    caixa = function(x, y, w, h) for _, v in ipairs({ x, y, w, h }) do inteiro(v, "tela.caixa") end end,
    circulo = function(x, y, r) for _, v in ipairs({ x, y, r }) do inteiro(v, "tela.circulo") end end,
  }
  env.entrada = {
    texto = function(titulo, inicial, fn)
      assert(type(titulo) == "string" and type(fn) == "function", "entrada.texto(titulo, inicial, funcao)")
      pendente = fn
    end,
  }
  local function jsonavel(v, nivel)
    nivel = nivel or 0
    assert(nivel <= 8, "web.enviar: tabela funda demais")
    local t = type(v)
    assert(t ~= "function" and t ~= "userdata" and t ~= "thread", "web.enviar: valor que não vira JSON: " .. t)
    if t == "table" then for k, x in pairs(v) do jsonavel(x, nivel + 1) end end
  end
  env.web = { enviar = function(t) jsonavel(t); enviados = enviados + 1 end }
  local function nomeDado(n)
    assert(type(n) == "string" and #n > 0 and #n <= 32 and not n:find("%.%.") and not n:find("[^%w%._%-]"),
      "nome de arquivo inválido: " .. tostring(n))
    return n
  end
  env.dados = {
    ler = function(n) return dados[nomeDado(n)] end,
    gravar = function(n, s)
      assert(type(s) == "string" and #s <= 16 * 1024, "dados.gravar: texto até 16 KB")
      dados[nomeDado(n)] = s
      return true
    end,
    apagar = function(n) dados[nomeDado(n)] = nil return true end,
    lista = function() local r = {} for k in pairs(dados) do r[#r + 1] = k end return r end,
  }
  env.pino = {
    modo = function(p, m)
      p = inteiro(p, "pino.modo")
      assert(({ saida = 1, entrada = 1, pullup = 1, pulldown = 1 })[m], "pino.modo: modo inválido " .. tostring(m))
      if m == "saida" then assert(SAIDA[p], "GPIO" .. p .. " não está livre para saída")
      else assert(SAIDA[p] or ENTRADA[p], "GPIO" .. p .. " não está livre") end
      if p >= 34 then assert(m == "entrada", "GPIO" .. p .. " só aceita entrada") end
    end,
    escrever = function(p) assert(SAIDA[inteiro(p, "pino.escrever")], "pino.escrever: GPIO não livre") end,
    ler = function(p) p = inteiro(p, "pino.ler"); assert(SAIDA[p] or ENTRADA[p], "pino.ler: GPIO não livre") return 0 end,
    analogico = function(p) assert(ENTRADA[inteiro(p, "pino.analogico")], "pino.analogico: só 34, 35, 36, 39") return 1234 end,
    pwm = function(p, f, d) assert(SAIDA[inteiro(p, "pino.pwm")]); inteiro(f, "pino.pwm freq"); inteiro(d, "pino.pwm duty") end,
  }
  env.som = { bip = function(ms) if ms ~= nil then inteiro(ms, "som.bip") end end }
  env.tempo = {
    ms = function() return relogio end,
    data = function()
      if not comHora then return nil end
      return { ano = 2026, mes = 12, dia = 21, hora = 9, min = 5, seg = 7, semana = 1 }
    end,
  }
  env.sistema = {
    sair = function() sairPedido = true end,
    fps = function(n) inteiro(n, "sistema.fps") end,
    info = function() return { versao = "teste", ip = "", memoria = 100000, memoriaPrograma = 1000, sd = true, app = id } end,
  }

  -- Teto de instruções por chamada, como o limite de 300 ms do firmware.
  local function chamar(nome, ...)
    local f = rawget(env, nome)
    if type(f) ~= "function" then return true end
    local n = 0
    debug.sethook(function()
      n = n + 1
      if n > 2000 then error("demorou demais (laço sem fim?)") end
    end, "", 1000)
    local ok, err = pcall(f, ...)
    debug.sethook()
    conferir(ok, id .. ": " .. nome .. "(): " .. tostring(err))
    return ok
  end

  local carregado, err = load(codigo, "@" .. id .. "/main.lua", "t", env)
  conferir(carregado, id .. ": não compila: " .. tostring(err))
  if not carregado then return end
  conferir(pcall(carregado), id .. ": erro ao carregar")
  chamar("iniciar")
  local MSGS = { { pedir = "estado" }, { modo = "piscando" }, { intervalo = 300 }, { modo = "ligado" },
    { modo = "inexistente" }, { acao = "lista" }, { acao = "nova", texto = "comprar fio 2,5 mm²" },
    { acao = "nova", texto = string.rep("palavra ", 30) }, { acao = "apagar", indice = 1 }, { acao = "apagar", indice = 99 }, {} }
  for quadro = 1, 400 do
    relogio = relogio + 125
    if quadro == 200 then comHora = false end
    chamar("quadro")
    if quadro % 7 == 0 then chamar("tecla", "gira", (quadro % 3) - 1 == 0 and 3 or (quadro % 3) - 1) end
    if quadro % 23 == 0 then chamar("tecla", "clique", 1) end
    if quadro % 31 == 0 then chamar("mensagem", MSGS[(quadro // 31) % #MSGS + 1]) end
    if pendente then
      local fn = pendente
      pendente = nil
      local ok, e = pcall(fn, quadro % 2 == 0 and "nota digitada no encoder" or nil)
      conferir(ok, id .. ": resposta de entrada.texto: " .. tostring(e))
    end
    if sairPedido then break end
  end
  chamar("parar")
  print(("%-10s ok (%d mensagens para a página, %d arquivos de dados)"):format(id, enviados, (function()
    local n = 0 for _ in pairs(dados) do n = n + 1 end return n end)()))
end

for _, id in ipairs({ "cobrinha", "led", "notas", "pinos", "relogio" }) do rodar(id) end
print(("%d casos, %d falhas"):format(casos, falhas))
os.exit(falhas == 0 and 0 or 1)
