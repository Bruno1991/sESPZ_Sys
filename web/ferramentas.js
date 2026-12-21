'use strict';
// Hub de ferramentas do ESPZ: menu unificado montado a partir do catálogo do firmware (sistema.catalogo),
// dispondo todas as ferramentas (ESPZcrack, Pinos / LED da placa e futuras) no mesmo padrão visual XP.
const Ferramentas = (() => {
  let catalogo = null;
  let catalogoErro = null;

  function carregarCatalogo() {
    if (catalogo || carregarCatalogo.indo) return;
    carregarCatalogo.indo = true;
    catalogoErro = null;
    chamar('sistema', 'catalogo')
      .then((c) => { catalogo = (c && c.categorias) || []; carregarCatalogo.indo = false; render(); })
      .catch((err) => {
        carregarCatalogo.indo = false;
        catalogoErro = err?.message || 'Não foi possível carregar o catálogo do aparelho.';
        render();
      });
  }

  const inicio = () => (state.ferr ||= { tela: 'menu' });
  const render = () => { if (state.tab === 'ferramentas') drawPanel(); };
  const voltar = () => { inicio().tela = 'menu'; render(); };
  const ativa = (tela) => state.tab === 'ferramentas' && state.ferr && state.ferr.tela === tela;
  const abrir = (tela) => {
    inicio().tela = tela;
    if (state.tab !== 'ferramentas') {
      state.tab = 'ferramentas';
      drawFrame(true);
    }
    drawPanel();
  };

  function draw(panel) {
    const f = inicio();
    if (f.tela === 'espzcrack') {
      panel.append(el('div', { className: 'row' }, button('‹ Voltar ao hub', voltar, { cls: 'small' })));
      return drawCrack(panel);
    }
    if (f.tela === 'pinos') {
      panel.append(el('div', { className: 'row' }, button('‹ Voltar ao hub', voltar, { cls: 'small' })));
      return drawPinos(panel);
    }
    drawMenu(panel, f);
  }

  function drawMenu(panel, f) {
    if (catalogoErro) {
      panel.append(note('error', catalogoErro, button('Tentar novamente', () => {
        catalogoErro = null;
        carregarCatalogo();
        render();
      }, { ico: 'update', cls: 'small' })));
      return;
    }
    if (!catalogo) {
      carregarCatalogo();
      panel.append(el('p', { className: 'muted' }, 'Carregando as ferramentas do aparelho…'));
      return;
    }
    let exibiu = false;
    for (const cat of catalogo) {
      const itens = cat.ferramentas || [];
      if (!itens.length) continue;
      exibiu = true;
      const grade = el('div', { className: 'ferr-grade' }, itens.map((ferr) =>
        el('button', { type: 'button', className: 'ferr-cartao', onclick: () => { f.tela = ferr.id; render(); } },
          icon(ferr.icone || cat.icone, true),
          el('div', {}, el('b', {}, ferr.titulo), el('span', { className: 'muted' }, ferr.descricao)))));
      panel.append(fieldset(cat.nome, grade));
    }
    if (!exibiu) panel.append(el('p', { className: 'empty' }, 'Nenhuma ferramenta disponível no aparelho.'));
    panel.append(note('info', 'As ferramentas rodam no ESP; o aplicativo só exibe a tela e guarda os dados. Use somente em aparelhos e redes seus.'));
  }

  return { draw, ativa, abrir };
})();
