import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { STLLoader } from "three/addons/loaders/STLLoader.js";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

const STAGE_COLORS = {
  planejada: 0xb7c1c3,
  em_andamento: 0xe9a23b,
  pausada: 0x8e78bf,
  bloqueada: 0xd46652,
  concluida: 0x4b9b7c,
};
const INSPECTED_COLOR = 0x4387c5;

const modelCache = new Map();
let activeView;
let activeLoad = 0;
let pdfDocument;
let pdfPageNumber = 1;
let pdfZoom = 1;
let pdfModulePromise;
const savedCameraViews = new Map();

function bytesFrom(result) {
  return result.bytes instanceof Uint8Array ? result.bytes : new Uint8Array(result.bytes);
}

function objectFromOcct(result) {
  if (!result.success || !Array.isArray(result.meshes)) {
    throw new Error("O importador não conseguiu interpretar este arquivo CAD.");
  }
  const root = new THREE.Group();
  const components = [];
  result.meshes.forEach((source, index) => {
    const positions = source.attributes?.position?.array;
    if ((!Array.isArray(positions) && !ArrayBuffer.isView(positions)) || positions.length < 9) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    const normals = source.attributes?.normal?.array;
    if ((Array.isArray(normals) || ArrayBuffer.isView(normals)) && normals.length === positions.length) {
      geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
    } else {
      geometry.computeVertexNormals();
    }
    if (Array.isArray(source.index?.array) || ArrayBuffer.isView(source.index?.array)) geometry.setIndex(source.index.array);
    const key = `${source.name || "Componente"} #${index + 1}`;
    const color = Array.isArray(source.color) ? new THREE.Color(...source.color) : new THREE.Color(0x899794);
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.62, metalness: 0.18 });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = source.name || key;
    mesh.userData.componentKey = key;
    mesh.userData.componentLabel = source.name || `Componente ${index + 1}`;
    root.add(mesh);
    components.push({ key, label: mesh.userData.componentLabel });
  });
  if (!components.length) throw new Error("O arquivo CAD não contém componentes 3D trianguláveis.");
  root.rotation.x = -Math.PI / 2;
  return { root, components };
}

function loadCadWithOcct(extension, bytes) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./cad-import-worker.js", import.meta.url));
    worker.onmessage = (event) => {
      worker.terminate();
      if (!event.data.success) {
        reject(new Error(event.data.error));
        return;
      }
      try {
        resolve(objectFromOcct(event.data));
      } catch (error) {
        reject(error);
      }
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || "O worker de importação CAD falhou."));
    };
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    worker.postMessage({ extension, buffer }, [buffer]);
  });
}

function loadGltf(bytes) {
  return new Promise((resolve, reject) => {
    new GLTFLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "", (gltf) => {
      const root = gltf.scene;
      const components = [];
      let index = 0;
      root.traverse((object) => {
        if (!object.isMesh) return;
        index += 1;
        const key = `${object.name || "Componente"} #${index}`;
        object.userData.componentKey = key;
        object.userData.componentLabel = object.name || `Componente ${index}`;
        components.push({ key, label: object.userData.componentLabel });
      });
      if (!components.length) reject(new Error("O arquivo GLB não contém componentes 3D."));
      else resolve({ root, components });
    }, reject);
  });
}

async function getModel(document) {
  if (modelCache.has(document.id)) return modelCache.get(document.id);
  const { bytes } = await window.metalTrack.readDocument(document.id);
  const fileBytes = bytesFrom({ bytes });
  let model;
  if ([".step", ".stp", ".iges", ".igs", ".brep"].includes(document.extension)) {
    model = await loadCadWithOcct(document.extension, fileBytes);
  } else if (document.extension === ".stl") {
    const arrayBuffer = fileBytes.buffer.slice(fileBytes.byteOffset, fileBytes.byteOffset + fileBytes.byteLength);
    const geometry = new STLLoader().parse(arrayBuffer);
    const root = new THREE.Group();
    root.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x899794, roughness: 0.62, metalness: 0.18 })));
    root.children[0].userData.componentKey = "Malha #1";
    root.children[0].userData.componentLabel = "Malha";
    model = { root, components: [{ key: "Malha #1", label: "Malha" }] };
  } else if (document.extension === ".obj") {
    const root = new OBJLoader().parse(new TextDecoder().decode(fileBytes));
    let index = 0;
    const components = [];
    root.traverse((object) => {
      if (!object.isMesh) return;
      index += 1;
      object.material = new THREE.MeshStandardMaterial({ color: 0x899794, roughness: 0.62, metalness: 0.18 });
      object.userData.componentKey = `${object.name || "Componente"} #${index}`;
      object.userData.componentLabel = object.name || `Componente ${index}`;
      components.push({ key: object.userData.componentKey, label: object.userData.componentLabel });
    });
    if (!components.length) throw new Error("O arquivo OBJ não contém componentes 3D.");
    model = { root, components };
  } else if (document.extension === ".glb") {
    model = await loadGltf(fileBytes);
  } else {
    throw new Error(`O formato ${document.extension} não pode ser visualizado como modelo 3D.`);
  }
  modelCache.set(document.id, model);
  return model;
}

function applyStageColors(root, project, componentStageMap) {
  const stages = new Map(project.stages.map((stage) => [stage.id, stage]));
  root.traverse((object) => {
    if (!object.isMesh) return;
    const stageId = componentStageMap[object.userData.componentKey];
    const stage = stageId ? stages.get(stageId) : null;
    const color = stage?.status === "concluida" && stage.name.toLocaleLowerCase("pt-BR").includes("inspe")
      ? INSPECTED_COLOR
      : STAGE_COLORS[stage?.status] || STAGE_COLORS.planejada;
    if (object.material?.color) {
      object.material.color.set(color);
    } else {
      object.material = new THREE.MeshStandardMaterial({ color, roughness: 0.62, metalness: 0.18 });
    }
  });
}

function updateComponentMapping(project, activeDocument, components) {
  const mappingHost = document.querySelector(".component-mapping");
  if (!mappingHost) return;
  const escape = (value) => String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
  const rows = components.map(({ key, label }) => {
    const selected = activeDocument.componentStageMap?.[key] || "";
    return `<div class="mapping-row" data-component-label="${escape(label.toLocaleLowerCase("pt-BR"))}"><input type="checkbox" class="component-select" aria-label="Selecionar ${escape(label)}"><span>${escape(label)}</span><select data-action="map-component" data-component="${escape(key)}" data-document="${escape(activeDocument.id)}"><option value="">Não vinculada · planejada</option>${project.stages.map((stage) => `<option value="${escape(stage.id)}" ${selected === stage.id ? "selected" : ""}>${escape(stage.name)}</option>`).join("")}</select></div>`;
  }).join("");
  const stageOptions = `<option value="">Escolher etapa para seleção</option>${project.stages.map((stage) => `<option value="${escape(stage.id)}">${escape(stage.name)}</option>`).join("")}`;
  mappingHost.innerHTML = `<div class="mapping-toolbar"><label class="search-field"><span aria-hidden="true">⌕</span><span class="sr-only">Buscar componente CAD</span><input id="component-search" type="search" placeholder="Buscar componente" autocomplete="off"></label><label class="component-select-all"><input id="select-visible-components" type="checkbox">Selecionar visíveis</label><select id="bulk-component-stage" aria-label="Etapa para seleção">${stageOptions}</select><button class="button button-small button-quiet" data-action="bulk-map-components" data-document="${escape(activeDocument.id)}">Aplicar</button></div><div class="mapping-list">${rows}</div>`;
}

function attachActiveView(project, host, activeDocument) {
  const { renderer, controls, camera, modelRoot, components } = activeView;
  applyStageColors(modelRoot, project, activeDocument.componentStageMap || {});
  activeView.componentStageMap = activeDocument.componentStageMap || {};
  activeView.observer?.disconnect();
  host.innerHTML = `<div class="cad-renderer" aria-label="Modelo CAD interativo"></div>`;
  const canvasHost = host.querySelector(".cad-renderer");
  canvasHost.append(renderer.domElement);
  const resize = () => {
    const width = canvasHost.clientWidth;
    const height = canvasHost.clientHeight;
    if (!width || !height) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
  };
  activeView.observer = new ResizeObserver(resize);
  activeView.observer.observe(canvasHost);
  resize();
  controls.update();
  updateComponentMapping(project, activeDocument, components);
}

function disposeCurrentView() {
  if (!activeView) return;
  cancelAnimationFrame(activeView.frame);
  savedCameraViews.set(activeView.documentId, {
    position: activeView.camera.position.toArray(),
    target: activeView.controls.target.toArray(),
  });
  activeView.observer.disconnect();
  activeView.controls.dispose();
  activeView.scene.traverse((object) => {
    object.geometry?.dispose();
    if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
    else object.material?.dispose();
  });
  activeView.renderer.dispose();
  activeView = null;
}

export function disposeActiveModel() {
  activeLoad += 1;
  disposeCurrentView();
}

export function activeModelDocumentId() {
  return activeView?.documentId || null;
}

export function forgetModel(documentId) {
  const model = modelCache.get(documentId);
  if (!model) return;
  model.root.traverse((object) => {
    object.geometry?.dispose();
    if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
    else object.material?.dispose();
  });
  modelCache.delete(documentId);
  savedCameraViews.delete(documentId);
}

function showLoadError(host, error) {
  host.innerHTML = `<div class="model-load-error" role="alert"><strong>Não foi possível abrir o modelo 3D</strong><p>${String(error.message).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]))}</p><small>O arquivo original continua anexado à obra.</small></div>`;
}

export async function renderActiveModel(project, host) {
  const activeDocument = project.documents?.find((item) => item.isModel);
  if (!activeDocument || !window.metalTrack) return;
  if (activeView?.documentId === activeDocument.id) {
    attachActiveView(project, host, activeDocument);
    return;
  }
  const loadId = ++activeLoad;
  disposeCurrentView();
  host.innerHTML = `<div class="model-loading" role="status">Carregando e preparando o modelo 3D…</div>`;
  try {
    const model = await getModel(activeDocument);
    if (loadId !== activeLoad || !host.isConnected) return;
    const root = model.root.clone(true);
    root.traverse((object) => {
      if (object.isMesh) object.geometry = object.geometry.clone();
    });
    applyStageColors(root, project, activeDocument.componentStageMap || {});
    root.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(root);
    if (bounds.isEmpty()) throw new Error("Não foi possível calcular os limites do modelo.");
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const largestDimension = Math.max(size.x, size.y, size.z);
    if (!Number.isFinite(largestDimension) || largestDimension <= 0) throw new Error("O modelo não possui dimensões válidas.");
    root.position.sub(center);
    root.scale.setScalar(8 / largestDimension);

    host.innerHTML = `<div class="cad-renderer" aria-label="Modelo CAD interativo"></div>`;
    const canvasHost = host.querySelector(".cad-renderer");
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#eef2ef");
    scene.add(new THREE.HemisphereLight(0xffffff, 0x65746e, 2.2));
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
    keyLight.position.set(6, 9, 8);
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xffffff, 1.1);
    fillLight.position.set(-7, 3, -6);
    scene.add(fillLight);
    scene.add(new THREE.GridHelper(12, 24, 0xc3cfca, 0xd9e1dd));
    scene.add(root);
    const camera = new THREE.PerspectiveCamera(42, 1, 0.01, 2000);
    const savedView = savedCameraViews.get(activeDocument.id);
    if (savedView) {
      camera.position.fromArray(savedView.position);
    } else {
      camera.position.set(12, 10, 15);
    }
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(canvasHost.clientWidth, canvasHost.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    canvasHost.append(renderer.domElement);
    renderer.domElement.tabIndex = 0;
    renderer.domElement.setAttribute("aria-label", `Modelo CAD ${activeDocument.originalName}. Arraste para orbitar, role para aproximar e use o botão direito para deslocar.`);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.fromArray(savedView?.target || [0, 0, 0]);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 1;
    controls.maxDistance = 120;
    const observer = new ResizeObserver(() => {
      const width = canvasHost.clientWidth;
      const height = canvasHost.clientHeight;
      if (!width || !height) return;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
    });
    observer.observe(canvasHost);
    const animate = () => {
      if (activeView?.renderer !== renderer) return;
      controls.update();
      renderer.render(scene, camera);
      activeView.frame = requestAnimationFrame(animate);
    };
    activeView = {
      renderer,
      scene,
      controls,
      observer,
      camera,
      documentId: activeDocument.id,
      modelRoot: root,
      components: model.components,
      componentStageMap: activeDocument.componentStageMap || {},
      frame: 0,
    };
    animate();
    let pointerDown;
    renderer.domElement.addEventListener("pointerdown", (event) => {
      pointerDown = [event.clientX, event.clientY];
    });
    renderer.domElement.addEventListener("click", (event) => {
      if (pointerDown && Math.hypot(event.clientX - pointerDown[0], event.clientY - pointerDown[1]) > 5) return;
      const bounds = renderer.domElement.getBoundingClientRect();
      const pointer = new THREE.Vector2(
        ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
        -((event.clientY - bounds.top) / bounds.height) * 2 + 1,
      );
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(pointer, camera);
      const selected = raycaster.intersectObject(root, true).find(({ object }) => object.isMesh)?.object;
      if (!selected) return;
      window.dispatchEvent(new CustomEvent("metaltrack-component-selected", {
        detail: {
          key: selected.userData.componentKey,
          label: selected.userData.componentLabel,
          stageId: activeView.componentStageMap?.[selected.userData.componentKey] || null,
        },
      }));
    });
    updateComponentMapping(project, activeDocument, model.components);
  } catch (error) {
    if (loadId === activeLoad && host.isConnected) showLoadError(host, error);
  }
}

export async function openPdf(documentId) {
  if (!window.metalTrack) throw new Error("A visualização de PDF está disponível no aplicativo desktop.");
  if (!pdfModulePromise) {
    pdfModulePromise = import("pdfjs-dist").then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
      return pdfjs;
    });
  }
  const pdfjs = await pdfModulePromise;
  const result = await window.metalTrack.readDocument(documentId);
  if (result.document.extension !== ".pdf") throw new Error("O arquivo selecionado não é um PDF.");
  const loadingTask = pdfjs.getDocument({ data: bytesFrom(result) });
  pdfDocument = await loadingTask.promise;
  pdfPageNumber = 1;
  pdfZoom = 1;
  document.querySelector("#pdf-title").textContent = result.document.originalName;
  const dialog = document.querySelector("#pdf-dialog");
  if (!dialog.open) dialog.showModal();
  await renderPdfPage();
}

export async function openImage(documentId) {
  if (!window.metalTrack) throw new Error("A visualização de imagens está disponível no aplicativo desktop.");
  const result = await window.metalTrack.readDocument(documentId);
  const mimeType = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
  }[result.document.extension];
  if (!mimeType || result.document.mimeType !== mimeType) throw new Error("O arquivo selecionado não é uma imagem compatível.");
  const bytes = bytesFrom(result);
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  const source = `data:${mimeType};base64,${btoa(binary)}`;
  const image = document.querySelector("#image-preview");
  image.src = source;
  image.alt = result.document.originalName;
  document.querySelector("#image-title").textContent = result.document.originalName;
  document.querySelector("#image-dialog").showModal();
}

async function renderPdfPage() {
  if (!pdfDocument) return;
  const page = await pdfDocument.getPage(pdfPageNumber);
  const canvas = document.querySelector("#pdf-canvas");
  const container = document.querySelector(".pdf-page");
  const baseViewport = page.getViewport({ scale: 1 });
  const fitScale = Math.min(1.8, Math.max(0.35, (container.clientWidth - 32) / baseViewport.width));
  const scale = Math.min(8, Math.max(0.35, fitScale * pdfZoom));
  const viewport = page.getViewport({ scale });
  const context = canvas.getContext("2d");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvasContext: context, viewport }).promise;
  document.querySelector("#pdf-page-label").textContent = `Página ${pdfPageNumber} de ${pdfDocument.numPages}`;
  document.querySelector("#pdf-zoom-label").textContent = `${Math.round(pdfZoom * 100)}%`;
  document.querySelector('[data-action="pdf-prev"]').disabled = pdfPageNumber <= 1;
  document.querySelector('[data-action="pdf-next"]').disabled = pdfPageNumber >= pdfDocument.numPages;
}

export async function changePdfZoom(direction) {
  if (!pdfDocument) return;
  pdfZoom = direction === 0 ? 1 : Math.min(5, Math.max(0.5, pdfZoom * (direction > 0 ? 1.2 : 1 / 1.2)));
  await renderPdfPage();
}

export async function changePdfPage(delta) {
  if (!pdfDocument) return;
  pdfPageNumber = Math.max(1, Math.min(pdfDocument.numPages, pdfPageNumber + delta));
  await renderPdfPage();
}

export function closePdf() {
  pdfDocument?.destroy();
  pdfDocument = null;
}

export function zoomActiveModel(direction) {
  if (!activeView) return false;
  const offset = activeView.camera.position.clone().sub(activeView.controls.target);
  offset.multiplyScalar(direction > 0 ? 0.9 : 1.1);
  activeView.camera.position.copy(activeView.controls.target).add(offset);
  activeView.controls.update();
  return true;
}

export function resetActiveModel() {
  if (!activeView) return false;
  activeView.controls.reset();
  return true;
}
