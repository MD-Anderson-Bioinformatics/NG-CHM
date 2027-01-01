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
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.zip.ZipFile;
import javax.servlet.http.HttpServlet;
import org.apache.catalina.Context;
import org.apache.catalina.servlets.DefaultServlet;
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
    createMap("ReadOnly", CONFIG.replace("\"N\"", "\"Y\""));
    createMap("BrokenConfig", "{invalid original configuration\n");
    Path missingData = createMap("NoData", CONFIG);
    Files.delete(missingData.resolve("mapData.json"));
    write(map, TILE, BINARY);
    write(map, NESTED, bytes("{\"nested\":true}\n"));
    write(map, "tn.png", BINARY);
  }

  public static void main(String[] args) throws Exception {
    Path work = Path.of(args[0]);
    if (args.length == 4 && args[1].equals("--serve")) {
      serveBrowser(work, Path.of(args[2]), Path.of(args[3]));
      return;
    }
    ServerSaveTest test = new ServerSaveTest(work);
    Tomcat tomcat = new Tomcat();
    tomcat.setBaseDir(Files.createDirectory(work.resolve("tomcat")).toString());
    tomcat.setPort(0);
    tomcat.getConnector().setProperty("address", "127.0.0.1");
    Context context = tomcat.addContext("", Files.createDirectory(work.resolve("webroot")).toString());
    register(context, test.root);
    int failures;
    try {
      tomcat.start();
      test.server = "http://127.0.0.1:" + tomcat.getConnector().getLocalPort();
      if (args.length == 3 && args[1].equals("--case")) {
        failures = runCase(args[2], test);
      } else {
        failures = runCase("descriptor-pair", test)
        + runCase("legacy-save-refused", test)
        + run("original save writes both descriptors without touching tiles", test::saveBoth)
        + run("missing data target rejects the entire descriptor save", test::rejectMissingData)
        + run("non-writable mapData rejects both writes", test::rejectNonWritableData)
        + runCase("save-conflict", test)
        + runCase("revision-covers-exact-bytes", test)
        + runCase("require-revision", test)
        + runCase("require-json", test)
        + runCase("require-same-origin", test)
        + run("read-only original rejects config write", test::readOnly)
        + run("submitted permission does not change the writable server map's permission", test::ignoreSubmittedPermission)
        + run("invalid descriptor JSON leaves the originals unchanged", test::rejectInvalidDescriptor)
        + run("unparseable original rejects config write without losing bytes", test::rejectBrokenOriginal)
        + run("GetDescriptor returns exact UTF-8 bytes to the viewer loader", test::readDescriptor)
        + run("descriptor reads do not require permission to list the repository", test::readWithoutListing)
        + runCase("private-staging", test)
        + runCase("reject-staging-link", test)
        + runCase("omit-staging-from-zip", test)
        + runCase("omit-staging-from-inventory", test)
        + run("complete export returns edited descriptors, tiles and untouched nested files", test::exportBoth)
        + run("inventory lists physical tile paths without copying map data", test::tileInventory)
        + run("tile endpoint distinguishes absent tiles and legacy tile names", test::tileStatus)
        + run("legacy config-only export leaves on-disk data and nested config bytes intact", test::exportLegacy)
        + runCase("legacy-export-overlapping-save", test)
        + runCase("export-invalid-config", test)
        + runCase("export-invalid-data", test)
        + runCase("export-invalid-legacy", test)
        + runCase("export-exact-json", test)
        + run("incomplete export does not return a successful archive", test::rejectIncomplete);
      }
    } finally {
      tomcat.stop();
      tomcat.destroy();
    }
    if (failures != 0) throw new AssertionError(failures + " server save test(s) failed");
  }

  private static int runCase(String name, ServerSaveTest test) {
    switch (name) {
      case "descriptor-pair": return run(name, test::readDescriptorPair);
      case "save-conflict": return run(name, test::saveConflict);
      case "revision-covers-exact-bytes": return run(name, test::revisionCoversExactBytes);
      case "require-revision": return run(name, test::requireRevision);
      case "require-json": return run(name, test::requireJson);
      case "require-same-origin": return run(name, test::requireSameOrigin);
      case "legacy-save-refused": return run(name, test::rejectLegacySave);
      case "private-staging": return run(name, test::privateStaging);
      case "reject-staging-link": return run(name, test::rejectStagingLink);
      case "omit-staging-from-zip": return run(name, () -> test.withStagedFiles(test::exportBoth));
      case "omit-staging-from-inventory": return run(name, () -> test.withStagedFiles(test::tileInventory));
      case "legacy-export-overlapping-save": return run(name, test::exportLegacyDuringSave);
      case "export-invalid-config": return run(name, () -> test.rejectInvalidExport(true, false));
      case "export-invalid-data": return run(name, () -> test.rejectInvalidExport(false, false));
      case "export-invalid-legacy": return run(name, () -> test.rejectInvalidExport(true, true));
      case "export-exact-json": return run(name, test::exportExactJson);
      default: throw new IllegalArgumentException("Unknown test: " + name);
    }
  }

  private static void serveBrowser(Path work, Path webroot, Path maps) throws Exception {
    Tomcat tomcat = new Tomcat();
    tomcat.setBaseDir(Files.createDirectory(work.resolve("tomcat")).toString());
    tomcat.setPort(0);
    tomcat.getConnector().setProperty("address", "127.0.0.1");
    Context context = tomcat.addContext("", webroot.toAbsolutePath().toString());
    Tomcat.addServlet(context, "static", new DefaultServlet()).addInitParameter("readonly", "true");
    context.addServletMappingDecoded("/", "static");
    register(context, maps.toAbsolutePath());
    try {
      tomcat.start();
      System.out.println("PORT=" + tomcat.getConnector().getLocalPort());
      System.in.read();
    } finally {
      tomcat.stop();
      tomcat.destroy();
    }
  }

  private static void register(Context context, Path root) throws Exception {
    register(context, SaveMapProperties.class, root);
    register(context, ZippedMap.class, root);
    register(context, GetDescriptor.class, root);
    register(context, GetTile.class, root);
  }

  private static void register(Context context, Class<? extends HttpServlet> servlet, Path root) throws Exception {
    String name = servlet.getSimpleName();
    HttpServlet instance = Boolean.getBoolean("ngchm.test.baseline")
      ? servlet.getConstructor().newInstance()
      : servlet.getDeclaredConstructor(File.class).newInstance(root.toFile());
    Tomcat.addServlet(context, name, instance);
    context.addServletMappingDecoded("/" + name, name);
    if (servlet == SaveMapProperties.class) context.addServletMappingDecoded("/SaveMapDescriptors", name);
    if (servlet == GetDescriptor.class) {
      var mapping = servlet.getAnnotation(javax.servlet.annotation.WebServlet.class);
      for (String path : mapping.value()) {
        if (!path.equals("/" + name)) context.addServletMappingDecoded(path, name);
      }
    }
  }

  private void rejectLegacySave() throws Exception {
    try {
      var response = post("SaveMapProperties", ID, "application/json", EDITED_CONFIG);
      check(response.statusCode() == 200 && text(response.body()).equals("false"), "unversioned save keeps the legacy refusal format");
      check(response.headers().firstValue("Content-Type").orElse("").equals("application/binary"), "legacy content type");
      check(Arrays.equals(getDescriptor("mapConfig"), bytes(CONFIG)), "legacy request leaves config unchanged");
      check(Arrays.equals(getDescriptor("mapData"), bytes(DATA)), "legacy request leaves data unchanged");
    } finally {
      Files.writeString(map.resolve("mapConfig.json"), CONFIG);
    }
  }

  private void readOnly() throws Exception {
    Path config = root.resolve("ReadOnly/mapConfig.json");
    byte[] original = Files.readAllBytes(config);
    var response = post("SaveMapProperties", "ReadOnly", "application/json", EDITED_CONFIG);
    check(response.statusCode() == 200 && text(response.body()).equals("false"), "read-only rejection");
    check(Arrays.equals(Files.readAllBytes(config), original), "permission failure leaves config bytes unchanged");
    check(Arrays.equals(Files.readAllBytes(root.resolve("ReadOnly/mapData.json")), bytes(DATA)), "permission failure leaves data bytes unchanged");
    var both = save("ReadOnly", revision("ReadOnly"), EDITED_CONFIG, EDITED_DATA);
    check(text(both.body()).equals("false"), "stored permission also rejects descriptor uploads");
    check(Arrays.equals(Files.readAllBytes(config), original), "descriptor upload preserves read-only config");
    check(Arrays.equals(Files.readAllBytes(root.resolve("ReadOnly/mapData.json")), bytes(DATA)), "descriptor upload preserves read-only data");
  }

  private void saveBoth() throws Exception {
    try {
      var request = postBuilder("SaveMapDescriptors", ID, "application/json; charset=UTF-8", envelope(revision(ID), EDITED_CONFIG, EDITED_DATA))
        .header("Origin", server).header("Sec-Fetch-Site", "same-origin").build();
      var response = HTTP.send(request, HttpResponse.BodyHandlers.ofByteArray());
      check(response.statusCode() == 200 && text(response.body()).equals("true"), "both descriptors acknowledged");
      check(Arrays.equals(getDescriptor("mapConfig"), bytes(EDITED_CONFIG)), "config readback preserves UTF-8");
      check(Arrays.equals(getDescriptor("mapData"), bytes(EDITED_DATA)), "data readback preserves UTF-8 and the large integer");
      check(Arrays.equals(Files.readAllBytes(map.resolve(TILE)), BINARY), "original tile bytes unchanged");
    } finally {
      Files.writeString(map.resolve("mapConfig.json"), CONFIG);
      Files.writeString(map.resolve("mapData.json"), DATA);
    }
  }

  private void ignoreSubmittedPermission() throws Exception {
    String attempted = EDITED_CONFIG.replace("\"N\"", "\"Y\"").replace("\"data_configuration\"",
        "\"plugin_data\":{\"read_only\":\"Y\",\"large\":100000000000000000001},\"data_configuration\"");
    try {
      var response = save(ID, revision(ID), attempted, null);
      check(text(response.body()).equals("true"), "the stored permission, not the submitted flag, allows the save");
      check(text(getDescriptor("mapConfig")).equals(attempted.replace("\"read_only\":\"Y\"}}}", "\"read_only\":\"N\"}}}")),
        "server permission is retained, with unrelated plugin data and numeric text untouched");
    } finally {
      Files.writeString(map.resolve("mapConfig.json"), CONFIG);
    }
  }

  private void rejectInvalidDescriptor() throws Exception {
    // JSON.simple normally accepts a missing colon. Browser JSON loaders do not.
    String malformed = "{\"values\" [\"not valid JSON\"]}";
    try {
      var response = save(ID, revision(ID), EDITED_CONFIG, malformed);
      check(text(response.body()).equals("false"), "reject data that the viewer cannot load as JSON");
      check(Arrays.equals(getDescriptor("mapConfig"), bytes(CONFIG)), "no partial configuration write");
      check(Arrays.equals(getDescriptor("mapData"), bytes(DATA)), "original data remains byte-identical");
    } finally {
      Files.writeString(map.resolve("mapConfig.json"), CONFIG);
      Files.writeString(map.resolve("mapData.json"), DATA);
    }
  }

  private void rejectMissingData() throws Exception {
    var response = save("NoData", revision(ID), EDITED_CONFIG, EDITED_DATA);
    check(response.statusCode() == 200 && text(response.body()).equals("false"), "missing mapData is not a writable target");
    check(Files.readString(root.resolve("NoData/mapConfig.json")).equals(CONFIG), "no partial configuration write");
    check(!Files.exists(root.resolve("NoData/mapData.json")), "no new descriptor created");
  }

  private void rejectNonWritableData() throws Exception {
    Path data = map.resolve("mapData.json");
    var permissions = Files.getPosixFilePermissions(data);
    try {
      Files.setPosixFilePermissions(data, PosixFilePermissions.fromString("r--------"));
      if (Files.isWritable(data)) return; // Privileged runners are not subject to mode bits.
      var response = save(ID, revision(ID), EDITED_CONFIG, EDITED_DATA);
      check(text(response.body()).equals("false"), "non-writable data rejects the write");
      check(Arrays.equals(getDescriptor("mapConfig"), bytes(CONFIG)), "no partial config update");
      check(Arrays.equals(getDescriptor("mapData"), bytes(DATA)), "data remains readable and unchanged");
    } finally {
      Files.setPosixFilePermissions(data, permissions);
    }
  }

  private void saveConflict() throws Exception {
    var otherConfig = CONFIG.replace("Display", "Second");
    try {
      String sourceA = revision(ID), sourceB = revision(ID);
      check(sourceA.equals(sourceB), "both sources loaded the same original revision");
      var a = save(ID, sourceA, EDITED_CONFIG, EDITED_DATA);
      check(a.statusCode() == 200 && text(a.body()).equals("true"), "complete save succeeds");
      var stale = save(ID, sourceB, otherConfig, null);
      check(stale.statusCode() == 409, "stale config-only save must conflict, got " + stale.statusCode());
      var pair = getDescriptorPair(ID);
      String next = (String) pair.get("revision");
      check(!sourceA.equals(next) && revisionHeader(a).equals(next), "complete save returns the persisted revision");
      check(EDITED_CONFIG.equals(pair.get("mapConfig")) && EDITED_DATA.equals(pair.get("mapData")), "conflict preserves both winning descriptors");
      var fresh = save(ID, next, otherConfig, null);
      check(fresh.statusCode() == 200 && text(fresh.body()).equals("true"), "fresh config-only save succeeds");
      var updated = getDescriptorPair(ID);
      check(otherConfig.equals(updated.get("mapConfig")) && EDITED_DATA.equals(updated.get("mapData")), "fresh config-only save preserves winning data");
      check(!next.equals(updated.get("revision")) && revisionHeader(fresh).equals(updated.get("revision")), "config-only acknowledgement identifies the new pair");
    } finally {
      Files.writeString(map.resolve("mapConfig.json"), CONFIG);
      Files.writeString(map.resolve("mapData.json"), DATA);
    }
  }

  private void revisionCoversExactBytes() throws Exception {
    for (String name : new String[] { "mapConfig.json", "mapData.json" }) {
      Path path = map.resolve(name);
      String initial = Files.readString(path);
      String previous = revision(ID);
      try {
        Files.writeString(path, initial + " "); // Only formatting of one descriptor changed.
        var response = save(ID, previous, EDITED_CONFIG, null);
        check(response.statusCode() == 409, "changing only the bytes of " + name + " invalidates revision");
        check(Files.readString(path).equals(initial + " "), "conflict preserves the exact changed bytes");
      } finally {
        Files.writeString(map.resolve("mapConfig.json"), CONFIG);
        Files.writeString(map.resolve("mapData.json"), DATA);
      }
    }
  }

  private void requireRevision() throws Exception {
    var response = post("SaveMapDescriptors", ID, "application/json", "{\"mapConfig\":\"{}\"}");
    check(response.statusCode() == 400, "missing revision is a bad request, got " + response.statusCode());
    check(Arrays.equals(getDescriptor("mapConfig"), bytes(CONFIG)) && Arrays.equals(getDescriptor("mapData"), bytes(DATA)), "invalid request leaves both descriptors unchanged");
  }

  private void requireJson() throws Exception {
    var response = post("SaveMapDescriptors", ID, "text/plain", "not JSON");
    check(response.statusCode() == 415, "non-JSON media is rejected before body validation, got " + response.statusCode());
  }

  private void requireSameOrigin() throws Exception {
    var request = postBuilder("SaveMapDescriptors", ID, "application/json", "{}").header("Origin", "https://example.invalid").build();
    var response = HTTP.send(request, HttpResponse.BodyHandlers.ofByteArray());
    check(response.statusCode() == 403, "out-of-policy origin is rejected before body validation, got " + response.statusCode());
    var crossSite = postBuilder("SaveMapDescriptors", ID, "application/json", "{}").header("Sec-Fetch-Site", "same-site").build();
    check(HTTP.send(crossSite, HttpResponse.BodyHandlers.ofByteArray()).statusCode() == 403, "same-site is not necessarily same-origin");
    var local = postBuilder("SaveMapDescriptors", ID, "application/json", "{}").header("Origin", server)
      .header("Sec-Fetch-Site", "same-origin").header("X-Forwarded-Host", "proxy.example.invalid")
      .header("X-Forwarded-Proto", "https").header("Forwarded", "host=proxy.example.invalid;proto=https").build();
    check(HTTP.send(local, HttpResponse.BodyHandlers.ofByteArray()).statusCode() == 400, "same-origin reaches body validation regardless of raw forwarded headers");
  }

  private String revision(String id) throws Exception { return (String) getDescriptorPair(id).get("revision"); }

  private static String revisionHeader(HttpResponse<?> response) {
    return response.headers().firstValue("X-NGCHM-Revision").orElse("");
  }

  private HttpResponse<byte[]> save(String id, String revision, String config, String data) throws Exception {
    return post("SaveMapDescriptors", id, "application/json", envelope(revision, config, data));
  }

  private static String envelope(String revision, String config, String data) {
    var envelope = new HashMap<String, String>(Map.of("revision", revision, "mapConfig", config));
    if (data != null) envelope.put("mapData", data);
    return JSONValue.toJSONString(envelope);
  }

  private void rejectBrokenOriginal() throws Exception {
    Path config = root.resolve("BrokenConfig/mapConfig.json");
    byte[] original = Files.readAllBytes(config);
    var response = save("BrokenConfig", revision("BrokenConfig"), EDITED_CONFIG, null);
    check(response.statusCode() == 200 && text(response.body()).equals("false"), "cannot establish original permissions");
    check(Arrays.equals(Files.readAllBytes(config), original), "unparseable config unchanged");
  }

  private void readDescriptor() throws Exception {
    check(Arrays.equals(getDescriptor("mapData"), bytes(DATA)), "viewer reloads the original UTF-8 data exactly");
  }

  private void readDescriptorPair() throws Exception {
    var permissions = Files.getPosixFilePermissions(root);
    try {
      Files.setPosixFilePermissions(root, PosixFilePermissions.fromString("--x------"));
      var pair = getDescriptorPair(ID);
      check(pair.keySet().equals(java.util.Set.of("mapConfig", "mapData", "revision")), "exact pair envelope keys");
      check(CONFIG.equals(pair.get("mapConfig")), "raw config object text");
      check(DATA.equals(pair.get("mapData")), "raw data text preserves UTF-8 and final newline");
      check(((String) pair.get("revision")).matches("[0-9a-f]{64}"), "lowercase SHA-256-sized revision");
    } finally {
      Files.setPosixFilePermissions(root, permissions);
    }
  }

  private Map<?, ?> getDescriptorPair(String id) throws Exception {
    var request = HttpRequest.newBuilder(URI.create(server + "/GetDescriptors?map=" + encode(id)))
      .timeout(Duration.ofSeconds(5)).GET().build();
    var response = HTTP.send(request, HttpResponse.BodyHandlers.ofByteArray());
    check(response.statusCode() == 200, "GET descriptor pair success, got HTTP " + response.statusCode());
    check(response.headers().firstValue("Content-Type").orElse("").startsWith("application/json"), "JSON pair content type");
    return (Map<?, ?>) JSON.parse(text(response.body()));
  }

  private void readWithoutListing() throws Exception {
    var permissions = Files.getPosixFilePermissions(root);
    try {
      Files.setPosixFilePermissions(root, PosixFilePermissions.fromString("--x------"));
      if (Files.isReadable(root)) return;
      check(Arrays.equals(getDescriptor("mapData"), bytes(DATA)), "descriptor is still readable by exact storage ID");
    } finally {
      Files.setPosixFilePermissions(root, permissions);
    }
  }

  private byte[] getDescriptor(String type) throws Exception {
    var request = HttpRequest.newBuilder(URI.create(server + "/GetDescriptor?map=" + encode(ID) + "&type=" + type))
      .timeout(Duration.ofSeconds(5)).GET().build();
    var response = HTTP.send(request, HttpResponse.BodyHandlers.ofByteArray());
    check(response.statusCode() == 200, "GET descriptor success");
    return response.body();
  }

  private void privateStaging() throws Exception {
    Path dedicated = createMap("StagingMap", CONFIG);
    var permissions = Files.getPosixFilePermissions(root);
    try {
      Files.setPosixFilePermissions(root, PosixFilePermissions.fromString("--x------"));
      var response = save("StagingMap", revision("StagingMap"), EDITED_CONFIG, EDITED_DATA);
      check(response.statusCode() == 200 && text(response.body()).equals("true"), "writes need no repository listing or write permission");
      Path staging = dedicated.resolve(".ngchm-save");
      check(Files.isDirectory(staging, java.nio.file.LinkOption.NOFOLLOW_LINKS), "save stages in a real reserved directory under its map");
      check(Files.getPosixFilePermissions(staging).equals(PosixFilePermissions.fromString("rwx------")), "staging directory is private");
      try (var entries = Files.list(staging)) {
        check(entries.findAny().isEmpty(), "successful save cleans its temporary files");
      }
    } finally {
      Files.setPosixFilePermissions(root, permissions);
    }
  }

  private void rejectStagingLink() throws Exception {
    Path dedicated = createMap("LinkedStaging", CONFIG);
    Path target = Files.createDirectory(root.getParent().resolve("empty-staging-target"));
    Path link = Files.createSymbolicLink(dedicated.resolve(".ngchm-save"), target);
    try {
      var response = save("LinkedStaging", revision("LinkedStaging"), EDITED_CONFIG, EDITED_DATA);
      check(text(response.body()).equals("false"), "reserved staging path cannot be a symlink");
      check(Files.readString(dedicated.resolve("mapConfig.json")).equals(CONFIG), "config stays original");
      check(Files.readString(dedicated.resolve("mapData.json")).equals(DATA), "data stays original");
    } finally {
      Files.delete(link);
    }
  }

  private void withStagedFiles(Test inspect) throws Exception {
    Path staging = map.resolve(".ngchm-save");
    write(staging, "example.tmp", bytes("harmless staged descriptor"));
    write(staging, "example/example.tile", BINARY);
    try {
      inspect.run();
      // Skipping only files is insufficient: even an inaccessible staging subtree must not affect export.
      var permissions = Files.getPosixFilePermissions(staging);
      try {
        Files.setPosixFilePermissions(staging, PosixFilePermissions.fromString("---------"));
        inspect.run();
      } finally {
        Files.setPosixFilePermissions(staging, permissions);
      }
    } finally {
      Files.delete(staging.resolve("example/example.tile"));
      Files.delete(staging.resolve("example"));
      Files.delete(staging.resolve("example.tmp"));
    }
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

  private void exportLegacyDuringSave() throws Exception {
    java.util.concurrent.CompletableFuture<HttpResponse<byte[]>> export;
    try {
      synchronized (DescriptorStore.LOCK) {
        // Hold a disposable map at the actual writer's intermediate state.
        Files.writeString(map.resolve("mapData.json"), EDITED_DATA);
        export = HTTP.sendAsync(postRequest("ZippedMap", ID, "application/x-www-form-urlencoded", ""),
          HttpResponse.BodyHandlers.ofByteArray());
        try {
          export.get(1, java.util.concurrent.TimeUnit.SECONDS);
          throw new AssertionError("legacy export read the map before the descriptor writer released its lock");
        } catch (java.util.concurrent.TimeoutException expected) {
          // The reader waits until the second descriptor has been replaced.
        }
        Files.writeString(map.resolve("mapConfig.json"), EDITED_CONFIG);
      }
      var response = export.get();
      check(response.statusCode() == 200, "legacy export completed after the save");
      var archive = unzip(response.body());
      check(Arrays.equals(entry(archive, "mapConfig.json"), bytes(EDITED_CONFIG)), "legacy export has the new config");
      check(Arrays.equals(entry(archive, "mapData.json"), bytes(EDITED_DATA)), "legacy export has matching new data");
      check(Arrays.equals(entry(archive, TILE), BINARY), "legacy export preserves tile bytes");
    } finally {
      Files.writeString(map.resolve("mapConfig.json"), CONFIG);
      Files.writeString(map.resolve("mapData.json"), DATA);
    }
  }

  private void rejectInvalidExport(boolean config, boolean legacy) throws Exception {
    String malformed = "{\"values\" [1]}";
    String body = legacy ? "configData=" + encode(malformed)
      : JSONValue.toJSONString(Map.of("mapConfig", config ? malformed : EDITED_CONFIG,
                                     "mapData", config ? EDITED_DATA : malformed));
    var response = post("ZippedMap", ID, legacy ? "application/x-www-form-urlencoded" : "application/json", body);
    check(response.statusCode() == 400, "malformed override must return HTTP 400, got " + response.statusCode());
    String type = response.headers().firstValue("Content-Type").orElse("");
    check(!type.startsWith("application/zip") && !type.startsWith(COMPLETE_ZIP), "rejection is not a ZIP acknowledgement");
    check(Arrays.equals(Files.readAllBytes(map.resolve("mapConfig.json")), bytes(CONFIG)), "original config untouched");
    check(Arrays.equals(Files.readAllBytes(map.resolve("mapData.json")), bytes(DATA)), "original data untouched");
  }

  private void exportExactJson() throws Exception {
    String config = " \n{\"label\":\"東京 café\",\"number\":100000000000000000001} \n";
    String data = "{\"value\":-123456789012345678901234567890,\"label\":\"Zürich\"}\n";
    var response = post("ZippedMap", ID, "application/json", JSONValue.toJSONString(Map.of("mapConfig", config, "mapData", data)));
    check(response.statusCode() == 200, "valid export succeeds");
    check(response.headers().firstValue("Content-Type").orElse("").equals(COMPLETE_ZIP), "modern content type");
    var archive = unzip(response.body());
    check(Arrays.equals(entry(archive, "mapConfig.json"), bytes(config)), "config bytes unchanged");
    check(Arrays.equals(entry(archive, "mapData.json"), bytes(data)), "data bytes unchanged");
    check(Arrays.equals(Files.readAllBytes(map.resolve("mapConfig.json")), bytes(CONFIG)), "original config untouched");
    check(Arrays.equals(Files.readAllBytes(map.resolve("mapData.json")), bytes(DATA)), "original data untouched");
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
    return HTTP.send(postRequest(endpoint, id, type, body), HttpResponse.BodyHandlers.ofByteArray());
  }

  private HttpRequest postRequest(String endpoint, String id, String type, String body) throws Exception {
    return postBuilder(endpoint, id, type, body).build();
  }

  private HttpRequest.Builder postBuilder(String endpoint, String id, String type, String body) {
    return HttpRequest.newBuilder(URI.create(server + "/" + endpoint + "?map=" + encode(id)))
      .header("Content-Type", type).timeout(Duration.ofSeconds(5))
      .POST(HttpRequest.BodyPublishers.ofString(body));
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
