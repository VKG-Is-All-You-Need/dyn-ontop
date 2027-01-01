package it.unibz.inf.ontop.iq;

import it.unibz.inf.ontop.injection.OntopModelConfiguration;
import it.unibz.inf.ontop.iq.tools.TypeConstantDictionary;
import it.unibz.inf.ontop.model.term.DBConstant;
import it.unibz.inf.ontop.model.term.RDFTermTypeConstant;
import it.unibz.inf.ontop.model.term.TermFactory;
import it.unibz.inf.ontop.model.type.TypeFactory;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import static org.junit.jupiter.api.Assertions.assertEquals;

public class TypeConstantDictionaryTest {

    /**
     * Queries reformulated at the same time may be the first ones to use a datatype.
     */
    @Test
    public void testSameConstantForConcurrentQueries() throws Exception {
        int threads = 8;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        try {
            for (int round = 0; round < 20; round++) {
                var injector = OntopModelConfiguration.defaultBuilder().enableTestMode().build().getInjector();
                TypeConstantDictionary dictionary = injector.getInstance(TypeConstantDictionary.class);
                TermFactory termFactory = injector.getInstance(TermFactory.class);
                TypeFactory typeFactory = injector.getInstance(TypeFactory.class);
                CyclicBarrier start = new CyclicBarrier(threads);
                Callable<List<DBConstant>> query = () -> {
                    List<DBConstant> constants = new ArrayList<>();
                    start.await();
                    for (int i = 0; i < 200; i++) {
                        RDFTermTypeConstant type = termFactory.getRDFTermTypeConstant(typeFactory.getLangTermType("" + (char) ('a' + i / 26) + (char) ('a' + i % 26)));
                        DBConstant constant = dictionary.convert(type);
                        assertEquals(type, dictionary.convert(constant));
                        constants.add(constant);
                    }
                    return constants;
                };
                List<Future<List<DBConstant>>> results = new ArrayList<>();
                for (int i = 0; i < threads; i++) results.add(pool.submit(query));
                List<DBConstant> expected = results.get(0).get();
                for (Future<List<DBConstant>> result : results) assertEquals(expected, result.get());
            }
        } finally {
            pool.shutdownNow();
        }
    }
}
