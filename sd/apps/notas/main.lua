-- Notas: uma por linha em dados/notas.txt. No display: girar escolhe, apertar abre (ou cria em "Nova nota").
-- Na nota aberta: girar rola, apertar volta. A página lista, cria e apaga.
local notas, sel, aberta, rolagem = {}, 1, nil, 0

local function carregar()
  notas = {}
  for linha in (dados.ler("notas.txt") or ""):gmatch("[^\n]+") do notas[#notas + 1] = linha end
end

local function gravar()
  dados.gravar("notas.txt", table.concat(notas, "\n"))
  web.enviar({ notas = notas })
end

local function nova(texto)
  texto = texto and texto:gsub("[\r\n]+", " "):gsub("^%s+", ""):gsub("%s+$", "")
  if texto and #texto > 0 then
    table.insert(notas, 1, texto)
    gravar()
  end
end

-- Quebra o texto em linhas de até `n` letras, sem cortar palavras quando dá.
local function quebrar(texto, n)
  local linhas, atual = {}, ""
  for palavra in texto:gmatch("%S+") do
    while utf8.len(palavra) > n do
      if #atual > 0 then linhas[#linhas + 1] = atual; atual = "" end
      local corte = utf8.offset(palavra, n + 1)
      linhas[#linhas + 1] = palavra:sub(1, corte - 1)
      palavra = palavra:sub(corte)
    end
    if #atual == 0 then atual = palavra
    elseif utf8.len(atual) + 1 + utf8.len(palavra) <= n then atual = atual .. " " .. palavra
    else linhas[#linhas + 1] = atual; atual = palavra end
  end
  if #atual > 0 then linhas[#linhas + 1] = atual end
  return linhas
end

function iniciar()
  carregar()
end

function quadro()
  tela.limpar()
  tela.fonte("normal")
  if aberta then
    local linhas = quebrar(notas[aberta] or "", 21)
    rolagem = math.max(0, math.min(rolagem, #linhas - 5))
    for i = 1, 5 do
      local l = linhas[i + rolagem]
      if l then tela.texto(0, (i - 1) * 12 + 2, l) end
    end
    if #linhas > 5 then tela.caixa(126, 2 + rolagem * 58 // #linhas, 2, math.max(4, 5 * 58 // #linhas), true) end
    return
  end
  tela.texto(2, 0, "Notas (" .. #notas .. ")")
  tela.linha(0, 11, 127, 11)
  local total = #notas + 1
  local topo = math.max(0, math.min(sel - 3, total - 4))
  for i = topo + 1, math.min(total, topo + 4) do
    local y = 13 + (i - topo - 1) * 12
    local nome = i == 1 and "+ Nova nota" or notas[i - 1]
    if utf8.len(nome) > 20 then nome = nome:sub(1, utf8.offset(nome, 20) - 1) .. ".." end
    if i == sel then tela.caixa(0, y, 128, 12, true); tela.cor(0) end
    tela.texto(2, y + 1, nome)
    tela.cor(1)
  end
end

function tecla(ev, n)
  if aberta then
    if ev == "gira" then rolagem = rolagem + n else aberta = nil end
    return
  end
  if ev == "gira" then
    sel = math.max(1, math.min(#notas + 1, sel + n))
  elseif sel == 1 then
    entrada.texto("Nova nota", "", nova)
  else
    aberta, rolagem = sel - 1, 0
  end
end

-- Da página: { acao = "lista" }, { acao = "nova", texto = "..." } ou { acao = "apagar", indice = 1 }.
function mensagem(t)
  if t.acao == "nova" then
    nova(t.texto)
  elseif t.acao == "apagar" and notas[t.indice] then
    table.remove(notas, t.indice)
    aberta = nil
    sel = math.min(sel, #notas + 1)
    gravar()
  else
    web.enviar({ notas = notas })
  end
end
