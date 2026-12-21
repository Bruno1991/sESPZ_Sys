-- Relógio: hora de Rondônia (UTC-4), acertada pela internet quando o Wi-Fi conecta.
local SEMANA = { "domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado" }
local MESES = { "jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez" }

function iniciar()
  sistema.fps(4)
end

function quadro()
  tela.limpar()
  local d = tempo.data()
  if not d then
    tela.fonte("grande")
    tela.centro(10, "Sem hora")
    tela.fonte("normal")
    tela.centro(32, "conecte o Wi-Fi para")
    tela.centro(44, "acertar pela internet")
    return
  end
  tela.fonte("numeros")
  local hm = string.format("%02d:%02d", d.hora, d.min)
  local w = tela.largura(hm)
  tela.texto((128 - w - 16) // 2, 2, hm)
  tela.fonte("grande")
  tela.texto((128 - w - 16) // 2 + w + 3, 20, string.format("%02d", d.seg))
  tela.fonte("normal")
  tela.centro(42, SEMANA[d.semana + 1])
  tela.centro(53, string.format("%d de %s de %d", d.dia, MESES[d.mes], d.ano))
end
