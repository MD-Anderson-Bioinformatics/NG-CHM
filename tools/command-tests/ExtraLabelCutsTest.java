import java.lang.reflect.Method;
import java.util.HashMap;

/** Regression test for structural cut labels and extra hidden fields. */
public class ExtraLabelCutsTest {
  public static void main(String[] args) throws Exception {
    Class<?> generator = Class.forName("mda.ngchm.datagenerator.HeatmapDataGenerator");
    Method addExtra = generator.getDeclaredMethod("addExtra", String.class, HashMap.class);
    addExtra.setAccessible(true);
    HashMap<String, String> extras = new HashMap<>();
    extras.put("", "hidden");
    extras.put("gene", "annotation");
    check("", addExtra.invoke(null, "", extras));
    check("", addExtra.invoke(null, null, extras));
    check("gene|annotation", addExtra.invoke(null, "gene", extras));
    check("unmatched", addExtra.invoke(null, "unmatched", extras));
    System.out.println("ExtraLabelCutsTest PASS");
  }
  private static void check(String expected, Object actual) {
    if (!expected.equals(actual)) throw new AssertionError("expected [" + expected + "] got [" + actual + "]");
  }
}
