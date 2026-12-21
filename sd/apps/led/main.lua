-- LED da placa (GPIO2): desligado, ligado ou piscando. Girar muda a velocidade; apertar troca o modo.
local LED = 2
local MODOS = { "desligado", "ligado", "piscando" }
local NOMES = { desligado = "Desligado", ligado = "Ligado", piscando = "Piscando" }
local modo, intervalo = "desligado", 500
local aceso, ultimo = false, 0

local function acender(v)
  aceso = v
  pino.escrever(LED, v and 1 or 0)
end

local function avisar()
  web.enviar({ modo = modo, intervalo = intervalo, aceso = aceso })
end

local function mudarModo(m)
  if not NOMES[m] then return end
  modo = m
  if m ~= "piscando" then acender(m == "ligado") end
  avisar()
end

function iniciar()
  pino.modo(LED, "saida")
  acender(false)
  sistema.fps(10)
end

function quadro()
  if modo == "piscando" and tempo.ms() - ultimo >= intervalo then
    ultimo = tempo.ms()
    acender(not aceso)
    avisar()
  end
  tela.limpar()
  tela.fonte("grande")
  tela.centro(0, "LED da placa")
  tela.circulo(64, 29, 9, aceso)
  tela.fonte("normal")
  tela.centro(42, NOMES[modo] .. (modo == "piscando" and (" " .. intervalo .. " ms") or ""))
  tela.fonte("pequena")
  tela.centro(56, modo == "piscando" and "gire: veloc. aperte: modo" or "aperte: trocar o modo")
end

function tecla(ev, n)
  if ev == "gira" then
    intervalo = math.max(100, math.min(2000, intervalo + n * 50))
    avisar()
  else
    for i, m in ipairs(MODOS) do
      if m == modo then return mudarModo(MODOS[i % #MODOS + 1]) end
    end
  end
end

-- Da página: { modo = "ligado" }, { intervalo = 300 } ou { pedir = "estado" }.
function mensagem(t)
  if t.intervalo then intervalo = math.max(100, math.min(2000, math.tointeger(t.intervalo) or 500)) end
  if t.modo then mudarModo(t.modo) else avisar() end
end

function parar()
  acender(false)
end
