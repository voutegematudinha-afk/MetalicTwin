# MetalTrack Desktop

Aplicativo Windows para acompanhar obras, etapas de fabricação, materiais, desenhos e modelos 3D. Os dados ficam no computador em que o aplicativo está instalado; não há sincronização com nuvem nem conexão com sistemas externos.

## Instalação e execução

Baixe e execute `MetalTrack-Setup-<versão>-x64.exe`. O instalador permite escolher a pasta de instalação e cria atalhos no menu Iniciar e na área de trabalho.

Para desenvolver ou gerar o instalador:

```powershell
npm ci
npm test
npm run desktop:dev
npm run desktop:build
```

O instalador x64 é criado em `release\`.

## Uso diário

- Cadastre uma obra com código, cliente, responsável, prazo-base e etapas em sequência.
- Adicione materiais pela página **Materiais** ou pelo detalhe de uma obra. Registre quantidade necessária e disponível, unidade, estado, lote, certificado e etapa associada.
- Importe listas CSV com as colunas obrigatórias `nome,quantidade,disponivel,unidade,etapa`; estado, lote e certificado são opcionais. A etapa no arquivo deve corresponder ao nome cadastrado.
- Inicie, pause, retome, conclua ou bloqueie uma etapa. As transições pedem confirmação e registram responsável, horário e observação quando aplicável.
- O progresso só avança com etapas concluídas. Dependências e disponibilidade/estado dos materiais são verificadas antes de iniciar, retomar ou concluir.
- O início original da etapa é preservado quando ela é retomada, e as sessões de início/pausa ficam no histórico. Use **Apontar horas** para registrar manualmente o tempo informado pela equipe; esses apontamentos são autodeclarados e não são medidos automaticamente.
- Registre itens de checklist por etapa; itens obrigatórios pendentes impedem confirmar a conclusão. Também é possível abrir e encerrar RNCs, registrando responsável e correção.
- Registre juntas, soldador, referência WPS/RQPS, qualificação informada e estado da inspeção. O aplicativo não valida qualificação ou documentação técnica.
- Anexe imagens PNG/JPG/WebP de até 20 MiB e associe uma foto ou PDF a uma atualização de etapa. PDFs também podem ser ligados aos materiais como certificados.
- Exporte relatório PDF por obra com etapas, horas apontadas, materiais, qualidade, RNCs, soldagem e atualizações.
- Exclua obras ou materiais pelos controles identificados na interface. A exclusão de uma obra também remove seus anexos locais; a confirmação informa que a ação não pode ser desfeita.
- Anexe PDF para consulta ou arquivo CAD 3D compatível à obra. Um modelo CAD pode ser selecionado para visualização; busque componentes pelo nome, selecione os visíveis e associe vários à mesma etapa.

## Armazenamento e recuperação

O banco `metaltrack.sqlite` e a pasta `documents` ficam no diretório de dados de usuário do Electron (no Windows, normalmente sob `%APPDATA%\MetalTrack`). Use **Dados e cópias → Criar backup** para gerar uma cópia validada do banco e dos anexos em uma pasta escolhida. Mantenha uma cópia em outro dispositivo para proteção contra falha do computador. **Restaurar backup** valida o conteúdo, pede confirmação e mantém os dados substituídos em uma pasta `pre-restore-*` dentro do diretório local do aplicativo.

Na primeira execução, são carregadas obras fictícias para demonstração; elas permanecem identificadas como dados de demonstração. Obras cadastradas pelo usuário são identificadas como locais. Os dados de demonstração podem ser removidos pela interface, mas não são restaurados automaticamente depois que o banco local foi criado.

## Formatos e limitações

- PDF: visualização local paginada; não é convertido em modelo 3D.
- CAD 3D: STEP/STP, IGES/IGS, BREP, STL, OBJ e GLB.
- Arquivos podem ser anexados até 1 GiB, mas a visualização local é limitada a 256 MiB para evitar consumo excessivo de memória; um arquivo maior permanece anexado e pode ser aberto após exportar uma versão reduzida.
- DWG e DXF não são suportados nesta versão e não aparecerão no seletor de arquivos. A extensão não permite saber se o desenho contém somente geometria 2D ou um modelo 3D. Exporte desenhos 2D para PDF e modelos 3D para um formato compatível.
- Arquivos CAD são triangulados para renderização. O visualizador não preserva recursos paramétricos nem substitui um software CAD técnico ou desenho executivo.
- O PDF tem zoom e rolagem para consultar folhas grandes. Não há edição ou conversão CAD no aplicativo.
- O modelo geométrico demonstrativo das obras de exemplo é apenas ilustrativo; somente anexos CAD reais fornecem geometria importada.
- O progresso é ponderado pela duração estimada das etapas. A previsão considera dependências, caminhos paralelos e dias úteis; não calcula feriados nem incorpora capacidade da fábrica, apontamentos de hora ou atualizações externas. Etapas pausadas ou bloqueadas deixam a previsão indeterminada.
- Não há integração com estoque, autenticação, colaboração multiusuário, sincronização ou backup automático. O backup é iniciado manualmente.
- Atualizações automáticas não estão habilitadas; o projeto ainda não tem um canal de publicação/assinatura configurado.

## Verificações

`npm test` executa os testes da persistência local, backup/restauração, migração de dados, importação de arquivos e métricas. `npm run build` valida e gera a interface incorporada pelo Electron; `npm run desktop:build` também empacota o instalador Windows.
