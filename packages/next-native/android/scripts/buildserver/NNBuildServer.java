// The persistent compile JVM of `next-native dev android` (§3.2): kotlinc
// (K2JVMCompiler) and d8 run in this long-lived JVM instead of a fresh one per call, so an app-Kotlin edit (a native
// module, an `*.android.kt` override, NNGenerated.kt) compiles warm: about 0.3 s instead of 2-3 s of JVM start and
// compiler warm-up (the $S/devloop-baseline/buildserver spike: kotlinc 2.2 s cold → 0.20-0.31 s warm, d8 335 → 21-34 ms).
//
// build-direct.mjs talks to it when NN_BUILD_SERVER=<port>:<token> is set (scripts/buildserver.mjs starts it):
//   request  (one per connection): the token (NN_BUILD_SERVER_TOKEN in this JVM's environment) on the first line, the
//            tool name on the second, then one argument per line, then an empty line; a wrong token: exit code 3, nothing run
//   response the exit code on the first line, then the tool's output; the server closes the connection
// Tools: `kotlinc <kotlinc args>` and `d8 <D8 args>`. Loopback only. `java -cp <kotlin-compiler.jar>:<d8.jar>:<dir>
// -Dnn.kotlinHome=<kotlinc home> NNBuildServer` prints `NN_BUILD_SERVER <port>` once it listens, and exits when its
// stdin closes (the CLI that started it went away).

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.PrintStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;

public class NNBuildServer {
  static byte[] TOKEN;

  public static void main(String[] args) throws Exception {
    String token = System.getenv("NN_BUILD_SERVER_TOKEN");
    if (token == null || token.length() < 32) {
      System.err.println("NNBuildServer: NN_BUILD_SERVER_TOKEN (32+ characters) is required");
      System.exit(2);
    }
    TOKEN = token.getBytes(StandardCharsets.UTF_8);
    ServerSocket server = new ServerSocket(0, 128, InetAddress.getLoopbackAddress()); // a burst of d8 calls (one per jar of a package's Maven closure) waits instead of being reset
    System.out.println("NN_BUILD_SERVER " + server.getLocalPort());
    System.out.flush();
    // the CLI keeps our stdin open; when it exits (or is killed), stdin ends and so does this JVM
    Thread watchdog = new Thread(() -> {
      try {
        while (System.in.read() >= 0) {}
      } catch (Exception e) {}
      System.exit(0);
    }, "stdin-watchdog");
    watchdog.setDaemon(true);
    watchdog.start();
    // a thread per request: d8 calls run in parallel (a cold build dexes the runtime, kotlin-stdlib and the engine's
    // jars at once); kotlinc calls take turns (its in-process state is not meant for parallel compilations)
    while (true) {
      Socket s = server.accept();
      Thread t = new Thread(() -> {
        try (Socket c = s) {
          handle(c);
        } catch (Exception e) {
          System.err.println("NNBuildServer: " + e);
        }
      }, "request");
      t.setDaemon(true);
      t.start();
    }
  }

  static final Object KOTLINC = new Object();

  static void handle(Socket s) throws Exception {
    s.setSoTimeout(60_000); // reading the request: a connection that sends nothing does not hold its thread for good
    BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8));
    String token = in.readLine();
    if (token == null || !MessageDigest.isEqual(token.getBytes(StandardCharsets.UTF_8), TOKEN)) {
      s.getOutputStream().write("3\nunauthorized\n".getBytes(StandardCharsets.UTF_8));
      return;
    }
    String tool = in.readLine();
    List<String> args = new ArrayList<>();
    for (String line = in.readLine(); line != null && !line.isEmpty(); line = in.readLine()) args.add(line);
    ByteArrayOutputStream output = new ByteArrayOutputStream();
    PrintStream out = new PrintStream(output, true, "UTF-8");
    long t0 = System.nanoTime();
    int code;
    try {
      code = run(tool, args, out);
    } catch (Throwable t) {
      t.printStackTrace(out);
      code = 1;
    }
    out.println("NN_BUILD_SERVER_MS " + (System.nanoTime() - t0) / 1_000_000);
    OutputStream o = s.getOutputStream();
    o.write((code + "\n").getBytes(StandardCharsets.UTF_8));
    o.write(output.toByteArray());
    o.flush();
  }

  static int run(String tool, List<String> args, PrintStream out) throws Exception {
    switch (tool == null ? "" : tool) {
      case "kotlinc": {
        List<String> a = new ArrayList<>(args);
        String home = System.getProperty("nn.kotlinHome");
        if (home != null && !a.contains("-kotlin-home")) { a.add("-kotlin-home"); a.add(home); }
        synchronized (KOTLINC) {
          org.jetbrains.kotlin.cli.common.ExitCode ec =
              new org.jetbrains.kotlin.cli.jvm.K2JVMCompiler().exec(out, a.toArray(new String[0]));
          return ec == org.jetbrains.kotlin.cli.common.ExitCode.OK ? 0 : 1;
        }
      }
      case "d8": {
        com.android.tools.r8.D8Command.Builder b =
            com.android.tools.r8.D8Command.parse(args.toArray(new String[0]), com.android.tools.r8.origin.Origin.root());
        com.android.tools.r8.D8.run(b.build());
        return 0;
      }
      case "ping":
        return 0;
      default:
        out.println("unknown tool " + tool);
        return 2;
    }
  }
}
