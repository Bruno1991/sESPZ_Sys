// Testes do web/ir.js: node --test testes/
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const IR = require('../web/ir.js');

// Ruído determinístico de até ±12% em cada tempo, como um receptor real.
function ruido(t, semente = 1) {
  let s = semente;
  return t.map((x) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return Math.round(x * (1 + ((s % 2401) - 1200) / 10000)); });
}
// O aparelho entrega só um quadro: corta no primeiro silêncio longo (> 12 ms), como o RMT.
const primeiroQuadro = (t) => { const i = t.findIndex((x, k) => k % 2 === 1 && x > 12000); return i < 0 ? t : t.slice(0, i); };

const CASOS = [];
for (const [p, ends, cmds] of [
  ['NEC', [0, 7, 0x40, 0xff], [0, 2, 0x5a, 0xff]],
  ['NECext', [0x7f00, 0x1234, 0xbeef], [0x00ff, 0xab12, 0xa55a]],
  ['Samsung32', [7, 0x0e, 0xff], [2, 0x99, 0]],
  ['RC5', [0, 5, 31], [0, 12, 63]],
  ['RC5X', [0, 5, 31], [64, 100, 127]],
  ['SIRC', [1, 17, 31], [0, 21, 127]],
  ['SIRC15', [0x97, 0xff, 1], [0, 0x2a, 127]],
  ['SIRC20', [0x1fff, 0x123a, 3], [0, 0x33, 127]],
]) for (const a of ends) for (const c of cmds) CASOS.push([p, a, c]);

test('cada protocolo codifica e decodifica de volta, com ruído', () => {
  for (const [protocolo, endereco, comando] of CASOS) {
    const b = { nome: 'x', tipo: 'parsed', protocolo, endereco, comando };
    const { tempos, freq } = IR.paraEnviar(b);
    assert.equal(freq, IR.PROTOCOLOS[protocolo].freq);
    for (const sem of [1, 2, 3]) {
      const d = IR.decodificar(ruido(primeiroQuadro(tempos), sem));
      assert.deepEqual(d, { protocolo, endereco, comando }, `${protocolo} ${endereco} ${comando} semente ${sem}`);
    }
  }
});

test('Sony com as 3 repetições na mesma captura', () => {
  const { tempos } = IR.paraEnviar({ tipo: 'parsed', protocolo: 'SIRC', endereco: 1, comando: 21 });
  assert.deepEqual(IR.decodificar(ruido(tempos)), { protocolo: 'SIRC', endereco: 1, comando: 21 });
});

test('NEC conhecido: endereço 0x04, comando 0x08 (TV LG)', () => {
  const t = [9000, 4500];
  for (const byte of [0x04, 0xfb, 0x08, 0xf7]) for (let i = 0; i < 8; i++) t.push(560, (byte >> i) & 1 ? 1690 : 560);
  t.push(560);
  assert.deepEqual(IR.decodificar(t), { protocolo: 'NEC', endereco: 4, comando: 8 });
});

test('ruído e sinais desconhecidos viram bruto', () => {
  assert.equal(IR.decodificar([100, 200, 300]), null);
  assert.equal(IR.decodificar([3000, 3000, 500, 500, 500, 1500, 500]), null);
  const b = IR.botaoDe('Luz', [3000, 3000, 500, 500, 500]);
  assert.equal(b.tipo, 'raw');
  assert.deepEqual(IR.paraEnviar(b), { freq: 38000, duty: 33, tempos: [3000, 3000, 500, 500, 500] });
});

test('NEC repetição (9000 2250 560) não é confundida com comando', () => {
  assert.equal(IR.decodificar([9000, 2250, 560]), null);
});

test('bytes no formato do Flipper', () => {
  assert.equal(IR.paraBytes(7), '07 00 00 00');
  assert.equal(IR.paraBytes(0xbeef), 'EF BE 00 00');
  assert.equal(IR.deBytes('EF BE 00 00'), 0xbeef);
  assert.equal(IR.deBytes('zz'), null);
});

const ARQUIVO = `Filetype: IR signals file
Version: 1
# 
name: Power
type: parsed
protocol: NEC
address: 07 00 00 00
command: 02 00 00 00
# 
name: Vol_up
type: raw
frequency: 38000
duty_cycle: 0.330000
data: 9024 4512 579 552 579 1683
# 
name: Mute
type: parsed
protocol: RC6
address: 00 00 00 00
command: 0D 00 00 00
`;

test('lê e grava .ir do Flipper sem perder nada', () => {
  const { botoes, erros } = IR.lerArquivo(ARQUIVO);
  assert.deepEqual(erros, []);
  assert.equal(botoes.length, 3);
  assert.deepEqual(botoes[0], { nome: 'Power', tipo: 'parsed', protocolo: 'NEC', endereco: 7, comando: 2 });
  assert.deepEqual(botoes[1].dados, [9024, 4512, 579, 552, 579, 1683]);
  assert.equal(IR.gravarArquivo(botoes), ARQUIVO);
  assert.throws(() => IR.paraEnviar(botoes[2]), /RC6/);
});

test('arquivo que não é .ir é recusado; botões quebrados viram erro', () => {
  assert.throws(() => IR.lerArquivo('oi'), /Flipper/);
  const r = IR.lerArquivo('Filetype: IR signals file\nVersion: 1\n# \nname: A\ntype: raw\nfrequency: 38000\ndata: 1 x 3\n# \nname: B\ntype: parsed\nprotocol: NEC\n');
  assert.equal(r.botoes.length, 0);
  assert.equal(r.erros.length, 2);
});

test('limites de endereço e comando por protocolo', () => {
  assert.throws(() => IR.paraEnviar({ tipo: 'parsed', protocolo: 'NEC', endereco: 256, comando: 0 }), /grande/);
  assert.throws(() => IR.paraEnviar({ tipo: 'parsed', protocolo: 'RC5', endereco: 0, comando: 64 }), /grande/);
});
