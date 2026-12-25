// NNProfgen.java: the build-time half of the runtime's ART baseline profile (build-direct.mjs, the way AGP's
// ExpandArtProfileWildcardsTask + CompileArtProfileTask do it), driving the profgen library that ships in Android
// Studio's plugins/android/lib/android.jar (com.android.tools.profgen: kotlin-stdlib is its only dependency). Run as a
// single-file source program: java -cp <profgen classes>:<kotlin-stdlib.jar> NNProfgen.java <command> …
//
//   expand  <rules.txt> <out.txt> <program jar>…   wildcard rules → one exact rule per matching class/method, read from
//                                                  the program jars before R8 (R8's --art-profile takes exact rules)
//   compile <r8 profile.txt> <out dir> <classes.dex>…
//                                                  R8's rewritten profile (obfuscated names) → <out>/baseline.prof
//                                                  (0.1.0, P) + baseline.profm (metadata 0.0.2): assets/dexopt/, what
//                                                  Play and the AAB's BUNDLE-METADATA take; <out>/dm/<api>.dm: the dex
//                                                  metadata `adb install-multiple app.apk app.dm` takes (0.1.5 for API
//                                                  31+, 0.1.0 below); <out>/art-profile.prof: 0.1.5 alone
//   dump    <profile.prof> <classes.dex>…           a binary profile as text (method and class counts; checks)
import com.android.tools.profgen.*;

import java.io.File;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

public class NNProfgen {
  static int errors = 0;
  static final Diagnostics DIAG = (msg) -> { errors++; System.err.println("profgen: " + msg); };

  static List<DexFile> dexes(String[] paths, int from) throws Exception {
    List<DexFile> out = new ArrayList<>();
    for (int i = from; i < paths.length; i++) {
      File f = new File(paths[i]);
      byte[] bytes = Files.readAllBytes(f.toPath());
      // Studio 2026.2 takes the zero-based index of the first dex in a container. R8's files arrive in dex order.
      try {
        var parse = DexFileParserKt.class.getMethod("parseDexFiles", byte[].class, int.class);
        for (Object dex : (List<?>) parse.invoke(null, bytes, out.size())) out.add((DexFile) dex);
      } catch (NoSuchMethodException olderStudio) {
        var parse = DexFileParserKt.class.getMethod("parseDexFile", byte[].class, String.class);
        out.add((DexFile) parse.invoke(null, bytes, f.getName()));
      }
    }
    return out;
  }

  public static void main(String[] a) throws Exception {
    switch (a.length > 0 ? a[0] : "") {
      case "expand": {
        ProfgenUtilsKt.expandWildcards(a[1], a[2], Arrays.asList(a).subList(3, a.length), DIAG);
        break;
      }
      case "compile": {
        HumanReadableProfile hrp = HumanReadableProfileKt.HumanReadableProfile(new File(a[1]), DIAG);
        if (hrp == null) throw new IllegalStateException("could not read " + a[1]);
        File out = new File(a[2]);
        out.mkdirs();
        List<DexFile> dex = dexes(a, 3);
        ObfuscationMap none = ObfuscationMap.Companion.getEmpty();
        ArtProfileDexMetadata dm = ArtProfileKt.buildArtProfileWithDexMetadata(hrp, none, dex, "base.apk", new File(out, "dm"));
        ArtProfile p = ArtProfileKt.ArtProfile(hrp, none, dex, "");
        ArtProfileKt.save(p, new File(out, "baseline.prof"), ArtProfileSerializer.V0_1_0_P);
        ArtProfileKt.save(p, new File(out, "baseline.profm"), ArtProfileSerializer.METADATA_0_0_2);
        ArtProfileKt.save(dm.getProfile(), new File(out, "art-profile.prof"), ArtProfileSerializer.V0_1_5_S);
        for (Map.Entry<Integer, File> e : dm.getDexMetadata().entrySet()) System.out.println("dm " + e.getKey() + " " + e.getValue());
        stats(p);
        break;
      }
      case "dump": {
        ArtProfile p = ArtProfileKt.ArtProfile(new File(a[1]));
        if (p == null) throw new IllegalStateException("not a profile: " + a[1]);
        stats(p);
        break;
      }
      default:
        System.err.println("usage: NNProfgen expand|compile|dump …");
        System.exit(2);
    }
    if (errors > 0) System.exit(1);
  }

  static void stats(ArtProfile p) {
    for (Map.Entry<DexFile, DexFileData> e : p.getProfileData().entrySet()) {
      System.out.println("dex checksum " + e.getKey().getDexChecksum() + " types " + e.getValue().getTypeIndexes().size() + " classes " + e.getValue().getClassIndexes().size() + " methods " + e.getValue().getMethods().size());
    }
  }
}
