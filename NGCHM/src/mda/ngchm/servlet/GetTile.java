/*******************************************************************
 * SERVLET CLASS: GetTile
 *
 * This class contains the logic necessary to retrieve binary data tile
 * files for a given heat map from the server. It is called on the client
 * side from the MatrixManager JS file.
 *
 * Argument1: map - Name of the heat map on the server
 * Argument2: data layer - The data layer (dl1,dl2,etc...) being requested,.
 * Argument3: data level - The data layer (s,d,rh,rv,tn) being requested,.
 * Argument2: tile name - tile file name being requested.
 *
 * Author: Mark Stucky
 * Date: 2016
 ******************************************************************/
package mda.ngchm.servlet;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import javax.servlet.ServletException;
import javax.servlet.ServletOutputStream;
import javax.servlet.annotation.WebServlet;
import javax.servlet.http.HttpServlet;
import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

/**
 * Servlet implementation class GetMatrix
 */
@WebServlet("/GetTile")
public class GetTile extends HttpServlet {

  private static final long serialVersionUID = 1L;
  private final Path mapLocation;

  public GetTile() {
    this(new File("/NGCHMProto"));
  }

  GetTile(File mapLocation) {
    this.mapLocation = mapLocation.toPath();
  }

  private static boolean isPathComponent(String value) {
    return value != null && !value.isEmpty() && !value.equals(".") && !value.equals("..")
      && value.indexOf('/') < 0 && value.indexOf('\\') < 0 && value.indexOf('\0') < 0;
  }

  private static InputStream openTile(Path directory, String name) throws IOException {
    try {
      return Files.newInputStream(directory.resolve(name + ".tile"));
    } catch (NoSuchFileException absent) {
      return Files.newInputStream(directory.resolve(name + ".bin"));
    }
  }

  /**
   * @see HttpServlet#doGet(HttpServletRequest request, HttpServletResponse response)
   */
  protected void doGet(HttpServletRequest request, HttpServletResponse response)
    throws ServletException, IOException {
    String map = request.getParameter("map");
    String datalayer = request.getParameter("datalayer");
    String level = request.getParameter("level");
    String tile = request.getParameter("tile");
    if (!isPathComponent(map) || !isPathComponent(datalayer) || !isPathComponent(level) || !isPathComponent(tile)) {
      response.sendError(HttpServletResponse.SC_BAD_REQUEST);
      return;
    }
    Path directory = mapLocation.resolve(map).resolve(datalayer).resolve(level);
    InputStream input;
    try {
      input = openTile(directory, tile);
    } catch (NoSuchFileException absent) {
      response.sendError(HttpServletResponse.SC_NOT_FOUND);
      return;
    }
    // Do not classify permission or other I/O failures as absent files.
    try (InputStream stream = input) {
      response.setContentType("application/binary");
      ServletOutputStream output = response.getOutputStream();
      stream.transferTo(output);
    }
    response.flushBuffer();
  }

  /**
   * @see HttpServlet#doPost(HttpServletRequest request, HttpServletResponse response)
   */
  protected void doPost(HttpServletRequest request, HttpServletResponse response)
    throws ServletException, IOException {
    doGet(request, response);
  }
}
