'use strict';

const { existsSync } = require('node:fs');
const { mkdir, readdir, rm, rmdir, writeFile } = require('node:fs/promises');
const { basename, dirname, join } = require('node:path');

const literal = text => `"${text.replace(/[\\"]/g, '\\$&').replace(/\s+/g, ' ').trim()}"`;

function slug(name) {
  return name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
}

/** A project that opens straight away: an in-memory DuckDB connection, one class and one example object. */
function projectFiles(name) {
  const ontology = `https://example.org/${slug(name)}`;
  const label = literal(name);
  const manifest = {
    schemaVersion: 1,
    files: {
      ontology: 'ontology/model.ttl',
      mapping: 'ontology/read.obda',
      jdbc: 'ontology/database.properties',
      facts: 'ontology/facts.nq',
      shapes: 'ontology/shapes.ttl',
      query: 'ontology/query.rq'
    }
  };
  return {
    'dyontop.json': JSON.stringify(manifest, null, 2) + '\n',
    'ontology/model.ttl': `@prefix : <${ontology}#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

<${ontology}> a owl:Ontology ;
    rdfs:label ${label} .

:Asset a owl:Class ;
    rdfs:label "Asset"@en , "资产"@zh .

:name a owl:DatatypeProperty ;
    rdfs:label "name"@en , "名称"@zh ;
    rdfs:domain :Asset ;
    rdfs:range xsd:string .
`,
    'ontology/read.obda': `[PrefixDeclaration]
:\t\t${ontology}#
owl:\t\thttp://www.w3.org/2002/07/owl#
rdfs:\t\thttp://www.w3.org/2000/01/rdf-schema#
xsd:\t\thttp://www.w3.org/2001/XMLSchema#

[MappingDeclaration] @collection [[
]]
`,
    'ontology/database.properties': 'jdbc.url=jdbc:duckdb:\njdbc.driver=org.duckdb.DuckDBDriver\n',
    'ontology/facts.nq': `<${ontology}#asset-1> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <${ontology}#Asset> .
<${ontology}#asset-1> <http://www.w3.org/2000/01/rdf-schema#label> "示例资产"@zh .
<${ontology}#asset-1> <${ontology}#name> "示例资产" .
`,
    'ontology/shapes.ttl': `@prefix : <${ontology}#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

:AssetShape a sh:NodeShape ;
    sh:targetClass :Asset ;
    sh:property [ sh:path :name ; sh:datatype xsd:string ; sh:maxCount 1 ] .
`,
    'ontology/query.rq': `PREFIX : <${ontology}#>

SELECT ?asset ?name WHERE {
  ?asset a :Asset ;
         :name ?name .
} LIMIT 25
`,
    '.gitignore': '# Studio drafts and temporary files\n.dyontop/modeler/\n.dyontop-*\n*.draft.json\n',
    'data/README.md': '把 CSV、JSON、PDF、Word 或 RDF 资料放在这里，再到“数据源管理”中查看。\n\nPut CSV, JSON, PDF, Word or RDF sources here, then open them from Data sources.\n',
    'README.md': `# ${name.replace(/\s+/g, ' ').trim()}

Dynamic Ontop 动态本体项目。在 Studio 中点击项目名称旁的“动态本体”即可打开。

| 文件 | 用途 |
| --- | --- |
| \`dyontop.json\` | 项目清单，记录下面各文件的位置 |
| \`ontology/model.ttl\` | 本体：类、属性和关系 |
| \`ontology/read.obda\` | 读取映射：把数据库表映射到本体 |
| \`ontology/database.properties\` | 数据库连接，默认是内存中的 DuckDB。密码在 Studio 中按会话输入，不要写在这里 |
| \`ontology/facts.nq\` | 直接写入的事实，含一个可以删除的示例对象 |
| \`ontology/shapes.ttl\` | SHACL 数据约束 |
| \`ontology/query.rq\` | 默认 SPARQL 查询 |
| \`data/\` | CSV、文档和 RDF 等资料 |

下一步：在“概念建模”里把 \`Asset\` 改成你的业务对象，再到“项目配置”连接真实数据库。
`
  };
}

async function isEmptyProject(root) {
  return (await readdir(root)).every(name => name === '.git');
}

/** Write each missing file, never replacing one, and report the project-relative paths created. */
async function writeProjectFiles(root) {
  const created = [];
  for (const [path, content] of Object.entries(projectFiles(basename(root)))) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true });
    try {
      await writeFile(target, content, { flag: 'wx' });
      created.push(path);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  return created;
}

/** Only an empty folder (or one holding just `.git`) becomes a new ontology project. */
async function scaffoldEmptyProject(root) {
  return existsSync(root) && await isEmptyProject(root) ? await writeProjectFiles(root) : [];
}

/** Undo a scaffold whose project could not be created. */
async function removeProjectFiles(root, created) {
  await Promise.all(created.map(path => rm(join(root, path), { force: true })));
  for (const directory of new Set(created.map(dirname).filter(path => path !== '.'))) {
    await rmdir(join(root, directory)).catch(() => {});
  }
}

module.exports = { projectFiles, removeProjectFiles, scaffoldEmptyProject, writeProjectFiles };
