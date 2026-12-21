const assert = require("node:assert/strict");
const test = require("node:test");

const csv = import("../src/material-csv.js");

const project = {
  stages: [
    { id: "cut", name: "Corte" },
    { id: "weld", name: "Soldagem" },
  ],
};

test("imports quoted comma-separated materials and maps them to known stages", async () => {
  const { parseMaterialsCsv } = await csv;
  const materials = parseMaterialsCsv(
    'nome,quantidade,disponivel,unidade,etapa,estado,lote,certificado\r\n"Chapa, ASTM A36",12,8,un,Corte,recebido,L-12,3.1',
    project,
  );

  assert.deepEqual(materials, [{
    name: "Chapa, ASTM A36",
    quantity: 12,
    available: 8,
    unit: "un",
    stageId: "cut",
    status: "recebido",
    lot: "L-12",
    certificate: "3.1",
  }]);
});

test("imports semicolon-delimited CSV with decimal commas", async () => {
  const { parseMaterialsCsv } = await csv;
  const [material] = parseMaterialsCsv(
    "nome;quantidade;disponivel;unidade;etapa;status\nTubo;1,5;0,5;m;Soldagem;em uso",
    project,
  );

  assert.equal(material.quantity, 1.5);
  assert.equal(material.available, 0.5);
  assert.equal(material.stageId, "weld");
});

test("rejects malformed or incoherent material rows", async () => {
  const { parseMaterialsCsv, parseCsv } = await csv;

  assert.throws(() => parseCsv('nome,quantidade\n"material,2'), /aspa sem fechamento/);
  assert.throws(() => parseMaterialsCsv("nome,quantidade\nMaterial,2", project), /colunas obrigatórias/);
  assert.throws(
    () => parseMaterialsCsv("nome,quantidade,disponivel,unidade,etapa\nMaterial,2,1,kg,Montagem", project),
    /linha 2/,
  );
});
