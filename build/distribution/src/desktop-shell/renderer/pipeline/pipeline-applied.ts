export type PipelineApplied = {
  ok: boolean
  message?: string
  factsUpdated?: boolean
  approvedChoiceCount?: number
  reviewCandidateCount?: number
  foundCount?: number
  readsDocuments?: boolean
  connection?: {
    connected: boolean
    reason?: string
    detail?: string
    rows?: number
    heldBack?: number
    tables?: string[]
    changes?: number
    /** The mapping is staged but not published yet. */
    waitsForPublish?: boolean
    database?: string
    createdDatabase?: boolean
  }
}

type Translate = (en: string, zh: string) => string

function refusal(reason: string | undefined, detail: string, t: Translate): string {
  switch (reason) {
    case 'no-output':
      return t('The output step has no class or no identifier template yet.', '“输出”这一步还没选好对应的类，或没填唯一标识的写法。')
    case 'no-ontology':
      return t('This project has no ontology yet. Create one on the model page first.', '这个项目还没有本体，请先在模型页建一个。')
    case 'no-source':
      return t('A step has no data selected.', '有一步还没有选数据。')
    case 'duplicate-keys':
      return t(`These columns do not identify a row, some values repeat: ${detail}`, `这几列不能唯一标识一行，有重复的值：${detail}（冒号后是重复的组数）`)
    case 'too-many-rows':
      return t('The file has too many rows to check one by one (at most 50,000).', '文件行数太多，没法逐行检查（最多 5 万行）。可以去掉必填和校验规则，或先把数据拆小。')
    case 'database-server':
      return t('The project uses a database server, which Studio does not write to. Load the data there yourself, then map the table.', '项目用的是数据库服务器，Studio 不会往里写。请先自行把数据导进去，再映射那张表。')
    case 'database-script':
    case 'database-outside':
      return t('The project database is not a file in this project, so no table can be added to it.', '项目数据库不是项目里的文件，不能往里加表。')
    case 'database-busy':
      return t('Another program is using the project database. Try again in a moment.', '项目数据库正被别的程序占用，稍等一下再试。')
    case 'other-database':
      return t('It reads from another database. Only files and tables of the project database can be connected this way.', '它读的是另一个数据库。目前只支持项目里的文件，和项目数据库里的表。')
    case 'table-taken':
      return t(`The database already has a table named ${detail} that this pipeline did not make.`, `数据库里已有一张同名的表 ${detail}，不是这条流程建的，所以没有覆盖。`)
    case 'r2rml':
      return t('The project mapping uses R2RML, which cannot be extended automatically.', '项目的映射用的是 R2RML 格式，不能自动添加。')
    default:
      return detail
  }
}

/** What applying a pipeline did, and what the user has to do next. */
export function appliedMessage(result: PipelineApplied, t: Translate): string {
  const parts: string[] = []
  const connection = result.connection
  if (connection?.connected) {
    if (connection.createdDatabase) {
      parts.push(t(`Created the project database ${connection.database}.`, `已新建项目数据库 ${connection.database}。`))
    }
    if (connection.tables?.length) parts.push(t(`Copied ${connection.rows} rows into the project database.`, `已把 ${connection.rows} 行数据放进项目数据库。`))
    if (connection.heldBack) {
      parts.push(t(`${connection.heldBack} rows with problems were left out; see Needs review.`, `有 ${connection.heldBack} 行有问题，没有放进去，可在“待检查”里看。`))
    }
    parts.push(
      connection.waitsForPublish
        ? t('The mapping is ready. Click Publish above to make it take effect.', '映射已准备好，点上方“一键发布”就生效。')
        : t('The mapping has not changed, so the new data is already in use.', '映射没有变化，新数据已经生效。')
    )
  } else if (connection) {
    parts.push(t('The table was not connected. ', '表格没有接入：') + refusal(connection.reason, connection.detail ?? '', t))
  }
  if (result.factsUpdated) {
    parts.push(t(`Added ${result.approvedChoiceCount} approved facts.`, `已写入 ${result.approvedChoiceCount} 条核对通过的事实。`))
  } else if (result.readsDocuments) {
    parts.push(
      result.reviewCandidateCount
        ? t(`${result.reviewCandidateCount} facts from the document were found in the document and wait for your review.`, `文档里有 ${result.reviewCandidateCount} 条事实等你核对。`)
        : result.foundCount
          ? ''
          : t('No facts could be found in the document automatically. Ask an agent to extract them.', '没能从文档里自动找到事实，可以让智能体来抽取。')
    )
  }
  return parts.filter(Boolean).join(t(' ', '')) || t('Applied.', '已应用。')
}
