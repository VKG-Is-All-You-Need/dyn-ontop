package it.unibz.inf.ontop.studio;

import org.eclipse.rdf4j.federated.FederationContext;
import org.eclipse.rdf4j.federated.algebra.FedXLeftJoin;
import org.eclipse.rdf4j.federated.algebra.FilterExpr;
import org.eclipse.rdf4j.federated.algebra.FilterTuple;
import org.eclipse.rdf4j.federated.algebra.NJoin;
import org.eclipse.rdf4j.federated.algebra.NUnion;
import org.eclipse.rdf4j.federated.evaluation.FederationEvalStrategy;
import org.eclipse.rdf4j.federated.evaluation.FederationEvaluationStrategyFactory;
import org.eclipse.rdf4j.federated.evaluation.SparqlFederationEvalStrategy;
import org.eclipse.rdf4j.federated.optimizer.GenericInfoOptimizer;
import org.eclipse.rdf4j.federated.structures.QueryInfo;
import org.eclipse.rdf4j.model.IRI;
import org.eclipse.rdf4j.model.Literal;
import org.eclipse.rdf4j.model.Value;
import org.eclipse.rdf4j.model.impl.BooleanLiteral;
import org.eclipse.rdf4j.query.Dataset;
import org.eclipse.rdf4j.query.algebra.And;
import org.eclipse.rdf4j.query.algebra.Compare;
import org.eclipse.rdf4j.query.algebra.Extension;
import org.eclipse.rdf4j.query.algebra.Filter;
import org.eclipse.rdf4j.query.algebra.LeftJoin;
import org.eclipse.rdf4j.query.algebra.Or;
import org.eclipse.rdf4j.query.algebra.QueryModelNode;
import org.eclipse.rdf4j.query.algebra.TupleExpr;
import org.eclipse.rdf4j.query.algebra.UnaryTupleOperator;
import org.eclipse.rdf4j.query.algebra.ValueConstant;
import org.eclipse.rdf4j.query.algebra.ValueExpr;
import org.eclipse.rdf4j.query.algebra.Var;
import org.eclipse.rdf4j.query.algebra.evaluation.QueryEvaluationStep;
import org.eclipse.rdf4j.query.algebra.evaluation.TripleSource;
import org.eclipse.rdf4j.query.algebra.evaluation.impl.EvaluationStatistics;
import org.eclipse.rdf4j.query.algebra.evaluation.impl.QueryEvaluationContext;
import org.eclipse.rdf4j.query.algebra.evaluation.impl.evaluationsteps.LeftJoinQueryEvaluationStep;
import org.eclipse.rdf4j.query.algebra.helpers.AbstractQueryModelVisitor;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Leaves the joins between sources to FedX and filters and conditional OPTIONALs to the standard evaluation of RDF4J.
 * FedX 5.1.6 answers some of those wrongly: FILTER(?n = 'Ann') loses the column ?n and compares numbers by how they are
 * written, text with a quote or backslash breaks the query, and an OPTIONAL with a condition adds empty rows.
 */
final class StudioFederationStrategy extends SparqlFederationEvalStrategy {
    private StudioFederationStrategy(FederationContext context) {
        super(context);
    }

    static FederationEvaluationStrategyFactory factory() {
        return new FederationEvaluationStrategyFactory() {
            @Override public FederationEvalStrategy createEvaluationStrategy(Dataset dataset, TripleSource source, EvaluationStatistics statistics) {
                var strategy = new StudioFederationStrategy(getFederationContext());
                strategy.setCollectionFactory(collectionFactorySupplier);
                return strategy;
            }
        };
    }

    /** Runs just before FedX would take the filters apart. */
    @Override
    protected void optimizeJoinOrder(TupleExpr query, QueryInfo queryInfo, GenericInfoOptimizer info) {
        super.optimizeJoinOrder(query, queryInfo, info);
        List<Filter> filters = new ArrayList<>();
        query.visit(new AbstractQueryModelVisitor<RuntimeException>() {
            @Override public void meet(Filter filter) {
                filters.add(filter);
                super.meet(filter);
            }
        });
        for (TupleExpr rows = query; rows instanceof UnaryTupleOperator; rows = ((UnaryTupleOperator) rows).getArg()) {
            if (rows instanceof Filter) hint(((Filter) rows).getCondition(), ((Filter) rows).getArg());
        }
        for (Filter filter : filters) {
            // The same condition, in a form FedX leaves where it is.
            ValueExpr condition = filter.getCondition();
            Or kept = new Or();
            filter.setCondition(kept);
            kept.setLeftArg(condition);
            kept.setRightArg(new ValueConstant(BooleanLiteral.FALSE));
        }
    }

    /** Sources may leave out rows the filter removes anyway. */
    private static void hint(ValueExpr condition, TupleExpr rows) {
        if (condition instanceof And) {
            hint(((And) condition).getLeftArg(), rows);
            hint(((And) condition).getRightArg(), rows);
        } else if (condition instanceof Compare && ((Compare) condition).getOperator() != Compare.CompareOp.NE) {
            ValueExpr left = ((Compare) condition).getLeftArg();
            ValueExpr right = ((Compare) condition).getRightArg();
            Var variable = left instanceof Var ? (Var) left : right instanceof Var ? (Var) right : null;
            ValueExpr other = variable == left ? right : left;
            if (variable != null && !variable.hasValue() && other instanceof ValueConstant && plain(((ValueConstant) other).getValue())) {
                hint(variable.getName(), condition, rows);
            }
        }
    }

    /** Only the part that finds the value first: FedX gives the later ones a fixed value, and their filter would miss it. */
    private static void hint(String variable, ValueExpr condition, QueryModelNode rows) {
        if (rows instanceof FilterTuple) {
            FilterTuple source = (FilterTuple) rows;
            if (source.getFreeVars().contains(variable)) source.addFilterExpr(new FilterExpr(condition.clone(), new HashSet<>(Set.of(variable))));
        } else if (rows instanceof NUnion) {
            ((NUnion) rows).getArgs().forEach(part -> hint(variable, condition, part));
        } else if (rows instanceof NJoin) {
            ((NJoin) rows).getArgs().stream().filter(part -> part.getBindingNames().contains(variable)).findFirst()
                    .ifPresent(part -> hint(variable, condition, part));
        } else if (rows instanceof LeftJoin) {
            hint(variable, condition, ((LeftJoin) rows).getLeftArg());
        } else if (rows instanceof Filter || rows instanceof Extension) {
            hint(variable, condition, ((UnaryTupleOperator) rows).getArg());
        }
    }

    /** FedX writes the value into a query without escaping it. */
    private static boolean plain(Value value) {
        return value instanceof IRI || value instanceof Literal && ((Literal) value).getLanguage().isEmpty()
                && ((Literal) value).getLabel().chars().noneMatch(c -> c < ' ' || c == '\'' || c == '"' || c == '\\');
    }

    @Override
    protected QueryEvaluationStep prepareLeftJoin(FedXLeftJoin join, QueryEvaluationContext context) {
        return join.hasCondition() ? LeftJoinQueryEvaluationStep.supply(this, join, context) : super.prepareLeftJoin(join, context);
    }
}
