# Ontop 引擎问题清单

记录开发中发现的 Ontop 自身问题，供以后统一反馈给上游。随机对比的脚本以 RDF4J 内存库为参照，共 20,000 条 H2 查询，PostgreSQL 15 和 MySQL 8.0 各 5,000 条。

| 问题 | 表现 | 影响版本 | 本仓库 | 上游 |
| --- | --- | --- | --- | --- |
| 内连接丢失筛选条件 | 多返回本应被过滤的行，不报错 | 主要问题始于 5.5.0，另一处 5.4.0 已有 | 已修复 | [PR #972](https://github.com/ontop/ontop/pull/972) |
| `OPTIONAL` 右侧全为固定值且带筛选 | 查询报错 | 5.4.0、5.5.0 均有相同写法 | 已修复 | 未反馈 |
| 部分嵌套字符串函数的筛选无法生成 SQL | 查询报错 | 5.4.0、5.5.0 | 未修复 | 未反馈 |
| `ASK`、`COUNT(*)` 与多值 `VALUES` 组合 | 仅在测试模式报错，正式模式结果正确 | 当前 `version5` | 未修复 | 未反馈 |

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
