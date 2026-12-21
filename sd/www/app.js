'use strict';
// Painel do ESPZ. Mesma moldura e mesmos componentes do Craft Panel (tema XP), adaptados ao aparelho.
const $ = (id) => document.getElementById(id);
const TABS = [['tela', 'Aparelho', 'tela'], ['programa', 'Página do programa', 'programa'], ['arquivos', 'Arquivos', 'pasta'],
  ['console', 'Console', 'terminal'], ['sistema', 'Sistema', 'gear']];
// A aba da página só existe quando o programa aberto tem web.html.
const tabsOf = () => TABS.filter(([id]) => id !== 'programa' || appWeb());
const state = { estado: null, current: null, tab: 'tela', drawn: '', notes: [], log: [], pin: '', ws: null, files: null };
let uid = 0;

// Pinagem do ESP32 DevKit V1 com o display RepRap. Igual à tabela do CLAUDE.md: ao mudar uma, mude a outra.
const PINOS = [
  [18, 'Tela E (ST7920)', 'ocupado'], [19, 'Tela R/W', 'ocupado'], [21, 'Tela RS', 'ocupado'],
  [25, 'SD SCK · barramento SPI compartilhável', 'ocupado'], [32, 'SD MISO · barramento SPI', 'ocupado'],
  [26, 'SD MOSI · barramento SPI', 'ocupado'], [33, 'SD CS', 'ocupado'],
  [14, 'Encoder A', 'ocupado'], [13, 'Encoder B', 'ocupado'], [22, 'Botão do encoder', 'ocupado'],
  [27, 'Segundo botão do display (não confirmado)', 'ocupado'], [23, 'Buzzer', 'ocupado'],
  [2, 'LED azul da placa · reservado: emissor infravermelho', 'livre'],
  [4, 'Livre · reservado: CC1101 GDO0 (sub-GHz)', 'livre'], [5, 'Livre · reservado: CC1101 CS (sub-GHz)', 'livre'],
  [16, 'Livre · reservado: I²C SDA (PN532 NFC)', 'livre'], [17, 'Livre · reservado: I²C SCL (PN532 NFC)', 'livre'],
  [12, 'Livre · cuidado: em 1 no boot impede a partida', 'reserva'], [15, 'Livre · pino de boot', 'reserva'],
  [34, 'Só entrada · reservado: tensão da bateria', 'livre'], [35, 'Só entrada · reservado: CC1101 GDO2', 'livre'],
  [36, 'Só entrada · reservado: receptor infravermelho', 'livre'], [39, 'Só entrada · reservado: RFID 125 kHz (RDM6300)', 'livre'],
  [0, 'Botão BOOT da placa', 'ocupado'], [1, 'Serial USB TX', 'ocupado'], [3, 'Serial USB RX', 'ocupado'],
  ['6–11', 'Memória flash interna', 'ocupado']];

// ---------- construção de elementos ----------
// Todo texto entra por textContent: nomes de programas e linhas do console não viram HTML.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== ''));
  return node;
}

function icon(name, big) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'ico' + (big ? ' big' : ''));
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', 'icons.svg#' + name);
  svg.append(use);
  return svg;
}

const button = (label, onclick, { ico, cls = '', disabled = false, title } = {}) =>
  el('button', { type: 'button', className: cls, disabled, title, onclick }, ico ? icon(ico) : null, label);

function dropdown(props, options, value) {
  const list = options.map((o) => (Array.isArray(o) ? o : [o, o]));
  if (value !== undefined && !list.some(([v]) => v === value)) list.unshift([value, value || '(vazio)']);
  const select = el('select', props, list.map(([v, label]) => el('option', { value: v, selected: v === value }, label)));
  const wrap = el('div', { className: 'dropdown' }, select, el('div', { className: 'dropdown-button' }));
  return { wrap, select };
}

const fieldset = (title, ...children) => el('fieldset', {}, el('legend', {}, title), ...children);
const note = (ico, text, ...actions) => el('div', { className: 'note' }, icon(ico), el('div', {}, text), ...actions);
const fmt = (v) => (typeof v === 'number' ? v.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) : String(v ?? '-'));
const pairs = (rows) => el('dl', {}, rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, fmt(v))]));
const kb = (n) => `${fmt(n / 1024)} KB`;

// ---------- janelas de diálogo ----------
function openBox(title, build) {
  return new Promise((resolve) => {
    const box = el('dialog', { className: 'window active box', 'aria-label': title });
    const done = (value) => { box.close(); box.remove(); resolve(value); };
    box.append(el('div', { className: 'title-bar' }, el('div', { className: 'title-bar-text' }, title),
      el('div', { className: 'title-bar-buttons' }, el('button', { type: 'button', 'data-close': '', 'aria-label': 'Fechar', onclick: () => done(null) }))),
    el('div', { className: 'window-body' }, build(done)));
    box.addEventListener('cancel', (event) => { event.preventDefault(); done(null); });
    document.body.append(box);
    box.showModal();
    (box.querySelector('[data-focus]') || box.querySelector('.window-body button'))?.focus();
  });
}

const message = (title, text, ico) => openBox(title, (done) => [
  el('div', { className: 'ask' }, icon(ico, true), el('div', {}, text)),
  el('div', { className: 'buttons' }, button('OK', () => done(true), { cls: 'primary' }))]);
const showError = (err) => message('ESPZ', err.message || String(err), 'error');
const ask = (title, text, yes, ico = 'question') => openBox(title, (done) => [
  el('div', { className: 'ask' }, icon(ico, true), el('div', {}, text)),
  el('div', { className: 'buttons' }, button(yes, () => done(true), { cls: ico === 'kill' ? '' : 'primary' }),
    el('button', { type: 'button', 'data-focus': '', onclick: () => done(null) }, 'Cancelar'))]);

// ---------- balões ----------
function balloon(text, ico = 'ok', ms = 6000) {
  const item = { text, ico };
  state.notes.push(item);
  drawBalloons();
  setTimeout(() => { state.notes = state.notes.filter((n) => n !== item); drawBalloons(); }, ms);
}

function drawBalloons() {
  const close = (n) => el('button', { type: 'button', 'aria-label': 'Fechar aviso', onclick: () => { state.notes = state.notes.filter((x) => x !== n); drawBalloons(); } }, '×');
  $('balloons').replaceChildren(...state.notes.map((n) => el('div', { className: 'balloon' }, icon(n.ico), el('div', {}, n.text), close(n))));
}

// ---------- API e WebSocket ----------
async function api(method, path, body, raw) {
  const res = await fetch('/api' + path, {
    method,
    headers: { 'X-Pin': state.pin, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { showLogin('PIN recusado.'); throw new Error('PIN recusado.'); }
  if (!res.ok) throw new Error(data.erro || 'Erro ' + res.status);
  return data;
}

// Ações vão pelo WebSocket quando ele está aberto; senão, pela API.
function send(msg) {
  if (state.ws?.readyState === WebSocket.OPEN) state.ws.send(JSON.stringify(msg));
  else api('POST', '/pedido', msg).catch(showError);
}
const key = (ev, n) => send({ t: 'tecla', ev, n });

function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  state.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ t: 'entrar', pin: state.pin }));
  ws.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) return drawScreen(new Uint8Array(event.data));
    const m = JSON.parse(event.data);
    if (m.t === 'entrou') {
      if (m.ok) return;
      ws.onclose = null;
      ws.close();
      showLogin({ pin: 'PIN errado.', bloqueado: 'Muitas tentativas: espere 1 minuto.', cheio: 'Já há 6 páginas abertas.' }[m.erro] || 'Não entrou.');
    } else if (m.t === 'estado') onState(m);
    else if (m.t === 'log') addLog(m.linha);
    else if (m.t === 'app' && m.id === state.estado?.app) $('app-frame')?.contentWindow?.postMessage({ espz: 'app', dados: m.dados }, location.origin);
  };
  ws.onclose = () => {
    if (state.ws !== ws) return;
    state.ws = null;
    $('status-conexao') && ($('status-conexao').textContent = 'Sem conexão: tentando de novo…');
    setTimeout(connect, 2000);
  };
}

// A página do programa (dentro do quadro) conversa com o programa no aparelho por aqui; veja ponte.js.
addEventListener('message', (event) => {
  if (event.origin !== location.origin || event.source !== $('app-frame')?.contentWindow) return;
  if (event.data?.espz === 'app') send({ t: 'app', dados: event.data.dados });
});

// ---------- entrada ----------
function showLogin(error) {
  $('app').hidden = true;
  $('login').hidden = false;
  $('login-erro').hidden = !error;
  $('login-erro').textContent = error || '';
  $('login-pin').focus();
}

function login(pin) {
  state.pin = pin;
  sessionStorage.setItem('espz-pin', pin);
  $('login').hidden = true;
  $('app').hidden = false;
  if (state.ws) { state.ws.onclose = null; state.ws.close(); }
  connect();
}

$('login').addEventListener('submit', (event) => { event.preventDefault(); login($('login-pin').value.trim()); });

function logout() {
  sessionStorage.removeItem('espz-pin');
  state.pin = '';
  if (state.ws) { state.ws.onclose = null; state.ws.close(); state.ws = null; }
  showLogin();
}

// ---------- estado ----------
const apps = () => state.estado?.apps || [];
const current = () => apps().find((a) => a.id === state.current);
const running = () => apps().find((a) => a.id === state.estado?.app);
const appWeb = () => running()?.web;

function onState(e) {
  const before = state.estado;
  state.estado = e;
  if (!current()) state.current = e.app || apps()[0]?.id || null;
  if (e.app && e.app !== before?.app) state.current = e.app;
  if (!tabsOf().some(([id]) => id === state.tab)) state.tab = 'tela';
  if (before && e.versaoApps !== before.versaoApps) state.files = null;
  drawFrame();
  const live = { tela: [e.texto, e.app], programa: [e.app], arquivos: [e.versaoApps, state.files], console: [], sistema: [e.ip, e.rede, e.sd, e.versao] }[state.tab];
  const k = JSON.stringify([state.tab, state.current, ...live]);
  if (k !== state.drawn) { state.drawn = k; drawPanel(); }
  else if (state.tab === 'sistema') drawLiveSystem();
}

const redraw = () => { state.drawn = ''; if (state.estado) onState(state.estado); };
const go = (tab) => { state.tab = tab; redraw(); };

// ---------- moldura: tarefas, abas e barra de status ----------
function drawFrame() {
  const e = state.estado;
  const a = current();
  const k = JSON.stringify([apps(), state.current, state.tab, e.app, e.ip, e.rede, e.sd, tabsOf().length]);
  if (k === drawFrame.key) return updateStatus();
  drawFrame.key = k;
  const link = (label, ico, onclick, enabled = true) => el('button', { type: 'button', className: 'link', disabled: !enabled, onclick }, icon(ico), label);
  const group = (title, cls, ...children) => el('section', { className: 'group ' + cls }, el('h2', {}, title), el('div', {}, ...children));
  const groups = [group('Meus programas', 'servers',
    ...apps().map((x) => el('button', { type: 'button', className: 'link', 'aria-current': String(x.id === state.current),
      title: x.id === e.app ? 'Aberto no aparelho' : x.descricao || x.nome,
      onclick: () => { state.current = x.id; redraw(); } }, el('span', { className: 'lamp ' + (x.id === e.app ? 'aberto' : '') }), x.nome)),
    apps().length ? null : el('p', { className: 'muted' }, e.sd ? 'Nenhum programa em /apps.' : 'Cartão SD não lido.'),
    link('Enviar programa…', 'plus', sendApp, e.sd))];
  if (a) {
    const open = a.id === e.app;
    groups.push(group('Tarefas', 'tasks',
      open ? link('Fechar programa', 'stop', () => send({ t: 'fechar' })) : link('Abrir no aparelho', 'play', () => send({ t: 'abrir', id: a.id })),
      a.web && open ? link('Ver a página dele', 'programa', () => go('programa')) : null,
      link('Ver arquivos', 'pasta', () => go('arquivos')),
      link('Apagar programa', 'trash', () => removeApp(a), !open)));
    groups.push(group('Detalhes', 'details', el('dl', {},
      el('dt', {}, 'Estado'), el('dd', {}, open ? 'Aberto' : 'Fechado'),
      el('dt', {}, 'Pasta'), el('dd', {}, '/apps/' + a.id),
      el('dt', {}, 'Versão'), el('dd', {}, a.versao || '-'),
      el('dt', {}, 'Página'), el('dd', {}, a.web ? 'Tem web.html' : 'Só no display'))));
  }
  groups.push(group('Painel', 'panel', link('Sair', 'key', logout)));
  const focused = document.activeElement?.closest('#pane') ? document.activeElement.textContent : null;
  $('pane').replaceChildren(...groups);
  if (focused) [...$('pane').querySelectorAll('button')].find((b) => b.textContent === focused)?.focus();

  const tabFocus = document.activeElement?.closest('#tabs');
  $('tabs').replaceChildren(...tabsOf().map(([id, label, ico]) => el('button', { type: 'button', role: 'tab', id: 'tab-' + id, 'aria-controls': 'panel',
    'aria-selected': String(id === state.tab), tabIndex: id === state.tab ? 0 : -1, onclick: () => go(id) }, icon(ico), label)));
  if (tabFocus) $('tab-' + state.tab)?.focus();
  $('panel').setAttribute('aria-labelledby', 'tab-' + state.tab);
  $('title').textContent = running() ? `${running().nome} - ESPZ` : 'ESPZ';
  const leave = button('Sair', logout, { cls: 'small leave' });
  $('status').replaceChildren(el('span', { id: 'status-app' }), el('span', { id: 'status-mem' }),
    el('span', { className: 'fill', id: 'status-conexao' }), leave);
  updateStatus();
}

function updateStatus() {
  const e = state.estado;
  $('status-app').textContent = running() ? `Programa: ${running().nome}` : 'Nenhum programa aberto';
  $('status-mem').textContent = `Memória livre: ${kb(e.memoria)}`;
  $('status-conexao').textContent = e.ip ? `ESPZ ${e.versao} · ${e.rede} · ${e.ip}` : `ESPZ ${e.versao}`;
}

$('tabs').addEventListener('keydown', (event) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  const tabs = tabsOf();
  const i = tabs.findIndex(([id]) => id === state.tab);
  go(tabs[(i + step + tabs.length) % tabs.length][0]);
});

function drawPanel() {
  const panel = $('panel');
  panel.replaceChildren();
  ({ tela: drawDevice, programa: drawAppPage, arquivos: drawFiles, console: drawConsole, sistema: drawSystem })[state.tab](panel);
}

// ---------- aba Aparelho: o display e o encoder na página ----------
const screen = { buf: null, ctx: null, image: null };

function drawScreen(buf) {
  if (buf) screen.buf = buf;
  if (!screen.ctx || !screen.buf || screen.buf.length < 1024) return;
  const px = screen.image.data;
  // Mesmo formato do buffer do ST7920 no U8g2: 16 bytes por linha, bit 7 à esquerda.
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 128; x++) {
      const on = screen.buf[y * 16 + (x >> 3)] >> (7 - (x & 7)) & 1;
      const i = (y * 128 + x) * 4;
      px[i] = on ? 235 : 42; px[i + 1] = on ? 240 : 79; px[i + 2] = on ? 255 : 214; px[i + 3] = 255;
    }
  }
  screen.ctx.putImageData(screen.image, 0, 0);
}

function drawDevice(panel) {
  const e = state.estado;
  const canvas = el('canvas', { width: 128, height: 64, tabIndex: 0, 'aria-label': 'Display do aparelho: setas giram, Enter aperta, Esc segura' });
  screen.ctx = canvas.getContext('2d');
  screen.image = screen.ctx.createImageData(128, 64);
  drawScreen();
  canvas.addEventListener('keydown', (event) => {
    const map = { ArrowUp: ['gira', -1], ArrowLeft: ['gira', -1], ArrowDown: ['gira', 1], ArrowRight: ['gira', 1], Enter: ['clique'], ' ': ['clique'], Escape: ['segura'], Backspace: ['segura'] };
    const k = map[event.key];
    if (!k) return;
    event.preventDefault();
    key(...k);
  });
  let wheel = 0;
  canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    wheel += event.deltaY;
    if (Math.abs(wheel) >= 60) { key('gira', Math.sign(wheel)); wheel = 0; }
  }, { passive: false });
  canvas.addEventListener('click', () => canvas.focus());

  const lcd = el('div', { className: 'lcd' }, canvas,
    el('div', { className: 'knob' }, button('◀', () => key('gira', -1), { title: 'Girar para a esquerda' }),
      button('Apertar', () => key('clique'), { cls: 'primary' }), button('▶', () => key('gira', 1), { title: 'Girar para a direita' }),
      button('Segurar', () => key('segura'), { title: 'Voltar ou fechar o programa' })),
    el('small', {}, 'Teclado com o display selecionado: setas giram, Enter aperta, Esc segura. A roda do mouse também gira.'));

  const side = el('div', {});
  if (e.texto) {
    const senha = e.texto.titulo.startsWith('Senha');
    const input = el('input', { type: senha ? 'password' : 'text', value: senha ? '' : e.texto.valor, maxLength: 63, 'aria-label': e.texto.titulo, autocomplete: 'off' });
    side.append(fieldset('O aparelho pede um texto', el('form', { className: 'texto-aparelho', onsubmit: (event) => { event.preventDefault(); send({ t: 'texto', valor: input.value }); } },
      el('p', {}, e.texto.titulo), input,
      el('div', { className: 'buttons' }, el('button', { type: 'submit', className: 'primary' }, 'Enviar'), button('Cancelar', () => key('segura'))))));
    setTimeout(() => input.focus());
  }
  const a = running();
  side.append(a
    ? note('play', `Aberto no aparelho: ${a.nome}. Segure o botão (ou Esc) para fechar.`, a.web ? button('Ver a página dele', () => go('programa')) : null)
    : note('info', 'Nenhum programa aberto. Escolha um no display ou em Meus programas.'));
  const sel = current();
  if (sel) {
    side.append(el('div', { className: 'hero' }, icon('programa', true), el('div', {}, el('h2', {}, sel.nome), el('p', { className: 'muted' }, sel.descricao || 'Sem descrição.')),
      sel.id === e.app ? button('Fechar', () => send({ t: 'fechar' }), { ico: 'stop' }) : button('Abrir', () => send({ t: 'abrir', id: sel.id }), { ico: 'play', cls: 'big' })));
  }
  panel.append(el('div', { className: 'device' }, lcd, side));
}

// ---------- aba Página do programa ----------
function drawAppPage(panel) {
  const a = running();
  if (!a?.web) return panel.append(el('p', { className: 'empty' }, 'O programa aberto não tem página.'));
  panel.append(el('iframe', { id: 'app-frame', className: 'app-frame', src: `/apps/${a.id}/web.html`, title: a.nome }));
}

// ---------- aba Arquivos ----------
async function loadFiles() {
  try { state.files = await api('GET', '/arquivos'); } catch (err) { state.files = []; showError(err); }
  redraw();
}

async function upload(path, file) {
  await api('POST', '/arquivo?caminho=' + encodeURIComponent(path), undefined, file);
}

const safeName = (name) => name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]/g, '_');

function drawFiles(panel) {
  if (!state.files) { panel.append(el('p', { className: 'empty' }, 'Lendo o cartão…')); loadFiles(); return; }
  const a = current();
  const folder = dropdown({ 'aria-label': 'Pasta de destino' }, ['/www', ...apps().map((x) => '/apps/' + x.id)], a ? '/apps/' + a.id : '/www');
  const pick = el('input', { type: 'file', multiple: true, hidden: true, onchange: () => sendFiles([...pick.files]) });
  async function sendFiles(files) {
    for (const f of files) {
      const path = `${folder.select.value}/${safeName(f.name)}`;
      try { await upload(path, f); balloon(`Enviado: ${path}`); } catch (err) { showError(new Error(`${path}: ${err.message}`)); break; }
    }
    loadFiles();
  }
  const drop = el('div', { className: 'drop' }, 'Arraste arquivos aqui ou ', button('Escolher…', () => pick.click(), { cls: 'small' }), pick);
  drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (event) => { event.preventDefault(); drop.classList.remove('over'); sendFiles([...event.dataTransfer.files]); });

  const rows = state.files.map((f) => el('tr', {},
    el('td', { className: 'name' }, el('a', { href: f.caminho.replace(/^\/www/, ''), target: '_blank', rel: 'noopener' }, f.caminho)),
    el('td', { className: 'fit' }, kb(f.bytes)),
    el('td', { className: 'fit' }, button('Apagar', () => removeFile(f.caminho), { cls: 'small', ico: 'trash' }))));
  panel.append(
    fieldset('Enviar para o cartão', el('div', { className: 'row' }, el('label', {}, 'Pasta:'), folder.wrap), el('div', { className: 'list' }, drop),
      el('p', { className: 'muted' }, 'O aparelho só grava em /www (páginas) e /apps (programas). Nomes com acento ou espaço são trocados por _.')),
    el('div', { className: 'row' }, button('Atualizar', loadFiles, { ico: 'update' })),
    state.files.length
      ? el('table', { className: 'detailed list' }, el('thead', {}, el('tr', {}, el('th', {}, 'Arquivo'), el('th', { className: 'fit' }, 'Tamanho'), el('th', { className: 'fit' }, ''))), el('tbody', {}, rows))
      : el('p', { className: 'empty' }, 'Nada em /www nem em /apps.'));
}

async function removeFile(path) {
  if (!await ask('Apagar arquivo', `Apagar ${path} do cartão?`, 'Apagar', 'kill')) return;
  try { await api('DELETE', '/arquivo?caminho=' + encodeURIComponent(path)); balloon(`Apagado: ${path}`); } catch (err) { showError(err); }
  loadFiles();
}

async function removeApp(a) {
  if (!await ask('Apagar programa', `Apagar ${a.nome} (/apps/${a.id}) com todos os arquivos e dados dele?`, 'Apagar', 'kill')) return;
  try { await api('DELETE', '/arquivo?caminho=' + encodeURIComponent('/apps/' + a.id)); balloon(`${a.nome} apagado.`); } catch (err) { showError(err); }
  state.files = null;
}

// Uma pasta com main.lua vira /apps/<nome-da-pasta>/.
function sendApp() {
  const pick = el('input', { type: 'file', webkitdirectory: true, multiple: true, hidden: true });
  pick.addEventListener('change', async () => {
    const files = [...pick.files];
    if (!files.length) return;
    const root = files[0].webkitRelativePath.split('/')[0];
    const id = safeName(root).toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 24);
    if (!files.some((f) => f.webkitRelativePath === `${root}/main.lua`)) return message('Enviar programa', `A pasta ${root} não tem main.lua.`, 'error');
    if (!await ask('Enviar programa', `Enviar ${files.length} arquivo(s) para /apps/${id}? Arquivos com o mesmo nome são trocados.`, 'Enviar')) return;
    for (const f of files) {
      const rel = f.webkitRelativePath.split('/').slice(1).map(safeName).join('/');
      try { await upload(`/apps/${id}/${rel}`, f); } catch (err) { return showError(new Error(`${rel}: ${err.message}`)); }
    }
    balloon(`Programa enviado: ${id}`);
    state.current = id;
    state.files = null;
  });
  document.body.append(pick);
  pick.click();
  pick.remove();
}

// ---------- aba Console ----------
function addLog(line) {
  state.log.push(line);
  if (state.log.length > 500) state.log.shift();
  const box = $('log');
  if (!box) return;
  const end = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
  box.append(line + '\n');
  if (end) box.scrollTop = box.scrollHeight;
}

function drawConsole(panel) {
  const box = el('pre', { id: 'log', tabIndex: 0 }, state.log.join('\n') + (state.log.length ? '\n' : ''));
  panel.append(el('div', { className: 'console' }, box,
    el('p', { className: 'muted' }, 'Ações do aparelho e o print() dos programas. Senhas e PIN nunca aparecem aqui.')));
  box.scrollTop = box.scrollHeight;
}

// ---------- aba Sistema ----------
function drawLiveSystem() {
  const box = $('sistema-vivo');
  if (!box) return;
  const e = state.estado;
  box.replaceChildren(pairs([['Versão', `ESPZ ${e.versao}`], ['Endereço', e.ip ? `http://${e.ip} (espz.local)` : '-'], ['Rede', e.rede || '-'],
    ['Sinal', e.rssi ? `${e.rssi} dBm` : '-'], ['Memória livre', kb(e.memoria)], ['Menor memória livre', kb(e.memoriaMin)],
    ['Cartão SD', e.sd ? 'Lido' : 'Não lido'], ['Ligado há', `${Math.floor(e.ligado / 3600)} h ${Math.floor(e.ligado / 60) % 60} min`]]));
}

function drawSystem(panel) {
  const rows = PINOS.map(([gpio, uso, tipo]) => el('tr', {}, el('td', { className: 'fit' }, `GPIO${gpio}`), el('td', { className: tipo }, uso)));
  panel.append(el('div', { className: 'net' },
    fieldset('Aparelho', el('div', { id: 'sistema-vivo' }),
      el('div', { className: 'buttons' },
        button('Esquecer Wi-Fi', async () => { if (await ask('Esquecer Wi-Fi', 'O aparelho sai da rede e esta página para de funcionar. Para voltar, escolha a rede no display.', 'Esquecer', 'kill')) send({ t: 'esquecer' }); }),
        button('Reiniciar', async () => { if (await ask('Reiniciar', 'Reiniciar o aparelho? O programa aberto é fechado.', 'Reiniciar')) send({ t: 'reiniciar' }); }, { ico: 'restart' }))),
    fieldset('Pinos do ESP32', el('table', { className: 'detailed pinos' }, el('tbody', {}, rows)),
      el('p', { className: 'muted' }, 'Verde: livre para programas (pelo módulo pino). Os "reservados" são a proposta para os módulos que ainda vão chegar.'))));
  drawLiveSystem();
}

// ---------- partida ----------
const fromHash = location.hash.slice(1);
if (/^\d{6}$/.test(fromHash)) { history.replaceState(null, '', location.pathname); login(fromHash); }
else if (sessionStorage.getItem('espz-pin')) login(sessionStorage.getItem('espz-pin'));
else showLogin();
