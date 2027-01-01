/*******************************************************************
 * SERVLET CLASS: ZippedMap
 *
 * This class contains the logic necessary to generate a .ngchm zipped
 * heat map download and return it to the client.  It is called on the client
 * side from the MatrixManager JS file.
 *
 * Argument1: response output stream containing JSON data.
 *
 * Author: Mark Stucky
 * Date: 2016
 ******************************************************************/
package mda.ngchm.servlet;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;
import static mda.ngchm.datagenerator.ImportConstants.NGCHM_FILES;

import java.io.BufferedOutputStream;
import java.io.File;
import java.io.IOException;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import javax.servlet.ServletException;
import javax.servlet.annotation.WebServlet;
import javax.servlet.http.HttpServlet;
import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import org.json.simple.JSONObject;
import org.json.simple.JSONValue;
import org.json.simple.parser.JSONParser;
import org.json.simple.parser.ParseException;

/**
 * Servlet implementation class ZippedMap
 */
@WebServlet("/ZippedMap")
public class ZippedMap extends HttpServlet {

  private static final long serialVersionUID = 1L;
  private static final String MAP_CONFIG = "mapConfig.json";
  private static final String MAP_DATA = "mapData.json";
  private final File mapLocation;

  public ZippedMap() {
    this(new File("/NGCHMProto"));
  }

  ZippedMap(File mapLocation) {
    this.mapLocation = mapLocation;
  }

  private Path findMapDirectory(String mapId) throws IOException {
    File[] matches = mapLocation.listFiles((dir, name) -> name.equals(mapId));
    if (matches == null) throw new IOException("Cannot list the map repository");
    return matches.length == 0 ? null : matches[0].toPath();
  }

  private void walkMapEntries(Path directory, int depth, SimpleFileVisitor<Path> visitor) throws IOException {
    // Filter the reserved root entry before handing any path to the file tree walker.
    try (var entries = Files.newDirectoryStream(directory, path -> !DescriptorStore.STAGING.equals(path.getFileName().toString()))) {
      for (Path entry : entries) Files.walkFileTree(entry, Collections.emptySet(), depth, visitor);
    }
  }

  private void writeTileInventory(Path directory, HttpServletResponse response) throws IOException {
    List<Map<String, Object>> tiles = new ArrayList<>();
    // Tiles are exactly layer/level/name; do not scan deeper assets or open tile payloads.
    walkMapEntries(directory, 2, new SimpleFileVisitor<Path>() {
      @Override
      public FileVisitResult visitFile(Path file, BasicFileAttributes attributes) throws IOException {
        String name = file.getFileName().toString();
        if (directory.relativize(file).getNameCount() == 3 && !attributes.isDirectory()
            && (name.endsWith(".tile") || name.endsWith(".bin"))) {
          if (!attributes.isRegularFile()) throw new IOException("Cannot archive map entry: " + file);
          String filename = mapLocation.toPath().relativize(file).toString().replace(File.separatorChar, '/');
          tiles.add(Map.of("filename", filename, "uncompressedSize", attributes.size()));
        }
        return FileVisitResult.CONTINUE;
      }
    });
    response.setContentType("application/json");
    response.setCharacterEncoding("UTF-8");
    response.setHeader("Cache-Control", "no-store");
    JSONValue.writeJSONString(tiles, response.getWriter());
  }

  private void writeZip(Path directory, byte[] config, byte[] data, ZipOutputStream zip) throws IOException {
    Path configPath = directory.resolve(MAP_CONFIG);
    Path dataPath = directory.resolve(MAP_DATA);
    class ZipVisitor extends SimpleFileVisitor<Path> {
      private boolean hasConfig;
      private boolean hasData;

      @Override
      public FileVisitResult visitFile(Path file, BasicFileAttributes attributes) throws IOException {
        String name = file.getFileName().toString();
        // Preserve the existing export policy: omit root-level build artifacts,
        // but include the files in tile and other subdirectories.
        if (file.getParent().equals(directory) && !NGCHM_FILES.contains(name) && !name.contains("HeatMap.pdf")) {
          return FileVisitResult.CONTINUE;
        }
        if (!attributes.isRegularFile()) throw new IOException("Cannot archive map entry: " + file);
        hasConfig |= file.equals(configPath);
        hasData |= file.equals(dataPath);
        byte[] replacement = file.equals(configPath) ? config : file.equals(dataPath) ? data : null;
        String path = mapLocation.toPath().relativize(file).toString().replace(File.separatorChar, '/');
        zip.putNextEntry(new ZipEntry(path));
        if (replacement == null) {
          if (Files.copy(file, zip) != attributes.size()) {
            throw new IOException("Map entry changed length during export: " + file);
          }
        } else {
          zip.write(replacement);
        }
        zip.closeEntry();
        return FileVisitResult.CONTINUE;
      }

    }
    ZipVisitor visitor = new ZipVisitor();
    walkMapEntries(directory, Integer.MAX_VALUE, visitor);
    if (!visitor.hasConfig || !visitor.hasData) throw new IOException("Map descriptors missing from archive");
  }

  private static String descriptorText(Object value) {
    if (!(value instanceof String)) return null;
    String text = (String) value;
    try {
      new SaveMapProperties.Descriptor(text, false);
      return text;
    } catch (Exception invalid) {
      return null;
    }
  }

  protected void processRequest(HttpServletRequest request, HttpServletResponse response) throws IOException {
    if (request.getCharacterEncoding() == null) request.setCharacterEncoding("UTF-8");
    String mapId = request.getParameter("map");
    if (mapId == null || mapId.isEmpty()) {
      response.sendError(HttpServletResponse.SC_BAD_REQUEST);
      return;
    }
    String contentType = request.getContentType();
    boolean both = contentType != null && contentType.split(";", 2)[0].trim().equalsIgnoreCase("application/json");
    String config = null;
    String data = null;
    if (both) {
      try {
        Object parsed = new JSONParser().parse(request.getReader());
        if (parsed instanceof JSONObject) {
          JSONObject descriptors = (JSONObject) parsed;
          // The viewer serializes each descriptor. Treat these as opaque text
          // so JSON-simple cannot narrow numeric values or change their bytes.
          config = descriptorText(descriptors.get("mapConfig"));
          data = descriptorText(descriptors.get("mapData"));
        }
      } catch (ParseException | NumberFormatException error) {
        // Invalid request, handled below.
      }
      if (config == null || data == null) {
        response.sendError(HttpServletResponse.SC_BAD_REQUEST, "Both map descriptors are required");
        return;
      }
    } else {
      // Older viewers submit a form with configData only. Keep their mapData
      // unchanged, or use both original descriptors if there is no override.
      config = request.getParameter("configData");
      if (config != null && descriptorText(config) == null) {
        response.sendError(HttpServletResponse.SC_BAD_REQUEST, "Invalid configuration override");
        return;
      }
    }

    Path directory = findMapDirectory(mapId);
    if (directory == null || !Files.isDirectory(directory, NOFOLLOW_LINKS)
      || !Files.isRegularFile(directory.resolve(MAP_CONFIG), NOFOLLOW_LINKS)
      || !Files.isRegularFile(directory.resolve(MAP_DATA), NOFOLLOW_LINKS)) {
      response.sendError(HttpServletResponse.SC_NOT_FOUND, "Map or its descriptors not found");
      return;
    }
    if ("GET".equals(request.getMethod()) && "tiles".equals(request.getParameter("inventory"))) {
      writeTileInventory(directory, response);
      return;
    }

    byte[] configBytes = config == null ? null : config.getBytes(StandardCharsets.UTF_8);
    byte[] dataBytes;
    if (both) {
      dataBytes = data.getBytes(StandardCharsets.UTF_8);
    } else {
      // A legacy export may read one or both descriptors from disk. Snapshot
      // them together with respect to original writes, without locking tile IO.
      synchronized (DescriptorStore.LOCK) {
        if (configBytes == null) configBytes = Files.readAllBytes(directory.resolve(MAP_CONFIG));
        dataBytes = Files.readAllBytes(directory.resolve(MAP_DATA));
      }
    }

    // Complete the archive before committing a successful download response.
    // A failed tile or descriptor read must not turn into a partial ZIP with HTTP 200.
    Path archive = Files.createTempFile("ngchm-export-", ".zip");
    try {
      try (ZipOutputStream zip = new ZipOutputStream(new BufferedOutputStream(Files.newOutputStream(archive)))) {
        writeZip(directory, configBytes, dataBytes, zip);
      }
      response.setContentType(both ? "application/vnd.ngchm+zip" : "application/zip");
      response.setContentLengthLong(Files.size(archive));
      String filename = URLEncoder.encode(mapId, StandardCharsets.UTF_8).replace("+", "%20").replace("*", "%2A");
      response.setHeader("Content-Disposition", "attachment; filename*=UTF-8''" + filename + ".ngchm");
      Files.copy(archive, response.getOutputStream());
    } finally {
      Files.deleteIfExists(archive);
    }
  }

  /**
   * @see HttpServlet#doGet(HttpServletRequest request, HttpServletResponse response)
   */
  protected void doGet(HttpServletRequest request, HttpServletResponse response)
    throws ServletException, IOException {
    doPost(request, response);
  }

  /**
   * @see HttpServlet#doPost(HttpServletRequest request, HttpServletResponse response)
   */
  protected void doPost(HttpServletRequest request, HttpServletResponse response)
    throws ServletException, IOException {
    processRequest(request, response);
  }
}
