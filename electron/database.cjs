const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const ALLOWED_EXTENSIONS = new Set([
  ".pdf", ".step", ".stp", ".iges", ".igs", ".brep",
  ".stl", ".obj", ".glb", ".png", ".jpg", ".jpeg", ".webp",
]);
const MODEL_EXTENSIONS = new Set([
  ".step", ".stp", ".iges", ".igs", ".brep", ".stl", ".obj", ".glb",
]);
const MAX_FILE_BYTES = 1024 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 256 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const CURRENT_SCHEMA_VERSION = 2;
const BACKUP_FORMAT_VERSION = 1;
const MIME_TYPES = {
  ".pdf": "application/pdf",
  ".step": "model/step",
  ".stp": "model/step",
  ".iges": "model/iges",
  ".igs": "model/iges",
  ".brep": "model/brep",
  ".stl": "model/stl",
  ".obj": "model/obj",
  ".glb": "model/gltf-binary",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

class LocalDatabase {
  constructor(userDataPath) {
    this.userDataPath = path.resolve(userDataPath);
    this.documentsPath = path.join(this.userDataPath, "documents");
    this.databasePath = path.join(this.userDataPath, "metaltrack.sqlite");
    fs.mkdirSync(this.documentsPath, { recursive: true });

    this.openDatabase();
  }

  openDatabase() {
    this.db = new DatabaseSync(this.databasePath);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS app_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        original_name TEXT NOT NULL,
        extension TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        stored_name TEXT NOT NULL UNIQUE,
        is_model INTEGER NOT NULL DEFAULT 0,
        component_stage_map TEXT NOT NULL DEFAULT '{}',
        attached_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS documents_project_idx ON documents(project_id);
    `);
  }

  beginStorageOperation(name) {
    if (this.storageOperation) {
      throw new Error(`O armazenamento está ocupado com uma operação de ${this.storageOperation}. Tente novamente.`);
    }
    this.storageOperation = name;
  }

  assertWritesAllowed(internal = false) {
    if (this.storageOperation && !internal) {
      throw new Error(`Não é possível alterar dados durante a operação de ${this.storageOperation}. Tente novamente.`);
    }
  }

  readBaseState() {
    const row = this.db.prepare("SELECT payload FROM app_state WHERE id = 1").get();
    if (!row) return null;

    let state;
    try {
      state = JSON.parse(row.payload);
    } catch (error) {
      throw new Error(`O banco local contém dados inválidos: ${error.message}`);
    }
    if (state.schemaVersion === 1 && Array.isArray(state.projects)) {
      state = {
        ...state,
        schemaVersion: CURRENT_SCHEMA_VERSION,
        projects: state.projects.map((project) => ({
          ...project,
          stages: (project.stages || []).map((stage) => ({
            ...stage,
            workSessions: Array.isArray(stage.workSessions) ? stage.workSessions : [],
            timeEntries: Array.isArray(stage.timeEntries) ? stage.timeEntries : [],
          })),
        })),
      };
      this.saveState(state, true);
    } else if (state.schemaVersion !== CURRENT_SCHEMA_VERSION || !Array.isArray(state.projects)) {
      throw new Error("A versão dos dados locais não é compatível com esta versão do MetalTrack.");
    }
    return state;
  }

  loadState() {
    const state = this.readBaseState();
    if (!state) return null;

    const documents = this.db.prepare(`
      SELECT id, project_id, original_name, extension, mime_type, size_bytes,
        is_model, component_stage_map, attached_at
      FROM documents WHERE project_id = ? ORDER BY attached_at DESC
    `);
    for (const project of state.projects) {
      project.documents = documents.all(project.id).map((document) => this.toDocument(document));
    }
    return state;
  }

  saveState(state, internal = false) {
    this.assertWritesAllowed(internal);
    if (!state || state.schemaVersion !== CURRENT_SCHEMA_VERSION || !Array.isArray(state.projects)) {
      throw new Error("Os dados da obra estão em formato inválido.");
    }
    const projectIds = new Set();
    const projects = state.projects.map((project) => {
      if (!project || typeof project.id !== "string" || project.id.length > 100 || projectIds.has(project.id)) {
        throw new Error("Há uma obra com identificador inválido ou duplicado.");
      }
      projectIds.add(project.id);
      const { documents, ...storedProject } = project;
      return storedProject;
    });
    const payload = JSON.stringify({ ...state, projects });

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`
        INSERT INTO app_state (id, payload, updated_at) VALUES (1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at
      `).run(payload, new Date().toISOString());
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw new Error(`Não foi possível salvar os dados locais: ${error.message}`);
    }
  }

  async importDocuments(projectId, selectedPaths) {
    if (!Array.isArray(selectedPaths) || selectedPaths.length === 0) return [];
    this.beginStorageOperation("importação de arquivos");
    const imported = [];
    const copiedPaths = [];
    try {
      const state = this.readBaseState();
      if (!state?.projects.some((project) => project.id === projectId)) {
        throw new Error("A obra selecionada não existe mais.");
      }
      for (const selectedPath of selectedPaths) {
        const source = fs.realpathSync(selectedPath);
        const details = fs.statSync(source);
        const extension = path.extname(source).toLocaleLowerCase("en-US");
        if (!details.isFile()) throw new Error("Selecione somente arquivos.");
        if (!ALLOWED_EXTENSIONS.has(extension)) {
          throw new Error(`Formato não suportado: ${path.basename(source)}.`);
        }
        const maxFileBytes = [".png", ".jpg", ".jpeg", ".webp"].includes(extension) ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
        if (details.size <= 0 || details.size > maxFileBytes) {
          if (maxFileBytes === MAX_IMAGE_BYTES) throw new Error(`${path.basename(source)} está vazio ou excede o limite de 20 MiB para imagens.`);
          throw new Error(`${path.basename(source)} está vazio ou excede o limite de 1 GiB.`);
        }

        const id = randomUUID();
        const storedName = `${id}${extension}`;
        const destination = path.join(this.documentsPath, storedName);
        await fs.promises.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
        copiedPaths.push(destination);
        imported.push({
          id,
          projectId,
          originalName: path.basename(source),
          extension,
          mimeType: MIME_TYPES[extension] || "application/octet-stream",
          sizeBytes: details.size,
          storedName,
          isModel: false,
          componentStageMap: {},
          attachedAt: new Date().toISOString(),
        });
      }

      this.db.exec("BEGIN IMMEDIATE");
      try {
        const insert = this.db.prepare(`
          INSERT INTO documents (
            id, project_id, original_name, extension, mime_type, size_bytes,
            stored_name, is_model, component_stage_map, attached_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, '{}', ?)
        `);
        for (const document of imported) {
          insert.run(
            document.id,
            document.projectId,
            document.originalName,
            document.extension,
            document.mimeType,
            document.sizeBytes,
            document.storedName,
            document.attachedAt,
          );
        }
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
      return this.listDocuments(projectId);
    } catch (error) {
      for (const copiedPath of copiedPaths) {
        if (fs.existsSync(copiedPath)) fs.unlinkSync(copiedPath);
      }
      throw new Error(`Não foi possível importar os arquivos: ${error.message}`);
    } finally {
      this.storageOperation = null;
    }
  }

  listDocuments(projectId) {
    return this.db.prepare(`
      SELECT id, project_id, original_name, extension, mime_type, size_bytes,
        is_model, component_stage_map, attached_at
      FROM documents WHERE project_id = ? ORDER BY attached_at DESC
    `).all(projectId).map((document) => this.toDocument(document));
  }

  readDocument(documentId) {
    const document = this.db.prepare("SELECT stored_name, size_bytes FROM documents WHERE id = ?").get(documentId);
    if (!document) throw new Error("O arquivo não está mais anexado a esta obra.");
    if (document.size_bytes > MAX_PREVIEW_BYTES) {
      throw new Error("Este arquivo excede o limite de 256 MiB para visualização local. O original continua anexado; exporte uma versão CAD/PDF reduzida para abrir no aplicativo.");
    }
    const safeName = path.basename(document.stored_name);
    const filePath = path.join(this.documentsPath, safeName);
    if (!fs.existsSync(filePath)) {
      throw new Error("O arquivo anexado não foi encontrado no armazenamento local.");
    }
    return fs.readFileSync(filePath);
  }

  getDocument(documentId) {
    const document = this.db.prepare(`
      SELECT id, project_id, original_name, extension, mime_type, size_bytes,
        is_model, component_stage_map, attached_at
      FROM documents WHERE id = ?
    `).get(documentId);
    return document ? this.toDocument(document) : null;
  }

  setActiveModel(projectId, documentId) {
    this.assertWritesAllowed();
    const project = this.readBaseState()?.projects.find((item) => item.id === projectId);
    if (!project) throw new Error("A obra selecionada não existe mais.");
    if (documentId !== null) {
      const document = this.db.prepare("SELECT project_id, extension FROM documents WHERE id = ?").get(documentId);
      if (!document || document.project_id !== projectId || !MODEL_EXTENSIONS.has(document.extension)) {
        throw new Error("Selecione um arquivo CAD 3D anexado à mesma obra.");
      }
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("UPDATE documents SET is_model = 0 WHERE project_id = ?").run(projectId);
      if (documentId !== null) {
        this.db.prepare("UPDATE documents SET is_model = 1 WHERE id = ? AND project_id = ?").run(documentId, projectId);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw new Error(`Não foi possível atualizar o modelo ativo: ${error.message}`);
    }
  }

  saveComponentStageMap(documentId, componentStageMap) {
    this.assertWritesAllowed();
    const document = this.db.prepare("SELECT project_id, extension FROM documents WHERE id = ?").get(documentId);
    if (!document || !MODEL_EXTENSIONS.has(document.extension)) {
      throw new Error("O modelo CAD não está mais disponível.");
    }
    if (!componentStageMap || typeof componentStageMap !== "object" || Array.isArray(componentStageMap)) {
      throw new Error("O vínculo dos componentes está em formato inválido.");
    }

    const project = this.readBaseState()?.projects.find((item) => item.id === document.project_id);
    const stageIds = new Set(project?.stages.map((stage) => stage.id) || []);
    const validated = {};
    for (const [component, stageId] of Object.entries(componentStageMap)) {
      if (component.length > 240 || stageId !== null && !stageIds.has(stageId)) {
        throw new Error("Um componente ou etapa selecionada não é válido.");
      }
      validated[component] = stageId;
    }
    this.db.prepare("UPDATE documents SET component_stage_map = ? WHERE id = ?")
      .run(JSON.stringify(validated), documentId);
  }

  deleteDocument(documentId) {
    this.assertWritesAllowed();
    const document = this.db.prepare("SELECT * FROM documents WHERE id = ?").get(documentId);
    if (!document) throw new Error("O arquivo não está mais anexado a esta obra.");
    const originalPath = path.join(this.documentsPath, path.basename(document.stored_name));
    const pendingPath = `${originalPath}.deleting`;
    if (!fs.existsSync(originalPath)) {
      throw new Error("O arquivo não foi encontrado; o vínculo não foi removido.");
    }

    fs.renameSync(originalPath, pendingPath);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM documents WHERE id = ?").run(documentId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      if (fs.existsSync(pendingPath)) fs.renameSync(pendingPath, originalPath);
      throw new Error(`Não foi possível remover o arquivo: ${error.message}`);
    }
    try {
      fs.unlinkSync(pendingPath);
    } catch (error) {
      throw new Error(`O vínculo foi removido, mas não foi possível limpar o arquivo local: ${error.message}`);
    }
  }

  deleteProject(projectId) {
    this.assertWritesAllowed();
    const state = this.readBaseState();
    const project = state?.projects.find((item) => item.id === projectId);
    if (!project) throw new Error("A obra selecionada não existe mais.");

    const nextState = {
      ...state,
      projects: state.projects.filter((item) => item.id !== projectId),
    };
    const payload = JSON.stringify(nextState);
    const documents = this.db.prepare("SELECT stored_name FROM documents WHERE project_id = ?").all(projectId);
    const storedPaths = documents.map((document) => path.join(this.documentsPath, path.basename(document.stored_name)));
    if (storedPaths.some((storedPath) => !fs.existsSync(storedPath))) {
      throw new Error("Um ou mais anexos não foram encontrados; a obra não foi removida.");
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM documents WHERE project_id = ?").run(projectId);
      this.db.prepare("UPDATE app_state SET payload = ?, updated_at = ? WHERE id = 1")
        .run(payload, new Date().toISOString());
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw new Error(`Não foi possível remover a obra: ${error.message}`);
    }

    const cleanupErrors = [];
    for (const storedPath of storedPaths) {
      try {
        fs.unlinkSync(storedPath);
      } catch (error) {
        cleanupErrors.push(`${path.basename(storedPath)}: ${error.message}`);
      }
    }
    return cleanupErrors;
  }

  deleteDemoProjects() {
    this.assertWritesAllowed();
    const state = this.readBaseState();
    if (!state) return { deletedCount: 0, cleanupErrors: [] };
    const demoProjects = state.projects.filter((project) => project.isDemo === true);
    if (!demoProjects.length) return { deletedCount: 0, cleanupErrors: [] };
    const demoIds = demoProjects.map((project) => project.id);
    const placeholders = demoIds.map(() => "?").join(", ");
    const documents = this.db.prepare(`SELECT id, project_id, stored_name FROM documents WHERE project_id IN (${placeholders})`).all(...demoIds);
    const files = documents.map((document) => {
      const originalPath = path.join(this.documentsPath, path.basename(document.stored_name));
      return { originalPath, pendingPath: `${originalPath}.deleting-${randomUUID()}` };
    });
    if (files.some(({ originalPath }) => !fs.existsSync(originalPath))) {
      throw new Error("Um ou mais anexos de demonstração não foram encontrados; nenhum dado foi removido.");
    }

    const nextState = { ...state, projects: state.projects.filter((project) => project.isDemo !== true) };
    const payload = JSON.stringify(nextState);
    let renamedCount = 0;
    try {
      for (const file of files) {
        fs.renameSync(file.originalPath, file.pendingPath);
        renamedCount += 1;
      }
      this.db.exec("BEGIN IMMEDIATE");
      this.db.prepare(`DELETE FROM documents WHERE project_id IN (${placeholders})`).run(...demoIds);
      this.db.prepare("UPDATE app_state SET payload = ?, updated_at = ? WHERE id = 1")
        .run(payload, new Date().toISOString());
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // The transaction may not have started.
      }
      for (const file of files.slice(0, renamedCount).reverse()) {
        if (fs.existsSync(file.pendingPath)) fs.renameSync(file.pendingPath, file.originalPath);
      }
      throw new Error(`Não foi possível remover os dados de demonstração: ${error.message}`);
    }

    const cleanupErrors = [];
    for (const file of files) {
      try {
        fs.unlinkSync(file.pendingPath);
      } catch (error) {
        cleanupErrors.push(`${path.basename(file.originalPath)}: ${error.message}`);
      }
    }
    return { deletedCount: demoProjects.length, cleanupErrors };
  }

  async createBackup(destinationDirectory) {
    const targetDirectory = path.resolve(destinationDirectory);
    const relativeToUserData = path.relative(this.userDataPath, targetDirectory);
    if (relativeToUserData === "" || (!relativeToUserData.startsWith(`..${path.sep}`) && relativeToUserData !== ".." && !path.isAbsolute(relativeToUserData))) {
      throw new Error("Escolha uma pasta de backup fora do diretório de dados do MetalTrack.");
    }

    fs.mkdirSync(targetDirectory, { recursive: true });
    const suffix = new Date().toISOString().replace(/[:.]/g, "-");
    let backupPath;
    do {
      backupPath = path.join(targetDirectory, `MetalTrack-backup-${suffix}-${randomUUID().slice(0, 8)}`);
    } while (fs.existsSync(backupPath));
    const backupDocuments = path.join(backupPath, "documents");

    this.beginStorageOperation("backup");
    try {
      fs.mkdirSync(backupPath);
      fs.mkdirSync(backupDocuments);
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      await fs.promises.copyFile(this.databasePath, path.join(backupPath, "metaltrack.sqlite"));
      const documents = this.db.prepare("SELECT stored_name FROM documents").all();
      for (const document of documents) {
        const storedName = path.basename(document.stored_name);
        const source = path.join(this.documentsPath, storedName);
        if (!fs.existsSync(source)) throw new Error(`O anexo ${storedName} não foi encontrado.`);
        await fs.promises.copyFile(source, path.join(backupDocuments, storedName), fs.constants.COPYFILE_EXCL);
      }

      fs.writeFileSync(path.join(backupPath, "manifest.json"), JSON.stringify({
        format: "MetalTrack backup",
        formatVersion: BACKUP_FORMAT_VERSION,
        createdAt: new Date().toISOString(),
        documentCount: documents.length,
      }, null, 2), { flag: "wx" });
      return backupPath;
    } catch (error) {
      fs.rmSync(backupPath, { recursive: true, force: true });
      throw new Error(`Não foi possível criar o backup: ${error.message}`);
    } finally {
      this.storageOperation = null;
    }
  }

  validateBackup(backupPath) {
    const root = path.resolve(backupPath);
    const manifestPath = path.join(root, "manifest.json");
    const databasePath = path.join(root, "metaltrack.sqlite");
    if (!fs.existsSync(manifestPath) || !fs.existsSync(databasePath)) {
      throw new Error("A pasta selecionada não contém um backup válido do MetalTrack.");
    }

    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    } catch (error) {
      throw new Error(`O manifesto do backup não pôde ser lido: ${error.message}`);
    }
    if (manifest.format !== "MetalTrack backup" || manifest.formatVersion !== BACKUP_FORMAT_VERSION) {
      throw new Error("A versão deste backup não é compatível com esta versão do MetalTrack.");
    }

    let backupDb;
    try {
      backupDb = new DatabaseSync(databasePath);
      const row = backupDb.prepare("SELECT payload FROM app_state WHERE id = 1").get();
      if (!row) throw new Error("O backup não contém dados de obras.");
      const state = JSON.parse(row.payload);
      if (![1, CURRENT_SCHEMA_VERSION].includes(state.schemaVersion) || !Array.isArray(state.projects)) {
        throw new Error("Os dados do backup estão em uma versão incompatível.");
      }
      const projects = new Set(state.projects.map((project) => project.id));
      const documents = backupDb.prepare("SELECT project_id, stored_name, size_bytes FROM documents").all();
      if (manifest.documentCount !== documents.length) throw new Error("A contagem de anexos não corresponde ao conteúdo do backup.");
      if (documents.some((document) => !projects.has(document.project_id))) {
        throw new Error("O backup contém anexos sem uma obra associada.");
      }
      for (const document of documents) {
        const storedName = path.basename(document.stored_name);
        if (storedName !== document.stored_name) throw new Error("O backup contém um caminho de anexo inválido.");
        const filePath = path.join(root, "documents", storedName);
        if (!fs.existsSync(filePath) || fs.statSync(filePath).size !== document.size_bytes) {
          throw new Error(`O anexo ${storedName} está ausente ou incompleto no backup.`);
        }
      }
      return { manifest, documents };
    } catch (error) {
      throw new Error(`O backup não passou na validação: ${error.message}`);
    } finally {
      backupDb?.close();
    }
  }

  async restoreBackup(backupPath) {
    const sourcePath = path.resolve(backupPath);
    const { manifest, documents } = this.validateBackup(sourcePath);
    const operationId = randomUUID();
    const stagingPath = path.join(this.userDataPath, `.restore-staging-${operationId}`);
    const recoveryPath = path.join(this.userDataPath, `pre-restore-${new Date().toISOString().replace(/[:.]/g, "-")}-${operationId.slice(0, 8)}`);
    const stagedDocuments = path.join(stagingPath, "documents");
    const oldDatabasePath = path.join(recoveryPath, "metaltrack.sqlite");
    const oldDocumentsPath = path.join(recoveryPath, "documents");
    const databaseSidecars = ["-wal", "-shm", "-journal"];
    let oldDatabaseMoved = false;
    let oldDocumentsMoved = false;
    let newDatabaseMoved = false;
    let newDocumentsMoved = false;
    let databaseClosed = false;

    this.beginStorageOperation("restauração");
    try {
      fs.mkdirSync(stagedDocuments, { recursive: true });
      await fs.promises.copyFile(path.join(sourcePath, "metaltrack.sqlite"), path.join(stagingPath, "metaltrack.sqlite"));
      for (const document of documents) {
        const storedName = path.basename(document.stored_name);
        await fs.promises.copyFile(
          path.join(sourcePath, "documents", storedName),
          path.join(stagedDocuments, storedName),
          fs.constants.COPYFILE_EXCL,
        );
      }

      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      const recoveryDocumentCount = this.db.prepare("SELECT COUNT(*) AS count FROM documents").get().count;
      this.db.close();
      databaseClosed = true;
      fs.mkdirSync(recoveryPath);
      fs.renameSync(this.databasePath, oldDatabasePath);
      oldDatabaseMoved = true;
      for (const suffix of databaseSidecars) {
        const sidecar = `${this.databasePath}${suffix}`;
        if (fs.existsSync(sidecar)) fs.renameSync(sidecar, `${oldDatabasePath}${suffix}`);
      }
      fs.renameSync(this.documentsPath, oldDocumentsPath);
      oldDocumentsMoved = true;
      fs.writeFileSync(path.join(recoveryPath, "manifest.json"), JSON.stringify({
        format: "MetalTrack backup",
        formatVersion: BACKUP_FORMAT_VERSION,
        createdAt: new Date().toISOString(),
        documentCount: recoveryDocumentCount,
      }, null, 2), { flag: "wx" });
      fs.renameSync(path.join(stagingPath, "metaltrack.sqlite"), this.databasePath);
      newDatabaseMoved = true;
      fs.renameSync(stagedDocuments, this.documentsPath);
      newDocumentsMoved = true;
      this.openDatabase();
      databaseClosed = false;

      const restored = this.loadState();
      if (!restored || !Array.isArray(restored.projects)) throw new Error("O banco restaurado não pôde ser lido.");
      fs.rmSync(stagingPath, { recursive: true, force: true });
      return {
        createdAt: manifest.createdAt,
        recoveryPath,
        projectCount: restored.projects.length,
      };
    } catch (error) {
      if (!databaseClosed) {
        this.db.close();
        databaseClosed = true;
      }
      if (newDocumentsMoved && fs.existsSync(this.documentsPath)) fs.rmSync(this.documentsPath, { recursive: true, force: true });
      if (newDatabaseMoved && fs.existsSync(this.databasePath)) fs.rmSync(this.databasePath, { force: true });
      if (oldDatabaseMoved && fs.existsSync(oldDatabasePath)) {
        fs.renameSync(oldDatabasePath, this.databasePath);
        for (const suffix of databaseSidecars) {
          const oldSidecar = `${oldDatabasePath}${suffix}`;
          if (fs.existsSync(oldSidecar)) fs.renameSync(oldSidecar, `${this.databasePath}${suffix}`);
        }
      }
      if (oldDocumentsMoved && fs.existsSync(oldDocumentsPath)) fs.renameSync(oldDocumentsPath, this.documentsPath);
      fs.rmSync(stagingPath, { recursive: true, force: true });
      if (fs.existsSync(recoveryPath)) fs.rmSync(recoveryPath, { recursive: true, force: true });
      this.openDatabase();
      databaseClosed = false;
      throw new Error(`Não foi possível restaurar o backup: ${error.message}`);
    } finally {
      this.storageOperation = null;
    }
  }

  toDocument(document) {
    let componentStageMap;
    try {
      componentStageMap = JSON.parse(document.component_stage_map);
    } catch (error) {
      throw new Error(`O vínculo de componentes salvo está inválido: ${error.message}`);
    }
    return {
      id: document.id,
      projectId: document.project_id,
      originalName: document.original_name,
      extension: document.extension,
      mimeType: document.mime_type,
      sizeBytes: document.size_bytes,
      isModel: Boolean(document.is_model),
      componentStageMap,
      attachedAt: document.attached_at,
    };
  }

  close() {
    this.db.close();
  }
}

module.exports = { LocalDatabase, ALLOWED_EXTENSIONS, MODEL_EXTENSIONS, MAX_FILE_BYTES };
