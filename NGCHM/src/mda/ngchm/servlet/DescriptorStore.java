package mda.ngchm.servlet;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** Coordinates descriptor snapshots and replacements within this web application. */
final class DescriptorStore {
  static final Object LOCK = new Object();
  static final String CONFIG = "mapConfig.json";
  static final String DATA = "mapData.json";
  static final String STAGING = ".ngchm-save";

  private DescriptorStore() {}

  static Path mapDirectory(Path repository, String id) {
    if (id == null || id.isEmpty() || id.equals(".") || id.equals("..")) {
      throw new IllegalArgumentException("Invalid map ID");
    }
    Path child = Path.of(id);
    if (child.getFileName() == null || !child.getFileName().toString().equals(id)) {
      throw new IllegalArgumentException("Invalid map ID");
    }
    // Resolve the exact storage ID without requiring permission to list the repository.
    return repository.resolve(child);
  }

  /** Call under LOCK so neither file can be replaced while reading the pair. */
  static Snapshot read(Path directory) throws IOException {
    Path config = directory.resolve(CONFIG);
    Path data = directory.resolve(DATA);
    if (!Files.isDirectory(directory, NOFOLLOW_LINKS) || !Files.isRegularFile(config, NOFOLLOW_LINKS)
        || !Files.isRegularFile(data, NOFOLLOW_LINKS)) {
      throw new NoSuchFileException(directory.toString());
    }
    return new Snapshot(Files.readAllBytes(config), Files.readAllBytes(data));
  }

  static final class Snapshot {
    final byte[] config;
    final byte[] data;
    final String revision;

    Snapshot(byte[] config, byte[] data) {
      this.config = config;
      this.data = data;
      this.revision = revision(config, data);
    }

    String configText() throws IOException { return decode(config); }
    String dataText() throws IOException { return decode(data); }

    private static String decode(byte[] bytes) throws IOException {
      return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
    }
  }

  static String revision(byte[] config, byte[] data) {
    final MessageDigest sha256;
    try {
      sha256 = MessageDigest.getInstance("SHA-256");
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException("SHA-256 unavailable", e);
    }
    // Delimit the two ordered byte strings unambiguously.
    sha256.update(ByteBuffer.allocate(Integer.BYTES).putInt(config.length).array());
    sha256.update(config);
    sha256.update(data);
    StringBuilder hex = new StringBuilder(64);
    for (byte b : sha256.digest()) {
      hex.append(Character.forDigit((b & 0xff) >>> 4, 16));
      hex.append(Character.forDigit(b & 0xf, 16));
    }
    return hex.toString();
  }
}
