import { loadState, saveState } from "./data.js";
import { renderModel } from "./model3d.js";
import { forecastDate as calculateForecastDate, projectProgress } from "./project-metrics.js";
import { beginStageWork, endStageWork } from "./stage-timing.js";
import { parseMaterialsCsv } from "./material-csv.js";

const app = document.querySelector("#app");
const navItems = [
  ["overview", "Visão geral", "⌂"],
  ["projects", "Obras", "▤"],
  ["materials", "Materiais", "◈"],
  ["activity", "Atividades", "↻"],
  ["settings", "Dados e cópias", "⚙"],
];
const statusNames = {
  planejada: "Planejada",
  em_andamento: "Em andamento",
  pausada: "Pausada",
  bloqueada: "Bloqueada",
  concluida: "Concluída",
};
const materialStatusNames = {
  previsto: "Previsto",
  "aguardando recebimento": "Aguardando recebimento",
  recebido: "Recebido",
  reservado: "Reservado",
  "em uso": "Em uso",
  utilizado: "Utilizado",
};
const materialStatusClasses = {
  previsto: "status-planejada",
  "aguardando recebimento": "status-pending",
  recebido: "status-received",
  reservado: "status-reserved",
  "em uso": "status-in-use",
  utilizado: "status-utilized",
};
const weldStatusNames = {
  planejada: "Planejada",
  soldada: "Soldada",
  aguardando_inspecao: "Aguardando inspeção",
  aprovada: "Aprovada",
  reprovada: "Reprovada",
};

let state;
let view = "overview";
let activeProjectId = null;
let selectedStageId = null;
let selectedComponent = null;
let workFilter = "todas";
let materialFilter = "todos";
let searchText = "";
let toastMessage = "";
let toastTimeout;
let modelYaw = 0.65;
let modelScale = 1;
let dragState = null;
let suppressModelClick = false;
let documentToolsPromise;
let documentToolsModule;

function documentTools() {
  if (!documentToolsPromise) {
    documentToolsPromise = import("./documents.js").then((module) => {
      documentToolsModule = module;
      return module;
    });
  }
  return documentToolsPromise;
}

function requiredQualityCheckMissing(project, stage) {
  return (project.qualityChecks || []).find((check) => check.stageId === stage.id && check.required !== false && !check.completed);
}

function confirmAction(title, description, confirmLabel = "Confirmar") {
  const dialog = document.querySelector("#confirm-dialog");
  document.querySelector("#confirm-title").textContent = title;
  document.querySelector("#confirm-description").textContent = description;
  document.querySelector("#confirm-submit").textContent = confirmLabel;
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), { once: true });
    dialog.showModal();
  });
}

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
}[character]));

const formatDate = (date) => new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "short",
  year: "numeric",
}).format(new Date(`${date}T12:00:00`));

const formatDateTime = (date) => new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
}).format(new Date(date));

const localDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const today = () => localDate(new Date());
const makeId = () => globalThis.crypto?.randomUUID?.() || `u-${Date.now()}-${Math.random().toString(16).slice(2)}`;

function progress(project) {
  return projectProgress(project);
}

function isOverdue(project) {
  return project.dueDate < today() && progress(project) < 100;
}

function isBlocked(project) {
  return project.stages.some((stage) => stage.status === "bloqueada");
}

function projectStatus(project) {
  if (progress(project) === 100) return "concluida";
  if (isBlocked(project)) return "bloqueada";
  if (isOverdue(project)) return "atrasada";
  return "em_andamento";
}

function statusLabel(status) {
  return ({ atrasada: "Atrasada", em_andamento: "Em andamento", ...statusNames })[status] || status;
}

function statusClass(status) {
  return `status-${status}`;
}

function getProject(projectId = activeProjectId) {
  return state.projects.find((project) => project.id === projectId);
}

function stageMaterials(project, stage) {
  return project.materials.filter((material) => stage.materialIds.includes(material.id));
}

function materialShortage(project, stage) {
  return stageMaterials(project, stage).find((material) => material.available < material.quantity);
}

function dependencyMissing(project, stage) {
  return stage.dependencies
    .map((dependencyId) => project.stages.find((item) => item.id === dependencyId))
    .filter((dependency) => !dependency || dependency.status !== "concluida");
}

function stageActionBlock(project, stage, action = "start-stage") {
  const missing = dependencyMissing(project, stage);
  if (missing.length) return `Dependência pendente: ${missing.map((item) => item?.name || "etapa").join(", ")}.`;
  if (action === "complete-stage") return "";
  const materials = stageMaterials(project, stage);
  const shortage = materials.find((material) => material.available < material.quantity);
  if (shortage) return `Material insuficiente: ${shortage.name} (${shortage.available} de ${shortage.quantity} ${shortage.unit}).`;
  const pending = materials.find((material) => ["previsto", "aguardando recebimento"].includes(material.status));
  if (pending) return `Material ainda não liberado: ${pending.name} (${materialStatusNames[pending.status]}).`;
  return "";
}

function nextStage(project) {
  return project.stages.find((stage) => stage.status !== "concluida");
}

function forecast(project) {
  const date = calculateForecastDate(project);
  return date ? localDate(date) : null;
}

function formatForecast(project) {
  if (progress(project) === 100) return "Concluída";
  const date = forecast(project);
  if (!date) return "Indeterminada · há etapa pausada ou bloqueada";
  return formatDate(date);
}

function forecastBasis(project) {
  const estimated = forecast(project);
  if (!estimated) return "Sem previsão enquanto houver etapa pausada ou bloqueada.";
  if (progress(project) === 100) return "Todas as etapas foram confirmadas.";
  const difference = Math.round((new Date(`${project.dueDate}T12:00:00`) - new Date(`${estimated}T12:00:00`)) / 86400000);
  if (difference < 0) return `Caminho crítico em dias úteis · ${Math.abs(difference)} dia(s) após o prazo-base.`;
  return `Caminho crítico em dias úteis · ${difference} dia(s) de margem ao prazo-base.`;
}

function materialStatusClass(status) {
  return materialStatusClasses[status] || "status-planejada";
}

function showToast(message) {
  toastMessage = message;
  renderToast();
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    toastMessage = "";
    renderToast();
  }, 4500);
}

function renderToast() {
  const toast = document.querySelector("#toast");
  if (!toast) return;
  toast.textContent = toastMessage;
  toast.hidden = !toastMessage;
}

function projectPill(project) {
  const status = projectStatus(project);
  return `<span class="status-pill ${statusClass(status)}"><span class="status-dot"></span>${escapeHtml(statusLabel(status))}</span>`;
}

function progressBar(project) {
  return `<div class="progress-track" role="progressbar" aria-label="Progresso de ${escapeHtml(project.name)}" aria-valuenow="${progress(project)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${progress(project)}%"></span></div>`;
}

function projectCard(project) {
  const next = nextStage(project);
  return `<article class="project-card">
    <button class="project-card-main" data-action="open-project" data-project="${escapeHtml(project.id)}" aria-label="Abrir ${escapeHtml(project.name)}">
      <div class="project-card-top"><span class="eyebrow">${escapeHtml(project.code)}</span>${projectPill(project)}</div>
      <h3>${escapeHtml(project.name)}</h3>
      <p class="muted">${escapeHtml(project.client)}</p>
      <div class="project-progress-label"><span>Progresso confirmado</span><strong>${progress(project)}%</strong></div>
      ${progressBar(project)}
      <div class="project-card-meta"><span>Próxima: ${escapeHtml(next?.name || "Finalizada")}</span><span>Prazo ${formatDate(project.dueDate)}</span></div>
    </button>
    <button class="project-card-delete" data-action="delete-project" data-project="${escapeHtml(project.id)}" aria-label="Excluir obra ${escapeHtml(project.name)}" title="Excluir obra">×</button>
    <button class="card-arrow" data-action="open-project" data-project="${escapeHtml(project.id)}" aria-label="Ver detalhes de ${escapeHtml(project.name)}">↗</button>
  </article>`;
}

function statCard(label, value, note, icon, tone = "") {
  return `<article class="stat-card ${tone}"><div class="stat-icon" aria-hidden="true">${icon}</div><p>${label}</p><strong>${value}</strong><span>${note}</span></article>`;
}

function listProjects() {
  let projects = [...state.projects];
  if (workFilter === "atrasadas") projects = projects.filter(isOverdue);
  if (workFilter === "bloqueadas") projects = projects.filter(isBlocked);
  if (workFilter === "andamento") projects = projects.filter((project) => projectStatus(project) === "em_andamento");
  if (searchText) {
    const query = searchText.toLocaleLowerCase("pt-BR");
    projects = projects.filter((project) => `${project.code} ${project.name} ${project.client} ${project.responsible}`.toLocaleLowerCase("pt-BR").includes(query));
  }
  return projects;
}

function overviewView() {
  const overdue = state.projects.filter(isOverdue).length;
  const blocked = state.projects.filter(isBlocked).length;
  const dueSoon = state.projects.filter((project) => {
    const days = (new Date(`${project.dueDate}T12:00:00`) - new Date(`${today()}T12:00:00`)) / 86400000;
    return days >= 0 && days <= 7 && progress(project) < 100;
  }).length;
  const alerts = state.projects.flatMap((project) => project.stages
    .filter((stage) => stage.status === "bloqueada")
    .map((stage) => ({ project, stage })));
  const currentProjects = state.projects.filter((project) => progress(project) < 100 && !isBlocked(project));

  return `<div class="page-heading">
    <div><p class="eyebrow">ACOMPANHAMENTO DA PRODUÇÃO</p><h1>Bom trabalho. Vamos ao que importa.</h1><p class="muted">Situação das obras e próximos passos da fábrica.</p></div>
    <button class="button button-primary" data-action="show-view" data-view="projects">Ver todas as obras <span aria-hidden="true">→</span></button>
  </div>
  <section class="stats-grid" aria-label="Resumo das obras">
    ${statCard("Obras em andamento", currentProjects.length, "sem bloqueios registrados", "▤")}
    ${statCard("Atrasadas", overdue, overdue ? "requerem revisão de prazo" : "nenhuma obra fora do prazo", "◷", overdue ? "stat-warning" : "")}
    ${statCard("Bloqueadas", blocked, blocked ? "com impedimento registrado" : "nenhum impedimento ativo", "⛔", blocked ? "stat-danger" : "")}
    ${statCard("Prazo em até 7 dias", dueSoon, "obras que pedem atenção", "⚑", dueSoon ? "stat-accent" : "")}
  </section>
  <section class="overview-grid">
    <div class="section-panel works-panel">
      <div class="section-heading"><div><p class="eyebrow">PORTFÓLIO</p><h2>Obras em foco</h2></div><button class="text-button" data-action="show-view" data-view="projects">Ver todas <span aria-hidden="true">→</span></button></div>
      <div class="project-list compact-list">${state.projects.map(projectCard).join("")}</div>
    </div>
    <aside class="section-panel alerts-panel">
      <div class="section-heading"><div><p class="eyebrow">AÇÃO NECESSÁRIA</p><h2>Alertas de produção</h2></div><span class="alert-counter">${alerts.length}</span></div>
      ${alerts.length ? `<div class="alert-list">${alerts.map(({ project, stage }) => `<article class="alert-item">
        <span class="alert-mark" aria-hidden="true">!</span>
        <div><strong>${escapeHtml(stage.name)}</strong><p>${escapeHtml(project.name)} · ${escapeHtml(stage.blockReason || "Etapa bloqueada")}</p><button class="text-button" data-action="open-project" data-project="${escapeHtml(project.id)}">Abrir obra →</button></div>
      </article>`).join("")}</div>` : `<div class="empty-state"><span aria-hidden="true">✓</span><strong>Sem bloqueios registrados</strong><p>Novos impedimentos aparecerão aqui.</p></div>`}
      <div class="alert-footnote"><span class="material-mark" aria-hidden="true">◈</span><p>${state.projects.reduce((sum, project) => sum + project.materials.filter((material) => material.available < material.quantity).length, 0)} pendência(s) de material registradas. <button class="inline-link" data-action="show-view" data-view="materials">Ver materiais</button></p></div>
    </aside>
  </section>
  <section class="section-panel focus-panel">
    <div class="section-heading"><div><p class="eyebrow">PRÓXIMO PASSO</p><h2>Produção em andamento</h2></div></div>
    <div class="focus-grid">${currentProjects.slice(0, 3).map((project) => {
      const next = nextStage(project);
      return `<button class="focus-item" data-action="open-project" data-project="${escapeHtml(project.id)}"><span class="focus-code">${escapeHtml(project.code)}</span><strong>${escapeHtml(project.name)}</strong><span>${escapeHtml(next?.name || "Etapas concluídas")}</span><span class="focus-arrow">→</span></button>`;
    }).join("")}</div>
  </section>`;
}

function projectListView() {
  const items = listProjects();
  return `<div class="page-heading">
    <div><p class="eyebrow">PORTFÓLIO DE FABRICAÇÃO</p><h1>Obras</h1><p class="muted">Acompanhe prazos, responsáveis e etapas confirmadas.</p></div>
    <div class="heading-actions"><span class="count-label">${items.length} ${items.length === 1 ? "obra" : "obras"}</span><button class="button button-primary" data-action="new-project">Nova obra <span aria-hidden="true">+</span></button></div>
  </div>
  <section class="section-panel list-page-panel">
    <div class="list-controls">
      <label class="search-field"><span aria-hidden="true">⌕</span><span class="sr-only">Buscar obras</span><input id="work-search" type="search" placeholder="Buscar por obra, cliente ou responsável" value="${escapeHtml(searchText)}" autocomplete="off"></label>
      <div class="filter-group" role="group" aria-label="Filtrar obras">
        ${[["todas", "Todas"], ["andamento", "Em andamento"], ["atrasadas", "Atrasadas"], ["bloqueadas", "Bloqueadas"]].map(([value, label]) => `<button class="filter-chip ${workFilter === value ? "active" : ""}" data-action="filter-works" data-filter="${value}" aria-pressed="${workFilter === value}">${label}</button>`).join("")}
      </div>
    </div>
    <div class="project-list" id="project-list">${items.length ? items.map(projectCard).join("") : `<div class="empty-state"><strong>Nenhuma obra encontrada</strong><p>Tente outro termo ou filtro.</p></div>`}</div>
  </section>`;
}

function stageStatusDescription(project, stage) {
  const pointedHours = (stage.timeEntries || []).reduce((total, entry) => total + (Number(entry.hours) || 0), 0);
  const hoursLabel = pointedHours > 0 ? ` · ${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(pointedHours)} h apontadas` : "";
  if (stage.status === "bloqueada") return `${stage.blockReason || "Impedimento registrado."}${hoursLabel}`;
  if (stage.status === "concluida") return `${stage.startedAt ? `Iniciada em ${formatDateTime(stage.startedAt)} · ` : ""}${stage.completedAt ? `Concluída em ${formatDateTime(stage.completedAt)}` : "Conclusão registrada"}${hoursLabel}`;
  const missing = dependencyMissing(project, stage);
  if (missing.length) return `Aguardando: ${missing.map((item) => item?.name || "etapa anterior").join(", ")}`;
  const shortage = materialShortage(project, stage);
  if (shortage) return `Material insuficiente: ${shortage.available}/${shortage.quantity} ${shortage.unit} de ${shortage.name}`;
  if (stage.status === "em_andamento" && stage.startedAt) return `Iniciada em ${formatDateTime(stage.startedAt)}${hoursLabel}`;
  if (stage.status === "pausada") return `Etapa pausada; aguardando retomada${hoursLabel}.`;
  return `${stage.durationDays} dias previstos · ${stage.responsible}${hoursLabel}`;
}

function stageControls(project, stage) {
  if (stage.status === "concluida") return `<span class="stage-complete-label">✓ Confirmada</span>`;
  if (stage.status === "em_andamento") return `<div class="stage-actions"><button class="button button-small button-quiet" data-action="pause-stage" data-stage="${escapeHtml(stage.id)}">Pausar</button><button class="button button-small button-primary" data-action="complete-stage" data-stage="${escapeHtml(stage.id)}">Concluir</button><button class="button button-small button-quiet" data-action="block-stage" data-stage="${escapeHtml(stage.id)}">Registrar impedimento</button></div>`;
  if (stage.status === "bloqueada" || stage.status === "pausada") {
    const reason = stageActionBlock(project, stage, "resume-stage");
    return `<div class="stage-actions"><button class="button button-small button-primary" data-action="resume-stage" data-stage="${escapeHtml(stage.id)}" ${reason ? `disabled title="${escapeHtml(reason)}"` : ""}>Retomar</button>${reason ? `<span class="stage-disabled-note">${escapeHtml(reason)}</span>` : ""}</div>`;
  }
  const reason = stageActionBlock(project, stage, "start-stage");
  return `<div class="stage-actions"><button class="button button-small button-primary" data-action="start-stage" data-stage="${escapeHtml(stage.id)}" ${reason ? `disabled title="${escapeHtml(reason)}"` : ""}>Iniciar</button><button class="button button-small button-quiet" data-action="block-stage" data-stage="${escapeHtml(stage.id)}">Registrar impedimento</button>${reason ? `<span class="stage-disabled-note">${escapeHtml(reason)}</span>` : ""}</div>`;
}

function stageRow(project, stage, index) {
  const relatedMaterials = stageMaterials(project, stage);
  return `<article class="stage-row ${selectedStageId === stage.id ? "stage-selected" : ""}" id="stage-${escapeHtml(stage.id)}">
    <button class="stage-select" data-action="select-stage" data-stage="${escapeHtml(stage.id)}" aria-label="Selecionar etapa ${escapeHtml(stage.name)}">
      <span class="timeline-marker ${statusClass(stage.status)}">${stage.status === "concluida" ? "✓" : index + 1}</span>
      <span class="stage-main"><strong>${escapeHtml(stage.name)}</strong><span>${escapeHtml(stageStatusDescription(project, stage))}</span></span>
      <span class="status-pill ${statusClass(stage.status)}"><span class="status-dot"></span>${escapeHtml(statusNames[stage.status])}</span>
      <span class="stage-chevron" aria-hidden="true">›</span>
    </button>
    <div class="stage-row-bottom">
      <span>Responsável: ${escapeHtml(stage.responsible)}</span>
      <span>${stage.dependencies.length ? `Depende de ${stage.dependencies.map((id) => escapeHtml(project.stages.find((item) => item.id === id)?.name || id)).join(", ")}` : "Sem dependências"}</span>
      <span>${relatedMaterials.length ? `Materiais: ${relatedMaterials.map((material) => escapeHtml(material.name)).join(", ")}` : "Sem material vinculado"}</span>
    </div>
    ${stageControls(project, stage)}
    ${stage.status !== "planejada" ? `<div class="stage-actions"><button class="text-button" data-action="record-hours" data-stage="${escapeHtml(stage.id)}">Apontar horas</button></div>` : ""}
  </article>`;
}

function materialRow(material, project) {
  const shortage = material.available < material.quantity;
  const certificateDocument = project.documents?.find((item) => item.id === material.certificateDocumentId && item.extension === ".pdf");
  return `<tr>
    <td><strong>${escapeHtml(material.name)}</strong><span class="table-sub">${escapeHtml(material.lot)} · ${escapeHtml(material.certificate)}${certificateDocument ? ` · <button class="text-button" data-action="open-pdf" data-document="${escapeHtml(certificateDocument.id)}">Abrir certificado</button>` : ""}</span></td>
    <td>${material.quantity} ${escapeHtml(material.unit)}</td>
    <td>${material.available} ${escapeHtml(material.unit)}${shortage ? `<span class="shortage-label">Faltam ${material.quantity - material.available}</span>` : ""}</td>
    <td><span class="status-pill ${materialStatusClass(material.status)}"><span class="status-dot"></span>${escapeHtml(materialStatusNames[material.status] || material.status)}</span><div class="material-row-actions"><button class="text-button material-edit" data-action="edit-material" data-project="${escapeHtml(project.id)}" data-material="${escapeHtml(material.id)}">Editar</button><button class="text-button material-delete" data-action="delete-material" data-project="${escapeHtml(project.id)}" data-material="${escapeHtml(material.id)}">Excluir</button></div></td>
  </tr>`;
}

function stageForMaterial(project, material) {
  return project.stages.find((stage) => stage.id === material.stageId);
}

function selectedStageDetails(project) {
  const stage = project.stages.find((item) => item.id === selectedStageId);
  if (!stage) return "";
  const materials = stageMaterials(project, stage);
  return `<aside class="selected-stage-card"><div class="selected-stage-head"><span class="eyebrow">COMPONENTE / ETAPA SELECIONADA</span><button class="icon-button" data-action="select-stage" data-stage="" aria-label="Fechar detalhes da etapa">×</button></div>
    <strong>${escapeHtml(stage.name)}</strong><span class="status-pill ${statusClass(stage.status)}"><span class="status-dot"></span>${escapeHtml(statusNames[stage.status])}</span>
    <p>${escapeHtml(stageStatusDescription(project, stage))}</p>
    <span class="selected-material-label">Materiais associados</span>
    ${materials.length ? `<ul>${materials.map((material) => `<li>${escapeHtml(material.name)} · ${material.available}/${material.quantity} ${escapeHtml(material.unit)} disponíveis</li>`).join("")}</ul>` : `<p class="muted">Nenhum material associado a esta etapa.</p>`}
    <button class="text-button" data-action="focus-stage" data-stage="${escapeHtml(stage.id)}">Localizar na sequência →</button>
  </aside>`;
}

function selectedComponentDetails(project) {
  if (!selectedComponent) return "";
  const stage = project.stages.find((item) => item.id === selectedComponent.stageId);
  const materials = stage ? stageMaterials(project, stage) : [];
  return `<aside class="selected-stage-card component-selection"><div class="selected-stage-head"><span class="eyebrow">COMPONENTE CAD SELECIONADO</span><button class="icon-button" data-action="clear-component" aria-label="Fechar detalhes do componente">×</button></div>
    <strong>${escapeHtml(selectedComponent.label)}</strong>
    ${stage ? `<span class="status-pill ${statusClass(stage.status)}"><span class="status-dot"></span>${escapeHtml(statusNames[stage.status])} · ${escapeHtml(stage.name)}</span><p>${escapeHtml(stageStatusDescription(project, stage))}</p>${materials.length ? `<span class="selected-material-label">Materiais associados</span><ul>${materials.map((material) => `<li>${escapeHtml(material.name)} · ${material.available}/${material.quantity} ${escapeHtml(material.unit)} disponíveis</li>`).join("")}</ul>` : ""}` : `<p>Este componente ainda não está vinculado a uma etapa. Use o seletor abaixo para associá-lo ao processo correspondente.</p>`}
  </aside>`;
}

function projectUpdates(project, limit = 3) {
  return [...project.updates].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, limit);
}

function updateItem(item, project) {
  const stage = project.stages.find((candidate) => candidate.id === item.stageId);
  const attachments = (item.documentIds || []).map((documentId) => project.documents?.find((documentItem) => documentItem.id === documentId)).filter(Boolean);
  const attachmentButtons = attachments.map((documentItem) => {
    const action = [".png", ".jpg", ".jpeg", ".webp"].includes(documentItem.extension) ? "open-image" : documentItem.extension === ".pdf" ? "open-pdf" : null;
    return action ? `<button class="text-button" data-action="${action}" data-document="${escapeHtml(documentItem.id)}">${escapeHtml(documentItem.originalName)}</button>` : "";
  }).join("");
  return `<article class="update-item"><span class="update-marker" aria-hidden="true">↻</span><div><strong>${escapeHtml(item.text)}</strong><p>${escapeHtml(project.code)} · ${escapeHtml(stage?.name || "Atualização da obra")}</p><span>${escapeHtml(item.author)} · ${formatDateTime(item.createdAt)}</span>${attachmentButtons ? `<div class="update-attachments">${attachmentButtons}</div>` : ""}</div></article>`;
}

function documentsPanel(project) {
  const documents = project.documents || [];
  const modelExtensions = [".step", ".stp", ".iges", ".igs", ".brep", ".stl", ".obj", ".glb"];
  return `<section class="drawings-panel">
    <div class="section-heading"><div><p class="eyebrow">DESENHOS E MODELOS</p><h3>Arquivos da obra</h3></div><button class="button button-quiet" data-action="attach-document" ${window.metalTrack ? "" : "disabled"}>Anexar arquivo</button></div>
    <p class="data-caption">PDF para consulta, imagens como evidência e CAD 3D compatível associado às etapas. PDFs não são convertidos em geometria.</p>
    ${documents.length ? `<ul class="document-list">${documents.map((item) => {
      const size = item.sizeBytes >= 1024 * 1024 ? `${(item.sizeBytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(item.sizeBytes / 1024))} KB`;
      const isImage = [".png", ".jpg", ".jpeg", ".webp"].includes(item.extension);
      return `<li><div class="document-info"><strong>${escapeHtml(item.originalName)}</strong><span>${escapeHtml(item.extension.slice(1).toUpperCase())} · ${size}${item.isModel ? " · modelo 3D ativo" : ""}</span></div><div class="document-actions">${item.extension === ".pdf" ? `<button class="text-button" data-action="open-pdf" data-document="${escapeHtml(item.id)}">Abrir PDF</button>` : ""}${isImage ? `<button class="text-button" data-action="open-image" data-document="${escapeHtml(item.id)}">Ver imagem</button>` : ""}${modelExtensions.includes(item.extension) ? `<button class="text-button" data-action="set-model" data-document="${escapeHtml(item.id)}">${item.isModel ? "Modelo ativo" : "Usar em 3D"}</button>` : ""}<button class="icon-button document-remove" data-action="remove-document" data-document="${escapeHtml(item.id)}" aria-label="Remover ${escapeHtml(item.originalName)}">×</button></div></li>`;
    }).join("")}</ul>` : `<div class="documents-empty"><strong>Nenhum desenho anexado</strong><span>Os arquivos ficam armazenados localmente neste computador.</span></div>`}
  </section>`;
}

function projectDetailView(project) {
  if (!project) return `<div class="empty-state"><strong>Obra não encontrada</strong><button class="button button-primary" data-action="show-view" data-view="projects">Voltar às obras</button></div>`;
  const next = nextStage(project);
  const updates = projectUpdates(project);
  const materialShortages = project.materials.filter((material) => material.available < material.quantity);
  return `<div class="detail-back-row"><button class="text-button" data-action="show-view" data-view="projects">← Voltar às obras</button><span class="eyebrow">${escapeHtml(project.code)} · ${project.isDemo === false ? "OBRA LOCAL" : "DADOS DE DEMONSTRAÇÃO"}</span></div>
  <div class="detail-heading"><div><div class="detail-title-row"><h1>${escapeHtml(project.name)}</h1>${projectPill(project)}</div><p class="muted">${escapeHtml(project.client)} · Responsável: ${escapeHtml(project.responsible)}</p></div>
    <div class="detail-deadline"><span>Prazo-base</span><strong>${formatDate(project.dueDate)}</strong><span>Estimativa calculada: ${formatForecast(project)}</span><button class="button button-quiet" data-action="edit-project" data-project="${escapeHtml(project.id)}">Editar dados</button><button class="button button-quiet" data-action="export-report" data-project="${escapeHtml(project.id)}">Exportar relatório PDF</button><button class="button button-danger-quiet" data-action="delete-project" data-project="${escapeHtml(project.id)}">Excluir obra</button></div></div>
  <div class="detail-summary">
    <div class="summary-progress"><div class="summary-progress-top"><span>Progresso confirmado</span><strong>${progress(project)}%</strong></div>${progressBar(project)}<p>Apenas etapas registradas como concluídas contam como avanço.</p></div>
    <div class="summary-next"><span class="summary-icon" aria-hidden="true">→</span><div><span>Próxima etapa</span><strong>${escapeHtml(next?.name || "Todas as etapas concluídas")}</strong><small>${next ? `${statusNames[next.status]} · ${next.durationDays} dias previstos` : "Obra finalizada"}</small></div></div>
    <div class="summary-forecast"><span class="summary-icon" aria-hidden="true">◷</span><div><span>Previsão estimada</span><strong>${formatForecast(project)}</strong><small>${escapeHtml(forecastBasis(project))}</small></div></div>
  </div>
  <div class="detail-grid">
    <section class="section-panel model-panel">
      <div class="section-heading model-heading"><div><p class="eyebrow">MODELO DA OBRA</p><h2>Visualização de fabricação</h2></div><div class="model-controls" role="group" aria-label="Controles do modelo"><button class="icon-button" data-action="zoom-out" aria-label="Afastar">−</button><button class="icon-button" data-action="zoom-in" aria-label="Aproximar">+</button><button class="icon-button" data-action="reset-model" aria-label="Redefinir vista">⟳</button></div></div>
      <div class="model-viewport" aria-label="Área de visualização do modelo 3D"><div class="model-host">${renderModel(project, modelYaw, modelScale, selectedStageId)}</div><div class="model-hint">Arraste para girar · scroll para zoom</div></div>
      <div class="model-legend"><span><i class="legend-planned"></i>Planejada</span><span><i class="legend-active"></i>Em fabricação</span><span><i class="legend-paused"></i>Pausada</span><span><i class="legend-done"></i>Concluída</span><span><i class="legend-blocked"></i>Bloqueada</span><span><i class="legend-inspected"></i>Inspecionada</span></div>
      ${selectedComponentDetails(project)}
      ${selectedStageDetails(project)}
      ${documentsPanel(project)}
      <div class="component-mapping" aria-live="polite"></div>
      <p class="model-disclaimer">${project.isDemo === false ? "O visualizador mostra geometria somente quando um modelo CAD 3D real está anexado e selecionado." : "Geometria de demonstração para acompanhamento visual; não representa desenho CAD nem modelo executivo."}</p>
    </section>
    <div class="detail-side-column">
      <section class="section-panel stages-panel"><div class="section-heading"><div><p class="eyebrow">FLUXO DE FABRICAÇÃO</p><h2>Etapas</h2></div><span class="count-label">${project.stages.filter((stage) => stage.status === "concluida").length}/${project.stages.length}</span></div>
      <div class="stage-list">${project.stages.map((stage, index) => stageRow(project, stage, index)).join("")}</div></section>
      ${qualityPanel(project)}
      ${weldPanel(project)}
      <section class="section-panel materials-panel"><div class="section-heading"><div><p class="eyebrow">RASTREABILIDADE</p><h2>Materiais desta obra</h2></div><div class="heading-actions"><button class="text-button" data-action="new-material" data-project="${escapeHtml(project.id)}">Adicionar</button><button class="text-button" data-action="show-view" data-view="materials">Ver todos</button></div></div>
      ${materialShortages.length ? `<div class="inline-alert"><span aria-hidden="true">!</span><p>${materialShortages.length} material(is) com quantidade pendente. Confira antes de iniciar as etapas associadas.</p></div>` : ""}
      ${project.materials.length ? `<div class="table-wrap"><table><thead><tr><th>Material / lote</th><th>Necessário</th><th>Disponível</th><th>Estado</th></tr></thead><tbody>${project.materials.map((material) => materialRow(material, project)).join("")}</tbody></table></div>` : `<div class="empty-state compact-empty"><strong>Nenhum material cadastrado</strong><p>Adicione materiais para acompanhar disponibilidade e pendências.</p></div>`}
      <p class="data-caption">Posição registrada nesta obra; sem integração com sistema de estoque.</p>
      </section>
      <section class="section-panel updates-panel"><div class="section-heading"><div><p class="eyebrow">REGISTROS</p><h2>Atualizações recentes</h2></div><button class="text-button" data-action="show-view" data-view="activity">Ver atividades</button></div>
      ${updates.length ? `<div class="update-list">${updates.map((item) => updateItem(item, project)).join("")}</div>` : `<div class="empty-state compact-empty"><strong>Nenhuma atualização registrada</strong><p>As movimentações aparecerão aqui.</p></div>`}
      </section>
    </div>
  </div>`;
}

function qualityPanel(project) {
  const checks = project.qualityChecks || [];
  const nonconformities = project.nonconformities || [];
  return `<section class="section-panel quality-panel"><div class="section-heading"><div><p class="eyebrow">QUALIDADE</p><h2>Inspeções e não conformidades</h2></div><div class="heading-actions"><button class="text-button" data-action="new-quality-check">+ Checklist</button><button class="text-button" data-action="new-ncr">+ RNC</button></div></div>
    ${checks.length ? `<div class="quality-check-list">${checks.map((check) => {
      const stage = project.stages.find((item) => item.id === check.stageId);
      return `<div class="quality-check ${check.completed ? "completed" : ""}"><button class="check-toggle" data-action="toggle-quality-check" data-check="${escapeHtml(check.id)}" aria-pressed="${Boolean(check.completed)}" aria-label="${check.completed ? "Reabrir" : "Confirmar"} item ${escapeHtml(check.description)}">${check.completed ? "✓" : "○"}</button><div><strong>${escapeHtml(check.description)}</strong><span>${escapeHtml(stage?.name || "Etapa removida")}${check.completed ? ` · ${escapeHtml(check.checkedBy)} · ${formatDateTime(check.checkedAt)}` : " · Pendente"}</span></div></div>`;
    }).join("")}</div>` : `<div class="empty-state compact-empty"><strong>Nenhum item de inspeção cadastrado</strong><p>Crie itens de checklist ligados às etapas da obra.</p></div>`}
    ${nonconformities.length ? `<div class="ncr-list">${nonconformities.map((item) => {
      const stage = project.stages.find((candidate) => candidate.id === item.stageId);
      return `<article class="ncr-item ${item.status === "encerrada" ? "ncr-closed" : ""}"><div><span class="ncr-code">${escapeHtml(item.code)}</span><span class="status-pill ${item.status === "encerrada" ? "status-concluida" : "status-bloqueada"}">${escapeHtml(item.status === "encerrada" ? "Encerrada" : item.severity)}</span></div><strong>${escapeHtml(item.description)}</strong><span>${escapeHtml(stage?.name || "Etapa removida")} · Responsável: ${escapeHtml(item.owner)}${item.dueDate ? ` · Prazo ${formatDate(item.dueDate)}` : ""}</span>${item.status === "encerrada" ? `<small>Encerrada por ${escapeHtml(item.closedBy)} · ${formatDateTime(item.closedAt)}</small>` : `<button class="text-button" data-action="close-ncr" data-ncr="${escapeHtml(item.id)}">Registrar correção e encerrar</button>`}</article>`;
    }).join("")}</div>` : ""}
    <p class="data-caption">Registros locais de inspeção e não conformidade; não substituem procedimentos de qualidade aprovados.</p></section>`;
}

function weldPanel(project) {
  const joints = project.weldJoints || [];
  return `<section class="section-panel weld-panel"><div class="section-heading"><div><p class="eyebrow">RASTREABILIDADE DE SOLDAGEM</p><h2>Juntas e procedimentos</h2></div><button class="text-button" data-action="new-weld-joint">+ Registrar junta</button></div>
    ${joints.length ? `<div class="weld-list">${joints.map((joint) => {
      const stage = project.stages.find((item) => item.id === joint.stageId);
      return `<article class="weld-item"><div><strong>${escapeHtml(joint.number)}</strong><span class="status-pill ${joint.status === "aprovada" ? "status-concluida" : joint.status === "reprovada" ? "status-bloqueada" : joint.status === "planejada" ? "status-planejada" : "status-pausada"}">${escapeHtml(weldStatusNames[joint.status] || joint.status)}</span></div><span>${escapeHtml(stage?.name || "Etapa removida")} · Soldador: ${escapeHtml(joint.welder)}</span><span>WPS/RQPS: ${escapeHtml(joint.procedure)} · Qualificação: ${escapeHtml(joint.welderQualification)}</span>${joint.note ? `<p>${escapeHtml(joint.note)}</p>` : ""}<button class="text-button" data-action="edit-weld-joint" data-joint="${escapeHtml(joint.id)}">Editar registro</button></article>`;
    }).join("")}</div>` : `<div class="empty-state compact-empty"><strong>Nenhuma junta registrada</strong><p>Registre o soldador e as referências de procedimento e qualificação.</p></div>`}
    <p class="data-caption">Referências registradas manualmente; o aplicativo não valida qualificações, WPS/RQPS ou validade documental.</p></section>`;
}
function materialInventory() {
  return state.projects.flatMap((project) => project.materials.map((material) => ({ project, material })));
}

function materialsView() {
  const query = searchText.toLocaleLowerCase("pt-BR");
  let materials = materialInventory();
  if (materialFilter !== "todos") materials = materials.filter(({ material }) => material.status === materialFilter);
  if (query) materials = materials.filter(({ project, material }) => `${project.code} ${project.name} ${project.client} ${material.name} ${material.lot} ${material.certificate}`.toLocaleLowerCase("pt-BR").includes(query));
  const filters = ["todos", ...Object.keys(materialStatusNames)];
  return `<div class="page-heading"><div><p class="eyebrow">POSIÇÃO DE MATERIAIS</p><h1>Materiais</h1><p class="muted">Quantidade, recebimento e vínculo com as etapas de fabricação.</p></div><div class="heading-actions"><span class="count-label">${materials.length} itens</span><button class="button button-quiet" data-action="import-materials">Importar CSV</button><button class="button button-primary" data-action="new-material">Adicionar material <span aria-hidden="true">+</span></button></div></div>
    <div class="section-panel list-page-panel"><div class="list-controls">
      <label class="search-field"><span aria-hidden="true">⌕</span><span class="sr-only">Buscar materiais</span><input id="material-search" type="search" placeholder="Buscar material, lote ou obra" value="${escapeHtml(searchText)}" autocomplete="off"></label>
      <div class="filter-group filter-scroll" role="group" aria-label="Filtrar materiais">${filters.map((filter) => `<button class="filter-chip ${materialFilter === filter ? "active" : ""}" data-action="filter-materials" data-filter="${escapeHtml(filter)}" aria-pressed="${materialFilter === filter}">${filter === "todos" ? "Todos" : escapeHtml(materialStatusNames[filter])}</button>`).join("")}</div>
    </div>
    <div class="table-wrap inventory-table"><table><thead><tr><th>Material / lote / certificado</th><th>Obra / etapa</th><th>Necessário</th><th>Disponível</th><th>Estado</th></tr></thead><tbody>${materials.map(({ project, material }) => {
      const stage = stageForMaterial(project, material);
      const certificateDocument = project.documents?.find((item) => item.id === material.certificateDocumentId && item.extension === ".pdf");
      const shortage = material.available < material.quantity;
      return `<tr><td><strong>${escapeHtml(material.name)}</strong><span class="table-sub">${escapeHtml(material.lot)} · ${escapeHtml(material.certificate)}${certificateDocument ? ` · <button class="text-button" data-action="open-pdf" data-document="${escapeHtml(certificateDocument.id)}">Abrir certificado</button>` : ""}</span></td>
        <td><button class="inline-link" data-action="open-project" data-project="${escapeHtml(project.id)}">${escapeHtml(project.code)} · ${escapeHtml(project.name)}</button><span class="table-sub">${escapeHtml(stage?.name || "Sem etapa vinculada")}</span></td>
        <td>${material.quantity} ${escapeHtml(material.unit)}</td><td>${material.available} ${escapeHtml(material.unit)}${shortage ? `<span class="shortage-label">Faltam ${material.quantity - material.available}</span>` : ""}</td>
        <td><span class="status-pill ${materialStatusClass(material.status)}"><span class="status-dot"></span>${escapeHtml(materialStatusNames[material.status] || material.status)}</span><div class="material-row-actions"><button class="text-button material-edit" data-action="edit-material" data-project="${escapeHtml(project.id)}" data-material="${escapeHtml(material.id)}">Editar</button><button class="text-button material-delete" data-action="delete-material" data-project="${escapeHtml(project.id)}" data-material="${escapeHtml(material.id)}">Excluir</button></div></td></tr>`;
    }).join("")}</tbody></table>${materials.length ? "" : `<div class="empty-state"><strong>Nenhum material encontrado</strong><p>Experimente remover filtros ou alterar a busca.</p></div>`}</div>
    <p class="data-caption">Informações cadastradas localmente; não há consulta a estoque externo.</p></div>`;
}

function activityView() {
  const query = searchText.toLocaleLowerCase("pt-BR");
  const updates = state.projects.flatMap((project) => project.updates.map((item) => ({ project, item })))
    .filter(({ project, item }) => !query || `${project.name} ${project.code} ${item.text} ${item.author}`.toLocaleLowerCase("pt-BR").includes(query))
    .sort((a, b) => new Date(b.item.createdAt) - new Date(a.item.createdAt));
  return `<div class="page-heading"><div><p class="eyebrow">HISTÓRICO DE ALTERAÇÕES</p><h1>Atividades</h1><p class="muted">Registros das alterações feitas nas obras cadastradas neste computador.</p></div></div>
    <section class="section-panel activity-page"><label class="search-field"><span aria-hidden="true">⌕</span><span class="sr-only">Buscar atividades</span><input id="activity-search" type="search" placeholder="Buscar por obra, registro ou autor" value="${escapeHtml(searchText)}" autocomplete="off"></label>
    ${updates.length ? `<div class="activity-feed">${updates.map(({ project, item }) => `<div class="activity-entry"><time>${formatDateTime(item.createdAt)}</time>${updateItem(item, project)}</div>`).join("")}</div>` : `<div class="empty-state"><strong>Nenhuma atividade encontrada</strong><p>Registros de etapas aparecerão aqui após uma atualização.</p></div>`}</section>`;
}

function settingsView() {
  const demoCount = state.projects.filter((project) => project.isDemo === true).length;
  return `<div class="page-heading"><div><p class="eyebrow">PROTEÇÃO DE DADOS</p><h1>Dados e cópias</h1><p class="muted">Crie uma cópia local das obras e anexos ou restaure uma cópia existente.</p></div></div>
    <section class="section-panel backup-panel"><div class="section-heading"><div><p class="eyebrow">BACKUP LOCAL</p><h2>Proteja os dados da fábrica</h2></div><span class="status-pill status-em_andamento"><span class="status-dot"></span>Dados neste computador</span></div>
    <p>O backup inclui o banco de obras e todos os anexos vinculados, como PDFs e modelos 3D. Escolha um local fora da pasta de dados do aplicativo; para proteção contra falha do computador, copie o backup para outro dispositivo ou local seguro.</p>
    <div class="backup-actions"><button class="button button-primary" data-action="create-backup">Criar backup</button><button class="button button-quiet" data-action="restore-backup">Restaurar backup</button></div>
    <p class="data-caption">A restauração substitui os dados atuais. Antes da troca, uma cópia de recuperação é mantida na pasta local do MetalTrack.</p></section>
    <section class="section-panel demo-data-panel"><div class="section-heading"><div><p class="eyebrow">DADOS DE DEMONSTRAÇÃO</p><h2>Preparar o aplicativo para uso real</h2></div><span class="status-pill">${demoCount} ${demoCount === 1 ? "obra" : "obras"} de demonstração</span></div>
    <p>Remove somente obras identificadas como demonstração. Obras cadastradas pela equipe e seus dados permanecem intactos.</p><button class="button button-danger" data-action="clear-demo" ${demoCount ? "" : "disabled"}>Remover dados de demonstração</button></section>
    <section class="section-panel help-panel"><div class="section-heading"><div><p class="eyebrow">DESENHOS E FORMATOS</p><h2>Compatibilidade de arquivos</h2></div><button class="text-button" data-action="open-help">Ver guia</button></div>
    <p>DWG e DXF ainda não são importados. Exporte desenhos 2D para PDF; para geometria 3D, use STEP/STP, IGES/IGS, BREP, STL, OBJ ou GLB. A importação 3D não converte desenhos 2D nem preserva recursos paramétricos do CAD.</p></section>`;
}

function renderApp() {
  if (!state) return;
  const project = view === "detail" ? getProject() : null;
  const activeDocumentId = project?.documents?.find((item) => item.isModel)?.id || null;
  if (documentToolsModule?.activeModelDocumentId() !== activeDocumentId) {
    documentToolsModule?.disposeActiveModel();
  }
  const page = view === "overview" ? overviewView()
    : view === "projects" ? projectListView()
      : view === "materials" ? materialsView()
        : view === "activity" ? activityView()
          : view === "settings" ? settingsView()
          : projectDetailView(project);

  app.innerHTML = `<div class="app-shell">
    <header class="app-header">
      <a href="#" class="brand" data-action="show-view" data-view="overview" aria-label="MetalTrack — início"><span class="brand-mark">M<span></span></span><span class="brand-name">METALTRACK<small>CONTROLE DE PRODUÇÃO</small></span></a>
      <nav class="main-nav" aria-label="Navegação principal">${navItems.map(([id, label, icon]) => `<button class="nav-link ${view === id || (view === "detail" && id === "projects") ? "active" : ""}" data-action="show-view" data-view="${id}" ${view === id ? 'aria-current="page"' : ""}><span class="nav-icon" aria-hidden="true">${icon}</span>${label}</button>`).join("")}</nav>
      <div class="header-actions"><span class="demo-tag"><span></span>Armazenamento local</span><button class="header-add button button-primary" data-action="new-project"><span aria-hidden="true">+</span> Nova obra</button></div>
    </header>
    <main class="main-area"><header class="topbar"><div class="breadcrumb"><span>MetalTrack</span><span aria-hidden="true">/</span><strong>${view === "detail" ? "Obra" : navItems.find(([id]) => id === view)?.[1] || "Acompanhamento"}</strong></div><div class="topbar-right"><span>Operação neste computador</span><span class="avatar" aria-label="MetalTrack">MT</span></div></header>
    <div class="demo-banner"><span class="demo-banner-icon" aria-hidden="true">i</span><span>Armazenamento local: os dados e anexos ficam neste computador. Obras marcadas como demonstração contêm informações fictícias.</span></div>
    <div class="content-area">${page}</div>
    <footer class="app-footer"><span>MetalTrack · acompanhamento visual de fabricação</span><span>Dados locais · <button class="text-button" data-action="open-help">Ajuda e formatos</button></span></footer>
    </main>
    <div class="toast" id="toast" role="status" aria-live="polite" hidden></div>
    <dialog class="action-dialog" id="action-dialog"><form method="dialog" class="dialog-form" id="action-form"><button type="button" class="dialog-close" data-action="close-dialog" aria-label="Fechar">×</button><span class="eyebrow" id="dialog-eyebrow">REGISTRAR ETAPA</span><h2 id="dialog-title">Confirmar atualização</h2><p id="dialog-description"></p>
      <label>Responsável<input id="action-author" name="author" maxlength="80" required value="Equipe de produção" autocomplete="name"></label>
      <label id="note-label">Observação<textarea id="action-note" name="note" rows="3" maxlength="500" placeholder="Registre contexto útil para a equipe."></textarea></label>
      <label id="evidence-label">Foto ou documento de evidência (opcional)<select id="action-evidence" name="evidenceDocumentId"><option value="">Sem anexo</option></select></label>
      <p class="dialog-error" id="dialog-error" role="alert"></p>
      <div class="dialog-actions"><button type="button" class="button button-quiet" data-action="close-dialog">Cancelar</button><button type="submit" class="button button-primary" id="dialog-submit">Confirmar atualização</button></div>
    </form></dialog>
    <dialog class="pdf-dialog" id="pdf-dialog"><div class="pdf-toolbar"><strong id="pdf-title">Desenho PDF</strong><div><button class="button button-quiet" data-action="pdf-zoom-out" aria-label="Diminuir zoom">−</button><button class="button button-quiet" data-action="pdf-zoom-reset" aria-label="Ajustar zoom">Ajustar</button><button class="button button-quiet" data-action="pdf-zoom-in" aria-label="Aumentar zoom">+</button><span id="pdf-zoom-label">100%</span><button class="button button-quiet" data-action="pdf-prev" aria-label="Página anterior">←</button><span id="pdf-page-label"></span><button class="button button-quiet" data-action="pdf-next" aria-label="Próxima página">→</button><button class="icon-button" data-action="close-pdf" aria-label="Fechar PDF">×</button></div></div><div class="pdf-page"><canvas id="pdf-canvas"></canvas></div></dialog>
    <dialog class="help-dialog" id="help-dialog"><div class="dialog-form"><button type="button" class="dialog-close" data-action="close-help" aria-label="Fechar">×</button><span class="eyebrow">GUIA DE ARQUIVOS</span><h2>Desenhos 2D, fotos e modelos 3D</h2><p><strong>DWG e DXF:</strong> não são aceitos nesta versão. O arquivo não aparecerá no seletor de importação, independentemente de conter geometria 2D ou 3D. A extensão sozinha não permite determinar o conteúdo do desenho.</p><p><strong>Desenhos 2D:</strong> exporte para PDF para consulta visual. O PDF não gera um modelo 3D.</p><p><strong>Fotos de evidência:</strong> PNG, JPG e WebP são aceitos até 20 MiB por imagem e podem ser associados a uma atualização de etapa.</p><p><strong>Modelos 3D:</strong> exporte do CAD para STEP/STP, IGES/IGS, BREP, STL, OBJ ou GLB. O visualizador apresenta a geometria importada, mas não converte desenhos arbitrários nem mantém a estrutura paramétrica original.</p><div class="dialog-actions"><button type="button" class="button button-primary" data-action="close-help">Entendi</button></div></div></dialog>
    <dialog class="image-dialog" id="image-dialog"><div class="pdf-toolbar"><strong id="image-title">Evidência</strong><button class="icon-button" data-action="close-image" aria-label="Fechar imagem">×</button></div><div class="image-preview"><img id="image-preview" alt=""></div></dialog>
    <dialog class="action-dialog" id="material-dialog"><form method="dialog" class="dialog-form" id="material-form"><button type="button" class="dialog-close" data-action="close-material-dialog" aria-label="Fechar">×</button><span class="eyebrow">MATERIAIS DA OBRA</span><h2 id="material-dialog-title">Cadastrar material</h2><p>Registre quantidades e estado conhecidos. Não há integração com estoque externo.</p>
      <label>Material<input name="name" maxlength="120" required></label>
      <div class="form-row"><label>Quantidade necessária<input name="quantity" type="number" min="0.001" step="any" required></label><label>Disponível para a obra<input name="available" type="number" min="0" step="any" required></label></div>
      <div class="form-row"><label>Unidade<input name="unit" maxlength="12" required placeholder="kg, m, un"></label><label>Estado<select name="status" required><option value="previsto">Previsto</option><option value="aguardando recebimento">Aguardando recebimento</option><option value="recebido">Recebido</option><option value="reservado">Reservado</option><option value="em uso">Em uso</option><option value="utilizado">Utilizado</option></select></label></div>
      <label>Etapa associada<select name="stageId" required></select></label>
      <div class="form-row"><label>Lote<input name="lot" maxlength="80"></label><label>Identificação do certificado<input name="certificate" maxlength="120"></label></div>
      <label>PDF do certificado anexado<select name="certificateDocumentId"><option value="">Sem PDF vinculado</option></select></label>
      <label>Responsável pela atualização<input name="author" maxlength="80" required value="Equipe de produção"></label>
      <label>Observação<textarea name="note" rows="2" maxlength="400" placeholder="Opcional"></textarea></label>
      <p class="dialog-error" id="material-error" role="alert"></p>
      <div class="dialog-actions"><button type="button" class="button button-quiet" data-action="close-material-dialog">Cancelar</button><button type="submit" class="button button-primary">Salvar material</button></div>
    </form></dialog>
    <dialog class="action-dialog" id="material-project-dialog"><form method="dialog" class="dialog-form" id="material-project-form"><button type="button" class="dialog-close" data-action="close-material-project-dialog" aria-label="Fechar">×</button><span class="eyebrow">NOVO MATERIAL</span><h2>Escolha a obra</h2><p>O material será associado a uma etapa da obra selecionada.</p><label>Obra<select name="projectId" required></select></label><p class="dialog-error" id="material-project-error" role="alert"></p><div class="dialog-actions"><button type="button" class="button button-quiet" data-action="close-material-project-dialog">Cancelar</button><button type="submit" class="button button-primary">Continuar</button></div></form></dialog>
    <dialog class="action-dialog" id="confirm-dialog"><form method="dialog" class="dialog-form"><span class="eyebrow">CONFIRMAÇÃO</span><h2 id="confirm-title"></h2><p id="confirm-description"></p><div class="dialog-actions"><button class="button button-quiet" value="cancel">Cancelar</button><button class="button button-danger" id="confirm-submit" value="confirm">Confirmar</button></div></form></dialog>
    <dialog class="action-dialog" id="project-dialog"><form method="dialog" class="dialog-form" id="project-form"><button type="button" class="dialog-close" data-action="close-project-dialog" aria-label="Fechar">×</button><span class="eyebrow">CADASTRO LOCAL</span><h2>Nova obra</h2><p>Este cadastro é real e será salvo somente neste computador.</p>
      <label>Código<input name="code" maxlength="32" required placeholder="OS-2501"></label>
      <label>Nome da obra<input name="name" maxlength="120" required></label>
      <label>Cliente / projeto<input name="client" maxlength="120" required></label>
      <label>Responsável<input name="responsible" maxlength="80" required></label>
      <label>Prazo-base<input name="dueDate" type="date" required></label>
      <label>Etapas e duração estimada<textarea name="stages" rows="5" maxlength="3000" required placeholder="Corte e preparação | 2&#10;Montagem | 4&#10;Soldagem | 3&#10;Inspeção final | 1"></textarea></label>
      <small>Uma etapa por linha: nome | dias corridos estimados. Dependências seguem a ordem informada.</small>
      <p class="dialog-error" id="project-error" role="alert"></p>
      <div class="dialog-actions"><button type="button" class="button button-quiet" data-action="close-project-dialog">Cancelar</button><button type="submit" class="button button-primary">Criar obra</button></div>
    </form></dialog>
    <dialog class="action-dialog" id="edit-project-dialog"><form method="dialog" class="dialog-form" id="edit-project-form"><button type="button" class="dialog-close" data-action="close-edit-project-dialog" aria-label="Fechar">×</button><span class="eyebrow">DADOS DA OBRA</span><h2>Editar informações</h2><label>Código<input name="code" maxlength="32" required></label><label>Nome da obra<input name="name" maxlength="120" required></label><label>Cliente / projeto<input name="client" maxlength="120" required></label><label>Responsável<input name="responsible" maxlength="80" required></label><label>Prazo-base<input name="dueDate" type="date" required></label><label>Alterado por<input name="author" maxlength="80" required></label><p class="dialog-error" id="edit-project-error" role="alert"></p><div class="dialog-actions"><button type="button" class="button button-quiet" data-action="close-edit-project-dialog">Cancelar</button><button type="submit" class="button button-primary">Salvar alterações</button></div></form></dialog>
    <dialog class="action-dialog" id="quality-dialog"><form method="dialog" class="dialog-form" id="quality-form"><button type="button" class="dialog-close" data-action="close-quality-dialog" aria-label="Fechar">×</button><span class="eyebrow">PLANO DE INSPEÇÃO</span><h2>Adicionar item ao checklist</h2><label>Etapa<select name="stageId" required></select></label><label>Verificação a realizar<input name="description" maxlength="180" required placeholder="Ex.: Conferir dimensão do bocal"></label><label class="checkbox-label"><input name="required" type="checkbox" checked> Item obrigatório para a etapa</label><p class="dialog-error" id="quality-error" role="alert"></p><div class="dialog-actions"><button type="button" class="button button-quiet" data-action="close-quality-dialog">Cancelar</button><button type="submit" class="button button-primary">Adicionar item</button></div></form></dialog>
    <dialog class="action-dialog" id="quality-check-dialog"><form method="dialog" class="dialog-form" id="quality-check-form"><button type="button" class="dialog-close" data-action="close-quality-check-dialog" aria-label="Fechar">×</button><span class="eyebrow">REGISTRO DE INSPEÇÃO</span><h2 id="quality-check-title"></h2><p id="quality-check-description"></p><label>Verificado por<input name="author" maxlength="80" required></label><p class="dialog-error" id="quality-check-error" role="alert"></p><div class="dialog-actions"><button type="button" class="button button-quiet" data-action="close-quality-check-dialog">Cancelar</button><button type="submit" class="button button-primary" id="quality-check-submit">Confirmar</button></div></form></dialog>
    <dialog class="action-dialog" id="ncr-dialog"><form method="dialog" class="dialog-form" id="ncr-form"><button type="button" class="dialog-close" data-action="close-ncr-dialog" aria-label="Fechar">×</button><span class="eyebrow">REGISTRO DE QUALIDADE</span><h2>Nova não conformidade</h2><label>Etapa relacionada<select name="stageId" required></select></label><label>Descrição do problema<textarea name="description" rows="3" maxlength="600" required></textarea></label><div class="form-row"><label>Severidade<select name="severity"><option>Baixa</option><option selected>Média</option><option>Alta</option><option>Crítica</option></select></label><label>Prazo para ação<input name="dueDate" type="date"></label></div><label>Responsável pela ação<input name="owner" maxlength="80" required></label><label>Registrado por<input name="createdBy" maxlength="80" required></label><p class="dialog-error" id="ncr-error" role="alert"></p><div class="dialog-actions"><button type="button" class="button button-quiet" data-action="close-ncr-dialog">Cancelar</button><button type="submit" class="button button-primary">Registrar RNC</button></div></form></dialog>
    <dialog class="action-dialog" id="ncr-close-dialog"><form method="dialog" class="dialog-form" id="ncr-close-form"><button type="button" class="dialog-close" data-action="close-ncr-close-dialog" aria-label="Fechar">×</button><span class="eyebrow">AÇÃO CORRETIVA</span><h2>Registrar encerramento</h2><label>Responsável<input name="author" maxlength="80" required></label><label>Correção realizada<textarea name="resolution" rows="3" maxlength="600" required></textarea></label><p class="dialog-error" id="ncr-close-error" role="alert"></p><div class="dialog-actions"><button type="button" class="button button-quiet" data-action="close-ncr-close-dialog">Cancelar</button><button type="submit" class="button button-primary">Encerrar RNC</button></div></form></dialog>
    <dialog class="action-dialog" id="weld-dialog"><form method="dialog" class="dialog-form" id="weld-form"><button type="button" class="dialog-close" data-action="close-weld-dialog" aria-label="Fechar">×</button><span class="eyebrow">RASTREABILIDADE DE SOLDAGEM</span><h2 id="weld-dialog-title">Registrar junta</h2><label>Identificação da junta<input name="number" maxlength="80" required placeholder="J-01"></label><label>Etapa<select name="stageId" required></select></label><label>Soldador<input name="welder" maxlength="80" required></label><div class="form-row"><label>WPS/RQPS<input name="procedure" maxlength="100" required placeholder="Identificação do procedimento"></label><label>Qualificação do soldador<input name="welderQualification" maxlength="100" required placeholder="Registro / validade"></label></div><label>Estado<select name="status"><option value="planejada">Planejada</option><option value="soldada">Soldada</option><option value="aguardando_inspecao">Aguardando inspeção</option><option value="aprovada">Aprovada</option><option value="reprovada">Reprovada</option></select></label><label>Observação<textarea name="note" rows="2" maxlength="400"></textarea></label><label>Registrado por<input name="recordedBy" maxlength="80" required></label><p class="dialog-error" id="weld-error" role="alert"></p><div class="dialog-actions"><button type="button" class="button button-quiet" data-action="close-weld-dialog">Cancelar</button><button type="submit" class="button button-primary">Salvar junta</button></div></form></dialog>
    <dialog class="action-dialog" id="csv-dialog"><form method="dialog" class="dialog-form" id="csv-form"><button type="button" class="dialog-close" data-action="close-csv-dialog" aria-label="Fechar">×</button><span class="eyebrow">IMPORTAÇÃO DE MATERIAIS</span><h2>Adicionar lista CSV</h2><p>A importação adiciona materiais à obra selecionada; ela não consulta nem substitui um estoque externo.</p><label>Obra<select name="projectId" required></select></label><label>Arquivo CSV<input name="file" type="file" accept=".csv,text/csv" required></label><small>Colunas obrigatórias: nome, quantidade, disponivel, unidade, etapa. O estado, lote e certificado são opcionais. A etapa deve corresponder ao nome cadastrado na obra.</small><label>Importado por<input name="author" maxlength="80" required></label><div id="csv-preview" class="csv-preview" aria-live="polite"></div><p class="dialog-error" id="csv-error" role="alert"></p><div class="dialog-actions"><button type="button" class="button button-quiet" data-action="close-csv-dialog">Cancelar</button><button type="submit" class="button button-primary" disabled>Importar materiais</button></div></form></dialog>
    <dialog class="action-dialog" id="hours-dialog"><form method="dialog" class="dialog-form" id="hours-form"><button type="button" class="dialog-close" data-action="close-hours-dialog" aria-label="Fechar">×</button><span class="eyebrow">APONTAMENTO DE TEMPO</span><h2>Apontar horas na etapa</h2><p id="hours-stage-label"></p><label>Horas registradas<input name="hours" type="number" min="0.1" max="24" step="0.1" required></label><label>Responsável<input name="author" maxlength="80" required></label><label>Atividade / observação<textarea name="note" rows="2" maxlength="400" placeholder="Opcional"></textarea></label><p class="dialog-error" id="hours-error" role="alert"></p><div class="dialog-actions"><button type="button" class="button button-quiet" data-action="close-hours-dialog">Cancelar</button><button type="submit" class="button button-primary">Salvar apontamento</button></div></form></dialog>
  </div>`;
  renderToast();
  if (project?.documents?.some((item) => item.isModel)) {
    const projectId = project.id;
    documentTools().then(({ renderActiveModel }) => {
      if (view === "detail" && activeProjectId === projectId) {
        const host = document.querySelector(".model-host");
        if (host) renderActiveModel(project, host);
      }
    }).catch((error) => showToast(`Não foi possível carregar o visualizador 3D: ${error.message}`));
  }
}

function showReadError(error) {
  app.innerHTML = `<main class="fatal-error"><div class="fatal-icon" aria-hidden="true">!</div><p class="eyebrow">METALTRACK DESKTOP</p><h1>Falha ao carregar os dados</h1><p>${escapeHtml(error.message)}</p><button class="button button-primary" data-action="reload-data">Tentar novamente</button><small>Os dados existentes foram preservados. Nenhuma atualização foi gravada.</small></main>`;
}

async function createProject(form) {
  const formData = new FormData(form);
  const code = String(formData.get("code")).trim();
  const name = String(formData.get("name")).trim();
  const client = String(formData.get("client")).trim();
  const responsible = String(formData.get("responsible")).trim();
  const dueDate = String(formData.get("dueDate"));
  const lines = String(formData.get("stages")).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const error = document.querySelector("#project-error");
  if (state.projects.some((project) => project.code.toLocaleLowerCase("pt-BR") === code.toLocaleLowerCase("pt-BR"))) {
    error.textContent = "Este código já está em uso. Informe um código exclusivo.";
    return;
  }
  if (lines.length < 1 || lines.length > 40) {
    error.textContent = "Cadastre de 1 a 40 etapas.";
    return;
  }
  const stageDefinitions = lines.map((line) => {
    const [stageName, duration, ...extra] = line.split("|").map((part) => part.trim());
    const days = Number(duration);
    if (!stageName || !duration || extra.length || !Number.isInteger(days) || days < 1 || days > 365) return null;
    return { name: stageName, durationDays: days };
  });
  if (stageDefinitions.some((stage) => !stage) || stageDefinitions.some((stage) => stage.name.length > 100)) {
    error.textContent = "Revise as etapas: use Nome da etapa | dias inteiros (1–365).";
    return;
  }
  const parsedDate = new Date(`${dueDate}T12:00:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || Number.isNaN(parsedDate.getTime()) || localDate(parsedDate) !== dueDate) {
    error.textContent = "Informe um prazo-base válido.";
    return;
  }
  const projectId = makeId();
  const stages = stageDefinitions.map((definition, index) => ({
    id: makeId(),
    name: definition.name,
    durationDays: definition.durationDays,
    materialIds: [],
    dependencies: [],
    status: "planejada",
    responsible,
    startedAt: null,
    workSessions: [],
    timeEntries: [],
    completedAt: null,
    blockReason: null,
  }));
  stages.forEach((stage, index) => {
    if (index) stage.dependencies = [stages[index - 1].id];
  });
  const nextState = JSON.parse(JSON.stringify(state));
  nextState.projects.push({
    id: projectId,
    code,
    name,
    client,
    responsible,
    dueDate,
    isDemo: false,
    stages,
    materials: [],
    updates: [],
    qualityChecks: [],
    nonconformities: [],
    documents: [],
  });
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await saveState(nextState);
    state = nextState;
    activeProjectId = projectId;
    view = "detail";
    selectedStageId = null;
    selectedComponent = null;
    document.querySelector("#project-dialog").close();
    form.reset();
    renderApp();
    showToast("Obra criada e salva localmente.");
  } catch (saveError) {
    error.textContent = `Não foi possível salvar a obra: ${saveError.message}`;
  } finally {
    submit.disabled = false;
  }
}

function openEditProjectDialog(projectId) {
  const project = state.projects.find((item) => item.id === projectId);
  if (!project) return showToast("A obra selecionada não foi encontrada.");
  const form = document.querySelector("#edit-project-form");
  form.reset();
  form.dataset.project = project.id;
  for (const field of ["code", "name", "client", "responsible", "dueDate"]) {
    form.querySelector(`[name="${field}"]`).value = project[field] || "";
  }
  form.querySelector('[name="author"]').value = project.responsible || "";
  document.querySelector("#edit-project-error").textContent = "";
  document.querySelector("#edit-project-dialog").showModal();
  form.querySelector('[name="name"]').focus();
}

async function saveProjectEdits(form) {
  const project = state.projects.find((item) => item.id === form.dataset.project);
  const values = new FormData(form);
  const code = String(values.get("code")).trim();
  const name = String(values.get("name")).trim();
  const client = String(values.get("client")).trim();
  const responsible = String(values.get("responsible")).trim();
  const dueDate = String(values.get("dueDate"));
  const author = String(values.get("author")).trim();
  const error = document.querySelector("#edit-project-error");
  const parsedDate = new Date(`${dueDate}T12:00:00`);
  if (!project || !code || !name || !client || !responsible || !author ||
    !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || Number.isNaN(parsedDate.getTime()) || localDate(parsedDate) !== dueDate) {
    error.textContent = "Preencha os campos obrigatórios e informe um prazo válido.";
    return;
  }
  if (state.projects.some((item) => item.id !== project.id && item.code.toLocaleLowerCase("pt-BR") === code.toLocaleLowerCase("pt-BR"))) {
    error.textContent = "Este código já está em uso. Informe um código exclusivo.";
    return;
  }
  const nextState = JSON.parse(JSON.stringify(state));
  const nextProject = nextState.projects.find((item) => item.id === project.id);
  Object.assign(nextProject, { code, name, client, responsible, dueDate });
  nextProject.updates.unshift({
    id: makeId(),
    stageId: null,
    text: "Dados cadastrais da obra atualizados.",
    author,
    createdAt: new Date().toISOString(),
  });
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await saveState(nextState);
    state = nextState;
    document.querySelector("#edit-project-dialog").close();
    renderApp();
    showToast("Dados da obra atualizados.");
  } catch (saveError) {
    error.textContent = `Não foi possível salvar as alterações: ${saveError.message}`;
  } finally {
    submit.disabled = false;
  }
}

function stageOptions(project) {
  return project.stages.map((stage) => `<option value="${escapeHtml(stage.id)}">${escapeHtml(stage.name)}</option>`).join("");
}

function openQualityDialog() {
  const project = getProject();
  if (!project?.stages.length) return showToast("Cadastre etapas antes de criar um checklist.");
  const form = document.querySelector("#quality-form");
  form.reset();
  form.dataset.project = project.id;
  form.querySelector('[name="stageId"]').innerHTML = stageOptions(project);
  document.querySelector("#quality-error").textContent = "";
  document.querySelector("#quality-dialog").showModal();
  form.querySelector('[name="description"]').focus();
}

async function saveQualityCheck(form) {
  const project = getProject(form.dataset.project);
  const description = String(new FormData(form).get("description")).trim();
  const stageId = String(new FormData(form).get("stageId"));
  const required = new FormData(form).get("required") === "on";
  const error = document.querySelector("#quality-error");
  if (!project || !project.stages.some((stage) => stage.id === stageId) || !description || description.length > 180) {
    error.textContent = "Informe uma verificação e uma etapa válidas.";
    return;
  }
  const nextState = JSON.parse(JSON.stringify(state));
  const nextProject = nextState.projects.find((item) => item.id === project.id);
  nextProject.qualityChecks = nextProject.qualityChecks || [];
  nextProject.qualityChecks.push({ id: makeId(), stageId, description, required, completed: false, checkedBy: null, checkedAt: null, history: [] });
  nextProject.updates.unshift({
    id: makeId(),
    stageId,
    text: `Item de inspeção cadastrado: ${description}`,
    author: project.responsible || "Equipe de qualidade",
    createdAt: new Date().toISOString(),
  });
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await saveState(nextState);
    state = nextState;
    document.querySelector("#quality-dialog").close();
    renderApp();
    showToast("Item de inspeção salvo.");
  } catch (saveError) {
    error.textContent = `Não foi possível salvar o checklist: ${saveError.message}`;
  } finally {
    submit.disabled = false;
  }
}

async function toggleQualityCheck(checkId) {
  const project = getProject();
  const check = project?.qualityChecks?.find((item) => item.id === checkId);
  if (!project || !check) return showToast("O item de inspeção não foi encontrado.");
  const form = document.querySelector("#quality-check-form");
  form.reset();
  form.dataset.project = project.id;
  form.dataset.check = check.id;
  form.dataset.completed = String(!check.completed);
  form.querySelector('[name="author"]').value = project.responsible || "";
  document.querySelector("#quality-check-title").textContent = check.completed ? "Reabrir item?" : "Confirmar inspeção?";
  document.querySelector("#quality-check-description").textContent = check.description;
  document.querySelector("#quality-check-submit").textContent = check.completed ? "Reabrir item" : "Confirmar inspeção";
  document.querySelector("#quality-check-error").textContent = "";
  document.querySelector("#quality-check-dialog").showModal();
  form.querySelector('[name="author"]').focus();
}

async function saveQualityCheckTransition(form) {
  const project = getProject(form.dataset.project);
  const checkId = form.dataset.check;
  const author = String(new FormData(form).get("author")).trim();
  const nextCompleted = form.dataset.completed === "true";
  const error = document.querySelector("#quality-check-error");
  const check = project?.qualityChecks?.find((item) => item.id === checkId);
  if (!project || !check || !author) {
    error.textContent = "Informe um responsável válido.";
    return;
  }
  const nextState = JSON.parse(JSON.stringify(state));
  const nextProject = nextState.projects.find((item) => item.id === project.id);
  const nextCheck = nextProject.qualityChecks.find((item) => item.id === checkId);
  const at = new Date().toISOString();
  nextCheck.history = nextCheck.history || [];
  nextCheck.history.push({ completed: nextCompleted, actor: author, at });
  nextCheck.completed = nextCompleted;
  nextCheck.checkedBy = nextCompleted ? author : null;
  nextCheck.checkedAt = nextCompleted ? at : null;
  nextProject.updates.unshift({
    id: makeId(),
    stageId: check.stageId,
    text: `${nextCompleted ? "Inspeção confirmada" : "Inspeção reaberta"}: ${check.description}`,
    author,
    createdAt: at,
  });
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await saveState(nextState);
    state = nextState;
    document.querySelector("#quality-check-dialog").close();
    renderApp();
    showToast(nextCompleted ? "Inspeção confirmada." : "Item reaberto.");
  } catch (error) {
    showToast(`Não foi possível atualizar o checklist: ${error.message}`);
  } finally {
    submit.disabled = false;
  }
}

function openNcrDialog() {
  const project = getProject();
  if (!project?.stages.length) return showToast("Cadastre etapas antes de registrar uma RNC.");
  const form = document.querySelector("#ncr-form");
  form.reset();
  form.dataset.project = project.id;
  form.querySelector('[name="stageId"]').innerHTML = stageOptions(project);
  form.querySelector('[name="owner"]').value = project.responsible || "";
  form.querySelector('[name="createdBy"]').value = project.responsible || "";
  document.querySelector("#ncr-error").textContent = "";
  document.querySelector("#ncr-dialog").showModal();
  form.querySelector('[name="description"]').focus();
}

async function saveNonconformity(form) {
  const project = getProject(form.dataset.project);
  const values = new FormData(form);
  const stageId = String(values.get("stageId"));
  const description = String(values.get("description")).trim();
  const owner = String(values.get("owner")).trim();
  const createdBy = String(values.get("createdBy")).trim();
  const dueDate = String(values.get("dueDate"));
  const severity = String(values.get("severity"));
  const error = document.querySelector("#ncr-error");
  if (!project || !project.stages.some((stage) => stage.id === stageId) || !description || !owner || !createdBy) {
    error.textContent = "Preencha a etapa, descrição e responsáveis.";
    return;
  }
  if (dueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || localDate(new Date(`${dueDate}T12:00:00`)) !== dueDate)) {
    error.textContent = "Informe um prazo válido.";
    return;
  }
  const nextState = JSON.parse(JSON.stringify(state));
  const nextProject = nextState.projects.find((item) => item.id === project.id);
  nextProject.nonconformities = nextProject.nonconformities || [];
  const number = nextProject.nonconformities.length + 1;
  const item = {
    id: makeId(),
    code: `RNC-${String(number).padStart(4, "0")}`,
    stageId,
    description,
    severity,
    status: "aberta",
    owner,
    dueDate: dueDate || null,
    createdBy,
    createdAt: new Date().toISOString(),
    resolution: null,
    closedBy: null,
    closedAt: null,
  };
  nextProject.nonconformities.unshift(item);
  nextProject.updates.unshift({
    id: makeId(),
    stageId,
    text: `Não conformidade ${item.code} registrada: ${description}`,
    author: createdBy,
    createdAt: item.createdAt,
  });
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await saveState(nextState);
    state = nextState;
    document.querySelector("#ncr-dialog").close();
    renderApp();
    showToast(`${item.code} registrada.`);
  } catch (saveError) {
    error.textContent = `Não foi possível registrar a RNC: ${saveError.message}`;
  } finally {
    submit.disabled = false;
  }
}

function openNcrCloseDialog(ncrId) {
  const project = getProject();
  const item = project?.nonconformities?.find((candidate) => candidate.id === ncrId);
  if (!project || !item || item.status === "encerrada") return showToast("A RNC selecionada não está aberta.");
  const form = document.querySelector("#ncr-close-form");
  form.reset();
  form.dataset.project = project.id;
  form.dataset.ncr = item.id;
  form.querySelector('[name="author"]').value = project.responsible || "";
  document.querySelector("#ncr-close-error").textContent = "";
  document.querySelector("#ncr-close-dialog").showModal();
  form.querySelector('[name="resolution"]').focus();
}

async function closeNonconformity(form) {
  const project = getProject(form.dataset.project);
  const values = new FormData(form);
  const itemId = form.dataset.ncr;
  const author = String(values.get("author")).trim();
  const resolution = String(values.get("resolution")).trim();
  const error = document.querySelector("#ncr-close-error");
  const item = project?.nonconformities?.find((candidate) => candidate.id === itemId);
  if (!project || !item || !author || !resolution) {
    error.textContent = "Informe quem realizou a correção e o que foi feito.";
    return;
  }
  const nextState = JSON.parse(JSON.stringify(state));
  const nextProject = nextState.projects.find((candidate) => candidate.id === project.id);
  const nextItem = nextProject.nonconformities.find((candidate) => candidate.id === itemId);
  nextItem.status = "encerrada";
  nextItem.resolution = resolution;
  nextItem.closedBy = author;
  nextItem.closedAt = new Date().toISOString();
  nextProject.updates.unshift({
    id: makeId(),
    stageId: item.stageId,
    text: `RNC ${item.code} encerrada: ${resolution}`,
    author,
    createdAt: nextItem.closedAt,
  });
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await saveState(nextState);
    state = nextState;
    document.querySelector("#ncr-close-dialog").close();
    renderApp();
    showToast(`${item.code} encerrada e registrada.`);
  } catch (saveError) {
    error.textContent = `Não foi possível encerrar a RNC: ${saveError.message}`;
  } finally {
    submit.disabled = false;
  }
}

function openWeldDialog(jointId = null) {
  const project = getProject();
  if (!project?.stages.length) return showToast("Cadastre etapas antes de registrar juntas.");
  const joint = project.weldJoints?.find((item) => item.id === jointId);
  const form = document.querySelector("#weld-form");
  form.reset();
  form.dataset.project = project.id;
  form.dataset.joint = joint?.id || "";
  form.querySelector('[name="stageId"]').innerHTML = stageOptions(project);
  form.querySelector('[name="stageId"]').value = joint?.stageId || project.stages[0].id;
  form.querySelector('[name="number"]').value = joint?.number || "";
  form.querySelector('[name="welder"]').value = joint?.welder || "";
  form.querySelector('[name="procedure"]').value = joint?.procedure || "";
  form.querySelector('[name="welderQualification"]').value = joint?.welderQualification || "";
  form.querySelector('[name="status"]').value = joint?.status || "planejada";
  form.querySelector('[name="note"]').value = joint?.note || "";
  form.querySelector('[name="recordedBy"]').value = project.responsible || "";
  document.querySelector("#weld-dialog-title").textContent = joint ? `Editar junta ${joint.number}` : "Registrar junta";
  document.querySelector("#weld-error").textContent = "";
  document.querySelector("#weld-dialog").showModal();
  form.querySelector('[name="number"]').focus();
}

async function saveWeldJoint(form) {
  const project = getProject(form.dataset.project);
  const values = new FormData(form);
  const jointId = form.dataset.joint;
  const number = String(values.get("number")).trim();
  const stageId = String(values.get("stageId"));
  const welder = String(values.get("welder")).trim();
  const procedure = String(values.get("procedure")).trim();
  const welderQualification = String(values.get("welderQualification")).trim();
  const status = String(values.get("status"));
  const note = String(values.get("note")).trim();
  const recordedBy = String(values.get("recordedBy")).trim();
  const error = document.querySelector("#weld-error");
  const existing = project?.weldJoints?.find((item) => item.id === jointId);
  if (!project || !number || !welder || !procedure || !welderQualification || !recordedBy ||
    !project.stages.some((stage) => stage.id === stageId) || !Object.hasOwn(weldStatusNames, status)) {
    error.textContent = "Preencha a identificação, etapa, soldador, procedimento, qualificação e responsável.";
    return;
  }
  const duplicate = project.weldJoints?.find((item) => item.id !== jointId && item.number.toLocaleLowerCase("pt-BR") === number.toLocaleLowerCase("pt-BR"));
  if (duplicate) {
    error.textContent = "Esta identificação de junta já existe nesta obra.";
    return;
  }
  const nextState = JSON.parse(JSON.stringify(state));
  const nextProject = nextState.projects.find((item) => item.id === project.id);
  nextProject.weldJoints = nextProject.weldJoints || [];
  const at = new Date().toISOString();
  const joint = existing
    ? nextProject.weldJoints.find((item) => item.id === jointId)
    : { id: makeId(), createdAt: at, history: [] };
  Object.assign(joint, {
    number,
    stageId,
    welder,
    procedure,
    welderQualification,
    status,
    note,
    updatedAt: at,
    updatedBy: recordedBy,
    weldedAt: status === "planejada" ? joint.weldedAt || null : joint.weldedAt || at,
    inspectedAt: ["aprovada", "reprovada"].includes(status) ? joint.inspectedAt || at : joint.inspectedAt || null,
  });
  joint.history = joint.history || [];
  joint.history.push({ status, actor: recordedBy, at });
  if (!existing) nextProject.weldJoints.unshift(joint);
  nextProject.updates.unshift({
    id: makeId(),
    stageId,
    text: `${existing ? "Junta atualizada" : "Junta registrada"} ${number}: ${weldStatusNames[status]} · ${welder} · WPS/RQPS ${procedure}`,
    author: recordedBy,
    createdAt: at,
  });
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await saveState(nextState);
    state = nextState;
    document.querySelector("#weld-dialog").close();
    renderApp();
    showToast(`Junta ${number} salva.`);
  } catch (saveError) {
    error.textContent = `Não foi possível salvar a junta: ${saveError.message}`;
  } finally {
    submit.disabled = false;
  }
}

function openMaterialCsvDialog() {
  if (!state.projects.length) return showToast("Cadastre uma obra antes de importar materiais.");
  const form = document.querySelector("#csv-form");
  form.reset();
  form.dataset.preparedMaterials = "";
  form.dataset.parseSequence = "";
  form.querySelector('[name="projectId"]').innerHTML = state.projects
    .map((project) => `<option value="${escapeHtml(project.id)}">${escapeHtml(project.code)} · ${escapeHtml(project.name)}</option>`).join("");
  form.querySelector('[name="author"]').value = state.projects[0].responsible || "";
  document.querySelector("#csv-preview").textContent = "";
  document.querySelector("#csv-error").textContent = "";
  form.querySelector('[type="submit"]').disabled = true;
  document.querySelector("#csv-dialog").showModal();
}

function openHoursDialog(stageId) {
  const project = getProject();
  const stage = project?.stages.find((item) => item.id === stageId);
  if (!project || !stage) return showToast("A etapa selecionada não foi encontrada.");
  const form = document.querySelector("#hours-form");
  form.reset();
  form.dataset.project = project.id;
  form.dataset.stage = stage.id;
  form.querySelector('[name="author"]').value = stage.responsible || project.responsible || "";
  document.querySelector("#hours-stage-label").textContent = `${project.code} · ${stage.name}`;
  document.querySelector("#hours-error").textContent = "";
  document.querySelector("#hours-dialog").showModal();
  form.querySelector('[name="hours"]').focus();
}

async function saveHoursEntry(form) {
  const project = getProject(form.dataset.project);
  const stageId = form.dataset.stage;
  const values = new FormData(form);
  const hours = Number(values.get("hours"));
  const author = String(values.get("author")).trim();
  const note = String(values.get("note")).trim();
  const error = document.querySelector("#hours-error");
  const stage = project?.stages.find((item) => item.id === stageId);
  if (!project || !stage || !Number.isFinite(hours) || hours < 0.1 || hours > 24 || !author) {
    error.textContent = "Informe uma etapa, responsável e quantidade entre 0,1 e 24 horas.";
    return;
  }
  const nextState = JSON.parse(JSON.stringify(state));
  const nextProject = nextState.projects.find((item) => item.id === project.id);
  const nextStage = nextProject.stages.find((item) => item.id === stage.id);
  const at = new Date().toISOString();
  nextStage.timeEntries = nextStage.timeEntries || [];
  nextStage.timeEntries.push({ id: makeId(), hours, author, note, at });
  nextProject.updates.unshift({
    id: makeId(),
    stageId: stage.id,
    text: `Apontadas ${hours} h${note ? ` · ${note}` : ""}`,
    author,
    createdAt: at,
  });
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await saveState(nextState);
    state = nextState;
    document.querySelector("#hours-dialog").close();
    renderApp();
    showToast("Apontamento de horas salvo.");
  } catch (saveError) {
    error.textContent = `Não foi possível salvar as horas: ${saveError.message}`;
  } finally {
    submit.disabled = false;
  }
}

async function prepareMaterialCsv(form) {
  const file = form.querySelector('[name="file"]').files?.[0];
  const project = state.projects.find((item) => item.id === form.querySelector('[name="projectId"]').value);
  const submit = form.querySelector('[type="submit"]');
  const preview = document.querySelector("#csv-preview");
  const error = document.querySelector("#csv-error");
  const sequence = makeId();
  form.dataset.parseSequence = sequence;
  form.dataset.preparedMaterials = "";
  submit.disabled = true;
  preview.textContent = "";
  error.textContent = "";
  if (!file || !project) return;
  if (file.size > 2 * 1024 * 1024) {
    error.textContent = "O CSV excede o limite de 2 MiB.";
    return;
  }
  try {
    const materials = parseMaterialsCsv(await file.text(), project);
    if (form.dataset.parseSequence !== sequence) return;
    if (materials.length > 1000) throw new Error("Importe no máximo 1.000 materiais por arquivo.");
    form.dataset.preparedMaterials = JSON.stringify(materials);
    preview.innerHTML = `<strong>${materials.length} materiais prontos para importação</strong><span>Exemplos: ${materials.slice(0, 3).map((material) => escapeHtml(material.name)).join(", ")}</span>`;
    submit.disabled = false;
  } catch (parseError) {
    if (form.dataset.parseSequence === sequence) error.textContent = parseError.message;
  }
}

async function saveMaterialCsv(form) {
  const error = document.querySelector("#csv-error");
  const projectId = form.querySelector('[name="projectId"]').value;
  const author = form.querySelector('[name="author"]').value.trim();
  const materials = JSON.parse(form.dataset.preparedMaterials || "[]");
  const project = state.projects.find((item) => item.id === projectId);
  if (!project || !author || !materials.length) {
    error.textContent = "Selecione uma obra, informe quem está importando e valide um arquivo CSV.";
    return;
  }
  const nextState = JSON.parse(JSON.stringify(state));
  const nextProject = nextState.projects.find((item) => item.id === projectId);
  for (const material of materials) {
    const stage = nextProject.stages.find((item) => item.id === material.stageId);
    if (!stage) {
      error.textContent = "Uma etapa da obra mudou; valide o CSV novamente.";
      return;
    }
    const item = { ...material, id: makeId(), updatedBy: author };
    nextProject.materials.push(item);
    stage.materialIds = stage.materialIds || [];
    if (!stage.materialIds.includes(item.id)) stage.materialIds.push(item.id);
  }
  const createdAt = new Date().toISOString();
  nextProject.updates.unshift({
    id: makeId(),
    stageId: null,
    text: `Importação CSV: ${materials.length} material(is) cadastrado(s).`,
    author,
    createdAt,
  });
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await saveState(nextState);
    state = nextState;
    document.querySelector("#csv-dialog").close();
    renderApp();
    showToast(`${materials.length} materiais importados e salvos.`);
  } catch (saveError) {
    error.textContent = `Não foi possível salvar os materiais: ${saveError.message}`;
  } finally {
    if (submit.isConnected) submit.disabled = false;
  }
}

function openMaterialDialog(projectId, materialId = null) {
  const project = state.projects.find((item) => item.id === projectId);
  if (!project) return showToast("A obra selecionada não foi encontrada.");
  if (!project.stages.length) return showToast("Cadastre etapas antes de associar materiais.");
  const item = project.materials.find((material) => material.id === materialId);
  const dialog = document.querySelector("#material-dialog");
  const form = document.querySelector("#material-form");
  form.reset();
  form.dataset.project = project.id;
  form.dataset.material = item?.id || "";
  form.querySelector('[name="stageId"]').innerHTML = project.stages
    .map((stage) => `<option value="${escapeHtml(stage.id)}">${escapeHtml(stage.name)}</option>`).join("");
  form.querySelector('[name="stageId"]').value = item?.stageId || project.stages[0].id;
  form.querySelector('[name="name"]').value = item?.name || "";
  form.querySelector('[name="quantity"]').value = item?.quantity ?? "1";
  form.querySelector('[name="available"]').value = item?.available ?? "0";
  form.querySelector('[name="unit"]').value = item?.unit || "";
  form.querySelector('[name="status"]').value = item?.status || "previsto";
  form.querySelector('[name="lot"]').value = item?.lot || "";
  form.querySelector('[name="certificate"]').value = item?.certificate || "";
  const certificateDocuments = (project.documents || []).filter((documentItem) => documentItem.extension === ".pdf");
  form.querySelector('[name="certificateDocumentId"]').innerHTML = `<option value="">Sem PDF vinculado</option>${certificateDocuments.map((documentItem) => `<option value="${escapeHtml(documentItem.id)}">${escapeHtml(documentItem.originalName)}</option>`).join("")}`;
  form.querySelector('[name="certificateDocumentId"]').value = item?.certificateDocumentId || "";
  form.querySelector('[name="author"]').value = item?.updatedBy || project.responsible || "Equipe de produção";
  form.querySelector('[name="note"]').value = "";
  document.querySelector("#material-dialog-title").textContent = item ? "Editar material" : "Cadastrar material";
  document.querySelector("#material-error").textContent = "";
  dialog.showModal();
  form.querySelector('[name="name"]').focus();
}

function openMaterialProjectDialog() {
  if (!state.projects.length) return showToast("Cadastre uma obra antes de adicionar materiais.");
  const form = document.querySelector("#material-project-form");
  form.querySelector('[name="projectId"]').innerHTML = state.projects
    .map((project) => `<option value="${escapeHtml(project.id)}">${escapeHtml(project.code)} · ${escapeHtml(project.name)}</option>`).join("");
  document.querySelector("#material-project-error").textContent = "";
  document.querySelector("#material-project-dialog").showModal();
  form.querySelector('[name="projectId"]').focus();
}

async function saveMaterial(form) {
  const error = document.querySelector("#material-error");
  const values = new FormData(form);
  const projectId = form.dataset.project;
  const materialId = form.dataset.material;
  const project = state.projects.find((item) => item.id === projectId);
  if (!project) {
    error.textContent = "A obra selecionada não foi encontrada.";
    return;
  }
  const quantity = Number(values.get("quantity"));
  const available = Number(values.get("available"));
  const name = String(values.get("name")).trim();
  const unit = String(values.get("unit")).trim();
  const stageId = String(values.get("stageId"));
  const status = String(values.get("status"));
  const certificateDocumentId = String(values.get("certificateDocumentId") || "");
  const author = String(values.get("author")).trim();
  if (!name || name.length > 120 || !unit || unit.length > 12 || !author) {
    error.textContent = "Preencha material, unidade e responsável.";
    return;
  }
  if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(available) || available < 0) {
    error.textContent = "Informe quantidades válidas; o necessário deve ser maior que zero e o disponível não pode ser negativo.";
    return;
  }
  if (!project.stages.some((stage) => stage.id === stageId) || !Object.hasOwn(materialStatusNames, status)) {
    error.textContent = "Selecione uma etapa e um estado válidos.";
    return;
  }
  if (certificateDocumentId && !project.documents?.some((documentItem) => documentItem.id === certificateDocumentId && documentItem.extension === ".pdf")) {
    error.textContent = "Selecione um PDF anexado a esta obra para o certificado.";
    return;
  }
  const nextState = JSON.parse(JSON.stringify(state));
  const nextProject = nextState.projects.find((item) => item.id === projectId);
  const existing = nextProject.materials.find((material) => material.id === materialId);
  const previousStage = existing?.stageId && nextProject.stages.find((stage) => stage.id === existing.stageId);
  if (previousStage && existing.stageId !== stageId) {
    previousStage.materialIds = previousStage.materialIds.filter((id) => id !== materialId);
  }
  const material = {
    id: materialId || makeId(),
    name,
    quantity,
    available,
    unit,
    status,
    lot: String(values.get("lot")).trim(),
    certificate: String(values.get("certificate")).trim(),
    certificateDocumentId: certificateDocumentId || null,
    stageId,
    updatedBy: author,
  };
  if (existing) Object.assign(existing, material);
  else nextProject.materials.push(material);
  const nextStage = nextProject.stages.find((stage) => stage.id === stageId);
  if (!nextStage.materialIds.includes(material.id)) nextStage.materialIds.push(material.id);
  const note = String(values.get("note")).trim();
  nextProject.updates.unshift({
    id: makeId(),
    stageId,
    text: `${existing ? "Material atualizado" : "Material cadastrado"}: ${name} · ${materialStatusNames[status]}${note ? ` · ${note}` : ""}`,
    author,
    createdAt: new Date().toISOString(),
  });
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await saveState(nextState);
    state = nextState;
    document.querySelector("#material-dialog").close();
    renderApp();
    showToast(existing ? "Material atualizado e salvo localmente." : "Material cadastrado e salvo localmente.");
  } catch (saveError) {
    error.textContent = `Não foi possível salvar o material: ${saveError.message}`;
  } finally {
    submit.disabled = false;
  }
}

async function deleteMaterial(projectId, materialId) {
  const project = state.projects.find((item) => item.id === projectId);
  const material = project?.materials.find((item) => item.id === materialId);
  if (!project || !material) return showToast("O material selecionado não foi encontrado.");
  if (!await confirmAction("Excluir material?", `“${material.name}” será removido da obra ${project.code}. Esta ação não pode ser desfeita.`, "Excluir material")) return;

  const nextState = JSON.parse(JSON.stringify(state));
  const nextProject = nextState.projects.find((item) => item.id === projectId);
  nextProject.materials = nextProject.materials.filter((item) => item.id !== materialId);
  for (const stage of nextProject.stages) {
    stage.materialIds = stage.materialIds.filter((id) => id !== materialId);
  }
  nextProject.updates.unshift({
    id: makeId(),
    stageId: material.stageId,
    text: `Material removido: ${material.name}`,
    author: "MetalTrack",
    createdAt: new Date().toISOString(),
  });

  try {
    await saveState(nextState);
    state = nextState;
    renderApp();
    showToast("Material excluído e vínculos atualizados.");
  } catch (error) {
    showToast(`Não foi possível excluir o material: ${error.message}`);
  }
}

async function deleteProject(projectId) {
  const project = state.projects.find((item) => item.id === projectId);
  if (!project) return showToast("A obra selecionada não foi encontrada.");
  const attachmentCount = project.documents?.length || 0;
  const attachmentWarning = attachmentCount
    ? ` Também serão removidos ${attachmentCount} anexo(s) e os arquivos locais correspondentes.`
    : "";
  if (!await confirmAction("Excluir obra?", `“${project.name}” (${project.code}) e seus dados serão removidos. Esta ação não pode ser desfeita.${attachmentWarning}`, "Excluir obra")) return;

  try {
    let cleanupErrors = [];
    if (window.metalTrack) {
      documentToolsModule?.disposeActiveModel();
      cleanupErrors = await window.metalTrack.deleteProject(projectId);
      state = await loadState();
    } else {
      const nextState = JSON.parse(JSON.stringify(state));
      nextState.projects = nextState.projects.filter((item) => item.id !== projectId);
      await saveState(nextState);
      state = nextState;
    }
    if (activeProjectId === projectId) {
      activeProjectId = null;
      selectedStageId = null;
      selectedComponent = null;
      view = "projects";
    }
    renderApp();
    showToast(cleanupErrors?.length
      ? `Obra excluída; não foi possível limpar ${cleanupErrors.length} arquivo(s) temporário(s).`
      : "Obra e dados associados excluídos.");
  } catch (error) {
    showToast(`Não foi possível excluir a obra: ${error.message}`);
  }
}

function updateProjectListOnly() {
  const list = document.querySelector("#project-list");
  if (!list) return;
  const items = listProjects();
  list.innerHTML = items.length ? items.map(projectCard).join("") : `<div class="empty-state"><strong>Nenhuma obra encontrada</strong><p>Tente outro termo ou filtro.</p></div>`;
  const count = document.querySelector(".page-heading .count-label");
  if (count) count.textContent = `${items.length} ${items.length === 1 ? "obra" : "obras"}`;
}

function actionDefinition(action, project, stage) {
  const definitions = {
    "start-stage": ["INÍCIO DE ETAPA", "Iniciar esta etapa?", `A etapa “${stage.name}” será marcada como em andamento.`, "Iniciar etapa"],
    "resume-stage": ["RETOMADA DE ETAPA", "Retomar esta etapa?", `A etapa “${stage.name}” voltará para em andamento.`, "Retomar etapa"],
    "pause-stage": ["PAUSA DE ETAPA", "Pausar esta etapa?", `A etapa “${stage.name}” será marcada como pausada.`, "Pausar etapa"],
    "complete-stage": ["CONCLUSÃO DE ETAPA", "Confirmar conclusão?", `A etapa “${stage.name}” será registrada como concluída. Isso atualizará o progresso e o modelo visual.`, "Confirmar conclusão"],
    "block-stage": ["IMPEDIMENTO DE PRODUÇÃO", "Registrar impedimento?", `A etapa “${stage.name}” será marcada como bloqueada. Informe o motivo na observação.`, "Registrar bloqueio"],
  };
  return definitions[action];
}

function openActionDialog(action, stageId) {
  const project = getProject();
  const stage = project?.stages.find((item) => item.id === stageId);
  if (!project || !stage) return;
  if (action === "block-stage" && stage.status === "concluida") {
    showToast("Etapas concluídas não podem ser bloqueadas.");
    return;
  }
  const restriction = stageActionBlock(project, stage, action);
  if (["start-stage", "resume-stage", "complete-stage"].includes(action) && restriction) {
    showToast(restriction);
    return;
  }
  if (action === "complete-stage" && requiredQualityCheckMissing(project, stage)) {
    showToast("Conclua os itens obrigatórios do checklist de qualidade antes de fechar esta etapa.");
    return;
  }
  const [eyebrow, title, description, submitLabel] = actionDefinition(action, project, stage);
  const dialog = document.querySelector("#action-dialog");
  dialog.dataset.stage = stage.id;
  dialog.dataset.action = action;
  document.querySelector("#dialog-eyebrow").textContent = eyebrow;
  document.querySelector("#dialog-title").textContent = title;
  document.querySelector("#dialog-description").textContent = description;
  document.querySelector("#dialog-submit").textContent = submitLabel;
  document.querySelector("#action-note").value = "";
  const evidenceSelect = document.querySelector("#action-evidence");
  const evidenceDocuments = (project.documents || []).filter((item) => item.extension === ".pdf" || [".png", ".jpg", ".jpeg", ".webp"].includes(item.extension));
  evidenceSelect.innerHTML = `<option value="">Sem anexo</option>${evidenceDocuments.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.originalName)}</option>`).join("")}`;
  evidenceSelect.value = "";
  document.querySelector("#action-note").required = action === "block-stage";
  document.querySelector("#note-label").firstChild.textContent = action === "block-stage" ? "Motivo do impedimento" : "Observação";
  document.querySelector("#dialog-error").textContent = "";
  dialog.showModal();
  document.querySelector("#action-author").focus();
}

async function applyStageAction(action, stageId, author, note, evidenceDocumentId = "") {
  const project = getProject();
  const stage = project?.stages.find((item) => item.id === stageId);
  if (!project || !stage) throw new Error("A etapa selecionada não foi encontrada.");
  const restriction = stageActionBlock(project, stage, action);
  if (["start-stage", "resume-stage", "complete-stage"].includes(action) && restriction) {
    throw new Error(restriction);
  }
  if (action === "complete-stage" && requiredQualityCheckMissing(project, stage)) {
    throw new Error("Conclua os itens obrigatórios do checklist de qualidade antes de fechar esta etapa.");
  }
  const transitions = {
    "start-stage": [stage.status === "planejada", "em_andamento"],
    "resume-stage": [["pausada", "bloqueada"].includes(stage.status), "em_andamento"],
    "pause-stage": [stage.status === "em_andamento", "pausada"],
    "complete-stage": [stage.status === "em_andamento", "concluida"],
    "block-stage": [["planejada", "em_andamento", "pausada", "bloqueada"].includes(stage.status), "bloqueada"],
  };
  const transition = transitions[action];
  if (!transition || !transition[0]) {
    throw new Error("Esta transição não é permitida para o estado atual da etapa.");
  }
  const nextStatus = transition[1];
  const nextState = JSON.parse(JSON.stringify(state));
  const nextProject = nextState.projects.find((item) => item.id === project.id);
  const nextStage = nextProject.stages.find((item) => item.id === stage.id);
  const previousStatus = nextStage.status;
  nextStage.status = nextStatus;
  nextStage.responsible = author;
  const actionTime = new Date();
  if (action === "start-stage" || action === "resume-stage") beginStageWork(nextStage, author, actionTime);
  if (["pause-stage", "complete-stage", "block-stage"].includes(action)) endStageWork(nextStage, author, actionTime);
  if (action === "complete-stage") nextStage.completedAt = actionTime.toISOString();
  if (action === "block-stage") nextStage.blockReason = note;
  if (action === "resume-stage") nextStage.blockReason = null;
  if (evidenceDocumentId && !project.documents?.some((item) => item.id === evidenceDocumentId && (item.extension === ".pdf" || [".png", ".jpg", ".jpeg", ".webp"].includes(item.extension)))) {
    throw new Error("O anexo de evidência não pertence a esta obra ou não é compatível.");
  }
  const logText = action === "complete-stage"
    ? `Etapa concluída (de ${statusNames[previousStatus].toLocaleLowerCase("pt-BR")}).`
    : action === "block-stage" ? `Impedimento registrado: ${note}`
      : action === "pause-stage" ? "Etapa pausada."
        : action === "resume-stage" ? "Etapa retomada."
          : "Etapa iniciada.";
  nextProject.updates.unshift({
    id: makeId(),
    stageId: nextStage.id,
    text: logText,
    author,
    createdAt: new Date().toISOString(),
    documentIds: evidenceDocumentId ? [evidenceDocumentId] : [],
  });
  await saveState(nextState);
  state = nextState;
  selectedStageId = stage.id;
  renderApp();
  showToast("Atualização registrada no armazenamento local.");
}

function showView(nextView) {
  view = nextView;
  searchText = "";
  selectedStageId = null;
  selectedComponent = null;
  renderApp();
  window.scrollTo(0, 0);
}

app.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (!button || button.disabled) return;
  const action = button.dataset.action;
  if (action === "show-view") showView(button.dataset.view);
  if (action === "open-help") document.querySelector("#help-dialog")?.showModal();
  if (action === "close-help") document.querySelector("#help-dialog")?.close();
  if (action === "close-image") {
    document.querySelector("#image-dialog")?.close();
    document.querySelector("#image-preview").removeAttribute("src");
  }
  if (action === "create-backup") {
    if (!window.metalTrack) return showToast("Criar backups requer o aplicativo desktop.");
    button.disabled = true;
    window.metalTrack.createBackup()
      .then((backupPath) => { if (backupPath) showToast(`Backup criado: ${backupPath}`); })
      .catch((error) => showToast(`Não foi possível criar o backup: ${error.message}`))
      .finally(() => { if (button.isConnected) button.disabled = false; });
  }
  if (action === "restore-backup") {
    if (!window.metalTrack) return showToast("Restaurar backups requer o aplicativo desktop.");
    button.disabled = true;
    window.metalTrack.restoreBackup()
      .then(async (result) => {
        if (!result) return;
        state = await loadState();
        activeProjectId = null;
        selectedStageId = null;
        selectedComponent = null;
        view = "overview";
        renderApp();
        showToast(`Backup restaurado. Os dados anteriores estão preservados em: ${result.recoveryPath}`);
      })
      .catch((error) => showToast(`Não foi possível restaurar o backup: ${error.message}`))
      .finally(() => { if (button.isConnected) button.disabled = false; });
  }
  if (action === "clear-demo") {
    if (!window.metalTrack) return showToast("Remover dados de demonstração requer o aplicativo desktop.");
    confirmAction("Remover dados de demonstração?", "As obras identificadas como demonstração e seus anexos serão excluídos. As obras reais cadastradas pela equipe não serão alteradas.", "Remover demonstração")
      .then(async (confirmed) => {
       if (!confirmed) return;
       button.disabled = true;
       try {
         const result = await window.metalTrack.deleteDemoProjects();
         const activeProject = state.projects.find((project) => project.id === activeProjectId);
         state = await loadState();
         if (activeProject?.isDemo === true) {
           activeProjectId = null;
           if (view === "detail") view = "projects";
         }
         renderApp();
         if (result.cleanupErrors.length) {
           showToast(`${result.deletedCount} obras removidas; alguns anexos não puderam ser apagados: ${result.cleanupErrors.join("; ")}`);
         } else {
           showToast(`${result.deletedCount} obras de demonstração removidas.`);
         }
       } catch (error) {
         showToast(`Não foi possível remover a demonstração: ${error.message}`);
       } finally {
         if (button.isConnected) button.disabled = false;
       }
      });
  }
  if (action === "new-project") {
    document.querySelector("#project-error").textContent = "";
    document.querySelector("#project-dialog").showModal();
    document.querySelector('#project-form [name="code"]').focus();
  }
  if (action === "close-project-dialog") document.querySelector("#project-dialog")?.close();
  if (action === "edit-project") openEditProjectDialog(button.dataset.project);
  if (action === "close-edit-project-dialog") document.querySelector("#edit-project-dialog")?.close();
  if (action === "new-quality-check") openQualityDialog();
  if (action === "close-quality-dialog") document.querySelector("#quality-dialog")?.close();
  if (action === "toggle-quality-check") toggleQualityCheck(button.dataset.check);
  if (action === "close-quality-check-dialog") document.querySelector("#quality-check-dialog")?.close();
  if (action === "new-ncr") openNcrDialog();
  if (action === "close-ncr-dialog") document.querySelector("#ncr-dialog")?.close();
  if (action === "close-ncr") openNcrCloseDialog(button.dataset.ncr);
  if (action === "close-ncr-close-dialog") document.querySelector("#ncr-close-dialog")?.close();
  if (action === "new-weld-joint") openWeldDialog();
  if (action === "edit-weld-joint") openWeldDialog(button.dataset.joint);
  if (action === "close-weld-dialog") document.querySelector("#weld-dialog")?.close();
  if (action === "import-materials") openMaterialCsvDialog();
  if (action === "close-csv-dialog") document.querySelector("#csv-dialog")?.close();
  if (action === "record-hours") openHoursDialog(button.dataset.stage);
  if (action === "close-hours-dialog") document.querySelector("#hours-dialog")?.close();
  if (action === "new-material") {
    if (button.dataset.project) openMaterialDialog(button.dataset.project);
    else openMaterialProjectDialog();
  }
  if (action === "edit-material") openMaterialDialog(button.dataset.project, button.dataset.material);
  if (action === "close-material-dialog") document.querySelector("#material-dialog")?.close();
  if (action === "close-material-project-dialog") document.querySelector("#material-project-dialog")?.close();
  if (action === "delete-material") deleteMaterial(button.dataset.project, button.dataset.material);
  if (action === "delete-project") deleteProject(button.dataset.project);
  if (action === "export-report") {
    if (!window.metalTrack) return showToast("Exportar relatórios requer o aplicativo desktop.");
    button.disabled = true;
    window.metalTrack.exportProjectReport(button.dataset.project)
      .then((reportPath) => { if (reportPath) showToast(`Relatório PDF salvo em: ${reportPath}`); })
      .catch((error) => showToast(`Não foi possível exportar o relatório: ${error.message}`))
      .finally(() => { if (button.isConnected) button.disabled = false; });
  }
  if (action === "open-project") {
    activeProjectId = button.dataset.project;
    selectedStageId = null;
    selectedComponent = null;
    modelYaw = 0.65;
    modelScale = 1;
    view = "detail";
    renderApp();
    window.scrollTo(0, 0);
  }
  if (action === "filter-works") {
    workFilter = button.dataset.filter;
    renderApp();
  }
  if (action === "filter-materials") {
    materialFilter = button.dataset.filter;
    renderApp();
  }
  if (["start-stage", "resume-stage", "pause-stage", "complete-stage", "block-stage"].includes(action)) {
    openActionDialog(action, button.dataset.stage);
  }
  if (action === "select-stage") {
    selectedStageId = button.dataset.stage || null;
    selectedComponent = null;
    renderApp();
  }
  if (action === "clear-component") {
    selectedComponent = null;
    renderApp();
  }
  if (action === "focus-stage") {
    const stage = document.querySelector(`#stage-${CSS.escape(button.dataset.stage)}`);
    stage?.scrollIntoView({ behavior: "smooth", block: "center" });
    stage?.classList.add("stage-focus");
    setTimeout(() => stage?.classList.remove("stage-focus"), 1500);
  }
  if (action === "zoom-in") {
    if (getProject()?.documents?.some((item) => item.isModel)) {
      documentTools().then(({ zoomActiveModel }) => zoomActiveModel(1));
      return;
    }
    modelScale = Math.min(1.45, modelScale + 0.1);
    renderApp();
  }
  if (action === "zoom-out") {
    if (getProject()?.documents?.some((item) => item.isModel)) {
      documentTools().then(({ zoomActiveModel }) => zoomActiveModel(-1));
      return;
    }
    modelScale = Math.max(0.7, modelScale - 0.1);
    renderApp();
  }
  if (action === "reset-model") {
    if (getProject()?.documents?.some((item) => item.isModel)) {
      documentTools().then(({ resetActiveModel }) => resetActiveModel());
      return;
    }
    modelYaw = 0.65;
    modelScale = 1;
    renderApp();
  }
  if (action === "close-dialog") document.querySelector("#action-dialog")?.close();
  if (action === "reload-data") {
    loadState().then((savedState) => { state = savedState; renderApp(); }).catch(showReadError);
  }
  if (action === "attach-document") {
    if (!window.metalTrack) return showToast("Anexar arquivos requer o aplicativo desktop.");
    button.disabled = true;
    window.metalTrack.importDocuments(activeProjectId)
      .then(async (documents) => {
        if (!documents.length) return;
        state = await loadState();
        renderApp();
        showToast("Arquivo(s) anexado(s) à obra.");
      })
      .catch((error) => showToast(error.message))
      .finally(() => { if (button.isConnected) button.disabled = false; });
  }
  if (action === "set-model") {
    if (!window.metalTrack) return showToast("A visualização de CAD requer o aplicativo desktop.");
    window.metalTrack.setActiveModel(activeProjectId, button.dataset.document)
      .then(async () => { state = await loadState(); renderApp(); showToast("Modelo 3D atualizado."); })
      .catch((error) => showToast(error.message));
  }
  if (action === "remove-document") {
    const item = getProject()?.documents?.find((documentItem) => documentItem.id === button.dataset.document);
    if (!item) return;
    const linkedMaterial = getProject()?.materials.find((material) => material.certificateDocumentId === item.id);
    if (linkedMaterial) return showToast(`Remova primeiro o vínculo do certificado no material “${linkedMaterial.name}”.`);
    const linkedUpdate = getProject()?.updates.find((update) => update.documentIds?.includes(item.id));
    if (linkedUpdate) return showToast("Este arquivo está vinculado ao histórico de uma etapa e não pode ser removido sem perder rastreabilidade.");
    confirmAction("Remover anexo?", `“${item.originalName}” será removido da obra e do armazenamento local.`, "Remover anexo")
      .then((confirmed) => {
        if (!confirmed) return;
        button.disabled = true;
        return window.metalTrack.deleteDocument(item.id)
          .then(async () => { state = await loadState(); renderApp(); showToast("Arquivo removido."); })
          .catch((error) => showToast(error.message))
          .finally(() => { if (button.isConnected) button.disabled = false; });
      });
  }
  if (action === "open-pdf") {
    documentTools().then(({ openPdf }) => openPdf(button.dataset.document))
      .catch((error) => showToast(`Não foi possível abrir o PDF: ${error.message}`));
  }
  if (action === "open-image") {
    documentTools().then(({ openImage }) => openImage(button.dataset.document))
      .catch((error) => showToast(`Não foi possível abrir a imagem: ${error.message}`));
  }
  if (action === "bulk-map-components") {
    if (!window.metalTrack) return showToast("Vínculos CAD requerem o aplicativo desktop.");
    const project = getProject();
    const item = project?.documents?.find((documentItem) => documentItem.id === button.dataset.document);
    const stageId = document.querySelector("#bulk-component-stage").value;
    const selected = [...document.querySelectorAll(".mapping-list .component-select:checked")];
    if (!item || !selected.length || !project.stages.some((stage) => stage.id === stageId)) {
      return showToast("Selecione componentes e uma etapa válida.");
    }
    const componentStageMap = { ...(item.componentStageMap || {}) };
    for (const checkbox of selected) {
      const select = checkbox.closest(".mapping-row").querySelector('[data-action="map-component"]');
      componentStageMap[select.dataset.component] = stageId;
    }
    button.disabled = true;
    window.metalTrack.saveComponentStageMap(item.id, componentStageMap)
      .then(async () => { state = await loadState(); renderApp(); showToast(`${selected.length} componentes vinculados à etapa.`); })
      .catch((error) => showToast(`Não foi possível aplicar os vínculos: ${error.message}`))
      .finally(() => { if (button.isConnected) button.disabled = false; });
  }
  if (action === "close-pdf") {
    document.querySelector("#pdf-dialog")?.close();
    documentTools().then(({ closePdf }) => closePdf());
  }
  if (action === "pdf-prev" || action === "pdf-next") {
    documentTools().then(({ changePdfPage }) => changePdfPage(action === "pdf-prev" ? -1 : 1))
      .catch((error) => showToast(`Não foi possível renderizar a página: ${error.message}`));
  }
  if (["pdf-zoom-out", "pdf-zoom-in", "pdf-zoom-reset"].includes(action)) {
    const direction = action === "pdf-zoom-in" ? 1 : action === "pdf-zoom-out" ? -1 : 0;
    documentTools().then(({ changePdfZoom }) => changePdfZoom(direction))
      .catch((error) => showToast(`Não foi possível ajustar o zoom: ${error.message}`));
  }
});

app.addEventListener("input", (event) => {
  if (event.target.id === "component-search") {
    const query = event.target.value.toLocaleLowerCase("pt-BR").trim();
    for (const row of document.querySelectorAll(".mapping-row")) {
      row.hidden = !row.dataset.componentLabel.includes(query);
    }
    document.querySelector("#select-visible-components").checked = false;
    return;
  }
  if (["work-search", "material-search", "activity-search"].includes(event.target.id)) {
    searchText = event.target.value.trim();
    if (event.target.id === "work-search") updateProjectListOnly();
    else {
      const cursor = event.target.selectionStart;
      renderApp();
      const input = document.getElementById(event.target.id);
      input?.focus();
      input?.setSelectionRange(cursor, cursor);
    }
  }
});

app.addEventListener("change", (event) => {
  if (event.target.closest("#csv-form")) {
    const form = document.querySelector("#csv-form");
    if (event.target.name === "projectId") {
      const project = state.projects.find((item) => item.id === event.target.value);
      form.querySelector('[name="author"]').value = project?.responsible || "";
    }
    if (["file", "projectId"].includes(event.target.name)) prepareMaterialCsv(form);
    return;
  }
  if (event.target.id === "select-visible-components") {
    for (const row of document.querySelectorAll(".mapping-row")) {
      if (!row.hidden) row.querySelector(".component-select").checked = event.target.checked;
    }
    return;
  }
  const select = event.target.closest('[data-action="map-component"]');
  if (!select || !window.metalTrack) return;
  const project = getProject();
  const item = project?.documents?.find((documentItem) => documentItem.id === select.dataset.document);
  if (!item) return;
  const componentStageMap = { ...(item.componentStageMap || {}), [select.dataset.component]: select.value || null };
  window.metalTrack.saveComponentStageMap(item.id, componentStageMap)
    .then(async () => { state = await loadState(); renderApp(); showToast("Vínculo do componente salvo."); })
    .catch((error) => { renderApp(); showToast(`Não foi possível salvar o vínculo: ${error.message}`); });
});

app.addEventListener("submit", async (event) => {
  if (event.target.id === "project-form") {
    event.preventDefault();
    await createProject(event.target);
    return;
  }
  if (event.target.id === "edit-project-form") {
    event.preventDefault();
    await saveProjectEdits(event.target);
    return;
  }
  if (event.target.id === "quality-form") {
    event.preventDefault();
    await saveQualityCheck(event.target);
    return;
  }
  if (event.target.id === "quality-check-form") {
    event.preventDefault();
    await saveQualityCheckTransition(event.target);
    return;
  }
  if (event.target.id === "ncr-form") {
    event.preventDefault();
    await saveNonconformity(event.target);
    return;
  }
  if (event.target.id === "weld-form") {
    event.preventDefault();
    await saveWeldJoint(event.target);
    return;
  }
  if (event.target.id === "ncr-close-form") {
    event.preventDefault();
    await closeNonconformity(event.target);
    return;
  }
  if (event.target.id === "csv-form") {
    event.preventDefault();
    await saveMaterialCsv(event.target);
    return;
  }
  if (event.target.id === "hours-form") {
    event.preventDefault();
    await saveHoursEntry(event.target);
    return;
  }
  if (event.target.id === "material-form") {
    event.preventDefault();
    await saveMaterial(event.target);
    return;
  }
  if (event.target.id === "material-project-form") {
    event.preventDefault();
    const form = event.target;
    const projectId = String(new FormData(form).get("projectId"));
    if (!state.projects.some((project) => project.id === projectId)) {
      document.querySelector("#material-project-error").textContent = "Selecione uma obra válida.";
      return;
    }
    document.querySelector("#material-project-dialog").close();
    openMaterialDialog(projectId);
    return;
  }
  if (event.target.id !== "action-form") return;
  event.preventDefault();
  const dialog = document.querySelector("#action-dialog");
  const author = document.querySelector("#action-author").value.trim();
  const note = document.querySelector("#action-note").value.trim();
  const evidenceDocumentId = document.querySelector("#action-evidence").value;
  if (!author) {
    document.querySelector("#dialog-error").textContent = "Informe o responsável pela atualização.";
    return;
  }
  if (dialog.dataset.action === "block-stage" && !note) {
    document.querySelector("#dialog-error").textContent = "Descreva o motivo do impedimento.";
    return;
  }
  const submit = document.querySelector("#dialog-submit");
  submit.disabled = true;
  try {
    await applyStageAction(dialog.dataset.action, dialog.dataset.stage, author, note, evidenceDocumentId);
    dialog.close();
  } catch (error) {
    document.querySelector("#dialog-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

app.addEventListener("pointerdown", (event) => {
  const viewport = event.target.closest(".model-viewport");
  if (!viewport || event.button !== 0 || event.target.closest(".model-part, canvas")) return;
  dragState = { x: event.clientX, yaw: modelYaw, moved: false };
  viewport.setPointerCapture(event.pointerId);
});

app.addEventListener("pointermove", (event) => {
  if (!dragState) return;
  const delta = event.clientX - dragState.x;
  if (Math.abs(delta) > 3) dragState.moved = true;
  if (!dragState.moved) return;
  modelYaw = dragState.yaw + delta * 0.012;
  const project = getProject();
  const host = document.querySelector(".model-host");
  if (project && host) host.innerHTML = renderModel(project, modelYaw, modelScale, selectedStageId);
});

app.addEventListener("pointerup", (event) => {
  if (!dragState) return;
  suppressModelClick = dragState.moved;
  dragState = null;
  if (suppressModelClick) setTimeout(() => { suppressModelClick = false; }, 0);
});

app.addEventListener("pointercancel", () => { dragState = null; });

app.addEventListener("click", (event) => {
  const part = event.target.closest(".model-part");
  if (!part || suppressModelClick) return;
  selectedStageId = part.dataset.stage;
  selectedComponent = null;
  renderApp();
});

app.addEventListener("keydown", (event) => {
  const part = event.target.closest(".model-part");
  if (!part || !["Enter", " "].includes(event.key)) return;
  event.preventDefault();
  selectedStageId = part.dataset.stage;
  selectedComponent = null;
  renderApp();
});

window.addEventListener("metaltrack-component-selected", (event) => {
  selectedComponent = event.detail;
  selectedStageId = event.detail.stageId;
  renderApp();
});

app.addEventListener("wheel", (event) => {
  if (!event.target.closest(".model-viewport")) return;
  if (event.target.closest("canvas")) return;
  event.preventDefault();
  modelScale = Math.max(0.7, Math.min(1.45, modelScale + (event.deltaY < 0 ? 0.04 : -0.04)));
  const project = getProject();
  const host = document.querySelector(".model-host");
  if (project && host) host.innerHTML = renderModel(project, modelYaw, modelScale, selectedStageId);
}, { passive: false });

loadState().then((savedState) => {
  state = savedState;
  renderApp();
}).catch(showReadError);
