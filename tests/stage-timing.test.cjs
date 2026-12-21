const assert = require("node:assert/strict");
const test = require("node:test");

const timing = import("../src/stage-timing.js");

test("preserves the first start time and records separate active work sessions", async () => {
  const { beginStageWork, endStageWork } = await timing;
  const stage = { status: "planejada", startedAt: null };
  const firstStart = new Date("2026-04-02T08:00:00.000Z");
  const firstEnd = new Date("2026-04-02T10:00:00.000Z");
  const resume = new Date("2026-04-02T13:00:00.000Z");
  const finish = new Date("2026-04-02T14:30:00.000Z");

  beginStageWork(stage, "Operadora A", firstStart);
  endStageWork(stage, "Operadora A", firstEnd);
  stage.status = "pausada";
  beginStageWork(stage, "Operador B", resume);
  endStageWork(stage, "Operador B", finish);
  stage.status = "concluida";

  assert.equal(stage.startedAt, firstStart.toISOString());
  assert.equal(stage.workSessions.length, 2);
  assert.equal(stage.workSessions[1].startedBy, "Operador B");
  assert.equal(stage.workSessions[0].endedAt, firstEnd.toISOString());
});
