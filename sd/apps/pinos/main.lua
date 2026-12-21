-- Pinos livres: lê os pinos que os módulos novos vão usar. Girar troca a página; a página web mostra tudo junto.
-- Os de entrada (34, 35, 36, 39) leem a tensão em mV; os outros ficam como entrada com pull-down (sem nada ligado: 0).
local ANALOGICOS = { 34, 35, 36, 39 }
local DIGITAIS = { 4, 5, 12, 15, 16, 17 }
local pagina, ultimo, leitura = 1, 0, { analogicos = {}, digitais = {} }

local function ler()
  for i, p in ipairs(ANALOGICOS) do leitura.analogicos[i] = { pino = p, mv = pino.analogico(p) } end
  for i, p in ipairs(DIGITAIS) do leitura.digitais[i] = { pino = p, nivel = pino.ler(p) } end
end

function iniciar()
  for _, p in ipairs(ANALOGICOS) do pino.modo(p, "entrada") end
  for _, p in ipairs(DIGITAIS) do pino.modo(p, "pulldown") end
  sistema.fps(5)
end

function quadro()
  if tempo.ms() - ultimo >= 400 then
    ultimo = tempo.ms()
    ler()
    web.enviar(leitura)
  end
  tela.limpar()
  tela.fonte("normal")
  tela.texto(2, 0, pagina == 1 and "Tensão (mV)" or "Nível digital")
  tela.texto(110, 0, pagina .. "/2")
  tela.linha(0, 11, 127, 11)
  if pagina == 1 then
    for i, a in ipairs(leitura.analogicos) do
      local y = 14 + (i - 1) * 12
      tela.texto(2, y, "GPIO" .. a.pino)
      tela.texto(48, y, string.format("%4d", a.mv))
      tela.caixa(78, y + 1, 48, 8)
      tela.caixa(78, y + 1, math.min(48, a.mv * 48 // 3300), 8, true)
    end
  else
    for i, d in ipairs(leitura.digitais) do
      local x, y = ((i - 1) % 2) * 64, 14 + ((i - 1) // 2) * 16
      tela.texto(x + 2, y, "GPIO" .. d.pino)
      tela.circulo(x + 52, y + 4, 4, d.nivel == 1)
    end
  end
end

function tecla(ev, n)
  if ev == "gira" or ev == "clique" then pagina = pagina % 2 + 1 end
end

function mensagem(t)
  web.enviar(leitura)
end
