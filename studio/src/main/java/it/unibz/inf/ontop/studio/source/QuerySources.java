package it.unibz.inf.ontop.studio.source;

import com.fasterxml.jackson.databind.node.ArrayNode;
import it.unibz.inf.ontop.studio.StudioSourceSupport;
import org.eclipse.rdf4j.model.Model;
import org.eclipse.rdf4j.model.Resource;

import java.nio.file.Path;
import java.util.Set;

/** Finds the data sources behind a query. Reads the project once and can then explain several queries. */
public final class QuerySources {
    private final SourceUsage usage;

    public QuerySources(Path root, Path dataDir) throws Exception {
        usage = SourceUsage.read(root, dataDir, StudioSourceSupport.json());
    }

    public Model facts() { return usage.facts(); }

    public ArrayNode of(String plan, Set<Resource> subjects) { return usage.behind(plan, subjects); }
}
