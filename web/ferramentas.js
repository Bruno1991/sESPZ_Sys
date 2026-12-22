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

  // Ferramentas do app (sempre presentes; não vêm do catálogo do firmware). O Key DB guarda dados no aparelho
  // (capturas) e, no PC, também as senhas quebradas — por isso aparece nos dois.
  const categoriasApp = () => [{
    nome: 'Dados', icone: 'notepad', ferramentas: [
      { id: 'keydb', titulo: 'Key DB', icone: 'notepad',
        descricao: 'Galeria das suas redes: o .hc22000 de cada captura e, no PC, a senha recuperada pelo Crack.' },
    ],
  }];

  // Ferramentas de PC (só no servidor do PC): não vêm do catálogo do firmware, o app as acrescenta ao menu.
  const categoriasPc = () => (window.__ESPZ_PC__ !== true ? [] : [{
    nome: 'Ferramentas do PC', icone: 'disk', ferramentas: [
      { id: 'wordlist', titulo: 'Gerador de wordlist', icone: 'disk',
        descricao: 'Combina números, letras e caracteres que você escolher numa wordlist, para mirar o padrão da sua senha.' },
      { id: 'hashcat', titulo: 'Crack (hashcat)', icone: 'key',
        descricao: 'Quebra o .hc22000 de uma captura sua com a wordlist escolhida, no hashcat do PC. Só na sua rede.' },
    ],
  }]);

  function draw(panel) {
    const f = inicio();
    const telas = { espzcrack: drawCrack, pinos: drawPinos, hashcat: drawHashcatTool, wordlist: drawWordlist, keydb: drawKeyDb };
    const fn = telas[f.tela];
    if (fn) {
      panel.append(el('div', { className: 'row' }, button('‹ Voltar ao hub', voltar, { cls: 'small' })));
      return fn(panel);
    }
    drawMenu(panel, f);
  }

  function drawMenu(panel, f) {
    // Ferramentas do app (Key DB) e de PC não dependem do ESP: aparecem mesmo sem o catálogo carregado.
    for (const cat of [...(catalogo || []), ...categoriasApp(), ...categoriasPc()]) {
      const itens = cat.ferramentas || [];
      if (!itens.length) continue;
      const grade = el('div', { className: 'ferr-grade' }, itens.map((ferr) =>
        el('button', { type: 'button', className: 'ferr-cartao', onclick: () => { f.tela = ferr.id; render(); } },
          icon(ferr.icone || cat.icone, true),
          el('div', {}, el('b', {}, ferr.titulo), el('span', { className: 'muted' }, ferr.descricao)))));
      panel.append(fieldset(cat.nome, grade));
    }
    // Estado do catálogo do ESP (só as ferramentas nativas dependem dele).
    if (catalogoErro) {
      panel.append(note('error', catalogoErro, button('Tentar novamente', () => {
        catalogoErro = null;
        carregarCatalogo();
        render();
      }, { ico: 'update', cls: 'small' })));
    } else if (!catalogo) {
      carregarCatalogo();
      panel.append(el('p', { className: 'muted' }, 'Carregando as ferramentas do aparelho…'));
    }
    panel.append(note('info', 'As ferramentas de rede/pinos rodam no ESP; o app exibe a tela e guarda os dados. Use somente em aparelhos e redes seus.'));
  }

  return { draw, ativa, abrir };
})();
