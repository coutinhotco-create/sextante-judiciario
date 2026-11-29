/* ============================================================
   DOSÍMETRO PENAL — app.js
   Motor de cálculo trifásico, pena de multa proporcional e
   unificação pelas regras concursais do CP.

   Estrutura:
     1. Utilitários de tempo (conversão residual)
     2. Constantes legais
     3. Estado da aplicação (com autosave em localStorage)
     4. Motor de cálculo (1ª, 2ª e 3ª fases, multa)
     5. Unificação (grupos aninháveis)
     6. Persistência e múltiplos cálculos nomeados
     7. Renderização da UI
     8. Extrato e memória de cálculo (PDF)
     9. Inicialização
   ============================================================ */

'use strict';

/* ============================================================
   1. UTILITÁRIOS DE TEMPO
   Conversão residual: só converte para unidade menor quando
   sobra fração. 1 ano = 12 meses; 1 mês = 30 dias.
   ============================================================ */

const DIAS_POR_MES = 30;
const MESES_POR_ANO = 12;
const DIAS_POR_ANO = DIAS_POR_MES * MESES_POR_ANO; // 360

/**
 * Representa uma duração em dias totais.
 * Formata para { anos, meses, dias } com conversão residual.
 */
function diasParaPartes(diasTotais) {
  // Trabalha com números fracionários; arredonda no final.
  let resto = diasTotais;
  const anos = Math.floor(resto / DIAS_POR_ANO);
  resto -= anos * DIAS_POR_ANO;
  const meses = Math.floor(resto / DIAS_POR_MES);
  resto -= meses * DIAS_POR_MES;
  const dias = Math.round(resto * 100) / 100; // preserva frações residuais
  return { anos, meses, dias };
}

/**
 * Formata dias totais em "X anos, Y meses e Z dias".
 */
function formatarDuracao(diasTotais) {
  const sinal = diasTotais < 0 ? '−' : '';
  const abs = Math.abs(diasTotais);
  const { anos, meses, dias } = diasParaPartes(abs);
  const partes = [];
  if (anos > 0) partes.push(`${anos} ${anos === 1 ? 'ano' : 'anos'}`);
  if (meses > 0) partes.push(`${meses} ${meses === 1 ? 'mês' : 'meses'}`);
  if (dias > 0 || partes.length === 0) {
    const d = Number.isInteger(dias) ? dias : dias.toFixed(2).replace('.', ',');
    partes.push(`${d} ${dias === 1 ? 'dia' : 'dias'}`);
  }
  return sinal + partes.join(', ').replace(/, ([^,]*)$/, ' e $1');
}

/**
 * Multiplica uma duração (em dias) por uma fração e devolve o
 * incremento em dias, preservando a conversão residual.
 * Ex.: 1/5 de 8 anos = 1a 7m 6d  =>  (8*360)/5 = 576 dias
 *      576 dias = 1a (360) + 7m (210) + 6d  ✓
 */
function aplicarFracao(diasBase, numerador, denominador) {
  if (!denominador || denominador === 0) return 0;
  return (diasBase * numerador) / denominador;
}

/* ============================================================
   2. CONSTANTES LEGAIS
   ============================================================ */

const VETORES_ART59 = [
  { id: 'culpabilidade',   nome: 'Culpabilidade' },
  { id: 'antecedentes',    nome: 'Antecedentes' },
  { id: 'condutaSocial',   nome: 'Conduta social' },
  { id: 'personalidade',   nome: 'Personalidade' },
  { id: 'motivos',         nome: 'Motivos' },
  { id: 'circunstancias',  nome: 'Circunstâncias' },
  { id: 'consequencias',   nome: 'Consequências' },
  { id: 'comportamentoVitima', nome: 'Comportamento da vítima' },
];

const VETOR_DROGAS = { id: 'naturezaQuantidade', nome: 'Natureza e quantidade das drogas (binômio indivisível)' };

const TIPOS_CONCURSO = [
  { id: 'material',           nome: 'Concurso Material (art. 69)' },
  { id: 'formalProprio',      nome: 'Concurso Formal Próprio (art. 70, caput, 1ª parte)' },
  { id: 'formalImproprio',    nome: 'Concurso Formal Impróprio (art. 70, caput, final)' },
  { id: 'continuadoComum',    nome: 'Crime Continuado Comum (art. 71, caput)' },
  { id: 'continuadoEspecifico', nome: 'Crime Continuado Específico (art. 71, § único)' },
];

// Tabela do continuado comum (STJ/TJPB)
const TABELA_CONTINUADO = [
  { min: 7, frac: [2, 3] },   // 7 ou mais → 2/3
  { min: 6, frac: [1, 2] },
  { min: 5, frac: [1, 3] },
  { min: 4, frac: [1, 4] },
  { min: 3, frac: [1, 5] },
  { min: 2, frac: [1, 6] },
];

// Frações do continuado específico (escolha do usuário)
const FRACOES_CONTINUADO_ESPECIFICO = [
  { id: '1/6',  num: 1, den: 6,  nome: '1/6' },
  { id: '1/5',  num: 1, den: 5,  nome: '1/5' },
  { id: '1/4',  num: 1, den: 4,  nome: '1/4' },
  { id: '1/3',  num: 1, den: 3,  nome: '1/3' },
  { id: '1/2',  num: 1, den: 2,  nome: '1/2' },
  { id: 'dobro',  num: 2, den: 1, nome: 'Dobro (2×)' },
  { id: 'triplo', num: 3, den: 1, nome: 'Triplo (3×)' },
];

// Frações do concurso formal próprio (art. 70)
const TABELA_FORMAL_PROPRIO = [
  { min: 6, frac: [1, 2] },
  { min: 5, frac: [1, 3] },
  { min: 4, frac: [1, 4] },
  { min: 3, frac: [1, 5] },
  { min: 2, frac: [1, 6] },
];

/* ============================================================
   3. ESTADO DA APLICAÇÃO
   ============================================================ */

const STORAGE_KEY = 'dosimetro_penal_state_v1';
const SAVES_KEY = 'dosimetro_penal_saves_v1';

let state = {
  crimes: [],
  groups: [],   // grupos de unificação (aninháveis)
  nextCrimeId: 1,
  nextGroupId: 1,
};

/* ---------- Persistência do estado ativo ---------- */
function persistState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    setAutosaveStatus('Salvo automaticamente às ' + new Date().toLocaleTimeString('pt-BR'));
  } catch (e) {
    setAutosaveStatus('Falha ao salvar automaticamente.');
  }
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.crimes)) {
        state = Object.assign(state, parsed);
      }
    }
  } catch (e) { /* ignora */ }
}

let autosaveTimer = null;
function schedulePersist() {
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(persistState, 500);
}

function setAutosaveStatus(msg) {
  const el = document.getElementById('autosave-status');
  if (el) el.textContent = msg;
}

/* ============================================================
   4. MOTOR DE CÁLCULO
   ============================================================ */

/**
 * Converte anos+meses em dias totais.
 */
function anosMesesParaDias(anos, meses) {
  return (Number(anos) || 0) * DIAS_POR_ANO + (Number(meses) || 0) * DIAS_POR_MES;
}

/**
 * Calcula a 1ª fase (pena-base) de um crime.
 * Retorna { baseDias, incrementos: [...], alertas: [...] }
 */
function calcularPrimeiraFase(crime) {
  const minDias = anosMesesParaDias(crime.pplMinAnos, crime.pplMinMeses);
  const maxDias = anosMesesParaDias(crime.pplMaxAnos, crime.pplMaxMeses);
  const intervalo = maxDias - minDias;

  const modo = crime.fase1.modo; // 'fracaoMin' | 'fracaoIntervalo' | 'avulso'
  const alertas = [];
  const incrementos = [];
  let aumentoTotal = 0;

  // Vetores efetivos (inclui drogas, se aplicável)
  const vetores = crime.leiDrogas
    ? [...VETORES_ART59, VETOR_DROGAS]
    : VETORES_ART59;

  if (modo === 'avulso') {
    // Incremento avulso: o usuário informa diretamente fração ou tempo fixo
    const av = crime.fase1.avulso || {};
    if (av.tipo === 'fracao') {
      const num = Number(av.num) || 0;
      const den = Number(av.den) || 1;
      aumentoTotal = aplicarFracao(minDias, num, den);
      incrementos.push({ nome: 'Incremento avulso', valorDias: aumentoTotal, descricao: `${num}/${den} sobre o mínimo` });
    } else {
      // tempo fixo em anos/meses/dias
      aumentoTotal = anosMesesParaDias(av.anos, av.meses) + (Number(av.dias) || 0);
      incrementos.push({ nome: 'Incremento avulso', valorDias: aumentoTotal, descricao: 'tempo fixo' });
    }
  } else {
    // Modo por vetores
    vetores.forEach((v) => {
      const val = crime.fase1.vetores[v.id] || { status: 'neutro', num: 1, den: 8, peso: 1 };
      if (val.status === 'desfavoravel') {
        const baseCalculo = modo === 'fracaoMin' ? minDias : intervalo;
        const den = Number(val.den) || (modo === 'fracaoMin' ? 6 : 8);
        const num = Number(val.num) || 1;
        const peso = Number(val.peso) || 1;
        const inc = aplicarFracao(baseCalculo, num, den) * peso;
        aumentoTotal += inc;
        incrementos.push({
          nome: v.nome,
          valorDias: inc,
          descricao: `${num}/${den} sobre ${modo === 'fracaoMin' ? 'o mínimo' : 'o intervalo'}${peso !== 1 ? ` (peso ${peso})` : ''}`,
        });
      }
    });
  }

  let baseDias = minDias + aumentoTotal;

  // Trava Súmula 231: não pode ficar abaixo do mínimo nem acima do máximo
  if (baseDias < minDias) {
    alertas.push({
      tipo: 'trava',
      texto: `Súmula 231 do STJ: a pena-base foi elevada ao mínimo legal (${formatarDuracao(minDias)}).`,
    });
    baseDias = minDias;
  }
  if (baseDias > maxDias) {
    alertas.push({
      tipo: 'trava',
      texto: `Súmula 231 do STJ: a pena-base foi limitada ao máximo legal (${formatarDuracao(maxDias)}).`,
    });
    baseDias = maxDias;
  }

  if (crime.leiDrogas) {
    alertas.push({
      tipo: 'warning',
      texto: 'Temas 1.154 e 1.241 do STJ: o binômio natureza/quantidade das drogas deve ser considerado preferencialmente na 3ª fase, para modular a fração do tráfico privilegiado (art. 33, § 4º, da Lei 11.343/06). A valoração na 1ª fase exige fundamentação específica.',
    });
  }

  return { minDias, maxDias, intervalo, baseDias, incrementos, alertas };
}

/**
 * Calcula a 2ª fase (pena intermediária).
 * Modelo de base comum: cada circunstância incide sobre a pena-base.
 * Trava Súmula 231 ao final.
 */
function calcularSegundaFase(crime, primeiraFase) {
  const alertas = [];
  const incrementos = [];
  let delta = 0;

  (crime.fase2.circunstancias || []).forEach((c) => {
    const num = Number(c.num) || 1;
    const den = Number(c.den) || 6;
    const inc = aplicarFracao(primeiraFase.baseDias, num, den);
    if (c.tipo === 'agravante') {
      delta += inc;
      incrementos.push({ nome: c.nome, valorDias: inc, descricao: `Agravante ${num}/${den}` });
    } else if (c.tipo === 'atenuante') {
      delta -= inc;
      incrementos.push({ nome: c.nome, valorDias: -inc, descricao: `Atenuante ${num}/${den}` });
    }
  });

  let intermediariaDias = primeiraFase.baseDias + delta;

  // Trava Súmula 231 sobre o resultado
  if (intermediariaDias < primeiraFase.minDias) {
    alertas.push({
      tipo: 'trava',
      texto: `Súmula 231 do STJ: a pena intermediária foi elevada ao mínimo legal (${formatarDuracao(primeiraFase.minDias)}).`,
    });
    intermediariaDias = primeiraFase.minDias;
  }
  if (intermediariaDias > primeiraFase.maxDias) {
    alertas.push({
      tipo: 'trava',
      texto: `Súmula 231 do STJ: a pena intermediária foi limitada ao máximo legal (${formatarDuracao(primeiraFase.maxDias)}).`,
    });
    intermediariaDias = primeiraFase.maxDias;
  }

  return { intermediariaDias, incrementos, alertas };
}

/**
 * Calcula a 3ª fase (pena definitiva) pelo método sucessivo.
 * Cada fração incide sobre o saldo da anterior. Sem Súmula 231.
 * Trava de segurança: saldo nunca ≤ 0.
 */
function calcularTerceiraFase(crime, segundaFase) {
  const alertas = [];
  const incrementos = [];
  let saldo = segundaFase.intermediariaDias;

  (crime.fase3.circunstancias || []).forEach((c) => {
    const num = Number(c.num) || 1;
    const den = Number(c.den) || 1;
    if (c.tipo === 'majorante') {
      const inc = aplicarFracao(saldo, num, den);
      saldo += inc;
      incrementos.push({ nome: c.nome, valorDias: inc, descricao: `Majorante ${num}/${den} sobre o saldo` });
    } else if (c.tipo === 'minorante') {
      // Trava de segurança: fração deve ser < 1
      let n = num, d = den;
      if (d !== 0 && n / d >= 1) {
        n = d - 1; // força fração < 1
        alertas.push({
          tipo: 'trava',
          texto: `Minorante "${c.nome}" ajustada para fração < 1 (evita pena zero ou negativa).`,
        });
      }
      const inc = aplicarFracao(saldo, n, d);
      saldo -= inc;
      incrementos.push({ nome: c.nome, valorDias: -inc, descricao: `Minorante ${n}/${d} sobre o saldo` });
    }
  });

  if (saldo <= 0) {
    saldo = 0;
    alertas.push({ tipo: 'trava', texto: 'Pena definitiva não pode ser nula ou negativa; ajustada para 0.' });
  }

  return { definitivaDias: saldo, incrementos, alertas };
}

/**
 * Calcula a pena de multa proporcional.
 * percentual = (PPL_final - PPL_min) / (PPL_max - PPL_min)
 * dias_multa = min + percentual * (max - min)
 * Capado em 0..100% no valor "oficial"; valor proporcional efetivo
 * é exibido separadamente se checkbox ativo.
 */
function calcularMulta(crime, definitivaDias, primeiraFase) {
  if (!crime.multAplicavel) return null;

  const dmMin = Number(crime.multDmMin) || 10;
  const dmMax = Number(crime.multDmMax) || 360;
  const pplMin = primeiraFase.minDias;
  const pplMax = primeiraFase.maxDias;
  const intervalo = pplMax - pplMin;

  let percentual = intervalo > 0 ? (definitivaDias - pplMin) / intervalo : 0;

  // Valor "oficial" capado em 0..100%
  const percentualCapado = Math.max(0, Math.min(1, percentual));
  const dmOficial = dmMin + percentualCapado * (dmMax - dmMin);

  // Valor proporcional efetivo (pode sair dos limites)
  const dmEfetivo = dmMin + percentual * (dmMax - dmMin);

  return {
    dmMin,
    dmMax,
    percentual,
    dmOficial,
    dmEfetivo,
    foraDosLimites: percentual < 0 || percentual > 1,
  };
}

/**
 * Calcula o crime completo (três fases + multa).
 */
function calcularCrime(crime) {
  const f1 = calcularPrimeiraFase(crime);
  const f2 = calcularSegundaFase(crime, f1);
  const f3 = calcularTerceiraFase(crime, f2);
  const multa = calcularMulta(crime, f3.definitivaDias, f1);

  return {
    primeiraFase: f1,
    segundaFase: f2,
    terceiraFase: f3,
    multa,
    definitivaDias: f3.definitivaDias,
  };
}

/* ============================================================
   5. UNIFICAÇÃO
   Grupos aninháveis. Cada grupo tem:
     - tipo (material, formalProprio, ...)
     - membros: array de { tipo: 'crime'|'grupo', id }
     - parametros específicos do tipo (nInfracoes, fracaoContinuado...)
   ============================================================ */

/**
 * Resolve o resultado (dias + dias-multa) de um membro,
 * que pode ser um crime ou um grupo.
 */
function resolverMembro(membro, profundidade = 0) {
  if (profundidade > 50) return { dias: 0, diasMulta: 0, erro: 'Aninhamento excessivo' };

  if (membro.tipo === 'crime') {
    const crime = state.crimes.find((c) => c.id === membro.id);
    if (!crime) return { dias: 0, diasMulta: 0 };
    const calc = calcularCrime(crime);
    return {
      dias: calc.definitivaDias,
      diasMulta: calc.multa ? calc.multa.dmOficial : 0,
      nome: crime.nome || 'Crime',
    };
  }
  // grupo
  const grupo = state.groups.find((g) => g.id === membro.id);
  if (!grupo) return { dias: 0, diasMulta: 0 };
  return calcularGrupo(grupo, profundidade + 1);
}

/**
 * Calcula um grupo de unificação.
 */
function calcularGrupo(grupo, profundidade = 0) {
  const resultados = grupo.membros.map((m) => resolverMembro(m, profundidade));
  const diasArr = resultados.map((r) => r.dias);
  const dmArr = resultados.map((r) => r.diasMulta);

  const somaDias = diasArr.reduce((a, b) => a + b, 0);
  const somaDm = dmArr.reduce((a, b) => a + b, 0);
  const maisGrave = Math.max(...diasArr, 0);
  const idxMaisGrave = diasArr.indexOf(maisGrave);
  const dmMaisGrave = dmArr[idxMaisGrave] || 0;

  let dias = somaDias;
  let dm = somaDm;
  let detalhes = [];

  switch (grupo.tipo) {
    case 'material':
      dias = somaDias;
      dm = somaDm; // art. 72: multas somadas
      detalhes.push({ label: 'Soma material (art. 69)', valor: dias });
      detalhes.push({ label: 'Multas somadas (art. 72)', valor: dm, ehMulta: true });
      break;

    case 'formalProprio': {
      const n = Number(grupo.nInfracoes) || 2;
      const frac = TABELA_FORMAL_PROPRIO.find((f) => n >= f.min) || TABELA_FORMAL_PROPRIO[TABELA_FORMAL_PROPRIO.length - 1];
      const exasperada = maisGrave + aplicarFracao(maisGrave, frac.frac[0], frac.frac[1]);
      const escolhida = Math.min(exasperada, somaDias); // cúmulo material benéfico
      dias = escolhida;
      dm = somaDm; // art. 72
      detalhes.push({ label: `Pena mais grave exasperada (${frac.frac[0]}/${frac.frac[1]})`, valor: exasperada });
      detalhes.push({ label: 'Soma das penas (cúmulo material)', valor: somaDias });
      detalhes.push({ label: 'Aplicado (menor — art. 70, § único)', valor: escolhida, destaque: true });
      detalhes.push({ label: 'Multas somadas (art. 72)', valor: dm, ehMulta: true });
      break;
    }

    case 'formalImproprio':
      dias = somaDias;
      dm = somaDm;
      detalhes.push({ label: 'Cúmulo material (desígnios autônomos)', valor: dias });
      detalhes.push({ label: 'Multas somadas (art. 72)', valor: dm, ehMulta: true });
      break;

    case 'continuadoComum': {
      const n = Number(grupo.nDelitos) || 2;
      const frac = TABELA_CONTINUADO.find((f) => n >= f.min) || TABELA_CONTINUADO[TABELA_CONTINUADO.length - 1];
      const acrescimo = aplicarFracao(maisGrave, frac.frac[0], frac.frac[1]);
      dias = maisGrave + acrescimo;
      dm = somaDm; // art. 72
      detalhes.push({ label: `Pena mais grave + ${frac.frac[0]}/${frac.frac[1]} (art. 71)`, valor: dias, destaque: true });
      detalhes.push({ label: 'Multas somadas (art. 72)', valor: dm, ehMulta: true });
      break;
    }

    case 'continuadoEspecifico': {
      const fracId = grupo.fracaoContinuadoEspecifico || '1/2';
      const frac = FRACOES_CONTINUADO_ESPECIFICO.find((f) => f.id === fracId) || FRACOES_CONTINUADO_ESPECIFICO[4];
      // multiplicador: se fração < 1, aplica sobre a mais grave;
      // se dobro/triplo, multiplica a mais grave
      if (frac.den === 1) {
        dias = maisGrave * frac.num; // dobro/triplo
      } else {
        dias = maisGrave + aplicarFracao(maisGrave, frac.num, frac.den);
      }
      dm = somaDm;
      detalhes.push({ label: `Pena mais grave majorada (${frac.nome})`, valor: dias, destaque: true });
      detalhes.push({ label: 'Multas somadas (art. 72)', valor: dm, ehMulta: true });
      break;
    }

    default:
      dias = somaDias;
      dm = somaDm;
  }

  return { dias, diasMulta: dm, detalhes, membros: resultados };
}

/**
 * Calcula a unificação total (todos os grupos de topo).
 * Grupos de topo = grupos que não são membros de nenhum outro grupo.
 */
function calcularUnificacaoTotal() {
  const gruposMembros = new Set();
  state.groups.forEach((g) => {
    g.membros.forEach((m) => {
      if (m.tipo === 'grupo') gruposMembros.add(m.id);
    });
  });
  const gruposTopo = state.groups.filter((g) => !gruposMembros.has(g.id));

  if (gruposTopo.length === 0) {
    // Sem grupos: soma direta dos crimes (concurso material por padrão)
    const totalDias = state.crimes.reduce((acc, c) => acc + calcularCrime(c).definitivaDias, 0);
    const totalDm = state.crimes.reduce((acc, c) => {
      const m = calcularCrime(c).multa;
      return acc + (m ? m.dmOficial : 0);
    }, 0);
    return { dias: totalDias, diasMulta: totalDm, gruposTopo: [] };
  }

  const resultados = gruposTopo.map((g) => calcularGrupo(g));
  const dias = resultados.reduce((a, r) => a + r.dias, 0);
  const dm = resultados.reduce((a, r) => a + r.diasMulta, 0);
  return { dias, diasMulta: dm, gruposTopo: resultados };
}

/* ============================================================
   6. PERSISTÊNCIA — MÚLTIPLOS CÁLCULOS NOMEADOS
   ============================================================ */

function getSaves() {
  try {
    return JSON.parse(localStorage.getItem(SAVES_KEY) || '[]');
  } catch (e) { return []; }
}

function setSaves(saves) {
  localStorage.setItem(SAVES_KEY, JSON.stringify(saves));
}

function salvarCalculoAtual(nome) {
  if (!nome || !nome.trim()) { alert('Informe um nome para o cálculo.'); return; }
  const saves = getSaves();
  const novo = {
    id: 'save_' + Date.now(),
    nome: nome.trim(),
    criadoEm: new Date().toISOString(),
    estado: JSON.parse(JSON.stringify(state)),
  };
  saves.unshift(novo);
  setSaves(saves);
  renderSavesList();
  document.getElementById('save-name-input').value = '';
}

function carregarCalculo(id) {
  const saves = getSaves();
  const save = saves.find((s) => s.id === id);
  if (!save) return;
  if (!confirm(`Carregar o cálculo "${save.nome}"? O estado atual será substituído.`)) return;
  state = JSON.parse(JSON.stringify(save.estado));
  persistState();
  renderAll();
  closeModal('modal-saves');
}

function excluirCalculo(id) {
  if (!confirm('Excluir este cálculo salvo?')) return;
  const saves = getSaves().filter((s) => s.id !== id);
  setSaves(saves);
  renderSavesList();
}

function exportarJSON() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `dosimetro_${new Date().toISOString().slice(0,10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

function importarJSON(file) {
  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const parsed = JSON.parse(e.target.result);
      if (!parsed || !Array.isArray(parsed.crimes)) throw new Error('Formato inválido');
      state = parsed;
      persistState();
      renderAll();
      alert('Cálculo importado com sucesso.');
    } catch (err) {
      alert('Arquivo inválido: ' + err.message);
    }
  };
  reader.readAsText(file);
}

/* ============================================================
   7. RENDERIZAÇÃO DA UI
   ============================================================ */

function renderAll() {
  renderCrimes();
  renderUnification();
  document.getElementById('empty-state').style.display =
    state.crimes.length === 0 ? 'block' : 'none';
}

/* ---------- Crimes ---------- */
function renderCrimes() {
  const container = document.getElementById('crimes-container');
  container.innerHTML = '';
  state.crimes.forEach((crime, idx) => {
    container.appendChild(renderCrimeCard(crime, idx));
  });
}

function renderCrimeCard(crime, idx) {
  const calc = calcularCrime(crime);
  const card = document.createElement('article');
  card.className = 'crime-card';
  card.dataset.crimeId = crime.id;

  card.innerHTML = `
    <div class="crime-card__header">
      <span class="crime-card__badge">CRIME ${idx + 1}</span>
      <h3 class="crime-card__title">${escapeHTML(crime.nome || 'Crime sem nome')}</h3>
      <button type="button" class="btn btn--danger btn--tiny" data-action="remove-crime" data-id="${crime.id}">Excluir</button>
    </div>
    <div class="crime-card__body">
      ${renderDadosGerais(crime)}
      ${renderFase1(crime, calc.primeiraFase)}
      ${renderFase2(crime, calc.segundaFase)}
      ${renderFase3(crime, calc.terceiraFase)}
      ${renderMulta(crime, calc.multa)}
      ${renderResultadoCrime(calc)}
    </div>
  `;
  return card;
}

function renderDadosGerais(crime) {
  return `
    <div class="field-grid">
      <div class="field">
        <label>Identificação do crime</label>
        <input type="text" class="input" data-field="nome" value="${escapeAttr(crime.nome)}" placeholder="Ex.: Roubo circunstanciado" />
      </div>
      <div class="field">
        <label>PPL mínima (anos)</label>
        <input type="number" min="0" class="input input--num" data-field="pplMinAnos" value="${crime.pplMinAnos}" />
      </div>
      <div class="field">
        <label>PPL mínima (meses)</label>
        <input type="number" min="0" max="11" class="input input--num" data-field="pplMinMeses" value="${crime.pplMinMeses}" />
      </div>
      <div class="field">
        <label>PPL máxima (anos)</label>
        <input type="number" min="0" class="input input--num" data-field="pplMaxAnos" value="${crime.pplMaxAnos}" />
      </div>
      <div class="field">
        <label>PPL máxima (meses)</label>
        <input type="number" min="0" max="11" class="input input--num" data-field="pplMaxMeses" value="${crime.pplMaxMeses}" />
      </div>
    </div>
    <div class="field-grid">
      <label class="checkbox-line">
        <input type="checkbox" data-field="multAplicavel" ${crime.multAplicavel ? 'checked' : ''} />
        Aplica-se pena de multa cumulativa
      </label>
      <label class="checkbox-line">
        <input type="checkbox" data-field="leiDrogas" ${crime.leiDrogas ? 'checked' : ''} />
        Crime da Lei 11.343/2006 (art. 42)
      </label>
    </div>
    ${crime.multAplicavel ? `
      <div class="field-grid">
        <div class="field">
          <label>Dias-multa mínimos</label>
          <input type="number" min="1" class="input input--num" data-field="multDmMin" value="${crime.multDmMin}" />
        </div>
        <div class="field">
          <label>Dias-multa máximos</label>
          <input type="number" min="1" class="input input--num" data-field="multDmMax" value="${crime.multDmMax}" />
        </div>
      </div>
    ` : ''}
  `;
}

function renderFase1(crime, f1) {
  const modo = crime.fase1.modo || 'fracaoIntervalo';
  const vetores = crime.leiDrogas ? [...VETORES_ART59, VETOR_DROGAS] : VETORES_ART59;
  return `
    <section class="phase" data-phase="1" data-open="${crime.fase1.aberta ? 'true' : 'false'}">
      <button type="button" class="phase__header" data-toggle-phase="1">
        <span class="chev">▶</span> 1ª Fase — Pena-Base (art. 59 do CP)
      </button>
      <div class="phase__body">
        <div class="field-grid">
          <div class="field">
            <label>Modo de cálculo</label>
            <select class="input" data-field="fase1.modo">
              <option value="fracaoIntervalo" ${modo === 'fracaoIntervalo' ? 'selected' : ''}>1/8 sobre o intervalo (STJ/GT-CNJ)</option>
              <option value="fracaoMin" ${modo === 'fracaoMin' ? 'selected' : ''}>1/6 sobre o mínimo</option>
              <option value="avulso" ${modo === 'avulso' ? 'selected' : ''}>Incremento avulso</option>
            </select>
          </div>
        </div>
        ${modo === 'avulso' ? renderAvulso(crime) : vetores.map((v) => renderVetor(crime, v, modo)).join('')}
        ${f1.alertas.map((a) => `<div class="notice notice--${a.tipo === 'trava' ? 'trava' : 'warning'}">${escapeHTML(a.texto)}</div>`).join('')}
        <div class="crime-result">
          <h4>Resultado da 1ª fase</h4>
          <div class="crime-result__row"><strong>Pena-base</strong><span>${formatarDuracao(f1.baseDias)}</span></div>
        </div>
      </div>
    </section>
  `;
}

function renderVetor(crime, vetor, modo) {
  const v = crime.fase1.vetores[vetor.id] || { status: 'neutro', num: modo === 'fracaoMin' ? 1 : 1, den: modo === 'fracaoMin' ? 6 : 8, peso: 1 };
  const incremento = v.status === 'desfavoravel'
    ? (() => {
        const minDias = anosMesesParaDias(crime.pplMinAnos, crime.pplMinMeses);
        const maxDias = anosMesesParaDias(crime.pplMaxAnos, crime.pplMaxMeses);
        const base = modo === 'fracaoMin' ? minDias : (maxDias - minDias);
        return aplicarFracao(base, Number(v.num) || 1, Number(v.den) || 8) * (Number(v.peso) || 1);
      })()
    : 0;
  return `
    <div class="vector-row">
      <span class="vector-row__name">${escapeHTML(vetor.nome)}</span>
      <select class="input vector-row__select" data-vetor="${vetor.id}" data-vetor-field="status">
        <option value="favoravel" ${v.status === 'favoravel' ? 'selected' : ''}>Favorável</option>
        <option value="neutro" ${v.status === 'neutro' ? 'selected' : ''}>Neutro</option>
        <option value="desfavoravel" ${v.status === 'desfavoravel' ? 'selected' : ''}>Desfavorável</option>
      </select>
      <div class="vector-row__frac">
        <input type="number" min="0" class="input input--num" data-vetor="${vetor.id}" data-vetor-field="num" value="${v.num}" title="Numerador" />
        <span>/</span>
        <input type="number" min="1" class="input input--num" data-vetor="${vetor.id}" data-vetor-field="den" value="${v.den}" title="Denominador" />
        <span title="Peso (multiplicador)">×</span>
        <input type="number" min="1" step="0.5" class="input input--num" data-vetor="${vetor.id}" data-vetor-field="peso" value="${v.peso}" title="Peso" />
      </div>
      <span class="vector-row__result">${incremento > 0 ? '+' + formatarDuracao(incremento) : '—'}</span>
    </div>
  `;
}

function renderAvulso(crime) {
  const av = crime.fase1.avulso || { tipo: 'fracao', num: 1, den: 6, anos: 0, meses: 0, dias: 0 };
  return `
    <div class="field-grid">
      <div class="field">
        <label>Tipo de incremento</label>
        <select class="input" data-field="fase1.avulso.tipo">
          <option value="fracao" ${av.tipo === 'fracao' ? 'selected' : ''}>Fração</option>
          <option value="tempo" ${av.tipo === 'tempo' ? 'selected' : ''}>Tempo fixo</option>
        </select>
      </div>
      ${av.tipo === 'fracao' ? `
        <div class="field"><label>Numerador</label><input type="number" min="0" class="input input--num" data-field="fase1.avulso.num" value="${av.num}" /></div>
        <div class="field"><label>Denominador</label><input type="number" min="1" class="input input--num" data-field="fase1.avulso.den" value="${av.den}" /></div>
      ` : `
        <div class="field"><label>Anos</label><input type="number" min="0" class="input input--num" data-field="fase1.avulso.anos" value="${av.anos}" /></div>
        <div class="field"><label>Meses</label><input type="number" min="0" max="11" class="input input--num" data-field="fase1.avulso.meses" value="${av.meses}" /></div>
        <div class="field"><label>Dias</label><input type="number" min="0" max="29" class="input input--num" data-field="fase1.avulso.dias" value="${av.dias}" /></div>
      `}
    </div>
  `;
}

function renderFase2(crime, f2) {
  const circs = crime.fase2.circunstancias || [];
  return `
    <section class="phase" data-phase="2" data-open="${crime.fase2.aberta ? 'true' : 'false'}">
      <button type="button" class="phase__header" data-toggle-phase="2">
        <span class="chev">▶</span> 2ª Fase — Pena Intermediária (arts. 61 a 66 do CP)
      </button>
      <div class="phase__body">
        ${circs.map((c, i) => renderCircunstancia(c, i, 'fase2')).join('')}
        <button type="button" class="btn btn--soft btn--tiny" data-action="add-circunstancia" data-fase="2">+ Adicionar circunstância</button>
        ${f2.alertas.map((a) => `<div class="notice notice--${a.tipo === 'trava' ? 'trava' : 'warning'}">${escapeHTML(a.texto)}</div>`).join('')}
        <div class="crime-result">
          <h4>Resultado da 2ª fase</h4>
          <div class="crime-result__row"><strong>Pena intermediária</strong><span>${formatarDuracao(f2.intermediariaDias)}</span></div>
        </div>
      </div>
    </section>
  `;
}

function renderFase3(crime, f3) {
  const circs = crime.fase3.circunstancias || [];
  return `
    <section class="phase" data-phase="3" data-open="${crime.fase3.aberta ? 'true' : 'false'}">
      <button type="button" class="phase__header" data-toggle-phase="3">
        <span class="chev">▶</span> 3ª Fase — Pena Definitiva (majorantes e minorantes)
      </button>
      <div class="phase__body">
        <p class="notice notice--info" style="margin-top:0">
          Método sucessivo: cada fração incide sobre o saldo da anterior. Não se aplica a Súmula 231 do STJ.
        </p>
        ${circs.map((c, i) => renderCircunstancia(c, i, 'fase3')).join('')}
        <button type="button" class="btn btn--soft btn--tiny" data-action="add-circunstancia" data-fase="3">+ Adicionar circunstância</button>
        ${f3.alertas.map((a) => `<div class="notice notice--${a.tipo === 'trava' ? 'trava' : 'warning'}">${escapeHTML(a.texto)}</div>`).join('')}
        <div class="crime-result">
          <h4>Resultado da 3ª fase</h4>
          <div class="crime-result__row"><strong>Pena definitiva</strong><span>${formatarDuracao(f3.definitivaDias)}</span></div>
        </div>
      </div>
    </section>
  `;
}

function renderCircunstancia(c, idx, fase) {
  const isFase3 = fase === 'fase3';
  return `
    <div class="vector-row" data-circ-idx="${idx}" data-circ-fase="${fase}">
      <input type="text" class="input" data-circ-field="nome" value="${escapeAttr(c.nome)}" placeholder="Nome da circunstância" />
      <select class="input" data-circ-field="tipo">
        ${isFase3 ? `
          <option value="majorante" ${c.tipo === 'majorante' ? 'selected' : ''}>Majorante</option>
          <option value="minorante" ${c.tipo === 'minorante' ? 'selected' : ''}>Minorante</option>
        ` : `
          <option value="agravante" ${c.tipo === 'agravante' ? 'selected' : ''}>Agravante</option>
          <option value="atenuante" ${c.tipo === 'atenuante' ? 'selected' : ''}>Atenuante</option>
        `}
      </select>
      <div class="vector-row__frac">
        <input type="number" min="0" class="input input--num" data-circ-field="num" value="${c.num}" title="Numerador" />
        <span>/</span>
        <input type="number" min="1" class="input input--num" data-circ-field="den" value="${c.den}" title="Denominador" />
      </div>
      <button type="button" class="btn btn--danger btn--tiny" data-action="remove-circunstancia" data-fase="${fase}" data-idx="${idx}">Remover</button>
    </div>
  `;
}

function renderMulta(crime, multa) {
  if (!multa) return '';
  const oficial = multa.dmOficial.toFixed(1).replace('.', ',');
  const efetivo = multa.dmEfetivo.toFixed(1).replace('.', ',');
  return `
    <section class="phase" data-phase="4" data-open="true">
      <button type="button" class="phase__header" data-toggle-phase="4">
        <span class="chev">▶</span> Pena de Multa Proporcional
      </button>
      <div class="phase__body">
        <p>Dias-multa cominados: <strong>${multa.dmMin} a ${multa.dmMax}</strong>.</p>
        <p>Percentual de exasperação da PPL: <strong>${(multa.percentual * 100).toFixed(2).replace('.', ',')}%</strong>.</p>
        <div class="crime-result">
          <div class="crime-result__row"><strong>Dias-multa (limite legal)</strong><span>${oficial}</span></div>
        </div>
        ${multa.foraDosLimites ? `
          <div class="notice notice--warning">
            A pena definitiva está fora do intervalo abstrato. O valor oficial foi limitado a ${multa.percentual < 0 ? multa.dmMin : multa.dmMax} dias-multa.
            <label class="checkbox-line" style="margin-top:.5rem">
              <input type="checkbox" data-field="mostrarMultaEfetiva" ${crime.mostrarMultaEfetiva ? 'checked' : ''} />
              Ver valor proporcional efetivo (fora dos limites): <strong>${efetivo} dias-multa</strong>
            </label>
            ${crime.mostrarMultaEfetiva ? `
              <div class="crime-result" style="margin-top:.5rem">
                <div class="crime-result__row"><strong>Dias-multa proporcional efetivo</strong><span>${efetivo}</span></div>
              </div>
            ` : ''}
          </div>
        ` : ''}
      </div>
    </section>
  `;
}

function renderResultadoCrime(calc) {
  return `
    <div class="crime-result" style="border-left-color: var(--color-danger);">
      <h4>Resumo do crime</h4>
      <div class="crime-result__row"><strong>Pena definitiva</strong><span>${formatarDuracao(calc.definitivaDias)}</span></div>
      ${calc.multa ? `<div class="crime-result__row"><strong>Dias-multa</strong><span>${calc.multa.dmOficial.toFixed(1).replace('.', ',')}</span></div>` : ''}
    </div>
  `;
}

/* ---------- Unificação ---------- */
function renderUnification() {
  const tree = document.getElementById('unification-tree');
  tree.innerHTML = '';

  if (state.groups.length === 0) {
    tree.innerHTML = '<p class="empty-state">Nenhum grupo criado. Os crimes serão somados pelo regime material por padrão no total abaixo.</p>';
  } else {
    const gruposMembros = new Set();
    state.groups.forEach((g) => g.membros.forEach((m) => { if (m.tipo === 'grupo') gruposMembros.add(m.id); }));
    const gruposTopo = state.groups.filter((g) => !gruposMembros.has(g.id));
    gruposTopo.forEach((g) => tree.appendChild(renderGrupoNode(g)));
  }

  const total = calcularUnificacaoTotal();
  const totalEl = document.getElementById('unification-total');
  totalEl.innerHTML = `
    <div><strong>Pena Total Unificada:</strong> ${formatarDuracao(total.dias)}</div>
    <div style="font-size:.9rem;margin-top:.25rem">Dias-multa totais: ${total.diasMulta.toFixed(1).replace('.', ',')}</div>
  `;
}

function renderGrupoNode(grupo) {
  const calc = calcularGrupo(grupo);
  const node = document.createElement('div');
  node.className = 'group-node';
  node.dataset.groupId = grupo.id;

  const membrosDisponiveis = [
    ...state.crimes.map((c) => ({ tipo: 'crime', id: c.id, nome: c.nome || 'Crime' })),
    ...state.groups.filter((g) => g.id !== grupo.id).map((g) => ({ tipo: 'grupo', id: g.id, nome: g.nome })),
  ];

  node.innerHTML = `
    <div class="group-node__header">
      <span class="grow">Grupo: ${escapeHTML(grupo.nome)}</span>
      <button type="button" class="btn btn--danger btn--tiny" data-action="remove-group" data-id="${grupo.id}">Excluir grupo</button>
    </div>
    <div class="group-node__body">
      <div class="field-grid">
        <div class="field">
          <label>Nome do grupo</label>
          <input type="text" class="input" data-group-field="nome" value="${escapeAttr(grupo.nome)}" />
        </div>
        <div class="field">
          <label>Tipo de concurso</label>
          <select class="input" data-group-field="tipo">
            ${TIPOS_CONCURSO.map((t) => `<option value="${t.id}" ${grupo.tipo === t.id ? 'selected' : ''}>${t.nome}</option>`).join('')}
          </select>
        </div>
        ${grupo.tipo === 'formalProprio' ? `
          <div class="field"><label>Nº de infrações</label><input type="number" min="2" class="input input--num" data-group-field="nInfracoes" value="${grupo.nInfracoes || 2}" /></div>
        ` : ''}
        ${grupo.tipo === 'continuadoComum' ? `
          <div class="field"><label>Nº de delitos</label><input type="number" min="2" class="input input--num" data-group-field="nDelitos" value="${grupo.nDelitos || 2}" /></div>
        ` : ''}
        ${grupo.tipo === 'continuadoEspecifico' ? `
          <div class="field">
            <label>Fração / multiplicador</label>
            <select class="input" data-group-field="fracaoContinuadoEspecifico">
              ${FRACOES_CONTINUADO_ESPECIFICO.map((f) => `<option value="${f.id}" ${grupo.fracaoContinuadoEspecifico === f.id ? 'selected' : ''}>${f.nome}</option>`).join('')}
            </select>
          </div>
        ` : ''}
      </div>
      <label class="checkbox-line"><input type="checkbox" data-group-field="membros__toggle" /> Mostrar membros</label>
      <div class="group-node__children">
        ${grupo.membros.map((m, i) => {
          const membro = membrosDisponiveis.find((d) => d.tipo === m.tipo && d.id === m.id);
          return `
            <div class="vector-row" style="grid-template-columns: 2fr auto;">
              <span>${membro ? escapeHTML(membro.nome) : 'Membro removido'} (${m.tipo})</span>
              <button type="button" class="btn btn--danger btn--tiny" data-action="remove-member" data-group="${grupo.id}" data-idx="${i}">Remover</button>
            </div>
          `;
        }).join('')}
        <div class="field-grid" style="margin-top:.5rem">
          <div class="field">
            <label>Adicionar membro</label>
            <select class="input" data-add-member-select="${grupo.id}">
              <option value="">— selecione —</option>
              ${membrosDisponiveis.filter((d) => !grupo.membros.some((m) => m.tipo === d.tipo && m.id === d.id)).map((d) => `<option value="${d.tipo}:${d.id}">${escapeHTML(d.nome)} (${d.tipo})</option>`).join('')}
            </select>
          </div>
          <button type="button" class="btn btn--soft btn--tiny" data-action="add-member" data-group="${grupo.id}">Adicionar</button>
        </div>
      </div>
      <div class="group-node__result">
        ${calc.detalhes.map((d) => `<div class="row"><span>${escapeHTML(d.label)}</span><span>${d.ehMulta ? d.valor.toFixed(1).replace('.', ',') + ' dias-multa' : formatarDuracao(d.valor)}</span></div>`).join('')}
        <div class="row" style="font-weight:700;border-top:1px solid #ccc;padding-top:.25rem;margin-top:.25rem">
          <span>Resultado do grupo</span><span>${formatarDuracao(calc.dias)}</span>
        </div>
      </div>
    </div>
  `;
  return node;
}

/* ---------- Lista de salvos ---------- */
function renderSavesList() {
  const list = document.getElementById('saves-list');
  const saves = getSaves();
  if (saves.length === 0) {
    list.innerHTML = '<li class="saves__item">Nenhum cálculo salvo.</li>';
    return;
  }
  list.innerHTML = saves.map((s) => `
    <li class="saves__item">
      <span class="grow"><strong>${escapeHTML(s.nome)}</strong><br><time>${new Date(s.criadoEm).toLocaleString('pt-BR')}</time></span>
      <button type="button" class="btn btn--soft btn--tiny" data-action="load-save" data-id="${s.id}">Carregar</button>
      <button type="button" class="btn btn--danger btn--tiny" data-action="delete-save" data-id="${s.id}">Excluir</button>
    </li>
  `).join('');
}

/* ============================================================
   8. EXTRATO E MEMÓRIA DE CÁLCULO (PDF)
   ============================================================ */

function gerarExtratoTexto() {
  let html = `<h1>Dosímetro Penal — Extrato para Sentença</h1>`;
  html += `<p><em>Gerado em ${new Date().toLocaleString('pt-BR')}</em></p>`;

  state.crimes.forEach((crime, idx) => {
    const calc = calcularCrime(crime);
    html += `<h2>Crime ${idx + 1} — ${escapeHTML(crime.nome || 'Sem nome')}</h2>`;
    html += `<p><strong>Pena abstrata:</strong> ${formatarDuracao(calc.primeiraFase.minDias)} a ${formatarDuracao(calc.primeiraFase.maxDias)}.</p>`;

    // 1ª fase
    html += `<h3>1ª Fase — Pena-Base (art. 59 do CP)</h3>`;
    const desf = calc.primeiraFase.incrementos;
    if (desf.length === 0) {
      html += `<p>Nenhuma circunstância judicial desfavorável reconhecida. Pena-base fixada no mínimo legal: <strong>${formatarDuracao(calc.primeiraFase.baseDias)}</strong>.</p>`;
    } else {
      html += `<p>Circunstâncias judiciais desfavoráveis e incrementos:</p><ul>`;
      desf.forEach((i) => { html += `<li>${escapeHTML(i.nome)}: +${formatarDuracao(i.valorDias)} (${escapeHTML(i.descricao)}).</li>`; });
      html += `</ul><p>Pena-base: <strong>${formatarDuracao(calc.primeiraFase.baseDias)}</strong>.</p>`;
    }
    calc.primeiraFase.alertas.forEach((a) => { html += `<p><em>${escapeHTML(a.texto)}</em></p>`; });

    // 2ª fase
    html += `<h3>2ª Fase — Pena Intermediária (arts. 61 a 66 do CP)</h3>`;
    if (calc.segundaFase.incrementos.length === 0) {
      html += `<p>Nenhuma agravante ou atenuante reconhecida. Pena intermediária mantida: <strong>${formatarDuracao(calc.segundaFase.intermediariaDias)}</strong>.</p>`;
    } else {
      html += `<ul>`;
      calc.segundaFase.incrementos.forEach((i) => {
        const sinal = i.valorDias >= 0 ? '+' : '−';
        html += `<li>${escapeHTML(i.nome)}: ${sinal}${formatarDuracao(Math.abs(i.valorDias))} (${escapeHTML(i.descricao)}).</li>`;
      });
      html += `</ul><p>Pena intermediária: <strong>${formatarDuracao(calc.segundaFase.intermediariaDias)}</strong>.</p>`;
    }
    calc.segundaFase.alertas.forEach((a) => { html += `<p><em>${escapeHTML(a.texto)}</em></p>`; });

    // 3ª fase
    html += `<h3>3ª Fase — Pena Definitiva (majorantes e minorantes)</h3>`;
    if (calc.terceiraFase.incrementos.length === 0) {
      html += `<p>Nenhuma majorante ou minorante reconhecida. Pena definitiva: <strong>${formatarDuracao(calc.terceiraFase.definitivaDias)}</strong>.</p>`;
    } else {
      html += `<ul>`;
      calc.terceiraFase.incrementos.forEach((i) => {
        const sinal = i.valorDias >= 0 ? '+' : '−';
        html += `<li>${escapeHTML(i.nome)}: ${sinal}${formatarDuracao(Math.abs(i.valorDias))} (${escapeHTML(i.descricao)}).</li>`;
      });
      html += `</ul><p>Pena definitiva: <strong>${formatarDuracao(calc.terceiraFase.definitivaDias)}</strong>.</p>`;
    }
    calc.terceiraFase.alertas.forEach((a) => { html += `<p><em>${escapeHTML(a.texto)}</em></p>`; });

    // Multa
    if (calc.multa) {
      html += `<h3>Pena de Multa Proporcional</h3>`;
      html += `<p>Dias-multa cominados: ${calc.multa.dmMin} a ${calc.multa.dmMax}. Percentual de exasperação da PPL: ${(calc.multa.percentual * 100).toFixed(2).replace('.', ',')}%. Dias-multa fixados: <strong>${calc.multa.dmOficial.toFixed(1).replace('.', ',')}</strong>.</p>`;
      if (calc.multa.foraDosLimites) {
        html += `<p><em>A pena definitiva está fora do intervalo abstrato. O valor proporcional efetivo seria ${calc.multa.dmEfetivo.toFixed(1).replace('.', ',')} dias-multa.</em></p>`;
      }
    }
  });

  // Unificação
  const total = calcularUnificacaoTotal();
  if (state.groups.length > 0) {
    html += `<h2>Unificação das Penas</h2>`;
    html += `<p><strong>Pena total unificada:</strong> ${formatarDuracao(total.dias)}.</p>`;
    html += `<p><strong>Dias-multa totais:</strong> ${total.diasMulta.toFixed(1).replace('.', ',')}.</p>`;
  }

  return html;
}

function gerarMemoriaTexto() {
  let html = `<h1>Dosímetro Penal — Memória de Cálculo</h1>`;
  html += `<p><em>Gerado em ${new Date().toLocaleString('pt-BR')}</em></p>`;
  html += `<p>Conversão adotada: 1 ano = 12 meses = 360 dias; 1 mês = 30 dias (conversão residual).</p>`;

  state.crimes.forEach((crime, idx) => {
    const calc = calcularCrime(crime);
    html += `<h2>Crime ${idx + 1} — ${escapeHTML(crime.nome || 'Sem nome')}</h2>`;
    html += `<p>PPL abstrata: ${formatarDuracao(calc.primeiraFase.minDias)} a ${formatarDuracao(calc.primeiraFase.maxDias)} (${calc.primeiraFase.minDias} a ${calc.primeiraFase.maxDias} dias; intervalo de ${calc.primeiraFase.intervalo} dias).</p>`;

    html += `<h3>1ª Fase</h3>`;
    html += `<table><tr><th>Vetor / incremento</th><th>Descrição</th><th>Dias</th><th>Formatado</th></tr>`;
    calc.primeiraFase.incrementos.forEach((i) => {
      html += `<tr><td>${escapeHTML(i.nome)}</td><td>${escapeHTML(i.descricao)}</td><td>${i.valorDias.toFixed(2)}</td><td>${formatarDuracao(i.valorDias)}</td></tr>`;
    });
    html += `<tr><th colspan="2">Pena-base</th><th>${calc.primeiraFase.baseDias.toFixed(2)}</th><th>${formatarDuracao(calc.primeiraFase.baseDias)}</th></tr></table>`;

    html += `<h3>2ª Fase</h3>`;
    html += `<table><tr><th>Circunstância</th><th>Descrição</th><th>Dias</th><th>Formatado</th></tr>`;
    calc.segundaFase.incrementos.forEach((i) => {
      html += `<tr><td>${escapeHTML(i.nome)}</td><td>${escapeHTML(i.descricao)}</td><td>${i.valorDias.toFixed(2)}</td><td>${formatarDuracao(i.valorDias)}</td></tr>`;
    });
    html += `<tr><th colspan="2">Pena intermediária</th><th>${calc.segundaFase.intermediariaDias.toFixed(2)}</th><th>${formatarDuracao(calc.segundaFase.intermediariaDias)}</th></tr></table>`;

    html += `<h3>3ª Fase (método sucessivo)</h3>`;
    html += `<table><tr><th>Circunstância</th><th>Descrição</th><th>Dias</th><th>Formatado</th></tr>`;
    calc.terceiraFase.incrementos.forEach((i) => {
      html += `<tr><td>${escapeHTML(i.nome)}</td><td>${escapeHTML(i.descricao)}</td><td>${i.valorDias.toFixed(2)}</td><td>${formatarDuracao(i.valorDias)}</td></tr>`;
    });
    html += `<tr><th colspan="2">Pena definitiva</th><th>${calc.terceiraFase.definitivaDias.toFixed(2)}</th><th>${formatarDuracao(calc.terceiraFase.definitivaDias)}</th></tr></table>`;

    if (calc.multa) {
      html += `<h3>Multa</h3>`;
      html += `<p>Percentual = (${calc.terceiraFase.definitivaDias.toFixed(2)} − ${calc.primeiraFase.minDias}) / ${calc.primeiraFase.intervalo} = ${(calc.multa.percentual * 100).toFixed(2)}%. Dias-multa = ${calc.multa.dmMin} + ${(calc.multa.percentual * 100).toFixed(2)}% × (${calc.multa.dmMax} − ${calc.multa.dmMin}) = ${calc.multa.dmEfetivo.toFixed(2)} (oficial: ${calc.multa.dmOficial.toFixed(2)}).</p>`;
    }
  });

  // Unificação
  if (state.groups.length > 0) {
    html += `<h2>Unificação</h2>`;
    const total = calcularUnificacaoTotal();
    html += `<p>Pena total: ${formatarDuracao(total.dias)}; dias-multa: ${total.diasMulta.toFixed(2)}.</p>`;
  }

  return html;
}

function exportarPDF() {
  const scope = document.querySelector('input[name="export-scope"]:checked').value;
  const area = document.getElementById('print-area');
  let html = '';
  if (scope === 'extrato' || scope === 'ambos') {
    html += `<section>${gerarExtratoTexto()}</section>`;
  }
  if (scope === 'ambos') html += `<div class="page-break"></div>`;
  if (scope === 'memoria' || scope === 'ambos') {
    html += `<section>${gerarMemoriaTexto()}</section>`;
  }
  area.innerHTML = html;
  closeModal('modal-export');
  setTimeout(() => window.print(), 100);
}

/* ============================================================
   9. INICIALIZAÇÃO E EVENTOS
   ============================================================ */

function criarCrime() {
  const novo = {
    id: state.nextCrimeId++,
    nome: '',
    pplMinAnos: 0, pplMinMeses: 0,
    pplMaxAnos: 0, pplMaxMeses: 0,
    multAplicavel: false,
    multDmMin: 10, multDmMax: 360,
    leiDrogas: false,
    mostrarMultaEfetiva: false,
    fase1: { aberta: true, modo: 'fracaoIntervalo', vetores: {}, avulso: { tipo: 'fracao', num: 1, den: 6, anos: 0, meses: 0, dias: 0 } },
    fase2: { aberta: false, circunstancias: [] },
    fase3: { aberta: false, circunstancias: [] },
  };
  state.crimes.push(novo);
  persistState();
  renderAll();
}

function criarGrupo() {
  const novo = {
    id: state.nextGroupId++,
    nome: `Grupo ${state.groups.length + 1}`,
    tipo: 'material',
    membros: [],
    nInfracoes: 2,
    nDelitos: 2,
    fracaoContinuadoEspecifico: '1/2',
  };
  state.groups.push(novo);
  persistState();
  renderAll();
}

/* ---------- Helpers ---------- */
function escapeHTML(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) { return escapeHTML(s); }

function setFieldByPath(obj, path, value) {
  const parts = path.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]]) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

function closeModal(id) {
  const m = document.getElementById(id);
  if (m) m.hidden = true;
}

/* ---------- Delegação de eventos ---------- */
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-action], [data-toggle-phase], [data-close-modal]');
  if (!t) return;

  if (t.dataset.closeModal !== undefined) {
    t.closest('.modal').hidden = true;
    return;
  }

  if (t.dataset.togglePhase) {
    const phase = t.closest('.phase');
    phase.dataset.open = phase.dataset.open === 'true' ? 'false' : 'true';
    const crimeCard = phase.closest('.crime-card');
    if (crimeCard) {
      const crime = state.crimes.find((c) => c.id === Number(crimeCard.dataset.crimeId));
      if (crime) {
        const f = 'fase' + t.dataset.togglePhase;
        if (crime[f]) crime[f].aberta = phase.dataset.open === 'true';
        persistState();
      }
    }
    return;
  }

  const action = t.dataset.action;
  if (action === 'remove-crime') {
    if (!confirm('Excluir este crime?')) return;
    state.crimes = state.crimes.filter((c) => c.id !== Number(t.dataset.id));
    persistState(); renderAll();
  } else if (action === 'add-circunstancia') {
    const card = t.closest('.crime-card');
    const crime = state.crimes.find((c) => c.id === Number(card.dataset.crimeId));
    const fase = t.dataset.fase;
    const lista = fase === '2' ? crime.fase2.circunstancias : crime.fase3.circunstancias;
    lista.push({ nome: '', tipo: fase === '2' ? 'agravante' : 'majorante', num: 1, den: 6 });
    persistState(); renderAll();
  } else if (action === 'remove-circunstancia') {
    const card = t.closest('.crime-card');
    const crime = state.crimes.find((c) => c.id === Number(card.dataset.crimeId));
    const fase = t.dataset.fase;
    const lista = fase === '2' ? crime.fase2.circunstancias : crime.fase3.circunstancias;
    lista.splice(Number(t.dataset.idx), 1);
    persistState(); renderAll();
  } else if (action === 'remove-group') {
    if (!confirm('Excluir este grupo?')) return;
    state.groups = state.groups.filter((g) => g.id !== Number(t.dataset.id));
    persistState(); renderAll();
  } else if (action === 'add-member') {
    const sel = document.querySelector(`[data-add-member-select="${t.dataset.group}"]`);
    if (!sel.value) return;
    const [tipo, idStr] = sel.value.split(':');
    const grupo = state.groups.find((g) => g.id === Number(t.dataset.group));
    grupo.membros.push({ tipo, id: Number(idStr) });
    persistState(); renderAll();
  } else if (action === 'remove-member') {
    const grupo = state.groups.find((g) => g.id === Number(t.dataset.group));
    grupo.membros.splice(Number(t.dataset.idx), 1);
    persistState(); renderAll();
  } else if (action === 'load-save') {
    carregarCalculo(t.dataset.id);
  } else if (action === 'delete-save') {
    excluirCalculo(t.dataset.id);
  }
});

/* ---------- Inputs: crimes ---------- */
document.addEventListener('input', (e) => {
  const el = e.target;
  const card = el.closest('.crime-card');
  if (!card) return;
  const crime = state.crimes.find((c) => c.id === Number(card.dataset.crimeId));
  if (!crime) return;

  // Campos gerais
  if (el.dataset.field) {
    const f = el.dataset.field;
    let val;
    if (el.type === 'checkbox') val = el.checked;
    else if (el.type === 'number') val = el.value === '' ? 0 : Number(el.value);
    else val = el.value;
    setFieldByPath(crime, f, val);
    persistState();
    // Re-render completo para atualizar cálculos e resultados
    renderAll();
    return;
  }

  // Vetores da 1ª fase
  if (el.dataset.vetor && el.dataset.vetorField) {
    const id = el.dataset.vetor;
    const field = el.dataset.vetorField;
    if (!crime.fase1.vetores[id]) crime.fase1.vetores[id] = { status: 'neutro', num: 1, den: 8, peso: 1 };
    crime.fase1.vetores[id][field] = el.type === 'number' ? Number(el.value) : el.value;
    persistState(); renderAll();
    return;
  }

  // Circunstâncias (2ª e 3ª fases)
  if (el.dataset.circField) {
    const row = el.closest('[data-circ-idx]');
    const idx = Number(row.dataset.circIdx);
    const fase = row.dataset.circFase;
    const lista = fase === 'fase2' ? crime.fase2.circunstancias : crime.fase3.circunstancias;
    const c = lista[idx];
    if (!c) return;
    c[el.dataset.circField] = el.type === 'number' ? Number(el.value) : el.value;
    persistState(); renderAll();
    return;
  }
});

/* ---------- Inputs: grupos ---------- */
document.addEventListener('input', (e) => {
  const el = e.target;
  const node = el.closest('.group-node');
  if (!node || !el.dataset.groupField) return;
  const grupo = state.groups.find((g) => g.id === Number(node.dataset.groupId));
  if (!grupo) return;
  const f = el.dataset.groupField;
  if (f === 'membros__toggle') return; // apenas visual
  if (el.type === 'number') grupo[f] = Number(el.value);
  else grupo[f] = el.value;
  persistState(); renderAll();
});

/* ---------- Botões globais ---------- */
document.getElementById('btn-add-crime').addEventListener('click', criarCrime);
document.getElementById('btn-clear-all').addEventListener('click', () => {
  if (!confirm('Limpar todos os crimes e grupos? Esta ação não pode ser desfeita.')) return;
  state = { crimes: [], groups: [], nextCrimeId: 1, nextGroupId: 1 };
  persistState(); renderAll();
});
document.getElementById('btn-open-saves').addEventListener('click', () => {
  renderSavesList();
  document.getElementById('modal-saves').hidden = false;
});
document.getElementById('btn-export-pdf').addEventListener('click', () => {
  document.getElementById('modal-export').hidden = false;
});
document.getElementById('btn-do-print').addEventListener('click', exportarPDF);
document.getElementById('btn-add-group').addEventListener('click', criarGrupo);
document.getElementById('btn-save-current').addEventListener('click', () => {
  salvarCalculoAtual(document.getElementById('save-name-input').value);
});
document.getElementById('btn-export-json').addEventListener('click', exportarJSON);
document.getElementById('input-import-json').addEventListener('change', (e) => {
  if (e.target.files[0]) importarJSON(e.target.files[0]);
});

/* ---------- Fechar modal por backdrop ---------- */
document.querySelectorAll('[data-close-modal]').forEach((el) => {
  el.addEventListener('click', () => el.closest('.modal').hidden = true);
});

/* ---------- Inicialização ---------- */
loadState();
renderAll();
if (state.crimes.length === 0) {
  // Cria um crime de exemplo para não abrir vazio
  criarCrime();
}
