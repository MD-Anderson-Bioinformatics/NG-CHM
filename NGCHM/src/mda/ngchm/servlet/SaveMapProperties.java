/*******************************************************************
 * SERVLET CLASS: SaveMapProperties
 *
 * This class contains the logic necessary to save configuration data
 * for a given heat map sent from the client to the server.  JSON data
 * is received and written to the server. It is called on the client
 * side from the MatrixManager JS file.
 *
 * Argument1: response output stream containing JSON data.
 *
 * Author: Mark Stucky
 * Date: 2016
 ******************************************************************/
package mda.ngchm.servlet;

import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import static java.nio.file.LinkOption.NOFOLLOW_LINKS;
import static java.nio.file.StandardCopyOption.ATOMIC_MOVE;
import static java.nio.file.StandardCopyOption.COPY_ATTRIBUTES;
import static java.nio.file.StandardCopyOption.REPLACE_EXISTING;

import javax.servlet.annotation.WebServlet;
import javax.servlet.http.HttpServlet;
import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import org.json.simple.JSONObject;
import org.json.simple.parser.JSONParser;

/**
 * Servlet implementation class GetMatrix
 */
@WebServlet({"/SaveMapProperties", "/SaveMapDescriptors"})
public class SaveMapProperties extends HttpServlet {

  private static final long serialVersionUID = 1L;
  private static final String DESCRIPTOR_ENDPOINT = "/SaveMapDescriptors";
  private static final Pattern REVISION = Pattern.compile("[0-9a-f]{64}");
  private static final Set<PosixFilePermission> PRIVATE_DIRECTORY = PosixFilePermissions.fromString("rwx------");
  private final File mapLocation;

  public SaveMapProperties() {
    this(new File("/NGCHMProto"));
  }

  SaveMapProperties(File mapLocation) {
    this.mapLocation = mapLocation;
  }

  // Caller holds DescriptorStore.LOCK across the compare, replacements and rollback.
  private boolean updateDescriptors(String map, String config, String data, String revision, HttpServletResponse response) {
    Path configReplacement = null, dataReplacement = null, dataBackup = null;
    try {
      Path directory = DescriptorStore.mapDirectory(mapLocation.toPath(), map);
      Path configFile = directory.resolve(DescriptorStore.CONFIG);
      Path dataFile = directory.resolve(DescriptorStore.DATA);
      DescriptorStore.Snapshot original = DescriptorStore.read(directory);
      if (!original.revision.equals(revision)) {
        response.setStatus(HttpServletResponse.SC_CONFLICT);
        return false;
      }
      if (!writableDescriptor(configFile) || !new Descriptor(original.configText(), true).allowsSave) return false;
      // A viewer save cannot change the server's permission flag.
      config = new Descriptor(config, true).withWritePermission();

      if (data != null) {
        if (!writableDescriptor(dataFile)) return false;
        new Descriptor(data, false);
      }

      Path staging = stagingDirectory(directory);
      configReplacement = stage(staging, configFile, config);
      if (data != null) {
        dataReplacement = stage(staging, dataFile, data);
        dataBackup = stage(staging, dataFile, null);
      }
      String nextRevision = DescriptorStore.revision(Files.readAllBytes(configReplacement),
        dataReplacement == null ? original.data : Files.readAllBytes(dataReplacement));
      if (dataReplacement != null) Files.move(dataReplacement, dataFile, ATOMIC_MOVE, REPLACE_EXISTING);
      try {
        Files.move(configReplacement, configFile, ATOMIC_MOVE, REPLACE_EXISTING);
      } catch (IOException e) {
        if (dataBackup != null) {
          try {
            Files.move(dataBackup, dataFile, ATOMIC_MOVE, REPLACE_EXISTING);
          } catch (IOException rollback) {
            log("Could not restore mapData after a descriptor write failed. Backup: " + dataBackup, rollback);
            dataBackup = null; // Keep the recovery copy for the operator.
          }
        }
        throw e;
      }
      response.setHeader("X-NGCHM-Revision", nextRevision);
      return true;
    } catch (Exception e) {
      return false;
    } finally {
      cleanUp(configReplacement);
      cleanUp(dataReplacement);
      cleanUp(dataBackup);
    }
  }

  private static boolean writableDescriptor(Path file) {
    return Files.isRegularFile(file, NOFOLLOW_LINKS) && Files.isWritable(file);
  }

  private static Path stagingDirectory(Path directory) throws IOException {
    Path staging = directory.resolve(DescriptorStore.STAGING);
    try {
      Files.createDirectory(staging, PosixFilePermissions.asFileAttribute(PRIVATE_DIRECTORY));
    } catch (FileAlreadyExistsException e) {
      if (!Files.isDirectory(staging, NOFOLLOW_LINKS)
          || !PRIVATE_DIRECTORY.equals(Files.getPosixFilePermissions(staging, NOFOLLOW_LINKS))) {
        throw new IOException("Map staging path is not a private directory", e);
      }
    }
    return staging;
  }

  private Path stage(Path staging, Path file, String text) throws IOException {
    Path temp = Files.createTempFile(staging, "descriptor-", ".tmp");
    try {
      Files.copy(file, temp, COPY_ATTRIBUTES, REPLACE_EXISTING);
      if (text != null) Files.writeString(temp, text, StandardCharsets.UTF_8);
      return temp;
    } catch (IOException e) {
      cleanUp(temp);
      throw e;
    }
  }

  private void cleanUp(Path temp) {
    if (temp == null) return;
    try {
      Files.deleteIfExists(temp);
    } catch (IOException e) {
      log("Could not clean up a descriptor save temporary file", e);
    }
  }


  private static boolean sameOriginRequest(HttpServletRequest request) {
    var site = request.getHeaders("Sec-Fetch-Site");
    if (site.hasMoreElements() && (!"same-origin".equals(site.nextElement()) || site.hasMoreElements())) return false;
    var origins = request.getHeaders("Origin");
    if (!origins.hasMoreElements()) return true; // Non-browser clients can omit browser metadata.
    try {
      URI origin = URI.create(origins.nextElement());
      // Only use the origin as resolved by the servlet container; raw proxy headers are untrusted.
      String scheme = request.getScheme();
      if (origins.hasMoreElements() || !scheme.equalsIgnoreCase(origin.getScheme()) || origin.getHost() == null
          || origin.getRawUserInfo() != null || !origin.getRawPath().isEmpty()
          || origin.getRawQuery() != null || origin.getRawFragment() != null) return false;
      int port = origin.getPort();
      if (port < 0) port = "https".equalsIgnoreCase(scheme) ? 443 : 80;
      return port == request.getServerPort()
        && bareHost(origin.getHost()).equalsIgnoreCase(bareHost(request.getServerName()));
    } catch (IllegalArgumentException e) {
      return false;
    }
  }

  private static String bareHost(String host) {
    return host.startsWith("[") && host.endsWith("]") ? host.substring(1, host.length() - 1) : host;
  }

  private boolean processRequest(HttpServletRequest request, HttpServletResponse response) {
    String contentType = request.getContentType();
    if (contentType == null || !"application/json".equalsIgnoreCase(contentType.split(";", 2)[0].trim())) {
      response.setStatus(HttpServletResponse.SC_UNSUPPORTED_MEDIA_TYPE);
      return false;
    }
    if (!sameOriginRequest(request)) {
      response.setStatus(HttpServletResponse.SC_FORBIDDEN);
      return false;
    }
    String map = request.getParameter("map");
    String config, data, revision;
    try {
      StringBuilder buffer = new StringBuilder();
      try (var reader = new InputStreamReader(request.getInputStream(), StandardCharsets.UTF_8.newDecoder())) {
        char[] chunk = new char[8192];
        int count;
        while ((count = reader.read(chunk)) != -1) buffer.append(chunk, 0, count);
      }
      String body = buffer.toString();
      new Descriptor(body, false);
      JSONObject descriptors = (JSONObject) new JSONParser().parse(body);
      config = (String) descriptors.get("mapConfig");
      data = (String) descriptors.get("mapData");
      revision = (String) descriptors.get("revision");
      if (config == null || revision == null || !REVISION.matcher(revision).matches()
          || (data == null && descriptors.containsKey("mapData"))) throw new IllegalArgumentException();
    } catch (Exception e) {
      response.setStatus(HttpServletResponse.SC_BAD_REQUEST);
      return false;
    }
    synchronized (DescriptorStore.LOCK) {
      return updateDescriptors(map, config, data, revision, response);
    }
  }

  @Override
  protected void doGet(HttpServletRequest request, HttpServletResponse response) throws IOException {
    if (DESCRIPTOR_ENDPOINT.equals(request.getServletPath())) {
      response.sendError(HttpServletResponse.SC_METHOD_NOT_ALLOWED);
      return;
    }
    writeResult(response, false);
  }

  @Override
  protected void doPost(HttpServletRequest request, HttpServletResponse response) throws IOException {
    // An unversioned caller cannot safely replace the current descriptors.
    writeResult(response, DESCRIPTOR_ENDPOINT.equals(request.getServletPath()) && processRequest(request, response));
  }

  private static void writeResult(HttpServletResponse response, boolean success) throws IOException {
    response.setContentType("application/binary");
    response.getOutputStream().print(Boolean.toString(success));
  }

  // Validate the browser's JSON without converting any number tokens to Java
  // numbers. Record just the server-owned permission field's source span so
  // the rest of the descriptor can be written as received.
  private static final class Descriptor {
    private static final Pattern TOKEN = Pattern.compile(
      "\"(?:[^\"\\\\\\x00-\\x1f]++|\\\\(?:[\"\\\\/bfnrt]|u[0-9a-fA-F]{4}))*+\""
        + "|-?(?:0|[1-9][0-9]*+)(?:\\.[0-9]++)?(?:[eE][+-]?[0-9]++)?|true|false|null|[{}\\[\\],:]");
    private static final String[] PERMISSION_PATH = { "data_configuration", "map_information", "read_only" };

    private final String json;
    private final Matcher lexer;
    private String token;
    private int start, end, consumedEnd;
    private int permissionStart = -1, permissionEnd;
    private String insertion = "";
    private boolean allowsSave;

    Descriptor(String json, boolean config) throws Exception {
      this.json = json;
      lexer = TOKEN.matcher(json);
      advance();
      object(0, config ? 0 : -1);
      if (token != null || (config && permissionStart < 0)) throw invalid();
    }

    String withWritePermission() {
      if (allowsSave) return json;
      String field = permissionStart == permissionEnd ? insertion : "\"N\"";
      return json.substring(0, permissionStart) + field + json.substring(permissionEnd);
    }

    private void object(int depth, int scope) throws Exception {
      require("{");
      int opening = consumedEnd;
      boolean hasMembers = !"}".equals(token), sawAuthorityKey = false;
      if (hasMembers) {
        do {
          if (!isString()) throw invalid();
          boolean authorityKey = scope >= 0 && sameString(PERMISSION_PATH[scope]);
          advance();
          require(":");
          if (authorityKey) {
            if (sawAuthorityKey) throw invalid();
            sawAuthorityKey = true;
            if (scope < PERMISSION_PATH.length - 1) {
              object(depth + 1, scope + 1);
            } else {
              allowsSave = isString() && sameString("N");
              permissionStart = start;
              value(depth + 1);
              permissionEnd = consumedEnd;
            }
          } else {
            value(depth + 1);
          }
        } while (consume(","));
      }
      require("}");
      if (scope == PERMISSION_PATH.length - 1 && !sawAuthorityKey) {
        permissionStart = permissionEnd = opening;
        insertion = "\"read_only\":\"N\"" + (hasMembers ? "," : "");
      }
    }

    private void value(int depth) throws Exception {
      if (token == null || depth > 256) throw invalid();
      switch (token) {
        case "{": object(depth, -1); break;
        case "[":
          advance();
          if (!consume("]")) {
            do { value(depth + 1); } while (consume(","));
            require("]");
          }
          break;
        case "}": case "]": case ",": case ":": throw invalid();
        default: advance();
      }
    }

    private boolean isString() { return token != null && token.charAt(0) == '"'; }

    private boolean sameString(String value) throws Exception {
      return token.equals("\"" + value + "\"")
        || (token.indexOf('\\') >= 0 && value.equals(new JSONParser().parse(token)));
    }

    private boolean consume(String expected) {
      if (!expected.equals(token)) return false;
      advance();
      return true;
    }

    private void require(String expected) {
      if (!consume(expected)) throw invalid();
    }

    private void advance() {
      consumedEnd = end;
      start = end;
      while (start < json.length() && " \t\r\n".indexOf(json.charAt(start)) >= 0) start++;
      if (start == json.length()) { token = null; return; }
      if (!lexer.region(start, json.length()).lookingAt()) throw invalid();
      end = lexer.end();
      token = lexer.group();
    }

    private static IllegalArgumentException invalid() {
      return new IllegalArgumentException("Invalid NG-CHM descriptor JSON");
    }
  }
}
