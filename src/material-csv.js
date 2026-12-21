function delimiterFor(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || "";
  let commas = 0;
  let semicolons = 0;
  let quoted = false;
  for (let index = 0; index < firstLine.length; index += 1) {
    const character = firstLine[index];
    if (character === '"' && firstLine[index + 1] === '"' && quoted) {
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (!quoted && character === ",") {
      commas += 1;
    } else if (!quoted && character === ";") {
      semicolons += 1;
    }
  }
  return semicolons > commas ? ";" : ",";
}

export function parseCsv(text) {
  if (typeof text !== "string") throw new Error("O conteúdo do CSV precisa ser texto.");
  const source = text.replace(/^\uFEFF/, "");
  const delimiter = delimiterFor(source);
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character === '"' && source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
    } else if (character === '"') {
      if (field.length) throw new Error("Há uma aspa fora do início de um campo CSV.");
      quoted = true;
    } else if (character === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && source[index + 1] === "\n") index += 1;
      row.push(field.trim());
      if (row.some((cell) => cell)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += character;
    }
  }
  if (quoted) throw new Error("O CSV termina com uma aspa sem fechamento.");
  row.push(field.trim());
  if (row.some((cell) => cell)) rows.push(row);
  if (rows.length < 2) throw new Error("O CSV precisa ter cabeçalho e pelo menos uma linha de material.");

  const headers = rows[0].map((header) => header.toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim());
  if (new Set(headers).size !== headers.length) throw new Error("O CSV contém nomes de coluna duplicados.");
  return rows.slice(1).map((cells, index) => {
    if (cells.length > headers.length) throw new Error(`A linha ${index + 2} tem mais valores do que colunas no cabeçalho.`);
    return Object.fromEntries(headers.map((header, column) => [header, cells[column] || ""]));
  });
}

function parseQuantity(value) {
  const normalized = String(value).trim().replace(",", ".");
  return normalized ? Number(normalized) : Number.NaN;
}

export function parseMaterialsCsv(text, project) {
  const rows = parseCsv(text);
  if (rows.length > 1000) throw new Error("Importe no máximo 1.000 materiais por arquivo.");
  const expectedHeaders = ["nome", "quantidade", "disponivel", "unidade", "etapa"];
  const headers = Object.keys(rows[0] || {});
  const missingHeaders = expectedHeaders.filter((header) => !headers.includes(header));
  if (missingHeaders.length) throw new Error(`Faltam colunas obrigatórias: ${missingHeaders.join(", ")}.`);
  const stageMap = new Map(project.stages.map((stage) => [stage.name.toLocaleLowerCase("pt-BR"), stage]));
  const statusNames = new Map([
    ["previsto", "previsto"],
    ["aguardando recebimento", "aguardando recebimento"],
    ["recebido", "recebido"],
    ["reservado", "reservado"],
    ["em uso", "em uso"],
    ["utilizado", "utilizado"],
  ]);
  const normalized = (value) => String(value).toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();

  return rows.map((row, index) => {
    const line = index + 2;
    const name = row.nome.trim();
    const quantity = parseQuantity(row.quantidade);
    const available = parseQuantity(row.disponivel);
    const unit = row.unidade.trim();
    const stage = stageMap.get(row.etapa.toLocaleLowerCase("pt-BR").trim());
    const rawStatus = row.estado || row.status || "previsto";
    const status = statusNames.get(normalized(rawStatus));
    if (!name || name.length > 120 || !Number.isFinite(quantity) || quantity <= 0 ||
      !Number.isFinite(available) || available < 0 || !unit || unit.length > 12 || !stage || !status) {
      throw new Error(`Revise a linha ${line}: nome, quantidades, unidade, estado e etapa precisam ser válidos.`);
    }
    return {
      name,
      quantity,
      available,
      unit,
      stageId: stage.id,
      status,
      lot: (row.lote || "").trim(),
      certificate: (row.certificado || "").trim(),
    };
  });
}
