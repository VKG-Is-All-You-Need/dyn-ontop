export type LocalizedText = { zh: string; en: string }

export type OntologyPromptGroupId = 'inspection' | 'sparql' | 'ingestion' | 'evolution'

export type OntologyPromptPreset = {
  id: string
  title: LocalizedText
  prompt: LocalizedText
}

export type OntologyPromptGroup = {
  id: OntologyPromptGroupId
  title: LocalizedText
  description: LocalizedText
  prompts: readonly [OntologyPromptPreset, OntologyPromptPreset]
}

export function pickGuideText(item: LocalizedText, chinese: boolean): string {
  return chinese ? item.zh : item.en
}

export const ONTOLOGY_GUIDE_SUBTITLE: LocalizedText = {
  zh: '不知道说什么？选一个填进输入框，改好再发送。',
  en: 'Not sure what to ask? Insert one of these, edit it, then send.'
}

export const ONTOLOGY_GUIDE_GOVERNANCE_NOTE: LocalizedText = {
  zh: '智能体做好的直接用上，有错随时能撤。本体的修改等你点“一键发布”才生效。',
  en: 'What agents prepare is used right away and can be undone. Changes of the ontology take effect when you click Publish.'
}

export const ONTOLOGY_PROMPT_GROUPS: readonly OntologyPromptGroup[] = [
  {
    id: 'inspection',
    title: {
      zh: '看懂这个项目',
      en: 'Understand this project'
    },
    description: {
      zh: '有哪些对象和关系，数据接得对不对。',
      en: 'See its objects and links, and whether the data is connected correctly.'
    },
    prompts: [
      {
        id: 'inspection-overview',
        title: {
          zh: '介绍一下这个项目',
          en: 'Give me an overview'
        },
        prompt: {
          zh: '请调用当前项目的 dyontop 工作区工具（workspace_info、workspace_schema、workspace_sources_list 与 workspace_ontology_inspect(view="summary")），梳理对象类型、数据属性与关系拓扑；若存在 JDBC 关系数据源，再调用 workspace_tables 列出物理表与主键结构。',
          en: 'Use the dyontop workspace tools (workspace_info, workspace_schema, workspace_sources_list, and workspace_ontology_inspect with view="summary") to summarize modeled object types, data properties, and relationship topology; if a JDBC source is configured, call workspace_tables to list relational tables and primary keys.'
        }
      },
      {
        id: 'inspection-validate',
        title: {
          zh: '检查有没有错误',
          en: 'Check for mistakes'
        },
        prompt: {
          zh: '请依次调用 workspace_validate 与 workspace_ontology_inspect(view="mappings")，检查当前本体模型、OBDA 映射、SHACL 约束与动作草稿的一致性，汇总类定义域、值域、属性引用及复合 IRI 模板存在的冲突或缺失声明。',
          en: 'Call workspace_validate and workspace_ontology_inspect(view="mappings") to check consistency across the ontology model, OBDA mappings, SHACL shapes, and action drafts, reporting any domain, range, property-reference, or composite IRI template issues.'
        }
      }
    ]
  },
  {
    id: 'sparql',
    title: {
      zh: '查数据',
      en: 'Query the data'
    },
    description: {
      zh: '只查询，不会改动数据。',
      en: 'Read-only; nothing is changed.'
    },
    prompts: [
      {
        id: 'sparql-neighbors',
        title: {
          zh: '看看有哪些对象、怎么关联',
          en: 'Show objects and how they connect'
        },
        prompt: {
          zh: '请调用 workspace_graph、workspace_objects、workspace_object 与 workspace_neighbors 检索当前虚拟知识图谱中的代表性业务对象及其上下游邻接关系，再结合 workspace_query 与项目内 .rq 脚本执行只读关联查询核验。',
          en: 'Call workspace_graph, workspace_objects, workspace_object, and workspace_neighbors to inspect representative business instances and incoming/outgoing links, then run a read-only join check via workspace_query aligned with the project .rq scripts.'
        }
      },
      {
        id: 'sparql-plan',
        title: {
          zh: '写一个查询并解释',
          en: 'Write a query and explain it'
        },
        prompt: {
          zh: '请围绕核心对象类型与关联属性编写只读 SPARQL 查询，分别调用 workspace_query 与 workspace_plan 获取查询结果与 Ontop SQL 改写计划，说明概念属性如何映射到底层表连接、Lenses 视图或 facts.nq 事实快照。',
          en: 'Write a read-only SPARQL query joining core object types and link properties, call both workspace_query and workspace_plan to retrieve results and the Ontop SQL reformulation plan, and explain how conceptual properties map to table joins, Lenses, or facts.nq snapshots.'
        }
      }
    ]
  },
  {
    id: 'ingestion',
    title: {
      zh: '导入资料',
      en: 'Import files'
    },
    description: {
      zh: '从表格、PDF 和 Word 里提取内容。',
      en: 'Take content from tables, PDF and Word files.'
    },
    prompts: [
      {
        id: 'ingestion-preview',
        title: {
          zh: '看看项目里有哪些资料能用',
          en: 'Find usable files in this project'
        },
        prompt: {
          zh: '请先调用 workspace_import_preview 与 workspace_sources_list 扫描当前项目目录中的本体、RDF 事实、查询脚本、表格与技术文档；如需重新组装，请调用 workspace_import 并通过 save-as 传入新的 .zip 文件名（不含路径分隔符），保留现有工作区不被覆盖。',
          en: 'Call workspace_import_preview and workspace_sources_list to scan ontology files, RDF facts, query scripts, tables, and documents in this project directory; to repackage, call workspace_import with save-as set to a new .zip filename (no slashes) without overwriting the active workspace.'
        }
      },
      {
        id: 'ingestion-documents',
        title: {
          zh: '从 PDF、Word 里提取事实',
          en: 'Extract facts from PDF and Word'
        },
        prompt: {
          zh: '请调用只读工具 workspace_document_review 分析已纳入工作区的 PDF 或 Word 文档，对照本体类与关系属性列出候选实体及关联事实、来源文件名、页码/段落锚点与原文引用，供操作者在工作台逐条确认入图。',
          en: 'Call the read-only workspace_document_review tool to analyze PDF or Word documents against the ontology classes and relationships, listing candidate entities and facts with filenames, page/section anchors, and verbatim quotes for operator confirmation in the workbench.'
        }
      }
    ]
  },
  {
    id: 'evolution',
    title: {
      zh: '修改和扩展',
      en: 'Change and extend'
    },
    description: {
      zh: '先准备草稿，你点发布才生效。',
      en: 'Prepared as a draft; takes effect when you publish.'
    },
    prompts: [
      {
        id: 'evolution-draft',
        title: {
          zh: '补充本体或动作',
          en: 'Add to the ontology or Actions'
        },
        prompt: {
          zh: '请按「先检视、再暂存」流程操作：管道变更先调用 workspace_pipeline_list 与 workspace_pipeline_inspect，再用 workspace_pipeline_propose（save-as 传纯草稿名如 draft 或 *.pipeline.draft.json）；概念与映射变更先调用 workspace_ontology_inspect，再用 workspace_ontology_propose（ops[] 与纯草稿标签 save-as）；函数、动作与测试集变更先调用 workspace_function_action_inspect，再用 workspace_function_action_propose（纯草稿标签 save-as）；旧版 ZIP 级修改才使用 workspace_edit_model 或 workspace_draft_action（save-as 为新 .zip）。',
          en: 'Follow inspect-then-propose order: for pipelines, call workspace_pipeline_list and workspace_pipeline_inspect then workspace_pipeline_propose (save-as bare slug like draft or *.pipeline.draft.json); for ontology and mappings, call workspace_ontology_inspect then workspace_ontology_propose (ops[] and plain save-as label); for functions, actions, and test suites, call workspace_function_action_inspect then workspace_function_action_propose (plain save-as label); use workspace_edit_model or workspace_draft_action only for legacy .zip archive drafts.'
        }
      },
      {
        id: 'evolution-preflight',
        title: {
          zh: '检查动作能不能用',
          en: 'Check whether Actions work'
        },
        prompt: {
          zh: '若当前 MCP 会话已通过 --endpoint 连接在线动作服务，请调用 workspace_catalog、workspace_suggest 与 workspace_preflight 生成待人工确认的预检摘要；若未连接在线端点，请改用离线工具 workspace_function_action_inspect(view="summary"|"functions"|"actions"|"test_suites") 与 workspace_ontology_inspect 核查已暂存的函数、动作契约与并发策略。',
          en: 'If this MCP session is attached to a live Action service via --endpoint, call workspace_catalog, workspace_suggest, and workspace_preflight to prepare a non-mutating summary for operator confirmation; when no live endpoint is attached, call workspace_function_action_inspect(view="summary"|"functions"|"actions"|"test_suites") and workspace_ontology_inspect to inspect offline functions, action contracts, and concurrency policies.'
        }
      }
    ]
  }
] as const
