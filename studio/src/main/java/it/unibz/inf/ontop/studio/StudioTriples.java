package it.unibz.inf.ontop.studio;

import com.fasterxml.jackson.databind.node.ObjectNode;
import it.unibz.inf.ontop.injection.OntopSQLOWLAPIConfiguration;
import it.unibz.inf.ontop.materialization.MaterializationParams;
import it.unibz.inf.ontop.rdf4j.materialization.RDF4JMaterializer;
import org.eclipse.rdf4j.model.Model;
import org.eclipse.rdf4j.model.Statement;
import org.eclipse.rdf4j.model.impl.LinkedHashModel;
import org.eclipse.rdf4j.query.GraphQueryResult;
import org.eclipse.rdf4j.rio.RDFFormat;
import org.eclipse.rdf4j.rio.RDFWriter;
import org.eclipse.rdf4j.rio.Rio;
import org.eclipse.rdf4j.rio.helpers.BasicWriterSettings;
import org.semanticweb.owlapi.formats.TurtleDocumentFormat;

import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.List;
import java.util.zip.GZIPOutputStream;

/**
 * Writes the whole graph to one file with Ontop's own materializer, for reasoners and other RDF tools. The ontology comes
 * first in the same file: without its declarations OWL tools read relations between objects as mere annotations.
 */
final class StudioTriples {
    static final String FOLDER = ".dyontop/exports";

    private StudioTriples() {}

    /** Where a project keeps the export, or the file that was asked for, which has to be inside the project. */
    static Path target(Path project, String asked) throws Exception {
        if (project == null) {
            if (asked.isBlank()) throw new IllegalArgumentException("Name the file to write with --out.");
            return Path.of(asked).toAbsolutePath().normalize();
        }
        if (asked.isBlank()) {
            StudioSourceSupport.ensureProjectDirectory(project, FOLDER);
            Path ignore = project.resolve(FOLDER).resolve(".gitignore");
            if (!Files.exists(ignore)) Files.writeString(ignore, "*\n");
            return StudioSourceSupport.projectLocalFile(project, FOLDER + "/triples.ttl");
        }
        Path target = StudioSourceSupport.projectLocalFile(project, asked);
        if (!Files.isDirectory(target.getParent())) throw new IllegalArgumentException("The folder of this file does not exist.");
        return target;
    }

    static RDFFormat format(Path target) {
        String name = target.getFileName().toString().replaceFirst("(?i)\\.gz$", "");
        for (RDFFormat format : List.of(RDFFormat.TURTLE, RDFFormat.NTRIPLES, RDFFormat.RDFXML)) {
            if (format.hasFileExtension(name.substring(name.lastIndexOf('.') + 1))) return format;
        }
        throw new IllegalArgumentException("Use a file name that ends in .ttl, .nt, .rdf or .owl, optionally followed by .gz.");
    }

    static ObjectNode write(OntopSQLOWLAPIConfiguration configuration, String ontology, Path target) throws Exception {
        RDFFormat format = format(target);
        long start = System.currentTimeMillis();
        Path partial = target.resolveSibling(target.getFileName() + ".part");
        long declared = 0;
        long count = 0;
        try {
            // The newer materializer of Ontop 5.6 fails on mappings with a constant and a column that may be empty, see docs/dy-ontop/17-ontop-issues.md.
            RDF4JMaterializer materializer = RDF4JMaterializer.defaultMaterializer(configuration,
                    MaterializationParams.defaultBuilder().useLegacyMaterializer(true).build());
            try (OutputStream file = new BufferedOutputStream(Files.newOutputStream(partial), 1 << 16);
                 OutputStream out = target.toString().toLowerCase(java.util.Locale.ROOT).endsWith(".gz") ? new GZIPOutputStream(file, 1 << 16) : file) {
                // Indenting looks at the last thousand statements again for each new one, which takes longer than the queries.
                RDFWriter writer = Rio.createWriter(format, out).set(BasicWriterSettings.PRETTY_PRINT, false);
                writer.startRDF();
                Model model = model(ontology);
                model.getNamespaces().forEach(prefix -> writer.handleNamespace(prefix.getPrefix(), prefix.getName()));
                for (Statement statement : model) {
                    writer.handleStatement(statement);
                    declared++;
                }
                try (GraphQueryResult result = materializer.materialize().evaluate()) {
                    while (result.hasNext()) {
                        Statement statement = result.next();
                        if (model.contains(statement.getSubject(), statement.getPredicate(), statement.getObject())) continue;
                        writer.handleStatement(statement);
                        count++;
                    }
                }
                writer.endRDF();
            }
            Files.move(partial, target, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(partial);
        }
        return StudioRuntime.JSON.createObjectNode().put("ok", true).put("file", target.toString()).put("format", format.getName())
                .put("triples", count).put("ontologyTriples", declared).put("bytes", Files.size(target))
                .put("milliseconds", System.currentTimeMillis() - start);
    }

    private static Model model(String ontology) throws Exception {
        if (ontology.isBlank()) return new LinkedHashModel();
        try {
            return Rio.parse(new StringReader(ontology), "", RDFFormat.TURTLE);
        } catch (Exception otherSyntax) {
            var parsed = StudioSourceSupport.parseOwlOntology(ontology).orElseThrow();
            var turtle = new ByteArrayOutputStream();
            parsed.saveOntology(new TurtleDocumentFormat(), turtle);
            return Rio.parse(new StringReader(turtle.toString(StandardCharsets.UTF_8)), "", RDFFormat.TURTLE);
        }
    }
}
