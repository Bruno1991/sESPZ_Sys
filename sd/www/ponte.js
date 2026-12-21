'use strict';
// Para a página de um programa (/apps/<id>/web.html), aberta dentro do painel do ESPZ.
//   espz.enviar({ ... })        -> chega na função mensagem(t) do main.lua
//   espz.receber((dados) => {}) -> recebe o que o main.lua manda com web.enviar({ ... })
// Só funciona dentro do painel: é ele que tem a conexão (e o PIN) com o aparelho.
const espz = {
  enviar(dados) { parent.postMessage({ espz: 'app', dados }, location.origin); },
  receber(fn) {
    addEventListener('message', (event) => {
      if (event.origin === location.origin && event.source === parent && event.data?.espz === 'app') fn(event.data.dados);
    });
  },
};
