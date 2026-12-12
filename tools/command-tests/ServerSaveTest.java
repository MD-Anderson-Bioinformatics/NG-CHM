package mda.ngchm.servlet;

import java.io.File;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.zip.ZipFile;
import javax.servlet.http.HttpServlet;
import org.apache.catalina.Context;
import org.apache.catalina.startup.Tomcat;
import org.json.simple.JSONValue;
import org.json.simple.parser.JSONParser;

/** Tests real servlet POSTs against disposable files on a loopback-only Tomcat. */
public class ServerSaveTest {
  private static final String ID = "Textile & Co";
  private static final String CONFIG = "{\"data_configuration\":{\"map_information\":{\"name\":\"Display\",\"read_only\":\"N\"}}}";
  private static final String DATA = "{\"values\":[\"original 東京\"]}\n";
  private static final String EDITED_CONFIG = CONFIG.replace("Display", "Edited café");
  // JSON.stringify can express exactly this integer even though it exceeds a Java long.
  private static final String EDITED_DATA = "{\"values\":[\"Zürich\",100000000000000000000]}";
  private static final String BOTH = "{\"mapConfig\":" + JSONValue.toJSONString(EDITED_CONFIG)
    + ",\"mapData\":" + JSONValue.toJSONString(EDITED_DATA) + "}";
  private static final String TILE = "dl1/s/s.1.1.tile";
  private static final String NESTED = "assets/mapConfig.json";
  private static final byte[] BINARY = { 0, (byte) 0xff, (byte) 0x80, 1 };
  private static final String COMPLETE_ZIP = "application/vnd.ngchm+zip";
  private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
  private static final JSONParser JSON = new JSONParser();

  private final Path root;
  private final Path map;
  private String server;

  private ServerSaveTest(Path work) throws Exception {
    root = Files.createDirectory(work.resolve("maps"));
    map = createMap(ID, CONFIG);
    Path missingData = createMap("NoData", CONFIG);
    Files.delete(missingData.resolve("mapData.json"));
    write(map, TILE, BINARY);
    write(map, NESTED, bytes("{\"nested\":true}\n"));
    write(map, "tn.png", BINARY);
  }

  public static void main(String[] args) throws Exception {
    Path work = Path.of(args[0]);
    ServerSaveTest test = new ServerSaveTest(work);
    Tomcat tomcat = new Tomcat();
    tomcat.setBaseDir(Files.createDirectory(work.resolve("tomcat")).toString());
    tomcat.setPort(0);
    tomcat.getConnector().setProperty("address", "127.0.0.1");
    Context context = tomcat.addContext("", Files.createDirectory(work.resolve("webroot")).toString());
    test.register(context, ZippedMap.class);
    test.register(context, GetTile.class);
    int failures;
    try {
      tomcat.start();
      test.server = "http://127.0.0.1:" + tomcat.getConnector().getLocalPort();
      failures = run("complete export returns edited descriptors, tiles and untouched nested files", test::exportBoth)
        + run("inventory lists physical tile paths without copying map data", test::tileInventory)
        + run("tile endpoint distinguishes absent tiles and legacy tile names", test::tileStatus)
        + run("legacy config-only export leaves on-disk data and nested config bytes intact", test::exportLegacy)
        + run("incomplete export does not return a successful archive", test::rejectIncomplete);
    } finally {
      tomcat.stop();
      tomcat.destroy();
    }
    if (failures != 0) throw new AssertionError(failures + " server save test(s) failed");
  }

  private void register(Context context, Class<? extends HttpServlet> servlet) throws Exception {
    String name = servlet.getSimpleName();
    HttpServlet instance = Boolean.getBoolean("ngchm.test.baseline")
      ? servlet.getConstructor().newInstance()
      : servlet.getDeclaredConstructor(File.class).newInstance(root.toFile());
    Tomcat.addServlet(context, name, instance);
    context.addServletMappingDecoded("/" + name, name);
  }

  private void exportBoth() throws Exception {
    var response = post("ZippedMap", ID, "application/json", BOTH);
    check(response.statusCode() == 200, "complete export HTTP success");
    check(response.headers().firstValue("Content-Type").orElse("").equals(COMPLETE_ZIP), "complete-descriptor acknowledgement");
    check(response.headers().firstValueAsLong("Content-Length").orElse(-1) == response.body().length, "complete length");
    Map<String, byte[]> archive = unzip(response.body());
    check(Arrays.equals(entry(archive, "mapConfig.json"), bytes(EDITED_CONFIG)), "edited config bytes in archive");
    check(Arrays.equals(entry(archive, "mapData.json"), bytes(EDITED_DATA)), "edited data bytes in archive");
    check(Arrays.equals(entry(archive, TILE), BINARY), "tile bytes preserved");
    check(Arrays.equals(entry(archive, "tn.png"), BINARY), "thumbnail bytes preserved");
    check(Arrays.equals(entry(archive, NESTED), bytes("{\"nested\":true}\n")), "nested config bytes preserved");
    check(archive.size() == 5, "no unrelated maps or files in archive");
    check(Files.readString(map.resolve("mapConfig.json")).equals(CONFIG), "export is not a config write");
    check(Files.readString(map.resolve("mapData.json")).equals(DATA), "export is not a data write");
  }

  private void tileInventory() throws Exception {
    String legacyTile = "dl2/d/d.1.2.bin";
    write(map, legacyTile, BINARY);
    try {
      var request = HttpRequest.newBuilder(URI.create(server + "/ZippedMap?map=" + encode(ID) + "&inventory=tiles"))
        .timeout(Duration.ofSeconds(5)).GET().build();
      var response = HTTP.send(request, HttpResponse.BodyHandlers.ofString());
      check(response.statusCode() == 200, "tile inventory HTTP success");
      check(response.headers().firstValue("Content-Type").orElse("").startsWith("application/json"), "JSON inventory content type");
      var entries = (java.util.List<?>) JSON.parse(response.body());
      check(entries.size() == 2 && entries.contains(Map.of("filename", ID + "/" + TILE, "uncompressedSize", (long) BINARY.length))
        && entries.contains(Map.of("filename", ID + "/" + legacyTile, "uncompressedSize", (long) BINARY.length)),
        "inventory lists modern and legacy tile paths and byte lengths, not descriptors or arbitrary assets");
    } finally {
      Files.delete(map.resolve(legacyTile));
    }
  }

  private void tileStatus() throws Exception {
    Path legacy = map.resolve("dl1/s/s.1.2.bin");
    Files.write(legacy, BINARY);
    try {
      check(Arrays.equals(getTile("s.1.1").body(), BINARY), "modern tile bytes");
      var old = getTile("s.1.2");
      check(old.statusCode() == 200 && Arrays.equals(old.body(), BINARY), "legacy tile extension");
      check(getTile("s.1.3").statusCode() == 404, "absent tile returns an explicit 404");
    } finally {
      Files.delete(legacy);
    }
  }

  private HttpResponse<byte[]> getTile(String file) throws Exception {
    var request = HttpRequest.newBuilder(URI.create(server + "/GetTile?map=" + encode(ID)
      + "&datalayer=dl1&level=s&tile=" + encode(file))).timeout(Duration.ofSeconds(5)).GET().build();
    return HTTP.send(request, HttpResponse.BodyHandlers.ofByteArray());
  }

  private void exportLegacy() throws Exception {
    var response = post("ZippedMap", ID, "application/x-www-form-urlencoded", "configData=" + encode(EDITED_CONFIG));
    check(response.statusCode() == 200, "legacy export HTTP success");
    var archive = unzip(response.body());
    check(Arrays.equals(entry(archive, "mapData.json"), bytes(DATA)), "legacy export preserves original data bytes");
    check(Arrays.equals(entry(archive, NESTED), bytes("{\"nested\":true}\n")), "legacy override is restricted to the exact root descriptor");
    check(Arrays.equals(entry(archive, "mapConfig.json"), bytes(EDITED_CONFIG)), "legacy supplied config preserved as UTF-8");
  }

  private void rejectIncomplete() throws Exception {
    var missingFile = post("ZippedMap", "NoData", "application/json", BOTH);
    check(missingFile.statusCode() == 404, "missing descriptor must not return HTTP success");
    var incompleteRequest = post("ZippedMap", ID, "application/json", "{\"mapConfig\":" + JSONValue.toJSONString(CONFIG) + "}");
    check(incompleteRequest.statusCode() == 400, "missing submitted descriptor must not return HTTP success");
    var unknownMap = post("ZippedMap", "NoSuchMap", "application/json", BOTH);
    check(unknownMap.statusCode() == 404, "unknown map must not return HTTP success");
    var emptyLegacyConfig = post("ZippedMap", ID, "application/x-www-form-urlencoded", "configData=");
    check(emptyLegacyConfig.statusCode() == 400, "blank legacy override must not replace a valid descriptor");
  }

  private Path createMap(String id, String config) throws Exception {
    Path path = Files.createDirectory(root.resolve(id));
    Files.writeString(path.resolve("mapConfig.json"), config);
    Files.writeString(path.resolve("mapData.json"), DATA);
    return path;
  }

  private HttpResponse<byte[]> post(String endpoint, String id, String type, String body) throws Exception {
    var request = HttpRequest.newBuilder(URI.create(server + "/" + endpoint + "?map=" + encode(id)))
      .header("Content-Type", type).timeout(Duration.ofSeconds(5))
      .POST(HttpRequest.BodyPublishers.ofString(body)).build();
    return HTTP.send(request, HttpResponse.BodyHandlers.ofByteArray());
  }

  private Map<String, byte[]> unzip(byte[] data) throws Exception {
    var entries = new HashMap<String, byte[]>();
    Path archive = Files.createTempFile(root.getParent(), "response-", ".ngchm");
    try {
      Files.write(archive, data);
      try (var zip = new ZipFile(archive.toFile())) {
        var files = zip.entries();
        while (files.hasMoreElements()) {
          var entry = files.nextElement();
          if (!entry.isDirectory()) {
            try (var stream = zip.getInputStream(entry)) {
              entries.put(entry.getName(), stream.readAllBytes());
            }
          }
        }
      }
    } finally {
      Files.deleteIfExists(archive);
    }
    return entries;
  }

  private static byte[] entry(Map<String, byte[]> archive, String file) {
    byte[] contents = archive.get(ID + "/" + file);
    check(contents != null, "missing ZIP member: " + file);
    return contents;
  }

  private static void write(Path directory, String file, byte[] data) throws Exception {
    Path path = directory.resolve(file);
    Files.createDirectories(path.getParent());
    Files.write(path, data);
  }

  private static byte[] bytes(String text) { return text.getBytes(StandardCharsets.UTF_8); }
  private static String text(byte[] bytes) { return new String(bytes, StandardCharsets.UTF_8); }
  private static String encode(String text) { return URLEncoder.encode(text, StandardCharsets.UTF_8); }

  private static void check(boolean condition, String message) {
    if (!condition) throw new AssertionError(message);
  }

  private interface Test { void run() throws Exception; }

  private static int run(String name, Test test) {
    try {
      test.run();
      System.out.println("PASS " + name);
      return 0;
    } catch (AssertionError | Exception failure) {
      System.err.println("FAIL " + name + ": " + failure);
      return 1;
    }
  }
}
