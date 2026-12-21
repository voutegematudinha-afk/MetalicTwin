const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { LocalDatabase } = require("../electron/database.cjs");

function makeProject(id = "project-1") {
  return {
    id,
    code: "OS-001",
    name: "Estrutura de teste",
    dueDate: "2027-01-30",
    stages: [{ id: "cut", name: "Corte", status: "planejada" }],
    materials: [],
    updates: [],
  };
}

function withDatabase(run) {
  return async (context) => {
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), "metaltrack-test-"));
    const database = new LocalDatabase(userDataPath);
    context.after(() => {
      database.close();
      fs.rmSync(userDataPath, { recursive: true, force: true });
    });
    await run({ database, userDataPath });
  };
}

test("saves project state and hydrates linked document metadata", withDatabase(async ({ database, userDataPath }) => {
  database.saveState({ schemaVersion: 2, isDemo: true, projects: [makeProject()] });
  const source = path.join(userDataPath, "drawing.pdf");
  fs.writeFileSync(source, "%PDF-1.7 demo bytes");

  const documents = await database.importDocuments("project-1", [source]);
  const state = database.loadState();

  assert.equal(state.projects[0].documents.length, 1);
  assert.equal(state.projects[0].documents[0].id, documents[0].id);
  assert.equal(state.projects[0].documents[0].originalName, "drawing.pdf");
  assert.deepEqual(database.readDocument(documents[0].id), Buffer.from("%PDF-1.7 demo bytes"));
}));

test("enforces model ownership and persists component-to-stage mappings", withDatabase(async ({ database, userDataPath }) => {
  database.saveState({ schemaVersion: 2, projects: [makeProject()] });
  const modelPath = path.join(userDataPath, "frame.stl");
  fs.writeFileSync(modelPath, "solid model");
  const [model] = await database.importDocuments("project-1", [modelPath]);

  assert.throws(() => database.setActiveModel("project-1", "missing-id"), /CAD 3D/);
  assert.throws(() => database.saveComponentStageMap(model.id, { Frame: "missing-stage" }), /etapa selecionada/);
  database.setActiveModel("project-1", model.id);
  database.saveComponentStageMap(model.id, { "Frame #1": "cut", "Other #2": null });

  const [savedModel] = database.loadState().projects[0].documents;
  assert.equal(savedModel.isModel, true);
  assert.deepEqual(savedModel.componentStageMap, { "Frame #1": "cut", "Other #2": null });
}));

test("rolls back copied files when an import selection contains an unsupported file", withDatabase(async ({ database, userDataPath }) => {
  database.saveState({ schemaVersion: 2, projects: [makeProject()] });
  const validPdf = path.join(userDataPath, "drawing.pdf");
  const unsupported = path.join(userDataPath, "notes.txt");
  fs.writeFileSync(validPdf, "%PDF-1.7");
  fs.writeFileSync(unsupported, "not supported");

  await assert.rejects(database.importDocuments("project-1", [validPdf, unsupported]), /Formato não suportado/);
  assert.deepEqual(database.listDocuments("project-1"), []);
  assert.deepEqual(fs.readdirSync(path.join(userDataPath, "documents")), []);
}));

test("refuses duplicate project identifiers without overwriting existing state", withDatabase(async ({ database }) => {
  database.saveState({ schemaVersion: 2, projects: [makeProject()] });

  assert.throws(() => database.saveState({ schemaVersion: 2, projects: [makeProject(), makeProject()] }), /inválido ou duplicado/);
  assert.equal(database.loadState().projects.length, 1);
}));

test("migrates schema version 1 data before returning it", withDatabase(async ({ database }) => {
  const legacyProject = makeProject();
  legacyProject.stages[0].startedAt = "2026-03-10T08:00:00.000Z";
  database.db.prepare("INSERT INTO app_state (id, payload, updated_at) VALUES (1, ?, ?)").run(
    JSON.stringify({ schemaVersion: 1, projects: [legacyProject] }),
    new Date().toISOString(),
  );

  const migrated = database.loadState();
  const storedPayload = JSON.parse(database.db.prepare("SELECT payload FROM app_state WHERE id = 1").get().payload);

  assert.equal(migrated.schemaVersion, 2);
  assert.deepEqual(migrated.projects[0].stages[0].workSessions, []);
  assert.deepEqual(migrated.projects[0].stages[0].timeEntries, []);
  assert.equal(storedPayload.schemaVersion, 2);
}));

test("removes the linked file and its database entry together", withDatabase(async ({ database, userDataPath }) => {
  database.saveState({ schemaVersion: 2, projects: [makeProject()] });
  const source = path.join(userDataPath, "drawing.pdf");
  fs.writeFileSync(source, "%PDF-1.7");
  const [document] = await database.importDocuments("project-1", [source]);

  database.deleteDocument(document.id);

  assert.deepEqual(database.listDocuments("project-1"), []);
  assert.throws(() => database.readDocument(document.id), /não está mais anexado/);
}));

test("refuses to load a document into the renderer when it exceeds the preview memory limit", withDatabase(async ({ database, userDataPath }) => {
  database.saveState({ schemaVersion: 2, projects: [makeProject()] });
  const source = path.join(userDataPath, "large.stl");
  fs.writeFileSync(source, "solid model");
  const [document] = await database.importDocuments("project-1", [source]);
  database.db.prepare("UPDATE documents SET size_bytes = ? WHERE id = ?").run(257 * 1024 * 1024, document.id);

  assert.throws(() => database.readDocument(document.id), /limite de 256 MiB/);
  assert.deepEqual(database.listDocuments("project-1").map((item) => item.id), [document.id]);
}));

test("removes demo projects and attachments without changing real projects", withDatabase(async ({ database, userDataPath }) => {
  const demo = { ...makeProject(), isDemo: true };
  const real = { ...makeProject(), id: "real-project", isDemo: false };
  database.saveState({ schemaVersion: 2, projects: [demo, real] });
  const source = path.join(userDataPath, "demo.stl");
  fs.writeFileSync(source, "solid demo");
  const [document] = await database.importDocuments(demo.id, [source]);

  const result = database.deleteDemoProjects();

  assert.equal(result.deletedCount, 1);
  assert.deepEqual(result.cleanupErrors, []);
  assert.deepEqual(database.loadState().projects.map((project) => project.id), [real.id]);
  assert.deepEqual(database.listDocuments(demo.id), []);
  assert.equal(fs.existsSync(path.join(database.documentsPath, `${document.id}${document.extension}`)), false);
}));

test("deletes a project and all its attachments atomically", withDatabase(async ({ database, userDataPath }) => {
  database.saveState({ schemaVersion: 2, projects: [makeProject(), makeProject("project-2")] });
  const drawingPath = path.join(userDataPath, "drawing.pdf");
  const modelPath = path.join(userDataPath, "frame.stl");
  fs.writeFileSync(drawingPath, "%PDF-1.7");
  fs.writeFileSync(modelPath, "solid model");
  const documents = await database.importDocuments("project-1", [drawingPath, modelPath]);
  const storedPaths = documents.map((document) => path.join(database.documentsPath, `${document.id}${document.extension}`));

  database.deleteProject("project-1");

  assert.deepEqual(database.loadState().projects.map((project) => project.id), ["project-2"]);
  assert.deepEqual(database.listDocuments("project-1"), []);
  assert.ok(storedPaths.every((storedPath) => !fs.existsSync(storedPath)));
  assert.deepEqual(fs.readdirSync(database.documentsPath), []);
}));

test("keeps the project and remaining attachments when a linked file is missing", withDatabase(async ({ database, userDataPath }) => {
  database.saveState({ schemaVersion: 2, projects: [makeProject()] });
  const firstPath = path.join(userDataPath, "first.pdf");
  const missingPath = path.join(userDataPath, "missing.stl");
  fs.writeFileSync(firstPath, "%PDF-1.7");
  fs.writeFileSync(missingPath, "solid model");
  const documents = await database.importDocuments("project-1", [firstPath, missingPath]);
  const firstStoredPath = path.join(database.documentsPath, `${documents.find((document) => document.extension === ".pdf").id}.pdf`);
  const missingStoredPath = path.join(database.documentsPath, `${documents.find((document) => document.extension === ".stl").id}.stl`);
  fs.unlinkSync(missingStoredPath);

  assert.throws(() => database.deleteProject("project-1"), /a obra não foi removida/);

  assert.equal(database.loadState().projects[0].id, "project-1");
  assert.equal(database.listDocuments("project-1").length, 2);
  assert.ok(fs.existsSync(firstStoredPath));
  assert.deepEqual(fs.readdirSync(database.documentsPath), [path.basename(firstStoredPath)]);
}));

test("creates a backup containing the database and linked document files", withDatabase(async ({ database, userDataPath }) => {
  const backupDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "metaltrack-backup-test-"));
  const source = path.join(userDataPath, "drawing.pdf");
  fs.writeFileSync(source, "%PDF-1.7 backup test");
  database.saveState({ schemaVersion: 2, projects: [makeProject()] });
  const [document] = await database.importDocuments("project-1", [source]);

  const backupPath = await database.createBackup(backupDirectory);
  const backupBytes = fs.readFileSync(path.join(backupPath, "documents", `${document.id}.pdf`));

  assert.deepEqual(backupBytes, Buffer.from("%PDF-1.7 backup test"));
  assert.equal(database.validateBackup(backupPath).documents.length, 1);
  await assert.rejects(database.createBackup(userDataPath), /fora do diretório de dados/);
  fs.rmSync(backupDirectory, { recursive: true, force: true });
}));

test("serializes writes while a backup snapshot is being copied", withDatabase(async ({ database, userDataPath }) => {
  const backupDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "metaltrack-backup-lock-test-"));
  database.saveState({ schemaVersion: 2, projects: [makeProject()] });
  const backupPromise = database.createBackup(backupDirectory);

  assert.throws(() => database.saveState({ schemaVersion: 2, projects: [] }), /durante a operação de backup/);
  await backupPromise;
  assert.doesNotThrow(() => database.saveState({ schemaVersion: 2, projects: [] }));
  fs.rmSync(backupDirectory, { recursive: true, force: true });
}));

test("restores a validated backup and retains a recoverable copy of current data", withDatabase(async ({ database, userDataPath }) => {
  const backupDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "metaltrack-restore-test-"));
  const source = path.join(userDataPath, "drawing.pdf");
  fs.writeFileSync(source, "%PDF-1.7 original");
  database.saveState({ schemaVersion: 2, projects: [makeProject()] });
  const [document] = await database.importDocuments("project-1", [source]);
  const backupPath = await database.createBackup(backupDirectory);

  database.saveState({ schemaVersion: 2, projects: [{ ...makeProject(), name: "Alterada depois do backup" }] });
  const restorePromise = database.restoreBackup(backupPath);
  assert.throws(() => database.saveState({ schemaVersion: 2, projects: [] }), /durante a operação de restauração/);
  const restored = await restorePromise;

  assert.equal(database.loadState().projects[0].name, "Estrutura de teste");
  assert.deepEqual(database.readDocument(document.id), Buffer.from("%PDF-1.7 original"));
  assert.equal(database.validateBackup(restored.recoveryPath).documents.length, 1);
  assert.equal(restored.projectCount, 1);
  fs.rmSync(backupDirectory, { recursive: true, force: true });
}));
