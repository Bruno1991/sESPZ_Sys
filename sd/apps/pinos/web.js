'use strict';
function cartao(titulo, valor) {
  const f = document.createElement('div');
  f.style.minWidth = '110px';
  const t = document.createElement('div');
  t.className = 'muted';
  t.textContent = titulo;
  const v = document.createElement('div');
  v.className = 'grande';
  v.textContent = valor;
  f.append(t, v);
  return f;
}
espz.receber((t) => {
  document.getElementById('analogicos').replaceChildren(...(t.analogicos || []).map((a) => cartao(`GPIO${a.pino}`, `${a.mv} mV`)));
  document.getElementById('digitais').replaceChildren(...(t.digitais || []).map((d) => cartao(`GPIO${d.pino}`, String(d.nivel))));
});
espz.enviar({ pedir: 'leitura' });
