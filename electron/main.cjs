const path = require("node:path");
const fs = require("node:fs");
const { app, BrowserWindow, dialog, ipcMain, shell } = require("electron");
const { LocalDatabase, ALLOWED_EXTENSIONS } = require("./database.cjs");

const isDevelopment = !app.isPackaged;
let mainWindow;
let database;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[character]));
}

function reportDate(value) {
  if (!value) return "—";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value);
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium" }).format(date);
}

function reportHours(stage) {
  const hours = (stage.timeEntries || []).reduce((total, entry) => total + (Number(entry.hours) || 0), 0);
  return hours > 0 ? `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(hours)} h` : "—";
}

function projectReportHtml(project) {
  const stageRows = project.stages.map((stage, index) => `
    <tr><td>${index + 1}</td><td>${escapeHtml(stage.name)}</td><td>${escapeHtml(stage.status.replaceAll("_", " "))}</td>
    <td>${stage.durationDays} dias</td><td>${escapeHtml(reportDate(stage.startedAt))}</td>
    <td>${escapeHtml(reportDate(stage.completedAt))}</td><td>${reportHours(stage)}</td>
    <td>${escapeHtml(stage.responsible || "—")}</td></tr>`).join("");
  const materialRows = project.materials.map((material) => `
    <tr><td>${escapeHtml(material.name)}</td><td>${material.quantity} ${escapeHtml(material.unit)}</td>
    <td>${material.available} ${escapeHtml(material.unit)}</td><td>${escapeHtml(material.status)}</td>
    <td>${escapeHtml(material.lot || "—")}</td><td>${escapeHtml(material.certificate || "—")}</td></tr>`).join("");
  const qualityRows = (project.qualityChecks || []).map((check) => {
    const stage = project.stages.find((item) => item.id === check.stageId);
    return `<tr><td>${escapeHtml(stage?.name || "—")}</td><td>${escapeHtml(check.description)}</td>
      <td>${check.completed ? "Verificada" : "Pendente"}</td><td>${escapeHtml(check.checkedBy || "—")}</td><td>${escapeHtml(reportDate(check.checkedAt))}</td></tr>`;
  }).join("");
  const nonconformityRows = (project.nonconformities || []).map((item) => {
    const stage = project.stages.find((candidate) => candidate.id === item.stageId);
    return `<tr><td>${escapeHtml(item.code)}</td><td>${escapeHtml(stage?.name || "—")}</td>
      <td>${escapeHtml(item.severity)}</td><td>${escapeHtml(item.status)}</td><td>${escapeHtml(item.owner)}</td>
      <td>${escapeHtml(item.resolution || "—")}</td></tr>`;
  }).join("");
  const weldRows = (project.weldJoints || []).map((joint) => {
    const stage = project.stages.find((candidate) => candidate.id === joint.stageId);
    return `<tr><td>${escapeHtml(joint.number)}</td><td>${escapeHtml(stage?.name || "—")}</td>
      <td>${escapeHtml(joint.welder)}</td><td>${escapeHtml(joint.welderQualification)}</td>
      <td>${escapeHtml(joint.procedure)}</td><td>${escapeHtml(joint.status)}</td></tr>`;
  }).join("");
  const updates = [...(project.updates || [])].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((item) => `<li><strong>${escapeHtml(item.text)}</strong><span>${escapeHtml(item.author)} · ${escapeHtml(reportDate(item.createdAt))}</span></li>`).join("");
  const stageWeight = (stage) => Math.max(1, Number(stage.durationDays) || 1);
  const completed = project.stages.filter((stage) => stage.status === "concluida")
    .reduce((total, stage) => total + stageWeight(stage), 0);
  const planned = project.stages.reduce((total, stage) => total + stageWeight(stage), 0);
  const progress = planned ? Math.round((completed / planned) * 100) : 0;
  return `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';"><title>Relatório ${escapeHtml(project.code)}</title>
  <style>
    @page{size:A4;margin:16mm}*{box-sizing:border-box}body{font:10px "Segoe UI",Arial,sans-serif;color:#24343a}
    h1{font-size:23px;margin:0 0 4px}h2{font-size:14px;margin:22px 0 8px;border-bottom:1px solid #dfe6e2;padding-bottom:5px}
    .muted{color:#647276}.meta{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:18px 0}
    .meta div{border:1px solid #dfe6e2;padding:8px}.meta strong,.meta span{display:block}.meta span{margin-top:4px;color:#647276}
    table{width:100%;border-collapse:collapse;font-size:8px}th,td{text-align:left;padding:6px;border-bottom:1px solid #e6ebe8;vertical-align:top}
    th{background:#f1f5f2;color:#43565a}ul{padding:0;list-style:none}li{padding:7px 0;border-bottom:1px solid #e6ebe8}
    li strong,li span{display:block}li span{margin-top:3px;color:#647276}.foot{margin-top:20px;color:#6b787b;font-size:8px}
  </style><body><h1>${escapeHtml(project.name)}</h1><p class="muted">${escapeHtml(project.code)} · ${escapeHtml(project.client || "Cliente não informado")}</p>
  <div class="meta"><div><strong>Responsável</strong><span>${escapeHtml(project.responsible || "—")}</span></div>
  <div><strong>Prazo-base</strong><span>${escapeHtml(reportDate(project.dueDate))}</span></div>
  <div><strong>Progresso confirmado</strong><span>${progress}% (${project.stages.filter((stage) => stage.status === "concluida").length}/${project.stages.length} etapas) · ${project.isDemo === false ? "obra local" : "demonstração"}</span></div></div>
  <h2>Etapas de fabricação</h2><table><thead><tr><th>#</th><th>Etapa</th><th>Estado</th><th>Previsto</th><th>Início</th><th>Conclusão</th><th>Horas apontadas</th><th>Responsável</th></tr></thead><tbody>${stageRows || `<tr><td colspan="8">Nenhuma etapa cadastrada.</td></tr>`}</tbody></table>
  <h2>Materiais</h2><table><thead><tr><th>Material</th><th>Necessário</th><th>Disponível</th><th>Estado</th><th>Lote</th><th>Certificado</th></tr></thead><tbody>${materialRows || `<tr><td colspan="6">Nenhum material cadastrado.</td></tr>`}</tbody></table>
  <h2>Checklist de qualidade</h2><table><thead><tr><th>Etapa</th><th>Verificação</th><th>Estado</th><th>Verificado por</th><th>Data</th></tr></thead><tbody>${qualityRows || `<tr><td colspan="5">Nenhum item cadastrado.</td></tr>`}</tbody></table>
  <h2>Não conformidades</h2><table><thead><tr><th>RNC</th><th>Etapa</th><th>Severidade</th><th>Estado</th><th>Responsável</th><th>Correção</th></tr></thead><tbody>${nonconformityRows || `<tr><td colspan="6">Nenhuma RNC registrada.</td></tr>`}</tbody></table>
  <h2>Juntas de solda</h2><table><thead><tr><th>Identificação</th><th>Etapa</th><th>Soldador</th><th>Qualificação</th><th>WPS/RQPS</th><th>Estado</th></tr></thead><tbody>${weldRows || `<tr><td colspan="6">Nenhuma junta registrada.</td></tr>`}</tbody></table>
  <h2>Atualizações</h2><ul>${updates || "<li>Nenhuma atualização registrada.</li>"}</ul>
  <p class="foot">Relatório gerado localmente pelo MetalTrack em ${escapeHtml(new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium", timeStyle: "short" }).format(new Date()))}. Informações conforme registros disponíveis no aplicativo.</p></body></html>`;
}

function assertAppWindow(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error("Esta operação não está disponível para esta janela.");
  }
}

function registerIpcHandlers() {
  ipcMain.handle("state:load", (event) => {
    assertAppWindow(event);
    return database.loadState();
  });
  ipcMain.handle("state:save", (event, state) => {
    assertAppWindow(event);
    database.saveState(state);
  });
  ipcMain.handle("documents:import", async (event, projectId) => {
    assertAppWindow(event);
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Anexar PDF, foto, desenho ou modelo 3D à obra",
      properties: ["openFile", "multiSelections"],
      filters: [{
        name: "PDF, imagens e CAD 3D compatíveis",
        extensions: [...ALLOWED_EXTENSIONS].map((extension) => extension.slice(1)),
      }],
    });
    if (result.canceled) return [];
    return database.importDocuments(projectId, result.filePaths);
  });
  ipcMain.handle("documents:read", (event, documentId) => {
    assertAppWindow(event);
    const document = database.getDocument(documentId);
    if (!document) throw new Error("O arquivo não está mais anexado a uma obra.");
    return { document, bytes: database.readDocument(documentId) };
  });
  ipcMain.handle("models:set-active", (event, projectId, documentId) => {
    assertAppWindow(event);
    database.setActiveModel(projectId, documentId);
  });
  ipcMain.handle("models:save-stage-map", (event, documentId, componentStageMap) => {
    assertAppWindow(event);
    database.saveComponentStageMap(documentId, componentStageMap);
  });
  ipcMain.handle("documents:delete", (event, documentId) => {
    assertAppWindow(event);
    database.deleteDocument(documentId);
  });
  ipcMain.handle("projects:delete", (event, projectId) => {
    assertAppWindow(event);
    database.deleteProject(projectId);
  });
  ipcMain.handle("projects:delete-demo", (event) => {
    assertAppWindow(event);
    return database.deleteDemoProjects();
  });
  ipcMain.handle("app:info", (event) => {
    assertAppWindow(event);
    return {
      name: app.getName(),
      version: app.getVersion(),
      dataDirectory: app.getPath("userData"),
    };
  });
  ipcMain.handle("backup:create", async (event) => {
    assertAppWindow(event);
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Escolha onde salvar o backup do MetalTrack",
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled) return null;
    return database.createBackup(result.filePaths[0]);
  });
  ipcMain.handle("backup:restore", async (event) => {
    assertAppWindow(event);
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Selecione a pasta do backup do MetalTrack",
      properties: ["openDirectory"],
    });
    if (result.canceled) return null;

    const confirmation = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      buttons: ["Cancelar", "Restaurar backup"],
      defaultId: 0,
      cancelId: 0,
      title: "Substituir dados locais?",
      message: "A restauração substituirá as obras e os anexos atualmente armazenados neste computador.",
      detail: "Antes da troca, o MetalTrack guardará os dados atuais em uma pasta de recuperação local.",
    });
    if (confirmation.response !== 1) return null;
    return database.restoreBackup(result.filePaths[0]);
  });
  ipcMain.handle("reports:export-project", async (event, projectId) => {
    assertAppWindow(event);
    const project = database.loadState()?.projects.find((item) => item.id === projectId);
    if (!project) throw new Error("A obra selecionada não foi encontrada.");
    const safeName = `${project.code}-${project.name}`.replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").slice(0, 100);
    const saveResult = await dialog.showSaveDialog(mainWindow, {
      title: "Exportar relatório da obra",
      defaultPath: `${safeName}-relatorio.pdf`,
      filters: [{ name: "Documento PDF", extensions: ["pdf"] }],
    });
    if (saveResult.canceled || !saveResult.filePath) return null;

    const reportWindow = new BrowserWindow({
      show: false,
      width: 900,
      height: 1200,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    try {
      await reportWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(projectReportHtml(project))}`);
      const pdf = await reportWindow.webContents.printToPDF({ pageSize: "A4", printBackground: true });
      const target = saveResult.filePath.toLowerCase().endsWith(".pdf") ? saveResult.filePath : `${saveResult.filePath}.pdf`;
      fs.writeFileSync(target, pdf);
      return target;
    } finally {
      reportWindow.destroy();
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 980,
    minHeight: 680,
    show: false,
    backgroundColor: "#f5f7f5",
    title: "MetalTrack — fabricação visual",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    const isTrustedLocalPage = isDevelopment
      ? url.startsWith("http://127.0.0.1:5173/")
      : url.startsWith("file://");
    if (!isTrustedLocalPage) event.preventDefault();
  });

  if (isDevelopment) {
    mainWindow.loadURL("http://127.0.0.1:5173");
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
  mainWindow.on("closed", () => { mainWindow = null; });
}

app.whenReady().then(() => {
  app.setName("MetalTrack");
  database = new LocalDatabase(app.getPath("userData"));
  registerIpcHandlers();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("before-quit", () => database?.close());
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
