let importerPromise;

function getImporter() {
  if (!importerPromise) {
    importerPromise = new Promise((resolve, reject) => {
      try {
        importScripts(new URL("../occt-import-js.js", self.location.href).href);
        if (typeof self.occtimportjs !== "function") {
          reject(new Error("O importador OpenCascade não foi disponibilizado no worker."));
          return;
        }
        resolve(self.occtimportjs());
      } catch (error) {
        reject(error);
      }
    });
  }
  return importerPromise;
}

function typedMeshes(meshes) {
  const transfer = [];
  for (const mesh of meshes) {
    for (const attributeName of ["position", "normal"]) {
      const attribute = mesh.attributes?.[attributeName];
      if (!attribute?.array) continue;
      attribute.array = attribute.array instanceof Float32Array ? attribute.array : Float32Array.from(attribute.array);
      transfer.push(attribute.array.buffer);
    }
    if (mesh.index?.array) {
      mesh.index.array = mesh.index.array instanceof Uint32Array ? mesh.index.array : Uint32Array.from(mesh.index.array);
      transfer.push(mesh.index.array.buffer);
    }
  }
  return transfer;
}

self.onmessage = async (event) => {
  const { extension, buffer } = event.data;
  try {
    const occt = await getImporter();
    const bytes = new Uint8Array(buffer);
    const params = {
      linearUnit: "millimeter",
      linearDeflectionType: "bounding_box_ratio",
      linearDeflection: 0.001,
      angularDeflection: 0.5,
    };
    const result = [".step", ".stp"].includes(extension)
      ? occt.ReadStepFile(bytes, params)
      : [".iges", ".igs"].includes(extension)
        ? occt.ReadIgesFile(bytes, params)
        : occt.ReadBrepFile(bytes, params);
    if (!result.success || !Array.isArray(result.meshes)) {
      throw new Error("O importador não conseguiu interpretar este arquivo CAD.");
    }
    const transfer = typedMeshes(result.meshes);
    self.postMessage({ success: true, meshes: result.meshes }, transfer);
  } catch (error) {
    self.postMessage({ success: false, error: error.message || "Falha ao importar o modelo CAD." });
  }
};
