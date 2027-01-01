# Ontop 引擎问题清单

记录开发中发现的 Ontop 自身问题，供以后统一反馈给上游。随机对比的脚本以 RDF4J 内存库为参照，共 20,000 条 H2 查询，PostgreSQL 15 和 MySQL 8.0 各 5,000 条。

| 问题 | 表现 | 影响版本 | 本仓库 | 上游 |
| --- | --- | --- | --- | --- |
| 内连接丢失筛选条件 | 多返回本应被过滤的行，不报错 | 主要问题始于 5.5.0，另一处 5.4.0 已有 | 已修复 | [PR #972](https://github.com/ontop/ontop/pull/972) |
| 按唯一确定的对象分组时多出一行 | 子查询 `GROUP BY ?s`，外层又把 `?s` 定为一个固定值，且没有匹配数据时，多返回一行 `COUNT` 或 `AVG` 为 0 的结果，不报错 | 当前 `version5` | 已修复，`NormalizationTest.testAggregationWithGroundGroupingVariable` | 未反馈 |
| 并发查询偶尔报错 | 两条查询同时第一次用到某种数据类型，报 `value already present` 或 `Multiple entries with same value` | 当前 `version5` | 已修复，`TypeConstantDictionaryTest` | 未反馈 |
| 新版物化器报错 | `ontop materialize` 遇到“SQL 中有固定值，且用到的列可能为空”的映射时失败，见下文 | 当前 `version5` | 未修复，改用 `--legacy` 对应的旧版物化器 | 未反馈 |
| DuckDB 的日期变成时间戳 | 表中的日期和事实文件中的日期一起返回时，写成 `2026-11-15 00:00:00.0` | 当前 `version5` | 已修复 | 未反馈 |
| `OPTIONAL` 右侧全为固定值且带筛选 | 查询报错 | 5.4.0、5.5.0 均有相同写法 | 已修复 | 未反馈 |
| 部分嵌套字符串函数的筛选无法生成 SQL | 查询报错 | 5.4.0、5.5.0 | 未修复 | 未反馈 |
| `ASK`、`COUNT(*)` 与多值 `VALUES` 组合 | 仅在测试模式报错，正式模式结果正确 | 当前 `version5` | 未修复 | 未反馈 |


分组多一行的原因：外层的固定值下推到 `AggregationNode` 后，分组变量全部被替换掉，`GROUP BY` 随之消失，而没有 `GROUP BY` 的聚合总会返回一行。`AggregationNormalizerImpl` 已用 `SAMPLE(1) IS NOT NULL` 处理同样的情况，`AggregationNodeImpl.applyDescendingSubstitution` 漏掉了，现在用相同的办法补上。

并发报错的原因：`TypeConstantDictionaryImpl` 和 `TermFactoryImpl` 的类型表由同一仓库的所有查询共用，却用了不支持并发的 `HashBiMap` 和 `HashMap`。FedX 会同时发出多条子查询，所以跨本体查询最容易遇到。

新版物化器的最小例子：表 `o(id INTEGER PRIMARY KEY, who INTEGER, role VARCHAR NOT NULL)`，其中 `who` 可以为空，映射为

```text
target  :o/{id} a :Offering ; :role {role} .
source  SELECT * FROM o

target  :p/{who} :lecture :o/{id} .
source  SELECT * FROM o WHERE role = 'LECTURE'
```

新版把读同一张表的映射合并成一条 SQL，减少扫描次数。第二条映射既有固定值又要排除空值，归为 `FilterMappingEntryCluster`。空值条件化简掉之后，它经 `asSimpleMappingEntryCluster()` 当成“全是变量”的普通映射参与合并，`AbstractMappingEntryCluster.unify` 把固定值强制转换成 `Variable`，报 `ClassCastException`。把 `who` 改成 `NOT NULL` 就正常。

还有一个独立的问题：只有第二条映射，且读到的最后一行 `who` 为空时，报 `NoSuchElementException`。这一行不产生三元组，而 `hasNext()` 只看还有没有行，`OnePassMaterializedGraphResultSet.next()` 于是去取下一组映射，此时已经没有了。

旧版逐个类和属性单独查询，不做合并，上面的例子都正常。

`core/model` 的 JUnit 4 测试没有被 Maven 运行，因为该模块只引入了 JUnit 5 引擎。单独运行时有两项失败（`CQCUtilitiesTest.testSemanticContainment_5`、`IRITemplateCompatibilityTest.test15`），与上述修改无关。

## `OPTIONAL` 右侧全为固定值且带筛选

`:title` 在图中只有一个事实时，下面的查询会报错。`FILTER NOT EXISTS` 也会触发。

```sparql
SELECT ?p ?t { ?p a :Person . OPTIONAL { ?f :title ?t . FILTER (LCASE(?t) = "solo") } }
```

测试模式报 `ConstructionNode: substitution redefines a variable it is using`，正式模式多数报 `Only DBFunctionSymbols must be provided to a SQLTermSerializer`。

`LeftJoinNormalizerImpl` 提升右侧固定值时，把 `t` 定义为 `IF(LCASE(t) = "solo", "Solo")`，条件中的 `t` 没有替换成固定值。修复后先将固定值代入条件，左侧已有的变量转为等值条件，与同一方法中右侧含数据表时的处理一致。

H2 随机对比中，测试模式的报错减少 466 条，正式模式减少 299 条，没有查询变差，原本正确的查询生成的 SQL 不变。回归测试为 `NormalizationTest` 的 `testLeftJoinConstantRightChildWithCondition` 和 `testLeftJoinConstantRightChildSharedVariable`。

## 部分嵌套字符串函数的筛选无法生成 SQL

20,000 条中有 2 条，报 `Only DBFunctionSymbols must be provided to a SQLTermSerializer`。

```sparql
SELECT (COUNT(*) AS ?cnt) {
  ?s :city ?c . BIND(LCASE(?c) AS ?f)
  FILTER ((CONTAINS(CONCAT(?f, ?c), "A") && (REPLACE(?c, "a", "b") = "geometry")) || STRSTARTS(REPLACE(?c, "a", "b"), "s"))
  FILTER (UCASE(?f) != "Alpha")
}
```

## `ASK`、`COUNT(*)` 与多值 `VALUES` 组合

20,000 条中有 30 条，测试模式的结构检查报 `does not project exactly all the variables of the UNION node`。正式模式不做这项检查，这 30 条的结果均正确。

```sparql
ASK { ?s :name ?n . ?s :kind ?d . VALUES ?w { "Geometry" "staff" "X" } }
```

## RDF4J FedX 5.1.6

跨来源查询用的是 RDF4J 的 FedX。下面的问题用 `StudioFederationTest.answersLikeOneStore` 对照单库答案发现，都需要至少两个来源参与查询。处理在 `StudioFederationStrategy.java`，没有改 FedX 本身。

| 问题 | 最小例子 | 原因 | 现在的处理 |
| --- | --- | --- | --- |
| 结果少一列 | `?s a :Pupil ; :label ?n ; lib:has ?b FILTER(?n = 'Ann')`，`?n` 为空 | `FilterOptimizer` 把常量填进 `ExclusiveGroup`，普通执行路径没有把 `boundFilters` 加回结果 | 不让 FedX 拆筛选 |
| 数字少返回行 | `FILTER(?a = 12)` 找不到 `12.0` | 同上，把“相等”变成了“写法相同” | 同上 |
| 文字含引号或反斜杠时报错 | `FILTER(?n != "O'Brien")` | `FilterUtils.appendLiteral` 没有转义。带语言标记的文字也会写成 `@Optional[en]^^…`（读源码发现，未单独测试） | 这类值不发给来源 |
| `OPTIONAL` 多出空行 | `OPTIONAL { ?s lib:has ?b . ?b lib:title ?t FILTER(?t = 'Two') }` | 条件逐行判断，每个不符合的右侧行都输出一次空行 | 用 RDF4J 标准的左连接 |
| 连续查找提前停止 | `<http://p/1> (:knows\|lib:has)+ ?o`，45 行只返回 4 行 | 单一关系的路径正确，多种关系时出错，具体原因还没查清 | 提示不支持 |
