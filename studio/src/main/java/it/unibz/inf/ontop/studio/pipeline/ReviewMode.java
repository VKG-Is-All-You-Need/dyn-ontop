package it.unibz.inf.ontop.studio.pipeline;

import it.unibz.inf.ontop.studio.StudioSourceSupport;

import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;

/**
 * Whether results of an agent are used right away. That is the default: facts that were checked against the text are
 * added, and pipelines are applied. The user can undo both. A project can ask for a review first in .dyontop/review.json.
 * Changes of the ontology itself always wait for the user to publish.
 */
public final class ReviewMode {
    public static final String FILE = ".dyontop/review.json";

    private ReviewMode() {}

    public static boolean automatic(Path projectRoot) {
        try {
            Path file = StudioSourceSupport.projectLocalFile(projectRoot, FILE);
            return !Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)
                    || !StudioSourceSupport.json().readTree(StudioSourceSupport.readProjectBytes(file, 4096)).path("confirmEach").asBoolean(false);
        } catch (Exception unreadable) {
            return false;
        }
    }
}
