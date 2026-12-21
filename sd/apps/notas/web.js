'use strict';
const lista = document.getElementById('lista');
const texto = document.getElementById('texto');
document.getElementById('nova').addEventListener('submit', (event) => {
  event.preventDefault();
  if (texto.value.trim()) espz.enviar({ acao: 'nova', texto: texto.value });
  texto.value = '';
});
espz.receber((t) => {
  if (!Array.isArray(t.notas)) return;
  lista.replaceChildren(...t.notas.map((nota, i) => {
    const li = document.createElement('li');
    const span = document.createElement('span');
    span.textContent = nota;
    const apagar = document.createElement('button');
    apagar.type = 'button';
    apagar.textContent = 'Apagar';
    apagar.addEventListener('click', () => espz.enviar({ acao: 'apagar', indice: i + 1 }));
    li.append(span, apagar);
    return li;
  }));
  if (!t.notas.length) lista.innerHTML = '<li class="muted">Nenhuma nota ainda.</li>';
});
espz.enviar({ acao: 'lista' });
