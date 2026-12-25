import dev.nextnative.forms.NNFormEntry
import dev.nextnative.forms.NNPickedFile
import dev.nextnative.app.NNScreen
import java.io.File

fun main() {
    check(NNFormEntry("upload", "", true).part != null)
    val file = File.createTempFile("nn-upload", ".bin")
    val pick = NNPickedFile(file.path, "pick.bin", "application/octet-stream", 0L, 0.0)
    val entry = NNFormEntry("upload", pick.name, true, pick)
    try {
        check(entry.part != null) // real empty file
        file.writeText("payload")
        check(entry.part != null)
    } finally { file.delete() }
    check(entry.part == null) // missing selection must abort the submit
    val docs = NNScreen.Documents(listOf("/a#first"), 0).pushing("/a#second").pushing("/new", "/new")
    val restored = docs.at(0)
    check(restored.url == "/a#first" && restored.at(1).url == "/a#second" && restored.at(2).route == "/new")
    println("PASS upload and document restoration")
}
