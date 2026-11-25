// ============================================================
// Configuração
// ============================================================

const JSON_PATH = "./procedimentos-laboratorio.json";

// Ordem de exibição das seções na tela inicial (sem busca) e o
// título que aparece acima de cada uma. Tipos que existirem no JSON
// mas não estiverem listados aqui aparecem depois, em ordem alfabética,
// com um título gerado automaticamente.
const GROUP_ORDER = [
  "Laboratório", "Radiografia", "Tomografia", "Ultrassonografia", "Endoscopia",
  "Anatomopatológico", "Biópsia", "Procedimento médico", "Procedimento de enfermagem", "Diária",
];
const GROUP_TITLES = {
  "Laboratório": "Exames de Laboratório",
  "Radiografia": "Exames Raio X",
  "Endoscopia": "Exames de Endoscopia",
  "Anatomopatológico": "Exames Anatomopatológicos",
  "Biópsia": "Biópsias",
  "Procedimento médico": "Procedimentos Médicos",
  "Procedimento de enfermagem": "Procedimentos de Enfermagem",
  "Diária": "Diárias",
  "Tomografia": "Exames de Tomografia",
  "Ultrassonografia": "Exames de Ultrassonografia (USG)",
};

const DEBOUNCE_MS = 120;

// ============================================================
// Estado
// ============================================================

let PROCEDIMENTOS = [];
let REGRAS = { setor_produtor: {}, setor_solicitante: {}, setores: {} };
let filtroTipo = ""; // "" = todos os tipos

const els = {
  content: document.getElementById("content"),
  search: document.getElementById("search"),
  clearBtn: document.getElementById("clear-btn"),
  status: document.getElementById("status-line"),
  sourceFile: document.getElementById("source-file"),
  tipoFilter: document.getElementById("tipo-filter"),
  modal: document.getElementById("info-modal"),
  modalTipo: document.getElementById("modal-tipo"),
  modalTitle: document.getElementById("modal-title"),
  modalCodigo: document.getElementById("modal-codigo"),
  modalCopy: document.getElementById("modal-copy"),
  modalDescricao: document.getElementById("modal-descricao"),
  modalObs: document.getElementById("modal-obs"),
  modalEspecial: document.getElementById("modal-especial"),
  modalEspecialTexto: document.getElementById("modal-especial-texto"),
  modalClose: document.getElementById("modal-close"),
};

// ============================================================
// Utilidades de texto
// ============================================================

function normalize(str) {
  if (!str) return "";
  return str
    .toString()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // remove acentos
    .toLowerCase()
    .trim();
}

// Para código: mantém só dígitos, assim "02.02.01.036-8" e "0202010368"
// e "020201-0368" batem todos com a mesma busca.
function normalizeCode(str) {
  if (!str) return "";
  return str.toString().replace(/[^0-9]/g, "");
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}

// Envolve as ocorrências do termo buscado em <mark>, preservando o
// resto do texto escapado (evita HTML injection).
function highlight(text, rawQuery) {
  const safe = escapeHtml(text ?? "");
  const q = (rawQuery || "").trim();
  if (!q) return safe;

  const qNorm = normalize(q);
  const textNorm = normalize(text ?? "");
  const idx = textNorm.indexOf(qNorm);
  if (idx === -1 || qNorm.length === 0) return safe;

  // Recalcula os índices em cima do texto original (não normalizado)
  // assumindo que normalize() não muda o comprimento da string
  // (troca de caractere 1:1, o que vale para remoção de acento em pt-BR
  // na prática — evita depender de libs externas).
  const before = escapeHtml(text.slice(0, idx));
  const match = escapeHtml(text.slice(idx, idx + qNorm.length));
  const after = escapeHtml(text.slice(idx + qNorm.length));
  return `${before}<mark>${match}</mark>${after}`;
}

function formatCurrencyBRL(value) {
  if (typeof value !== "number") return '<span class="valor-pendente">A definir</span>';
  return value.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ============================================================
// Carregamento dos dados
// ============================================================

async function loadData() {
  try {
    const res = await fetch(JSON_PATH, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    PROCEDIMENTOS = Array.isArray(data.procedimentos) ? data.procedimentos : [];
    REGRAS = {
      setor_produtor: data.regras?.setor_produtor || {},
      setor_solicitante: data.regras?.setor_solicitante || {},
      setores: data.regras?.setores || {},
    };

    if (els.sourceFile) els.sourceFile.textContent = JSON_PATH.replace("./", "");

    populateTipoFilter();
    renderDefaultView();
  } catch (err) {
    console.error("Falha ao carregar procedimentos:", err);
    els.content.innerHTML = `
      <div class="empty-state">
        <strong>Não foi possível carregar os procedimentos</strong>
        Confira se o arquivo <code>${escapeHtml(JSON_PATH)}</code> está na mesma pasta
        deste site e se ele está sendo aberto por um servidor local
        (arquivos abertos direto com "file://" costumam bloquear essa
        requisição no navegador).
      </div>`;
  }
}

// ============================================================
// Filtro por tipo
// ============================================================

// Lista de procedimentos já filtrada pelo tipo escolhido (ou todos).
function listaBase() {
  return filtroTipo
    ? PROCEDIMENTOS.filter((p) => p.tipo === filtroTipo)
    : PROCEDIMENTOS;
}

function filtroLabel() {
  if (!filtroTipo) return "";
  const titulo = GROUP_TITLES[filtroTipo] || `Exames de ${filtroTipo}`;
  return ` — filtro: ${titulo}`;
}

// As opções vêm do próprio JSON: quando você cadastrar Ultrassonografia,
// Tomografia etc., elas aparecem aqui sozinhas.
function populateTipoFilter() {
  const groups = groupByTipo(PROCEDIMENTOS);
  els.tipoFilter.innerHTML =
    `<option value="">Todos os tipos</option>` +
    groups
      .map(
        (g) =>
          `<option value="${escapeHtml(g.tipo)}">${escapeHtml(g.titulo)} (${g.itens.length})</option>`
      )
      .join("");
  els.tipoFilter.value = filtroTipo;
}

// ============================================================
// Busca
// ============================================================

// Retorna um número de relevância (menor = mais relevante) ou null
// se o item não corresponde à busca.
function matchScore(item, rawQuery) {
  const q = normalize(rawQuery);
  const qCode = normalizeCode(rawQuery);

  const codigoNorm = normalizeCode(item.codigo);
  const nomeNorm = normalize(item.nome);
  const tipoNorm = normalize(item.tipo);
  const apelidosNorm = (item.apelidos || []).map(normalize);

  if (qCode.length >= 3 && codigoNorm === qCode) return 0; // código exato
  if (qCode.length >= 3 && codigoNorm.startsWith(qCode)) return 1; // código parcial
  if (nomeNorm === q) return 2; // nome exato
  if (apelidosNorm.includes(q)) return 3; // apelido exato
  if (nomeNorm.startsWith(q)) return 4; // nome começa com
  if (apelidosNorm.some((a) => a.startsWith(q))) return 5; // apelido começa com
  if (nomeNorm.includes(q)) return 6; // nome contém
  if (apelidosNorm.some((a) => a.includes(q))) return 7; // apelido contém
  if (tipoNorm.includes(q)) return 8; // tipo contém

  return null;
}

function search(rawQuery) {
  const results = [];
  for (const item of listaBase()) {
    const score = matchScore(item, rawQuery);
    if (score !== null) results.push({ item, score });
  }
  results.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    return normalize(a.item.nome).localeCompare(normalize(b.item.nome), "pt-BR");
  });
  return results.map((r) => r.item);
}

// ============================================================
// Renderização — visão padrão (sem busca), agrupada por tipo
// ============================================================

function groupByTipo(items) {
  const groups = new Map();
  for (const item of items) {
    const tipo = item.tipo || "Outros";
    if (!groups.has(tipo)) groups.set(tipo, []);
    groups.get(tipo).push(item);
  }

  const orderedTipos = [
    ...GROUP_ORDER.filter((t) => groups.has(t)),
    ...[...groups.keys()].filter((t) => !GROUP_ORDER.includes(t)).sort((a, b) => a.localeCompare(b, "pt-BR")),
  ];

  return orderedTipos.map((tipo) => ({
    tipo,
    titulo: GROUP_TITLES[tipo] || `Exames de ${tipo}`,
    itens: groups.get(tipo).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")),
  }));
}

function renderDefaultView() {
  if (PROCEDIMENTOS.length === 0) {
    els.content.innerHTML = `
      <div class="empty-state">
        <strong>Nenhum procedimento cadastrado ainda</strong>
        Adicione itens ao arquivo JSON para eles aparecerem aqui.
      </div>`;
    els.status.textContent = "";
    return;
  }

  const groups = groupByTipo(listaBase());

  els.content.innerHTML = groups
    .map(
      (group) => `
        <section class="group">
          <h2 class="group-title">${escapeHtml(group.titulo.toUpperCase())}<span class="group-count">(${group.itens.length})</span></h2>
          ${buildTable(group.itens, "")}
        </section>`
    )
    .join("");

  els.status.textContent = `${listaBase().length} procedimento(s) cadastrado(s)${filtroLabel()}.`;

}

// ============================================================
// Renderização — resultados de busca (tabela)
// ============================================================

function renderSetorProdutor(item) {
  const codigo = item.setor_produtor;
  if (!codigo) {
    const regraTexto = REGRAS.setor_produtor?.[item.setor_produtor_regra];
    return regraTexto ? `<span class="setor-regra">${escapeHtml(regraTexto)}</span>` : "—";
  }
  const nomeSetor = REGRAS.setores?.[codigo];
  return nomeSetor ? `${escapeHtml(codigo)} — ${escapeHtml(nomeSetor)}` : escapeHtml(codigo);
}

function renderPrestador(item) {
  if (item.prestador === undefined || item.prestador === null) return "—";
  const desc = item.prestador_descricao
    ? `<span class="prestador-desc">${escapeHtml(item.prestador_descricao)}</span>`
    : "";
  const cbo = item.cbo_obrigatorio
    ? `<span class="cbo-tag" title="É obrigatório preencher o CBO">CBO</span>`
    : "";
  return `<span class="prestador-num">${escapeHtml(item.prestador)}</span>${cbo}${desc}`;
}

function renderSetorSolicitante(item) {
  if (item.setor_solicitante) return escapeHtml(item.setor_solicitante);
  const regraTexto = REGRAS.setor_solicitante?.[item.setor_solicitante_regra];
  if (regraTexto) return `<span class="setor-regra">${escapeHtml(regraTexto)}</span>`;
  return "—";
}

// ------------------------------------------------------------
// Botão "copiar código"
// ------------------------------------------------------------
const ICON_COPY = `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" aria-hidden="true"><rect x="7" y="7" width="9" height="9" rx="1.8" stroke="currentColor" stroke-width="1.6"/><path d="M13 7V5.8A1.8 1.8 0 0 0 11.2 4H5.8A1.8 1.8 0 0 0 4 5.8v5.4A1.8 1.8 0 0 0 5.8 13H7" stroke="currentColor" stroke-width="1.6"/></svg>`;
const ICON_CHECK = `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" aria-hidden="true"><path d="M4.5 10.5l3.8 3.8 7.2-8" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function copyButtonHtml(codigo) {
  return `<button type="button" class="btn-copy" data-copy="${escapeHtml(codigo)}" title="Copiar código" aria-label="Copiar código ${escapeHtml(codigo)}">${ICON_COPY}</button>`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {
    // Plano B para navegadores/contextos sem a API de área de transferência.
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch (_) {
      return false;
    }
  }
}

document.addEventListener("click", async (e) => {
  const btn = e.target.closest(".btn-copy");
  if (!btn) return;
  const ok = await copyText(btn.dataset.copy);
  btn.classList.toggle("copiado", ok);
  btn.classList.toggle("erro", !ok);
  btn.innerHTML = ok ? ICON_CHECK : ICON_COPY;
  btn.title = ok ? "Código copiado!" : "Não foi possível copiar";
  clearTimeout(btn._t);
  btn._t = setTimeout(() => {
    btn.classList.remove("copiado", "erro");
    btn.innerHTML = ICON_COPY;
    btn.title = "Copiar código";
  }, 1500);
});

function buildTable(items, rawQuery) {
  const rows = items
    .map((item) => {
      const apelidos = (item.apelidos || [])
        .map((a) => `<span class="apelido-chip">${highlight(a, rawQuery)}</span>`)
        .join("");

      const obs = item.observacao
        ? `<span class="obs">${escapeHtml(item.observacao)}</span>`
        : "";

      const badge = item.conferir_sigtap
        ? `<span class="conferir-badge" title="Cadastro pendente de confirmação">!</span>`
        : "";

      return `
        <tr data-codigo="${escapeHtml(item.codigo)}">
          <td class="col-codigo">
            <span class="codigo-wrap">
              <span class="codigo-texto">${highlight(item.codigo, rawQuery)}</span>
              ${copyButtonHtml(item.codigo)}
            </span>
          </td>
          <td class="col-nome">
            <span class="nome-principal">${highlight(item.nome, rawQuery)}</span>${badge}
            ${obs}
          </td>
          <td class="col-apelidos">${apelidos || "—"}</td>
          <td class="col-setor">${renderSetorProdutor(item)}</td>
          <td class="col-setor">${renderSetorSolicitante(item)}</td>
          <td class="col-prestador">${renderPrestador(item)}</td>
          <td class="col-valor">${formatCurrencyBRL(item.valor_final)}</td>
          <td class="col-acao"><button type="button" class="btn-info">Visualizar informações</button></td>
        </tr>`;
    })
    .join("");

  return `
    <div class="table-wrap">
      <table class="results">
        <thead>
          <tr>
            <th>Código</th>
            <th>Nome do procedimento</th>
            <th>Apelidos</th>
            <th>Setor produtor</th>
            <th>Setor solicitante</th>
            <th>Prestador</th>
            <th>Valor final</th>
            <th></th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderResultsView(items, rawQuery) {
  if (items.length === 0) {
    els.content.innerHTML = `
      <div class="empty-state">
        <strong>Nenhum procedimento encontrado</strong>
        Tente buscar pelo código, por parte do nome ou por um apelido conhecido do exame.
      </div>`;
    els.status.textContent = `Nenhum resultado para "${rawQuery}"${filtroLabel()}.`;
    return;
  }

  els.content.innerHTML = buildTable(items, rawQuery);

  els.status.textContent = `${items.length} resultado(s) para "${rawQuery}"${filtroLabel()}.`;
}

// ============================================================
// Modal de informações
// ============================================================

function openModal(codigo) {
  const item = PROCEDIMENTOS.find((p) => p.codigo === codigo);
  if (!item) return;

  els.modalTipo.textContent = item.tipo || "";
  els.modalTitle.textContent = item.nome;
  els.modalCodigo.textContent = item.codigo;
  els.modalCopy.dataset.copy = item.codigo;

  if (item.descricao) {
    els.modalDescricao.textContent = item.descricao;
    els.modalDescricao.classList.remove("vazio");
  } else {
    els.modalDescricao.textContent = "Descrição não cadastrada para este procedimento.";
    els.modalDescricao.classList.add("vazio");
  }

  if (item.descricao_especial) {
    els.modalEspecialTexto.textContent = item.descricao_especial;
    els.modalEspecial.hidden = false;
  } else {
    els.modalEspecial.hidden = true;
  }

  if (item.observacao) {
    els.modalObs.textContent = item.observacao;
    els.modalObs.hidden = false;
  } else {
    els.modalObs.hidden = true;
  }

  els.modal.showModal();
}

function closeModal() {
  els.modal.close();
}

// Só o botão "Visualizar informações" abre o modal. O restante da
// linha não é clicável, para o texto (ex.: código) poder ser
// selecionado e copiado normalmente.
els.content.addEventListener("click", (e) => {
  const btn = e.target.closest(".btn-info");
  if (!btn) return;
  const row = btn.closest("[data-codigo]");
  if (row) openModal(row.dataset.codigo);
});

els.modalClose.addEventListener("click", closeModal);

// Clique no fundo escurecido (fora da caixa) fecha o modal.
els.modal.addEventListener("click", (e) => {
  if (e.target === els.modal) closeModal();
});

// ============================================================
// Eventos
// ============================================================

function handleSearchInput() {
  const query = els.search.value;
  els.clearBtn.hidden = query.trim().length === 0;

  if (query.trim().length === 0) {
    renderDefaultView();
    return;
  }

  const results = search(query);
  renderResultsView(results, query.trim());
}

const debouncedSearch = debounce(handleSearchInput, DEBOUNCE_MS);

els.search.addEventListener("input", debouncedSearch);

els.tipoFilter.addEventListener("change", () => {
  filtroTipo = els.tipoFilter.value;
  els.tipoFilter.classList.toggle("ativo", filtroTipo !== "");
  handleSearchInput();
});

els.clearBtn.addEventListener("click", () => {
  els.search.value = "";
  els.clearBtn.hidden = true;
  renderDefaultView();
  els.search.focus();
});

// Atalho: "/" foca a busca de qualquer lugar da página (comum em
// ferramentas internas de busca).
document.addEventListener("keydown", (e) => {
  if (els.modal.open) return;
  if (e.key === "/" && document.activeElement !== els.search) {
    e.preventDefault();
    els.search.focus();
  }
  if (e.key === "Escape" && document.activeElement === els.search) {
    els.search.value = "";
    els.clearBtn.hidden = true;
    renderDefaultView();
  }
});

// ============================================================
// Início
// ============================================================

loadData();
