const assert = require("node:assert/strict");
const test = require("node:test");

const metrics = import("../src/project-metrics.js");

test("weights completed progress by planned stage duration", async () => {
  const { projectProgress } = await metrics;
  const project = {
    stages: [
      { durationDays: 1, status: "concluida" },
      { durationDays: 9, status: "planejada" },
    ],
  };

  assert.equal(projectProgress(project), 10);
});

test("forecasts parallel branches using their critical path and working days", async () => {
  const { forecastDate } = await metrics;
  const project = {
    stages: [
      { id: "cut", durationDays: 3, status: "planejada", dependencies: [] },
      { id: "weld", durationDays: 4, status: "planejada", dependencies: ["cut"] },
      { id: "paint", durationDays: 2, status: "planejada", dependencies: ["cut"] },
    ],
  };
  const friday = new Date("2026-12-18T12:00:00");

  assert.equal(forecastDate(project, friday).toISOString().slice(0, 10), "2026-12-28");
});

test("rejects cyclic stage dependencies rather than returning a false forecast", async () => {
  const { forecastDate } = await metrics;
  const project = {
    stages: [
      { id: "a", durationDays: 1, status: "planejada", dependencies: ["b"] },
      { id: "b", durationDays: 1, status: "planejada", dependencies: ["a"] },
    ],
  };

  assert.throws(() => forecastDate(project), /ciclo/);
});
