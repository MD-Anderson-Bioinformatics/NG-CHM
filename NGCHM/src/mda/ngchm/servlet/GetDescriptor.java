/*******************************************************************
 * SERVLET CLASS: GetDescriptor
 *
 * This class contains the logic necessary to retrieve the two main
 * configuration files (mapConfig.json and mapData.json) for a given
 * heat map from the server and return them to the client as JSON
 * output. It is called on the client  * side from the MatrixManager
 * JS file.
 *
 * Argument1: map - Name of the heat map on the server
 * Argument2: type - Type of file (mapConfig or mapData) being requested.
 *
 * Author: Mark Stucky
 * Date: 2016
 ******************************************************************/
package mda.ngchm.servlet;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.Map;
import javax.servlet.ServletException;
import javax.servlet.annotation.WebServlet;
import javax.servlet.http.HttpServlet;
import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import org.json.simple.JSONValue;

/**
 * Servlet implementation class GetTileStructure
 */
@WebServlet({"/GetDescriptor", "/GetDescriptors"})
public class GetDescriptor extends HttpServlet {

  private static final long serialVersionUID = 1L;
  private static final String PAIR_ENDPOINT = "/GetDescriptors";
  private final File mapLocation;

  /**
   * @see HttpServlet#HttpServlet()
   */
  public GetDescriptor() {
    this(new File("/NGCHMProto"));
  }

  GetDescriptor(File mapLocation) {
    this.mapLocation = mapLocation;
  }

  /**
   * @see HttpServlet#doGet(HttpServletRequest request, HttpServletResponse response)
   */
  protected void doGet(HttpServletRequest request, HttpServletResponse response)
    throws ServletException, IOException {
    Path directory;
    try {
      directory = DescriptorStore.mapDirectory(mapLocation.toPath(), request.getParameter("map"));
    } catch (IllegalArgumentException e) {
      response.sendError(HttpServletResponse.SC_BAD_REQUEST);
      return;
    }
    if (PAIR_ENDPOINT.equals(request.getServletPath())) {
      writePair(directory, response);
      return;
    }
    String type = request.getParameter("type");
    if (!"mapConfig".equals(type) && !"mapData".equals(type)) {
      response.sendError(HttpServletResponse.SC_BAD_REQUEST);
      return;
    }
    Path descriptor = directory.resolve(type + ".json");
    if (!Files.isRegularFile(descriptor)) {
      response.sendError(HttpServletResponse.SC_NOT_FOUND);
      return;
    }
    // Descriptors are UTF-8 on disk. Deliver the bytes without decoding them
    // through the VM's default charset or dropping line separators.
    response.setContentType("application/json; charset=UTF-8");
    Files.copy(descriptor, response.getOutputStream());
    response.flushBuffer();
  }

  private void writePair(Path directory, HttpServletResponse response) throws IOException {
    DescriptorStore.Snapshot snapshot;
    try {
      synchronized (DescriptorStore.LOCK) {
        snapshot = DescriptorStore.read(directory);
      }
    } catch (NoSuchFileException e) {
      response.sendError(HttpServletResponse.SC_NOT_FOUND);
      return;
    }
    var pair = Map.of("mapConfig", snapshot.configText(), "mapData", snapshot.dataText(), "revision", snapshot.revision);
    response.setContentType("application/json; charset=UTF-8");
    response.setHeader("Cache-Control", "no-store");
    JSONValue.writeJSONString(pair, response.getWriter());
  }

  /**
   * @see HttpServlet#doPost(HttpServletRequest request, HttpServletResponse response)
   */
  protected void doPost(HttpServletRequest request, HttpServletResponse response)
    throws ServletException, IOException {
    if (PAIR_ENDPOINT.equals(request.getServletPath())) {
      response.sendError(HttpServletResponse.SC_METHOD_NOT_ALLOWED);
      return;
    }
    doGet(request, response);
  }
}
