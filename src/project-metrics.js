function dateOnly(value) {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date;
}

function isWorkingDay(date) {
  return date.getDay() !== 0 && date.getDay() !== 6;
}

function nextWorkingDay(date) {
  const result = dateOnly(date);
  while (!isWorkingDay(result)) result.setDate(result.getDate() + 1);
  return result;
}

function addWorkingDays(date, days) {
  const result = nextWorkingDay(date);
  for (let remaining = Math.max(0, days); remaining > 0; remaining -= 1) {
    result.setDate(result.getDate() + 1);
    while (!isWorkingDay(result)) result.setDate(result.getDate() + 1);
  }
  return result;
}

function maxDate(left, right) {
  return left.getTime() >= right.getTime() ? left : right;
}

export function projectProgress(project) {
  const stages = project.stages || [];
  const planned = stages.reduce((sum, stage) => sum + Math.max(1, Number(stage.durationDays) || 1), 0);
  if (!planned) return 0;
  const completed = stages.reduce((sum, stage) => (
    stage.status === "concluida" ? sum + Math.max(1, Number(stage.durationDays) || 1) : sum
  ), 0);
  return Math.round(completed / planned * 100);
}

export function forecastDate(project, now = new Date()) {
  const stages = project.stages || [];
  const pendingStages = stages.filter((stage) => stage.status !== "concluida");
  if (!pendingStages.length) return null;
  if (pendingStages.some((stage) => ["pausada", "bloqueada"].includes(stage.status))) return null;

  const byId = new Map(stages.map((stage) => [stage.id, stage]));
  const endDates = new Map();
  const visiting = new Set();
  const today = nextWorkingDay(now);

  function stageEnd(stage) {
    if (stage.status === "concluida") return today;
    if (endDates.has(stage.id)) return endDates.get(stage.id);
    if (visiting.has(stage.id)) throw new Error("As dependências das etapas contêm um ciclo.");
    visiting.add(stage.id);

    let start = today;
    if (stage.status !== "em_andamento") {
      for (const dependencyId of stage.dependencies || []) {
        const dependency = byId.get(dependencyId);
        if (dependency && dependency.status !== "concluida") {
          start = maxDate(start, addWorkingDays(stageEnd(dependency), 1));
        }
      }
    }

    const duration = Math.max(1, Math.ceil(Number(stage.durationDays) || 1));
    const end = addWorkingDays(start, duration - 1);
    visiting.delete(stage.id);
    endDates.set(stage.id, end);
    return end;
  }

  return pendingStages.reduce((latest, stage) => maxDate(latest, stageEnd(stage)), today);
}
