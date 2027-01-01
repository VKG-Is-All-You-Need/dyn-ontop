# Dynamic Ontop Studio 桌面版

Dynamic Ontop Studio 是基于 Orca v1.4.316 二次开发的 Electron 桌面软件。菜单、项目、标签页、拆分窗格、右键操作、Bot、Chat、模型选择器和会话记录沿用 Orca。Studio 提供自己的名称、图标和动态本体工作台。主进程、预加载和渲染器从固定源码提交构建，上游 MIT 许可随软件安装。 [Orca v1.4.316](https://github.com/stablyai/orca/tree/2c4d6387ff75d332e5c5189f6b1e575cd877dfef)

```mermaid
flowchart LR
    Workbench["动态本体工作台"] --> Workspace
    Desktop["Dynamic Ontop Studio 桌面与 Bot"] --> Provider["原生提供者与官方 CLI"]
    Provider --> Tool["Studio 本机 MCP"]
    Tool --> Workspace["Dynamic Ontop Java 工作区工具"]
    Workspace --> Ontop["Ontop 本体与查询"]
    Workspace --> Actions["已发布的 Action 预检"]
    Operator["操作者明确确认"] --> Service["Action 服务、PostgreSQL 事务与审计"]
```

## 打开并试用

1. Windows 版解压整个 ZIP 后双击 `Dynamic Ontop Studio.exe`。任务栏和通知区使用 Dynamic Ontop Studio 图标。Linux 版从应用菜单打开 **Dynamic Ontop Studio**。
2. 在左侧 **项目**中添加本地项目文件夹，再点击项目名称旁边的 **动态本体**。试用设备维保示例时，添加应用数据目录下的 `Maintenance example` 文件夹，然后选中 Pump P-17 查看场站、服务商和属性。
3. 工作台自动读取该项目根目录的 `dyontop.json`。现有项目可以在 **项目配置**中指定已有文件，也可以通过 **关联工作区 ZIP** 选择项目内的 Studio ZIP。项目根目录下已有的 `workspace.zip` 可直接使用。
4. 在项目的 **Chat UI** 中选择本机 Codex。聊天工具使用其启动目录里的项目配置，也可在 **Settings → MCP servers** 中用 `dyontop agent mcp --project <项目根目录> --import-dir <资料目录>` 指定项目和资料目录。 [工作区工具](14-agent-workspace.md) · [混合数据源](15-mixed-sources.md)

## 新建项目

点击 **项目** 旁的 **+**，用 **创建新项目** 填写名称和位置，或在 **浏览文件夹** 中新建并选择一个文件夹。空文件夹会自动生成可以直接打开的动态本体项目：

```text
dyontop.json                    项目清单
README.md                       文件说明和下一步
.gitignore                      忽略 Studio 草稿
data/                           CSV、文档和 RDF 资料
ontology/model.ttl              本体，含一个可改名的 Asset 类
ontology/read.obda              空的读取映射
ontology/database.properties    内存 DuckDB 连接
ontology/facts.nq               一个可删除的示例对象
ontology/shapes.ttl             SHACL 约束
ontology/query.rq               默认查询
```

内存 DuckDB 让图谱和 SPARQL 无需外部数据库即可运行。之后在 **项目配置** 中换成实际数据库，并补充读取映射。

选择 **添加 Git 项目** 时，空文件夹会初始化 Git，并把上述文件放进首次提交。文件夹已有内容时，Studio 先询问是否初始化 Git，已有文件保持不变且不会被提交，也不生成项目文件。已按普通文件夹添加的项目可以再次选择 **添加 Git 项目** 升级。已存在的 `.git` 不会被改动。

## 项目首页

标签栏最左侧固定有 **首页**。打开后它是一个置顶标签，关闭后入口留在原处。没有打开任何标签的工作区直接显示首页。

- **从一个想法开始**：描述业务，或选用设备维保、订单审批、库存补货等示例，再点 **让 AI 起草**。Studio 打开聊天并填入提示词，由用户检查后发送。智能体先给出建议，确认后只暂存草稿，再由用户点 **一键发布**。
- **一步步搭建**：依次进入模型、数据源、对象数据和动作。
- **让 AI 协助这个项目**：使用与聊天提示相同的预设。

还没有 `dyontop.json` 的项目可以在首页生成起始文件或加载设备维保示例，已有文件保持不变。

首页和工作台打开的聊天使用 **设置 → 智能体** 中的默认智能体。网页版把这项设置保存在所连接的服务端，对连接到它的所有浏览器生效。

工作台首次打开时显示 **本体 → 模型**，再次打开时回到上次的页面。**数据源** 只列真正的数据：项目连接的数据库、资料文件和非空的事实文件。README 和 `dyontop.json` 登记的本体、映射、动作、函数等文件不列，同一个数据库只列一次，所以新项目这里是空的。智能体的 `workspace_sources_list` 使用同一规则。自动生成的条目即使已写入清单也按此规则隐藏，下次在页面保存时从清单移除。空页面可以直接添加数据，或让智能体准备示例数据。

在模型中选中一个类，点 **探索该类实例**，**对象数据** 会按类列出对象和总数，此时搜索框只在这个类里找。直接搜索类名效果相同。数据只在所接入的另一个本体里的类，会到那边读取，并显示它们和本项目对象的关系。

模型图的关系线只走水平和垂直方向，绕开卡片并彼此错开，拖动卡片时重新走线（`modeler/edge-router.ts`）。缩小时卡片只显示类名，线的粗细和箭头大小不随缩放变细。选中的类或关系用蓝色突出并写出关系名，鼠标移到卡片或线上时只突出相关的关系。放大到六成以上显示全部属性和关系名。**自动排列** 重新摆放所有类并保存位置，不产生草稿。

列表按数据库、表格文件、图谱、文档分组，每类用固定的图标和颜色。选中项目里的表格、图谱或文档后，页面直接显示它的介绍和前几行内容。项目内的 DuckDB 直接显示表和第一张表的内容，数据库服务器和远端端点要点 **检查数据** 才会连接。介绍来自 `dyontop-sources.json` 中该数据的 `description`，由登记数据的智能体或用户填写，Studio 不自动生成。没有介绍时，可以点 **让智能体写一段**，或在 **编辑** 里自己填。智能体在页面打开期间新增的数据和介绍会自动出现。

每份数据标有 **已接入**、**未生效** 或 **未接入**，**接入情况** 卡片画出它到本体的路线。路线上每一块都能点开：表显示内容，映射显示列与属性的对应，脚本显示导入语句，流程步骤显示规则，类可以跳到模型并选中。引擎只依据项目里的文件判断（`SourceUsage.java`）：

| 路线 | 依据 |
| --- | --- |
| 导入数据库后映射 | 项目内 `.sql` 脚本写明把该文件导入某张表，且已发布的映射读取这张表 |
| 表映射、直接映射 | 已发布映射的 SQL 读取该表或该文件 |
| 写进项目事实 | 图谱文件的语句也在事实文件中 |
| 作为出处 | 事实的 `prov:wasDerivedFrom` 指向该文档 |
| 加工流程 | `.dyontop/pipelines/` 中以该数据为起点的流程。草稿、未应用和待发布的流程标为未生效，应用后文件或流程又改过时提示重新应用 |

判断时只打开项目内的 DuckDB，不连接数据库服务器。没有这些依据时显示未接入，并给出接入步骤和 **让智能体接入**。

智能体提交的加工流程草稿显示在 **数据加工** 页顶部，用文字列出每条路线的步骤。**先采用，看看结果** 只替换流程定义，**采用并应用到本体** 接着应用它。

应用表格流程时（`PipelineConnector.java`）：

1. 按预览的规则检查每一行。缺必填值、不符合校验或人工修改已过期的行不放入，留在 **待检查**。标识列有重复值时停止。
2. 把起点文件的行复制到项目的 DuckDB 文件，表名为 `pipeline_<流程>_<步骤>`，表注释记录来源。只替换同一流程建过的表。项目还使用内存 DuckDB 时，新建 `data/project.duckdb` 并更新连接设置。
3. 清洗规则写入项目的 lenses 文件，其他流程和手写的规则保留。
4. 映射和缺少的类存为草稿，由用户一键发布。映射没有变化时只更新数据，立即生效。

项目使用数据库服务器、项目外的数据库文件或 R2RML 映射时不接入，并说明原因。需要逐行检查的文件最多 5 万行。文档和图谱流程只写入核对通过的事实。

从文档抽取的事实保存在 `.dyontop/pipelines/<流程>.extraction.json`（`ExtractionStore.java`），记录抽取者、时间、说明和文档摘要值。在 **接入情况** 里点 **抽取** 或 **人工核对** 查看。

- 智能体用 `workspace_pipeline_extract` 提交对象、关系和数值。引擎核对每条原文确实在同一段文档中，并符合本体的类、定义域、值域和数据类型，不合格的条目连同原因退回。没有符合本体的内容时只提交说明。
- 内置规则只识别“甲 关系名 乙”的句子，文档或本体变化后自动重找。智能体提交的结果保留到下次提交，文档变化时页面提示重新抽取。
- 决定按内容保存，重新抽取同样的事实时不会丢失或错位。
- 面板默认 **按对象看**：每个对象一张小表，左列是属性或关系及其在本体里的说明，右列是值。也可以切换为 **三元组** 列表。点名称前的箭头显示原文，对应的值会标出来（`ExtractedFacts.tsx`）。
- 智能体一次最多提交 200 个对象、600 条关系和属性值。超出的部分和重名而无法判断的对象会在返回结果里说明。
- 只有名称和类都相同才会并入已有对象。多条流程描述同一对象时，撤掉其中一条的内容会保留其他流程的事实和出处。

### 默认通过

智能体的结果默认直接使用，用户发现错误再改：

- 通过原文核对的事实直接写入，每条都能 **撤掉** 或 **放回**。撤掉对象时，依赖它的关系和数值一起撤掉。撤掉的事实不会被再次写入。智能体提交更正后的完整列表时，旧列表独有的事实自动撤掉。
- 智能体提交的加工流程直接采用并应用，上一版保存在 `<流程>.pipeline.previous.json`，在 **数据加工** 页点 **恢复上一版** 换回。
- 本体、映射、函数和动作的修改仍等用户点 **一键发布**，业务数据变更仍走动作确认。

在抽取面板或 **数据加工** 页点 **改为先让我确认**，会在 `.dyontop/review.json` 写入 `confirmEach: true`，此后恢复逐项确认。

```json
{
  "id": "courses-csv",
  "label": "课程",
  "description": "教务处导出的每学期开课清单。一行是一门课在一个学期的开课记录。",
  "category": "structured-file",
  "adapter": "duckdb-file",
  "enabled": true,
  "config": {"path": "data/courses.csv", "format": "csv", "header": true}
}
```

## 一键发布

智能体或编辑器保存的修改先进入草稿。只要有草稿，聊天输入框上方、首页、右侧面板和工作台顶部都会出现同一个发布条，列出包含几个类、动作和函数。

- **一键发布**：先发布本体，再发布函数和动作。点击就是用户确认，没有第二个对话框。任何一步失败时，项目和草稿恢复到发布前的样子，并说明原因。
- **撤销**：恢复发布前的文件和草稿。发布后文件又被修改过，或已有新的草稿时不再撤销。撤销记录在 Studio 服务重启后失效。
- **先看看**：打开模型或动作页面查看内容。
- **丢弃**：再次确认后删除全部草稿。

草稿只和它替换的文件比较冲突，所以本体和动作可以分别生成、先后发布。动作编译时按列名生成的租户、主键和版本属性，若本体中还没有，发布时自动补上声明。其他未知的类或属性仍会阻止发布，`workspace_function_action_propose` 会用 `readyToPublish` 和 `publishBlocker` 提前告诉智能体。

新项目模板带有一个示例对象。模型不再包含 `Asset` 类，且 `facts.nq` 仍是模板原文时，发布会清空这个示例。

数据加工流程的草稿仍在 **数据加工** 页单独采纳。

## 一个本体连接多个数据库

在 **数据源 → 添加数据** 中登记的 PostgreSQL、MySQL、MariaDB、DuckDB 和 SQLite 可以与项目数据库一起查询。数据留在原处，每次查询时读取，原库更新后下一次查询就能看到，不需要导出或同步。

映射用数据源的名字引用表。名字由数据源 ID 得到，`workspace_sources_list` 的 `sqlPrefix` 给出完整前缀：

```text
source   SELECT s.id, s.name, e.score
         FROM school_pg.public.student s JOIN grades_db.grades.enrolment e ON e.student_id = s.id
```

Ontop 连接内存中的 DuckDB，DuckDB 以只读方式挂载这些数据库（`AttachedDatabases.java`）。首次使用某种服务器时会下载 DuckDB 官方扩展，保存在 `engine-data/duckdb-extensions`。

- 只连接映射用到的数据库。某个库停机时，用到它的项目查询会报错，恢复后自动重连。没有被映射引用的库不受影响，也不影响别人。
- 服务器连接在查询之间保持（`SharedDatabaseConnections.java`），DuckDB 和 SQLite 文件只在查询时打开，原来的程序可以照常写入。
- 不同库中的对象用相同的 IRI 才会合并为一个。
- 映射的 SQL 使用 DuckDB 语法。项目数据库是 PostgreSQL 或 MySQL 时，只要映射引用了其他库，整个映射都按 DuckDB 语法执行。
- PostgreSQL 的筛选条件在原库执行。MySQL 默认不区分大小写，为避免多返回行，筛选在读取后进行，大表会较慢。确认不受影响时，可以在该数据源的 `config` 中写 `"filterPushdown": true`。
- 动作写入 `server.properties` 中 `jdbc.url` 指定的一个 PostgreSQL，它可以是项目数据库，也可以是这里登记的数据库。动作服务只使用映射中单独读取该库的部分。
- 映射用一条 SQL 跨库汇总时，Ontop 默认不知道各列的类型。可以在 `database.properties` 中加 `ontop.allowRetrievingBlackBoxViewMetadataFromDB=true`，让它在启动时向数据库询问。

密码不写入项目。勾选 **记在这台电脑上** 后，保存在 Studio 数据目录的 `engine-data/source-passwords.json`，只有当前系统用户可读，智能体会话和重启后的 Studio 都能使用。不勾选时只用于当前会话。删除数据源会一并删除保存的密码。

## 连接另一个本体或外部 SPARQL 端点

动态本体可以查询别的 SPARQL 端点，也可以被别的动态本体查询。两边都用标准 SPARQL 协议，数据留在各自的位置，查询时才去问。

接入：**数据源 → 添加数据 → 图谱 → SPARQL 端点，或另一个动态本体**，填写地址。需要登录时填用户名和密码，或者只填令牌，远程地址要用 HTTPS。保存后页面列出对方的类和关系，查询中直接写对方的类和属性就会用到它。

开放：**本体 → 查询 → 开放给别人查询**，点 **打开** 得到地址。默认只有本机能连。勾选 **允许其他电脑连接** 后，同一网络中的电脑不需要密码就能读取。服务由 Ontop 自带的 `endpoint` 提供，只能读。发布或撤销后自动用新版本重启，地址不变。Studio 重启后需要重新打开。

两边名字不同时，在本体中写明对应关系，查询时自动换成对方的名字：

```turtle
:Student  owl:equivalentClass    other:Person .
:name     owl:equivalentProperty other:fullName .
```

同一个对象在两边的编号规则不同时，在该数据源的 `config` 中写 IRI 前缀的对应关系：

```json
"sameAs": [{ "here": "https://example.org/school/student/", "there": "https://library.example.org/person/" }]
```

跨来源的连接由 RDF4J 自带的联邦引擎 [FedX](https://rdf4j.org/documentation/programming/federation/) 完成。Studio 的代码只做下面几件事：

- `StudioFederation.java` 先看查询用到哪些类和属性，只向端点询问有没有这些词。只涉及本项目的查询不经过 FedX，对方停机也不受影响。
- `StudioFederationStrategy.java` 把筛选和带条件的 `OPTIONAL` 交给 RDF4J 的标准实现。FedX 5.1.6 处理这两类时会丢列、按写法比较数字或多出空行。
- `StudioRenamedRepository.java` 换成对方的名字。

`StudioFederationTest` 用 50 多条查询比较“数据分在两处”和“数据在同一个库”的答案。升级 RDF4J 时先看这个测试，FedX 修复后可以去掉对应的处理。

使用时注意：

- 跨来源查询会把有关对象的 IRI，以及部分筛选值发给对方。不适合外传的编号不要和外部端点连接。
- 每次最多等 30 秒。先用条件或 `VALUES` 缩小范围会快很多。`FILTER NOT EXISTS`、`EXISTS` 和 `:knows*` 会逐个对象去问，范围大时容易超时。
- 两个来源都有的同一条事实各算一次，计数要写 `COUNT(DISTINCT …)`，页面会提示。
- 像 `(:a|:b)+` 这样混用多种关系的连续查找不能跨来源，会直接提示，不返回不完整的结果。
- 开放出去的是项目自己的数据，不包括它又接入的端点。需要哪个本体的数据，就直接接入哪个。两个本体可以互相接入。
- Neo4j 目前只能预览，不能和项目一起查询。

## 导出全部三元组，接推理机

Ontop 按 OWL 2 QL（DL-Lite 家族）改写查询，子类、子属性、定义域和值域会自动推出，传递关系、属性链和用“满足某条件”定义的类推不出来。需要这些时，把整张图物化成一个文件，交给外部推理机。

| 入口 | 用法 |
| --- | --- |
| 界面 | **本体 → 查询**，点右上角 **导出全部三元组**，选 Turtle、N-Triples 或 RDF/XML，完成后可下载 |
| 命令行 | `dyontop workspace materialize --project <目录> [--out 文件]` |
| 智能体 | `workspace_materialize` |
| HTTP | 打开 **开放给别人查询** 后，对该地址执行 `CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }`，只有数据，不含本体定义 |

- 默认写到 `.dyontop/exports/triples.ttl`，该目录不进 Git，也不会被当成数据源。扩展名决定格式，末尾加 `.gz` 则压缩。
- 文件开头是本体，后面是数据。两者要在同一个文件里：缺少声明时，OWL 工具会把对象之间的关系当成注释，推理结果为空。通过 HTTP 取数据时，需要自己把本体拼在前面。
- 包含所有数据库、表格流程和事实文件的内容，以及 Ontop 能推出的结论。不包含接入的其他 SPARQL 端点，结果中会列出它们的名字。
- 内容是导出那一刻的快照。推理机得出的新结论不会自动回到项目，可以作为图谱文件重新接入。

由 Ontop 自带的物化器完成（`StudioTriples.java`）。已用 ELK 0.6.0 核对：39.5 万条三元组，用存在限制和属性链定义的两个类，实例数与手写 SPARQL 相同。

## 考题

**考题** 页保存业务人员会问的问题，用来检查本体设计得对不对。每道题有问题、SPARQL 和存题时的答案，存在项目根目录的 `dyontop-questions.json`，可以随项目一起提交。

- 加题：在 **查询** 页运行后点 **存为考题**，或点 **让智能体出题**。智能体用 `workspace_question_save` 保存，用 `workspace_questions` 重跑。
- 打开页面、发布或撤销之后自动重跑。答案有变化时，标签上显示题数，题目里列出少了和多了哪些行。是有意修改就点 **新答案是对的**，否则点 **答案不对，让智能体改**。
- 比较时不看行的顺序，`1.5` 和 `1.50` 算同一个值。答案最多 200 行。使用 `LIMIT` 时要写 `ORDER BY`，否则每次取到的行可能不同。

考题和 **查询** 页的结果下方都列出这条查询用到了什么（`StudioQueryUses.java`），智能体在聊天里回答数据问题时也会附上最终的 SPARQL 和这些内容：

| 内容 | 依据 |
| --- | --- |
| 本体 | SPARQL 中写明的类和属性 |
| 数据源 | 改写后的 SQL 读取的表，以及装入这些表的文件；事实文件中符合查询条件的对象及其来源 |
| 函数 | 输出属性出现在查询中的函数 |
| 可用动作 | 目标类出现在查询中的动作，以及它执行前检查的函数。查询本身不执行动作 |
| 还没有数据 | 没有任何映射或事实提供的类和属性 |

事实文件只按类和属性匹配，所以可能列出实际没有进入答案的来源。

## 读取缓存与引擎启动

工作台的模型、动作、配置和对象数据由 Java 引擎读取。服务端按项目保留结果，并用文件的修改时间和大小判断是否变化，没有变化时直接返回。草稿、发布、撤销和在 Studio 外的编辑都会触发重新读取。项目内数据文件的预览也这样保留，**检查数据** 总是重新读取。拖动模型卡片只更新位置，不影响其他页面。

- 数据库内容可能在项目文件不变时改变，所以表结构和对象数据最多保留 5 分钟。执行动作后立即失效，**对象数据** 页的搜索按钮总是重新读取。
- 用数据库密码读取的结果只供同一会话使用。
- 打开工作台后会在后台预读模型、动作和表结构。

打开项目后，引擎进程一直运行（`engine-server.cjs`、`StudioEngineServer.java`），10 分钟不用自动退出，最多同时保留 3 个项目。查询不再重复启动 Java 和编译映射：示例项目中一次查询从约 3.7 秒降到 0.3 秒以内，重复的查询约 0.06 秒。

- 每条命令都重新读取项目文件。本体、映射或 DuckDB 文件变化后自动重新编译。数据库服务器的表结构最多沿用 5 分钟。
- 每次查询后释放 DuckDB 文件，其他程序可以照常写入。
- 使用不同数据库密码的会话不共用进程。带数据源密钥、连接动作服务或打开 ZIP 的命令仍单独启动进程，常驻引擎无法启动时也是如此。
- 智能体的 MCP 会话同样在每次调用前重新读取项目。

服务首次使用某个引擎版本时，在后台生成一份类存档，保存在 `engine-data/class-archive/`，之后每次启动少用约一半时间。存档可以随时删除，缺少时功能不受影响。

## 项目配置

`dyontop.json` 使用版本 1。文件路径相对于项目根目录，`workspace` 和各个 `files` 字段可按需填写。关联 ZIP 时，单独配置的文件覆盖 ZIP 中对应的内容。

```json
{
  "schemaVersion": 1,
  "workspace": "ontology/workspace.zip",
  "actionEndpoint": "https://actions.example.org",
  "files": {
    "ontology": "ontology/model.ttl",
    "mapping": "ontology/read.obda",
    "jdbc": "ontology/database.properties",
    "facts": "ontology/facts.nq",
    "definitions": "ontology/actions.ttl",
    "writes": "ontology/writes.yaml",
    "workflows": "ontology/workflows.yaml",
    "server": "ontology/server.properties",
    "identities": "ontology/callers.properties",
    "query": "ontology/query.rq",
    "business": "ontology/business.json"
  }
}
```

在 **动态本体 → 项目配置** 中保存路径，再用对应行的编辑按钮查看或修改文件内容。应用内输入的项目数据库密码、Action 令牌和部署密钥用于当前项目会话。数据源的密码可以选择记在本机。发布服务仍由操作者手动启动。项目配置也可随项目一同版本管理。

## 查询、导入和启动服务

- **资料导入**识别目录里的本体、映射、数据库连接和资料。发生文件选择冲突时，先在界面选择对应文件，再把结果保存为新的工作区 ZIP。
- **SPARQL 查询**对当前工作区提供代码编辑器、查询结果和 SQL 计划。支持 SELECT、ASK、CONSTRUCT 和 DESCRIBE。运行查询使用现有 Ontop 引擎。
- **服务管理**可启动当前工作区的标准 Ontop SPARQL endpoint，或使用现有 `server.properties` 启动 Dynamic Ontop Action 服务。两项服务都在本机选用可用端口。界面显示连接地址，并提供停止按钮。
- **本机试动作**：项目配置了 `server` 文件时，**本体 → 对象数据** 中选中对象后可以直接点 **启动动作**。部署文件写 `trial.tenant=<租户>` 且没有身份文件时，Studio 生成一个临时身份，拥有写映射里出现的全部角色，启动后自动连接，令牌不落盘到项目。这时对象页不再显示手工连接表单，改用别处的动作服务可在 **项目配置** 底部连接。数据库已在 **数据源** 登记并记住密码时，不再询问密码。
- 动态本体服务以部署文件为基础，优先使用项目清单指定的本体、读写映射、身份和工作流。其余部署文件路径相对于部署文件所在目录，也应位于项目中。启动后输入访问令牌，便可回到对象视图预检和执行动作。Studio 为本地部署保留独立密钥，也可在启动时输入已有密钥。 [部署和 Action 契约](09-configured-workflows.md)

Agent 可按现有权限生成配置草稿、查询本体、预览导入、编写 Action 草稿和执行预检。实际提交使用已有 Action 服务和人工确认，回执仍从事务审计读取。

Studio 使用自己的应用标识、配置、项目和缓存。Windows 的设置、会话、快捷键和 MCP 配置位于 `%APPDATA%\Dy-Ontop Studio`，后台运行库位于 `%LOCALAPPDATA%\Dy-Ontop Studio`。Linux 的安装目录为 `/opt/dyontop-studio`（包名 `dyontop-studio`），设置位于 `${XDG_CONFIG_HOME:-~/.config}/Dy-Ontop Studio`，示例和项目默认位于 `${XDG_DATA_HOME:-~/.local/share}/dyontop-studio`。Studio 内部 MCP 注册表位于 `<profile>/mcp-servers/.dyontop/bot-tools.json`（首次启动自动迁移 Studio 自己配置目录下的旧 `.orca` 子目录，不触碰宿主 `~/.orca`）。CLI 启动、账户复用和 MCP 配置限定在 Studio 及其工作区，不注入 `ORCA_*` 或 `orca` `PATH` shim，原版 Orca 可并行运行。

Chat 中的 Codex 沿用本机 `~/.codex` 的登录。Codex CLI 会在该目录新增自己的会话、数据库和缓存。Studio 不修改其中已有的配置、`AGENTS.md`、个人 Skill 和旧会话，桌面验收逐文件核对。

## 构建方式

Windows 打包使用 MSVC 和 Rust 的 `x86_64-pc-windows-msvc` 工具链，重建随包提供的命令行启动器 `dyontop-studio-cli.exe`。固定版本和各平台原始安装包的校验值记录在 [upstream.json](../../build/distribution/src/desktop-shell/upstream.json)。[上游补丁](../../build/distribution/src/desktop-shell/upstream-orca.patch)接入 Studio 工作台并设置完全隔离的应用身份、进程命名、数据目录与环境变量防火墙。Bot、会话恢复和模型选择继续由上游原生实现提供。

```sh
orca_source=$(mktemp -d)
git clone --branch v1.4.316 --depth 1 https://github.com/stablyai/orca.git "$orca_source"
git -C "$orca_source" apply "$PWD/build/distribution/src/desktop-shell/upstream-orca.patch"
cp build/distribution/src/desktop/studio-icon.png "$orca_source/resources/dyontop-studio.png"
mkdir -p "$orca_source/src/renderer/src/components/dyontop"
(cd build/distribution/src/desktop-shell/renderer && find . -type f \( -name '*.ts' -o -name '*.tsx' \) -exec install -D -m 0644 {} "$orca_source/src/renderer/src/components/dyontop/{}" \;)
(cd "$orca_source" && pnpm install --frozen-lockfile --ignore-scripts && pnpm rebuild bun)
(cd "$orca_source" && pnpm run build:packages && node config/scripts/cli-build/build-cli.mjs && node config/scripts/cli-build/verify-cli-bin.mjs --fix-executable --fix-package-json)
(cd "$orca_source" && pnpm run build:electron-vite --mode production)
npm ci --prefix build/distribution/src/desktop-shell
gh release download v1.4.316 --repo stablyai/orca --pattern orca-ide_1.4.316_amd64.deb
./mvnw -B -ntp -Pdy-ontop -pl build/distribution -am -Dmaven.test.skip=true package
python3 -B build/distribution/src/desktop-shell/package-desktop.py \
  --orca-asset orca-ide_1.4.316_amd64.deb --source "$orca_source" \
  --distribution build/distribution/target/dyontop-5.6.0-SNAPSHOT.zip \
  --jdk "$JAVA_HOME" --version '0.1.0~preview.17' --output dyontop-studio-linux-x64.deb
```

Linux 安装包使用 Debian 的安装和卸载机制。Windows 便携构建用 MSVC 编译带有 Dynamic Ontop 图标和版本资源的启动程序，将上游运行库装入独立的 `runtime` 目录。下载更新通过 Dynamic Ontop Releases。

## 独立 Web 服务模式

除桌面安装包外，Dynamic Ontop Studio 支持通过无 Electron 的 `orcad` 运行时直接提供浏览器工作台：

- 浏览器与 `orcad` 间的所有请求（含动态本体工作台 `dyontop.ontology`）复用同一套 **E2EE WebSocket RPC** 通道、每设备密钥认证和撤销机制，无需额外暴露未加密 HTTP 管理 API。
- 配对链接采用不含自定义 `orca://` 协议的裸 `base64url` 载荷（`http://<host>:<port>/web-index.html#pairing=<base64url>`）；当浏览器访问地址的端口与配对载荷一致且载荷主机为 `0.0.0.0` / `127.0.0.1` / `localhost` 时，前端自动改写为当前页面的主机名，以便同一链接在局域网/VPN 与 SSH 本地转发之间无缝使用。
- Web 模式复用纯 Node 的 `studio-engine-init.cjs` 与 `workbench-service.cjs`（`DYONTOP_ENGINE_DIR`、`DYONTOP_SHELL_DIR`），不调用服务端原生弹窗；项目 ZIP 选择、资料目录预览/导入和动作执行确认改用浏览器内对话框完成，`open` / `preview-import` / `import-workspace` 均强制 `realpath` 项目边界校验（外部资料目录须由 `DYONTOP_ALLOW_IMPORT_ROOT` 显式授权），`apply` 仍须经人工确认（`confirmed: true`）。
- 建议通过 `--bind 0.0.0.0 --port 28762 --refuse-public --web-client-root <web-dir>` 启动（仅接受回环、私有 LAN 和 Tailscale 来源），并使用独立的 `DYONTOP_STUDIO_PROFILE` 与 `DYONTOP_STUDIO_DATA` 目录与宿主机其它实例隔离。
