-- Cobrinha: girar para a direita vira à direita, para a esquerda vira à esquerda; apertar pausa (ou recomeça).
local C, COLS, LINHAS, TOPO = 4, 32, 14, 8     -- células de 4 px abaixo da linha de pontos
local DIRS = { { 1, 0 }, { 0, 1 }, { -1, 0 }, { 0, -1 } }  -- direita, baixo, esquerda, cima (sentido horário)
local corpo, dir, virar, comida, pontos, vivo, pausado, recorde

local function ocupado(x, y)
  for _, p in ipairs(corpo) do
    if p[1] == x and p[2] == y then return true end
  end
  return false
end

local function sortearComida()
  repeat
    comida = { math.random(0, COLS - 1), math.random(0, LINHAS - 1) }
  until not ocupado(comida[1], comida[2])
end

local function novoJogo()
  corpo = { { 6, 7 }, { 5, 7 }, { 4, 7 } }
  dir, virar, pontos, vivo, pausado = 1, 0, 0, true, false
  sortearComida()
end

local function passo()
  if virar ~= 0 then  -- uma curva por passo; giros a mais ficam para os próximos
    local s = virar > 0 and 1 or -1
    dir = (dir - 1 + s) % 4 + 1
    virar = virar - s
  end
  local x, y = corpo[1][1] + DIRS[dir][1], corpo[1][2] + DIRS[dir][2]
  if x < 0 or x >= COLS or y < 0 or y >= LINHAS or ocupado(x, y) then
    vivo = false
    som.bip(250)
    if pontos > recorde then
      recorde = pontos
      dados.gravar("recorde", tostring(recorde))
    end
    return
  end
  table.insert(corpo, 1, { x, y })
  if x == comida[1] and y == comida[2] then
    pontos = pontos + 1
    som.bip(15)
    sortearComida()
  else
    table.remove(corpo)
  end
end

function iniciar()
  math.randomseed(tempo.ms())
  recorde = tonumber(dados.ler("recorde") or "0") or 0
  sistema.fps(8)
  novoJogo()
end

function quadro()
  if vivo and not pausado then passo() end
  tela.limpar()
  tela.fonte("pequena")
  tela.texto(0, 0, "Pontos " .. pontos)
  local r = "Recorde " .. recorde
  tela.texto(126 - tela.largura(r), 0, r)
  tela.linha(0, TOPO - 1, 127, TOPO - 1)
  for _, p in ipairs(corpo) do tela.caixa(p[1] * C, TOPO + p[2] * C, C - 1, C - 1, true) end
  tela.caixa(comida[1] * C, TOPO + comida[2] * C, C - 1, C - 1)
  if not vivo or pausado then
    tela.cor(0)
    tela.caixa(14, 20, 100, 30, true)
    tela.cor(1)
    tela.caixa(14, 20, 100, 30)
    tela.fonte("normal")
    tela.centro(24, vivo and "Pausado" or ("Fim! " .. pontos .. " pontos"))
    tela.fonte("pequena")
    tela.centro(38, vivo and "aperte para continuar" or "aperte para jogar")
  end
end

function tecla(ev, n)
  if ev == "gira" then
    if vivo and not pausado then virar = math.max(-2, math.min(2, virar + n)) end
  elseif not vivo then
    novoJogo()
  else
    pausado = not pausado
  end
end
