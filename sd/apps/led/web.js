'use strict';
const NOMES = { desligado: 'Desligado', ligado: 'Ligado', piscando: 'Piscando' };
const intervalo = document.getElementById('intervalo');
for (const b of document.querySelectorAll('[data-modo]')) b.addEventListener('click', () => espz.enviar({ modo: b.dataset.modo }));
intervalo.addEventListener('input', () => { document.getElementById('ms').textContent = intervalo.value; });
intervalo.addEventListener('change', () => espz.enviar({ intervalo: Number(intervalo.value) }));
espz.receber((t) => {
  document.getElementById('estado').textContent = `${NOMES[t.modo]} · LED ${t.aceso ? 'aceso' : 'apagado'}`;
  for (const b of document.querySelectorAll('[data-modo]')) b.classList.toggle('primary', b.dataset.modo === t.modo);
  if (document.activeElement !== intervalo) { intervalo.value = t.intervalo; document.getElementById('ms').textContent = t.intervalo; }
});
espz.enviar({ pedir: 'estado' });
