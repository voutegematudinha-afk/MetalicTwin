const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("metalTrack", Object.freeze({
  loadState: () => ipcRenderer.invoke("state:load"),
  saveState: (state) => ipcRenderer.invoke("state:save", state),
  importDocuments: (projectId) => ipcRenderer.invoke("documents:import", projectId),
  readDocument: (documentId) => ipcRenderer.invoke("documents:read", documentId),
  setActiveModel: (projectId, documentId) => ipcRenderer.invoke("models:set-active", projectId, documentId),
  saveComponentStageMap: (documentId, componentStageMap) => ipcRenderer.invoke("models:save-stage-map", documentId, componentStageMap),
  deleteDocument: (documentId) => ipcRenderer.invoke("documents:delete", documentId),
  deleteProject: (projectId) => ipcRenderer.invoke("projects:delete", projectId),
  deleteDemoProjects: () => ipcRenderer.invoke("projects:delete-demo"),
  getAppInfo: () => ipcRenderer.invoke("app:info"),
  createBackup: () => ipcRenderer.invoke("backup:create"),
  restoreBackup: () => ipcRenderer.invoke("backup:restore"),
  exportProjectReport: (projectId) => ipcRenderer.invoke("reports:export-project", projectId),
}));
