import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.Comparator;
import org.apache.maven.artifact.versioning.ComparableVersion;

class SortVersions {
    /** Sort one release per line using Maven's qualifier and numeric ordering. */
    public static void main(String[] args) {
        new BufferedReader(new InputStreamReader(System.in)).lines()
            .sorted(Comparator.comparing(ComparableVersion::new).thenComparing(Comparator.naturalOrder()))
            .forEach(System.out::println);
    }
}
