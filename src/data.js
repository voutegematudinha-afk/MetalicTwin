const STORAGE_KEY = "metaltrack-demo-v1";

function dateOffset(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function timeOffset(hours) {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

function stage(id, name, durationDays, materialIds, dependencies = [], status = "planejada", blockReason = null) {
  const startedAt = status === "em_andamento" ? timeOffset(18) : null;
  return {
    id,
    name,
    durationDays,
    materialIds,
    dependencies,
    status,
    responsible: "Equipe de fabricação",
    startedAt,
    workSessions: startedAt ? [{ startedAt, endedAt: null, startedBy: "Equipe de fabricação", endedBy: null }] : [],
    timeEntries: [],
    completedAt: status === "concluida" ? timeOffset(48) : null,
    blockReason: status === "bloqueada" ? blockReason || "Aguardando liberação do material associado." : null,
  };
}

function project(id, code, name, client, responsible, dueInDays, stages, materials, updates = []) {
  return {
    id,
    code,
    isDemo: true,
    name,
    client,
    responsible,
    dueDate: dateOffset(dueInDays),
    stages,
    materials,
    updates,
  };
}

function update(id, stageId, text, hoursAgo, author = "Equipe de produção") {
  return { id, stageId, text, author, createdAt: timeOffset(hoursAgo) };
}

export function createDemoState() {
  return {
    schemaVersion: 2,
    isDemo: true,
    projects: [
      project(
        "obra-tk07",
        "OS-2407",
        "Tanque pulmão TK-07",
        "Sol do Sul Alimentos",
        "Marina Costa",
        14,
        [
          stage("base", "Corte e montagem da base", 2, ["chapa-a36"], [], "concluida"),
          stage("casco", "Calandragem e montagem do casco", 4, ["chapa-a36"], ["base"], "em_andamento"),
          stage("soldagem", "Soldagem estrutural", 3, ["arame-er70"], ["base", "casco"]),
          stage("teto", "Fabricação do teto", 2, ["chapa-a36"], ["casco"]),
          stage("bocais", "Montagem de bocais e conexões", 2, ["tubo-inox"], ["casco"]),
          stage("inspecao", "Inspeção dimensional e final", 1, [], ["soldagem", "teto", "bocais"]),
        ],
        [
          { id: "chapa-a36", name: "Chapa ASTM A36 · 6 mm", quantity: 12, available: 12, unit: "un", status: "em uso", lot: "DEMO-L24", certificate: "Certificado demonstrativo", stageId: "base" },
          { id: "arame-er70", name: "Arame de solda ER70S-6", quantity: 18, available: 18, unit: "kg", status: "reservado", lot: "DEMO-S11", certificate: "Certificado demonstrativo", stageId: "soldagem" },
          { id: "tubo-inox", name: "Tubo inox 304 · 2 pol.", quantity: 6, available: 6, unit: "m", status: "recebido", lot: "DEMO-T08", certificate: "Certificado demonstrativo", stageId: "bocais" },
        ],
        [
          update("u-401-1", "base", "Base montada e conferida conforme desenho de referência.", 30, "Carlos Lima"),
          update("u-401-2", "casco", "Calandragem iniciada; aguardando fechamento da virola.", 5, "Marina Costa"),
        ],
      ),
      project(
        "obra-pm12",
        "OS-2398",
        "Passarela de manutenção PM-12",
        "Mineração Horizonte",
        "Diego Martins",
        -3,
        [
          stage("corte", "Corte de perfis e chapas", 2, ["perfil-u"], [], "concluida"),
          stage("estrutura", "Montagem da estrutura", 4, ["perfil-u", "grade-piso"], ["corte"], "bloqueada", "A montagem aguarda o recebimento de 10 m² de grade de piso."),
          stage("soldagem", "Soldagem e acabamento", 3, ["arame-er70"], ["estrutura"]),
          stage("pintura", "Preparação e pintura", 2, ["tinta-epoxi"], ["soldagem"]),
          stage("inspecao", "Inspeção e liberação", 1, [], ["pintura"]),
        ],
        [
          { id: "perfil-u", name: "Perfil U laminado", quantity: 24, available: 24, unit: "un", status: "reservado", lot: "DEMO-P03", certificate: "Certificado demonstrativo", stageId: "estrutura" },
          { id: "grade-piso", name: "Grade de piso galvanizada", quantity: 18, available: 8, unit: "m²", status: "aguardando recebimento", lot: "Pendente", certificate: "Não recebido", stageId: "estrutura" },
          { id: "arame-er70", name: "Arame de solda ER70S-6", quantity: 12, available: 12, unit: "kg", status: "recebido", lot: "DEMO-S11", certificate: "Certificado demonstrativo", stageId: "soldagem" },
          { id: "tinta-epoxi", name: "Tinta epóxi industrial", quantity: 10, available: 10, unit: "L", status: "previsto", lot: "A definir", certificate: "Aguardando recebimento", stageId: "pintura" },
        ],
        [
          update("u-398-1", "corte", "Perfis cortados; montagem aguarda o saldo da grade de piso.", 28, "Diego Martins"),
        ],
      ),
      project(
        "obra-sk03",
        "OS-2412",
        "Skid de bombeamento SK-03",
        "AquaVale Saneamento",
        "Joana Ribeiro",
        5,
        [
          stage("chassi", "Fabricação do chassi", 3, ["perfil-u"], [], "em_andamento"),
          stage("suportes", "Montagem de suportes", 2, ["perfil-u"], ["chassi"]),
          stage("tubulacao", "Montagem de tubulação", 4, ["tubo-inox"], ["suportes"]),
          stage("soldagem", "Soldagem e ensaios", 3, ["arame-er70"], ["tubulacao"]),
          stage("inspecao", "Inspeção final", 1, [], ["soldagem"]),
        ],
        [
          { id: "perfil-u", name: "Perfil U laminado", quantity: 10, available: 10, unit: "un", status: "em uso", lot: "DEMO-P14", certificate: "Certificado demonstrativo", stageId: "chassi" },
          { id: "tubo-inox", name: "Tubo inox 304 · 3 pol.", quantity: 16, available: 16, unit: "m", status: "reservado", lot: "DEMO-T16", certificate: "Certificado demonstrativo", stageId: "tubulacao" },
          { id: "arame-er70", name: "Arame de solda ER70S-6", quantity: 8, available: 8, unit: "kg", status: "recebido", lot: "DEMO-S11", certificate: "Certificado demonstrativo", stageId: "soldagem" },
        ],
        [
          update("u-412-1", "chassi", "Chassi em fabricação; materiais associados reservados para as próximas etapas.", 12, "Joana Ribeiro"),
        ],
      ),
    ],
  };
}

export async function loadState() {
  if (window.metalTrack) {
    const savedState = await window.metalTrack.loadState();
    if (savedState) return savedState;
    const initial = createDemoState();
    await window.metalTrack.saveState(initial);
    return initial;
  }

  let saved;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
  } catch (error) {
    throw new Error(`Não foi possível acessar o armazenamento local: ${error.message}`);
  }

  if (saved === null) {
    const initial = createDemoState();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(initial));
    return initial;
  }

  try {
    const state = JSON.parse(saved);
    if (state.schemaVersion === 1 && Array.isArray(state.projects)) {
      state.schemaVersion = 2;
      state.projects = state.projects.map((project) => ({
        ...project,
        stages: (project.stages || []).map((stage) => ({
          ...stage,
          workSessions: Array.isArray(stage.workSessions) ? stage.workSessions : [],
          timeEntries: Array.isArray(stage.timeEntries) ? stage.timeEntries : [],
        })),
      }));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } else if (state.schemaVersion !== 2 || !Array.isArray(state.projects)) {
      throw new Error("Formato de dados incompatível.");
    }
    return state;
  } catch (error) {
    throw new Error(`Não foi possível ler os dados salvos: ${error.message}`);
  }
}

export async function saveState(state) {
  if (window.metalTrack) {
    await window.metalTrack.saveState(state);
    return;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    throw new Error(`Não foi possível salvar a atualização neste navegador: ${error.message}`);
  }
}
