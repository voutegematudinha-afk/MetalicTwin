const STAGE_STATUS = {
  planejada: { color: "#b7c1c3", label: "Planejada" },
  em_andamento: { color: "#e9a23b", label: "Em fabricação" },
  pausada: { color: "#8e78bf", label: "Pausada" },
  bloqueada: { color: "#d46652", label: "Bloqueada" },
  concluida: { color: "#4b9b7c", label: "Concluída" },
};

const escapeAttribute = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
}[character]));

function projectPoint([x, y, z], yaw, scale) {
  const rotatedX = x * Math.cos(yaw) - y * Math.sin(yaw);
  const rotatedY = x * Math.sin(yaw) + y * Math.cos(yaw);
  return [
    250 + rotatedX * 5.2 * scale,
    224 + (rotatedY * 2.25 - z * 4.1) * scale,
    rotatedY + z * 0.05,
  ];
}

function componentFaces({ id, stageId, points, faces, status, selected }, yaw, scale) {
  const appearance = STAGE_STATUS[status] || STAGE_STATUS.planejada;
  return faces
    .map((indices) => {
      const vertices = indices.map((index) => projectPoint(points[index], yaw, scale));
      const depth = vertices.reduce((sum, point) => sum + point[2], 0) / vertices.length;
      const coordinates = vertices.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
      const opacity = status === "planejada" ? 0.48 : 0.9;
      const dash = status === "planejada" ? ' stroke-dasharray="4 3"' : "";
      return {
        depth,
        markup: `<polygon class="model-part" data-stage="${escapeAttribute(stageId)}" data-component="${escapeAttribute(id)}" points="${coordinates}" fill="${appearance.color}" fill-opacity="${opacity}" stroke="${selected ? "#f8c56d" : "#31434a"}" stroke-width="${selected ? 2.8 : 1.15}"${dash} tabindex="0" role="button" aria-label="${escapeAttribute(appearance.label)}: ${escapeAttribute(id)}"><title>${escapeAttribute(appearance.label)} · selecionar etapa</title></polygon>`,
      };
    })
    .sort((a, b) => a.depth - b.depth)
    .map((face) => face.markup)
    .join("");
}

function cylinder(radius, bottom, top, segments = 28, phase = 0) {
  const points = [];
  const faces = [];
  for (let index = 0; index < segments; index += 1) {
    const angle = (index / segments) * Math.PI * 2 + phase;
    points.push([Math.cos(angle) * radius, Math.sin(angle) * radius, bottom]);
    points.push([Math.cos(angle) * radius, Math.sin(angle) * radius, top]);
    const next = ((index + 1) % segments) * 2;
    faces.push([index * 2, next, next + 1, index * 2 + 1]);
  }
  return { points, faces };
}

function ring(radius, z, segments = 28, width = 0.055) {
  const points = [];
  const faces = [];
  for (let index = 0; index < segments; index += 1) {
    const angle = (index / segments) * Math.PI * 2;
    const nextAngle = ((index + 1) / segments) * Math.PI * 2;
    const start = points.length;
    points.push(
      [Math.cos(angle) * radius, Math.sin(angle) * radius, z],
      [Math.cos(angle) * (radius + width), Math.sin(angle) * (radius + width), z],
      [Math.cos(nextAngle) * (radius + width), Math.sin(nextAngle) * (radius + width), z],
      [Math.cos(nextAngle) * radius, Math.sin(nextAngle) * radius, z],
    );
    faces.push([start, start + 1, start + 2, start + 3]);
  }
  return { points, faces };
}

function sphereCap(radius, base, levels = 5, segments = 28) {
  const points = [];
  const faces = [];
  for (let level = 0; level <= levels; level += 1) {
    const phi = (level / levels) * Math.PI * 0.5;
    const ringRadius = radius * Math.cos(phi);
    const z = base + radius * Math.sin(phi) * 0.55;
    for (let segment = 0; segment < segments; segment += 1) {
      const angle = (segment / segments) * Math.PI * 2;
      points.push([Math.cos(angle) * ringRadius, Math.sin(angle) * ringRadius, z]);
    }
  }
  for (let level = 0; level < levels; level += 1) {
    for (let segment = 0; segment < segments; segment += 1) {
      const next = (segment + 1) % segments;
      const currentStart = level * segments;
      const nextStart = (level + 1) * segments;
      faces.push([
        currentStart + segment,
        currentStart + next,
        nextStart + next,
        nextStart + segment,
      ]);
    }
  }
  return { points, faces };
}

function boxAt(x, y, z, width, depth, height) {
  const left = x - width / 2;
  const right = x + width / 2;
  const front = y - depth / 2;
  const back = y + depth / 2;
  return {
    points: [
      [left, front, z], [right, front, z], [right, back, z], [left, back, z],
      [left, front, z + height], [right, front, z + height], [right, back, z + height], [left, back, z + height],
    ],
    faces: [
      [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
      [4, 5, 6, 7], [0, 3, 2, 1],
    ],
  };
}

function stageStatus(project, stageId) {
  return project.stages.find((stage) => stage.id === stageId)?.status || "planejada";
}

function tankModel(project, selectedStage) {
  const shell = cylinder(11, 5.2, 29);
  const base = ring(11, 5.2, 28, 1.2);
  const roof = sphereCap(11, 29);
  const seam = ring(11, 17.1, 28, 0.11);
  const nozzles = [
    boxAt(12.1, 0, 20, 6, 2.2, 2.2),
    boxAt(-2, -10.8, 24, 2.2, 2.2, 5),
  ];
  const supports = [
    boxAt(-8, -8, 0, 1.7, 1.7, 5.5),
    boxAt(8, -8, 0, 1.7, 1.7, 5.5),
    boxAt(-8, 8, 0, 1.7, 1.7, 5.5),
    boxAt(8, 8, 0, 1.7, 1.7, 5.5),
  ];
  const meshes = [
    { id: "Base", stageId: "base", ...base },
    { id: "Casco", stageId: "casco", ...shell },
    { id: "Solda circunferencial", stageId: "soldagem", ...seam },
    { id: "Teto", stageId: "teto", ...roof },
    ...supports.map((mesh, index) => ({ id: `Suporte ${index + 1}`, stageId: "base", ...mesh })),
    ...nozzles.map((mesh, index) => ({ id: `Bocal ${index + 1}`, stageId: "bocais", ...mesh })),
  ].map((mesh) => ({
    ...mesh,
    status: stageStatus(project, mesh.stageId),
    selected: selectedStage === mesh.stageId,
  }));
  return { meshes, inspectionStage: "inspecao", label: "tanque demonstrativo" };
}

function walkwayModel(project, selectedStage) {
  const meshes = [
    { id: "Plataforma", stageId: "estrutura", ...boxAt(0, 0, 13, 27, 8, 1) },
    { id: "Longarina frontal", stageId: "estrutura", ...boxAt(0, -4.5, 12, 27, 0.8, 1.5) },
    { id: "Longarina traseira", stageId: "estrutura", ...boxAt(0, 4.5, 12, 27, 0.8, 1.5) },
    { id: "Guarda-corpo frontal", stageId: "estrutura", ...boxAt(0, -4.4, 17, 27, 0.55, 0.65) },
    { id: "Guarda-corpo traseiro", stageId: "estrutura", ...boxAt(0, 4.4, 17, 27, 0.55, 0.65) },
    ...[-11, -4, 4, 11].map((x, index) => ({
      id: `Travessa ${index + 1}`,
      stageId: "corte",
      ...boxAt(x, 0, 12.2, 0.6, 8.5, 0.6),
    })),
    ...[-11, 11].flatMap((x, index) => [
      { id: `Pé ${index + 1}A`, stageId: "estrutura", ...boxAt(x, -3.1, 0, 1.2, 1.2, 12.5) },
      { id: `Pé ${index + 1}B`, stageId: "estrutura", ...boxAt(x, 3.1, 0, 1.2, 1.2, 12.5) },
    ]),
    { id: "Cordão de solda", stageId: "soldagem", ...boxAt(0, -4.8, 12.6, 25, 0.18, 0.2) },
    { id: "Acabamento de pintura", stageId: "pintura", ...boxAt(0, 4.8, 12.6, 25, 0.18, 0.2) },
  ].map((mesh) => ({
    ...mesh,
    status: stageStatus(project, mesh.stageId),
    selected: selectedStage === mesh.stageId,
  }));
  return { meshes, inspectionStage: "inspecao", label: "passarela demonstrativa" };
}

function skidModel(project, selectedStage) {
  const meshes = [
    { id: "Longarina do chassi", stageId: "chassi", ...boxAt(0, -4, 3, 28, 1.3, 2) },
    { id: "Longarina do chassi", stageId: "chassi", ...boxAt(0, 4, 3, 28, 1.3, 2) },
    ...[-10, 0, 10].map((x, index) => ({
      id: `Travessa do chassi ${index + 1}`,
      stageId: "chassi",
      ...boxAt(x, 0, 3, 1.3, 8, 2),
    })),
    ...[-8, 8].map((x, index) => ({
      id: `Suporte ${index + 1}`,
      stageId: "suportes",
      ...boxAt(x, 0, 5, 2.2, 2.2, 7),
    })),
    { id: "Linha de sucção", stageId: "tubulacao", ...boxAt(0, -2.4, 13, 20, 1.1, 1.1) },
    { id: "Linha de descarga", stageId: "tubulacao", ...boxAt(0, 2.4, 16, 20, 1.1, 1.1) },
    { id: "Solda do chassi", stageId: "soldagem", ...boxAt(-10, -4.8, 4.2, 1.5, 0.15, 0.2) },
  ].map((mesh) => ({
    ...mesh,
    status: stageStatus(project, mesh.stageId),
    selected: selectedStage === mesh.stageId,
  }));
  return { meshes, inspectionStage: "inspecao", label: "skid demonstrativo" };
}

export function renderModel(project, yaw = 0.65, scale = 1, selectedStage = null) {
  if (project.isDemo === false) {
    return `<div class="model-empty"><strong>Nenhum modelo CAD 3D selecionado</strong><p>Anexe um arquivo CAD 3D compatível e escolha “Usar em 3D” para visualizar a geometria real da obra.</p></div>`;
  }
  const stageIds = new Set(project.stages.map((stage) => stage.id));
  const model = stageIds.has("base") && stageIds.has("casco") && stageIds.has("teto")
    ? tankModel(project, selectedStage)
    : stageIds.has("chassi") ? skidModel(project, selectedStage) : walkwayModel(project, selectedStage);
  const inspection = stageStatus(project, model.inspectionStage) === "concluida";
  const parts = model.meshes.map((mesh) => componentFaces(mesh, yaw, scale)).join("");
  const inspectionLabel = inspection
    ? `<text x="250" y="24" text-anchor="middle" fill="#4387c5" font-size="9" font-weight="700" font-family="inherit">INSPEÇÃO CONCLUÍDA</text>`
    : "";
  const statusSummary = project.stages
    .map((stage) => `${stage.name}: ${STAGE_STATUS[stage.status]?.label || "Planejada"}`)
    .join("; ");

  return `<svg class="model-svg" viewBox="0 0 500 340" role="group" aria-label="Modelo ${escapeAttribute(model.label)}. Arraste para girar e use o scroll para aproximar. ${escapeAttribute(statusSummary)}">
    <ellipse cx="250" cy="299" rx="98" ry="21" fill="#19282d" opacity=".08" />
    <g>${parts}</g>
    ${inspectionLabel}
    <text x="250" y="326" text-anchor="middle" fill="#68777b" font-size="10" font-family="inherit">MODELO GEOMÉTRICO DE REFERÊNCIA · NÃO É CAD</text>
  </svg>`;
}
